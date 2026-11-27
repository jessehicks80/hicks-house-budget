/**
 * Reactive Household State Store
 * Coordinates UI state (`selectedMonth`, `activeTab`), domain mutations,
 * mortgage balance updates, CenterPoint email bill updates, and Firestore/Local persistence.
 */

import { createInitialHouseholdSeed, createDefaultBankAccounts } from "./seed-data.js";
import { computeMonthlySummary, roundCents } from "./scheduler.js";
import { buildTransactionFingerprint } from "./csv-importer.js";
import { HouseholdSyncAdapter } from "./sync-adapter.js";

export class HouseholdStore {
  constructor(todayIso = null) {
    const now = new Date();
    const localToday =
      todayIso ||
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

    this.todayIso = localToday;
    this.selectedMonth = localToday.slice(0, 7); // e.g., '2026-11'
    this.activeTab = "dashboard"; // 'dashboard' | 'bills' | 'transactions' | 'importer'
    this.data = createInitialHouseholdSeed();
    this.syncStatus = { mode: "local", configured: false };
    this.listeners = new Set();

    this.adapter = new HouseholdSyncAdapter(
      (incomingData) => {
        if (incomingData?.profile && !Array.isArray(incomingData.profile.bankAccounts)) {
          incomingData.profile.bankAccounts = createDefaultBankAccounts();
        }
        this.data = incomingData;
        this._notify();
      },
      (status) => {
        this.syncStatus = status;
        this._notify();
      }
    );
  }

  async init() {
    await this.adapter.init();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    const snapshot = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snapshot));
  }

  getDefaultMember() {
    return this.syncStatus?.authUser?.member || "Jesse";
  }

  getSnapshot() {
    return {
      todayIso: this.todayIso,
      selectedMonth: this.selectedMonth,
      activeTab: this.activeTab,
      syncStatus: this.syncStatus,
      defaultMember: this.getDefaultMember(),
      data: this.data,
      summary: computeMonthlySummary(this.data, this.selectedMonth, this.todayIso)
    };
  }

  setSelectedMonth(monthKey) {
    this.selectedMonth = monthKey;
    this._notify();
  }

  setActiveTab(tab) {
    this.activeTab = tab;
    this._notify();
  }

  async updateSettings(partialSettings) {
    this.data.profile.settings = {
      ...this.data.profile.settings,
      ...partialSettings
    };
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, { type: "profile" });
    this._notify();
  }

  async updateIncomeStreams(streams) {
    this.data.profile.incomeStreams = streams.map((s) => ({
      ...s,
      amount: roundCents(s.amount || 0),
      needsVerify: false
    }));
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, { type: "profile" });
    this._notify();
  }

  async updateBankAccounts(accounts) {
    this.data.profile.bankAccounts = accounts.map((a) => ({
      ...a,
      balance: roundCents(a.balance || 0),
      updatedDate: a.updatedDate || this.todayIso,
      needsVerify: false
    }));
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, { type: "profile" });
    this._notify();
  }

  async setCheckingBalance(newBalance, asOfDate = null) {
    const existing = Array.isArray(this.data.profile.bankAccounts)
      ? this.data.profile.bankAccounts
      : createDefaultBankAccounts();
    const updated = existing.map((a) =>
      a.type === "checking"
        ? { ...a, balance: roundCents(newBalance), updatedDate: asOfDate || this.todayIso, needsVerify: false }
        : a
    );
    await this.updateBankAccounts(updated);
  }

  async updateMortgage(partialMortgage) {
    this.data.profile.mortgage = {
      ...this.data.profile.mortgage,
      ...partialMortgage
    };
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, { type: "profile" });
    this._notify();
  }

  async updateObligation(billId, updates) {
    const idx = this.data.obligations.findIndex((o) => o.id === billId);
    if (idx === -1) return;
    const updated = {
      ...this.data.obligations[idx],
      ...updates
    };
    this.data.obligations[idx] = updated;
    await this.adapter.persistStateChange(this.data, { type: "obligation", item: updated });
    this._notify();
  }

  async updateCenterPointBill(monthKey, newAmount, updateSeasonalDefault = false, notes = "") {
    const cleanAmt = roundCents(newAmount);
    const statusKey = `${monthKey}_bill-centerpoint-gas`;
    const existing = this.data.billStatuses[statusKey] || {
      monthKey,
      billId: "bill-centerpoint-gas",
      status: "pending"
    };
    const nextStatus = {
      ...existing,
      statementOverrideAmount: cleanAmt,
      notes: notes || `Updated from CenterPoint email statement ($${cleanAmt.toFixed(2)})`
    };
    this.data.billStatuses[statusKey] = nextStatus;
    await this.adapter.persistStateChange(this.data, { type: "billStatus", key: statusKey, item: nextStatus });

    if (updateSeasonalDefault) {
      await this.updateObligation("bill-centerpoint-gas", { amount: cleanAmt });
    } else {
      this._notify();
    }
  }

  async toggleBillPaid(billId, monthKey, paidBy = null, customAmount = null) {
    const effectiveMember = paidBy || this.getDefaultMember();
    const statusKey = `${monthKey}_${billId}`;
    const existing = this.data.billStatuses[statusKey];
    const summary = computeMonthlySummary(this.data, monthKey, this.todayIso);
    const resolvedBill = [...summary.fixedBills, ...summary.sinkingFunds].find((b) => b.id === billId);
    if (!resolvedBill) return;

    // If already paid -> unmark paid & remove auto-created linked transaction
    if (existing && existing.status === "paid") {
      const nextStatus = existing.statementOverrideAmount != null
        ? { monthKey, billId, status: "pending", statementOverrideAmount: existing.statementOverrideAmount }
        : null;

      if (nextStatus) {
        this.data.billStatuses[statusKey] = nextStatus;
      } else {
        delete this.data.billStatuses[statusKey];
      }

      if (existing.transactionId) {
        this.data.transactions = this.data.transactions.filter((t) => t.id !== existing.transactionId);
        await this.adapter.persistStateChange(this.data, { type: "deleteTransaction", id: existing.transactionId });
      }
      await this.adapter.persistStateChange(this.data, { type: "billStatus", key: statusKey, item: nextStatus });
      this._notify();
      return;
    }

    const payAmount = roundCents(customAmount ?? resolvedBill.effectiveAmount);
    const payDate = monthKey === this.todayIso.slice(0, 7) ? this.todayIso : (resolvedBill.dueDateIso || `${monthKey}-01`);
    const txId = `tx-bill-${monthKey}-${billId}-${Date.now()}`;

    const tx = {
      id: txId,
      date: payDate,
      merchant: resolvedBill.name,
      description: `${resolvedBill.name} (${monthKey})`,
      amount: payAmount,
      category: resolvedBill.category,
      loggedBy: effectiveMember,
      loggedByEmail: this.syncStatus?.authUser?.email || null,
      source: "bill_pay",
      linkedBillId: billId,
      notes: `Marked paid from Recurring Bills Calendar`,
      fingerprint: buildTransactionFingerprint(payDate, payAmount, resolvedBill.name),
      createdAt: new Date().toISOString()
    };

    const nextStatus = {
      ...(existing || {}),
      monthKey,
      billId,
      status: "paid",
      paidAmount: payAmount,
      paidAt: payDate,
      paidBy: effectiveMember,
      transactionId: txId
    };

    this.data.billStatuses[statusKey] = nextStatus;
    this.data.transactions = [tx, ...this.data.transactions];

    // If marking a future mortgage month paid (beyond Nov 2026 seed), update principal & escrow balances!
    if (billId === "bill-mortgage" && monthKey > "2026-11") {
      const mStats = summary.mortgageStats;
      this.data.profile.mortgage = {
        ...this.data.profile.mortgage,
        principalBalance: roundCents(Math.max(0, mStats.balance - mStats.nextMonthTotalPrincipal)),
        escrowBalance: roundCents(mStats.escrowBalance + mStats.escrowMonthly)
      };
      await this.adapter.persistStateChange(this.data, { type: "profile" });
    }

    // If contributing to a sinking fund, increment sinkingSaved!
    if (resolvedBill.kind === "sinking_fund") {
      const obIdx = this.data.obligations.findIndex((o) => o.id === billId);
      if (obIdx !== -1) {
        const curSaved = Number(this.data.obligations[obIdx].sinkingSaved || 0);
        this.data.obligations[obIdx] = {
          ...this.data.obligations[obIdx],
          sinkingSaved: roundCents(curSaved + payAmount)
        };
        await this.adapter.persistStateChange(this.data, { type: "obligation", item: this.data.obligations[obIdx] });
      }
    }

    await this.adapter.persistStateChange(this.data, { type: "billStatus", key: statusKey, item: nextStatus });
    await this.adapter.persistStateChange(this.data, { type: "transaction", item: tx });
    this._notify();
  }

  async addTransaction(txInput) {
    const amount = roundCents(txInput.amount || 0);
    if (amount <= 0) return null;
    const date = txInput.date || this.todayIso;
    const merchant = String(txInput.merchant || "Household Purchase").trim();
    const resolvedLoggedBy = txInput.loggedBy || this.getDefaultMember();
    const tx = {
      id: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      date,
      merchant,
      description: String(txInput.description || merchant).trim(),
      amount,
      category: txInput.category || "Groceries & Household",
      loggedBy: resolvedLoggedBy,
      loggedByEmail: this.syncStatus?.authUser?.email || null,
      source: txInput.source || "quick_add",
      notes: String(txInput.notes || "").trim(),
      fingerprint: buildTransactionFingerprint(date, amount, merchant),
      createdAt: new Date().toISOString()
    };

    this.data.transactions = [tx, ...this.data.transactions];
    await this.adapter.persistStateChange(this.data, { type: "transaction", item: tx });
    this._notify();
    return tx;
  }

  async batchImportTransactions(rowsToImport, loggedBy = null) {
    if (!rowsToImport.length) return 0;
    const effectiveMember = loggedBy || this.getDefaultMember();
    const created = rowsToImport.map((row, idx) => ({
      id: `tx-csv-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      date: row.isoDate,
      merchant: row.cleanMerchant,
      description: row.rawDescription,
      amount: roundCents(row.amount),
      category: row.category,
      loggedBy: effectiveMember,
      loggedByEmail: this.syncStatus?.authUser?.email || null,
      source: "csv_import",
      notes: row.notes || "CSV Bank Statement Import",
      fingerprint: row.fingerprint,
      createdAt: new Date().toISOString()
    }));

    this.data.transactions = [...created, ...this.data.transactions];
    await this.adapter.persistStateChange(this.data, { type: "batchTransactions", items: created });
    this._notify();
    return created.length;
  }

  async deleteTransaction(txId) {
    this.data.transactions = this.data.transactions.filter((t) => t.id !== txId);
    await this.adapter.persistStateChange(this.data, { type: "deleteTransaction", id: txId });
    this._notify();
  }

  async migrateLocalToCloud() {
    await this.adapter.migrateStateToFirebase(this.data);
    this._notify();
  }

  async resetDemoData() {
    this.data = this.adapter.resetLocalToSeed();
    this._notify();
  }
}
