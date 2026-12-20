/**
 * Reactive Household State Store
 * - Auto-upgrades legacy placeholder income streams to Jesse ($2,250 bi-weekly 11/25) & Laurie ($758 bi-weekly 11/24)
 * - Atomic reversible bill-pay deltas (mortgage principal/escrow & sinking funds revert cleanly on Undo or Delete!)
 * - Auto-reconciles CSV-imported bills into `billStatuses`, supports Edit Transaction, Undo Delete, & JSON Backup/Restore
 */

import {
  createInitialHouseholdSeed,
  createDefaultBankAccounts,
  createDefaultPncCards,
  createConfirmedIncomeStreams,
  containsExcludedBusinessKeyword,
  normalizeCardLast4,
  normalizeAccountId,
  getCardDisplayLabel,
  getBankAccountLabel
} from "./seed-data.js";
import { computeMonthlySummary, roundCents, shiftMonthKey, findMatchingObligationForTransaction } from "./scheduler.js";
import { buildTransactionFingerprint, extractCardLast4, categorizeStatementDescription } from "./csv-importer.js";
import { HouseholdSyncAdapter } from "./sync-adapter.js";
import {
  normalizeGamificationState,
  getLevelInfo,
  applyDailyCheckin,
  applyInboxTagReward,
  applyBillOnTimeReward
} from "./rewards.js";

function upgradeHouseholdDataSchema(incoming) {
  let didUpgradeIncome = false;
  if (!incoming || !incoming.profile) return { state: createInitialHouseholdSeed(), didUpgradeIncome: false };

  if (!Array.isArray(incoming.profile.bankAccounts) || incoming.profile.bankAccounts.length === 0) {
    incoming.profile.bankAccounts = createDefaultBankAccounts();
  } else {
    const existingIds = new Set(incoming.profile.bankAccounts.map((a) => a.id));
    for (const def of createDefaultBankAccounts()) {
      if (!existingIds.has(def.id)) {
        incoming.profile.bankAccounts.push(def);
      }
    }
  }
  let didCleanupCards = false;
  if (!Array.isArray(incoming.profile.pncCards)) {
    incoming.profile.pncCards = createDefaultPncCards();
    didCleanupCards = true;
  } else {
    const beforeLen = incoming.profile.pncCards.length;
    incoming.profile.pncCards = incoming.profile.pncCards.filter((c) => {
      const l4 = normalizeCardLast4(c.last4);
      if (!l4) return false;
      if (l4 === "5182" || l4 === "8167") return true;
      // Drop auto-invented "Shared" phantom cards from old bank description regex matches
      return c.owner && c.owner !== "Shared";
    });
    if (incoming.profile.pncCards.length !== beforeLen) didCleanupCards = true;
    const existingLast4 = new Set(incoming.profile.pncCards.map((c) => normalizeCardLast4(c.last4)).filter(Boolean));
    for (const def of createDefaultPncCards()) {
      if (!existingLast4.has(def.last4)) {
        incoming.profile.pncCards.push(def);
        didCleanupCards = true;
      }
    }
  }
  if (!incoming.profile.settings) {
    incoming.profile.settings = { bubbaFoodMode: "run_rate", primeBillingMode: "monthly", costcoTier: "gold", incomeSchemaVersion: 2 };
  }
  incoming.profile.gamification = normalizeGamificationState(incoming.profile.gamification);
  if (!Array.isArray(incoming.profile.pendingTransactions)) {
    incoming.profile.pendingTransactions = [];
  }
  if (!Array.isArray(incoming.profile.merchantRules)) {
    incoming.profile.merchantRules = [];
  }

  // Upgrade legacy v1 unverified placeholder income ($4,100 / $2,700) to confirmed bi-weekly streams!
  const streams = incoming.profile.incomeStreams || [];
  const isLegacyUnverified =
    incoming.profile.settings.incomeSchemaVersion !== 2 &&
    (streams.length === 0 || streams.every((s) => s.needsVerify || !s.anchorDate));

  if (isLegacyUnverified) {
    incoming.profile.incomeStreams = createConfirmedIncomeStreams();
    incoming.profile.settings.incomeSchemaVersion = 2;
    didUpgradeIncome = true;
  }

  if (incoming.profile?.mortgage?.lender === "Rate / Newrez") {
    incoming.profile.mortgage.lender = "Rate";
  }

  // Ensure new `matchKeywords` & `isCashOutflowSinking` metadata are present on seeded obligations
  const freshSeed = createInitialHouseholdSeed();
  const seedObs = new Map(freshSeed.obligations.map((o) => [o.id, o]));
  const needsUtilityUpgrade = incoming.profile.settings.utilitySchemaVersion !== 2;
  let didUpgradeUtilities = false;
  const removedDuplicateBillIds = [];
  const hasSeedMortgage = (incoming.obligations || []).some((o) => o.id === "bill-mortgage");
  const mortgageRef = seedObs.get("bill-mortgage");

  incoming.obligations = (incoming.obligations || [])
    .filter((ob) => {
      if (
        ob.id === "sub-pandora" ||
        /\bpandora\b/i.test(String(ob.name || "")) ||
        ob.id === "sub-youtube-premium" ||
        /\byoutube\s*premium\b/i.test(String(ob.name || ""))
      ) {
        removedDuplicateBillIds.push(ob.id);
        return false;
      }
      if (hasSeedMortgage && ob.id !== "bill-mortgage" && ob.kind !== "budget_cap") {
        const hay = `${ob.name || ""} ${ob.notes || ""}`.toUpperCase();
        const isMortgageDup =
          /\b(NEWREZ|RATE\s*MORTGAGE|GUARANTEED\s*RATE|MTGE\s*PAYMT|GUARANTEED\s*PAYMT|SHELLPOINT)\b/.test(hay) &&
          Math.abs((Number(ob.amount) || 0) - Number(mortgageRef?.amount || 1728.32)) <= 100;
        if (isMortgageDup) {
          removedDuplicateBillIds.push(ob.id);
          return false;
        }
      }
      return true;
    })
    .map((ob) => {
      const ref = seedObs.get(ob.id);
      if (!ref) return ob;
      if (needsUtilityUpgrade && (ob.id === "bill-ninestar-electric" || ob.id === "bill-centerpoint-gas")) {
        return { ...ref };
      }
      const mergedKeywords = Array.from(
        new Set([...(ref.matchKeywords || []), ...(ob.matchKeywords || [])])
      );
      const nextName =
        ob.id === "bill-mortgage" && ob.name === "Mortgage & Home Insurance (Rate / Newrez)"
          ? ref.name
          : ob.name;
      return {
        ...ref,
        ...ob,
        name: nextName,
        seasonalMonthlySchedule: ob.seasonalMonthlySchedule || ref.seasonalMonthlySchedule,
        matchKeywords: mergedKeywords,
        isCashOutflowSinking: ob.isCashOutflowSinking ?? ref.isCashOutflowSinking
      };
    });

  if (needsUtilityUpgrade) {
    incoming.billStatuses = {
      ...freshSeed.billStatuses,
      ...(incoming.billStatuses || {}),
      "2026-11_bill-ninestar-electric": freshSeed.billStatuses["2026-11_bill-ninestar-electric"],
      "2026-11_bill-centerpoint-gas": freshSeed.billStatuses["2026-11_bill-centerpoint-gas"],
      "2026-12_bill-mortgage": freshSeed.billStatuses["2026-12_bill-mortgage"],
      "2026-12_bill-ninestar-electric": freshSeed.billStatuses["2026-12_bill-ninestar-electric"],
      "2026-12_bill-centerpoint-gas": freshSeed.billStatuses["2026-12_bill-centerpoint-gas"],
      "2027-01_bill-ninestar-electric": freshSeed.billStatuses["2027-01_bill-ninestar-electric"]
    };

    const existingTxs = incoming.transactions || [];
    const existingIds = new Set(existingTxs.map((t) => t.id));
    const existingBillMonths = new Set(
      existingTxs.filter((t) => t.linkedBillId && t.date).map((t) => `${t.date.slice(0, 7)}_${t.linkedBillId}`)
    );
    const toPrepend = freshSeed.transactions.filter(
      (stx) => !existingIds.has(stx.id) && !(stx.linkedBillId && existingBillMonths.has(`${stx.date.slice(0, 7)}_${stx.linkedBillId}`))
    );
    incoming.transactions = [...toPrepend, ...existingTxs];
    incoming.profile.settings.utilitySchemaVersion = 2;
    didUpgradeUtilities = true;
  }

  // Remap billStatuses & transactions if duplicate mortgage obligations were removed
  if (removedDuplicateBillIds.length > 0 && incoming.billStatuses) {
    const dupSet = new Set(removedDuplicateBillIds);
    for (const [k, v] of Object.entries(incoming.billStatuses)) {
      const sep = k.indexOf("_");
      if (sep > 0) {
        const billId = k.slice(sep + 1);
        if (dupSet.has(billId)) {
          const monthPrefix = k.slice(0, sep);
          const canonicalKey = `${monthPrefix}_bill-mortgage`;
          if (!incoming.billStatuses[canonicalKey]) {
            incoming.billStatuses[canonicalKey] = { ...v, billId: "bill-mortgage" };
          }
          delete incoming.billStatuses[k];
        }
      }
    }
  }

  // Backfill cardLast4 & loggedBy from known PNC cards (5182 Jesse, 8167 Laurie) on existing transactions
  const knownCards = Array.isArray(incoming.profile.pncCards) ? incoming.profile.pncCards : [];
  const knownLast4s = knownCards.map((c) => normalizeCardLast4(c.last4)).filter(Boolean);
  const dupIdSet = new Set(removedDuplicateBillIds);
  const updatedTransactions = [];

  if (Array.isArray(incoming.transactions)) {
    incoming.transactions = incoming.transactions.map((tx) => {
      let changed = false;
      let next = tx;

      if (tx.linkedBillId && dupIdSet.has(tx.linkedBillId)) {
        next = { ...next, linkedBillId: "bill-mortgage" };
        changed = true;
      }

      const currentCard = normalizeCardLast4(next.cardLast4);
      if (currentCard && !knownLast4s.includes(currentCard)) {
        next = { ...next, cardLast4: null };
        changed = true;
      } else if (!currentCard) {
        const detected = extractCardLast4("", next.description || next.merchant || "", next.notes || "", knownLast4s);
        if (detected && knownLast4s.includes(detected)) {
          const cardMeta = knownCards.find((c) => normalizeCardLast4(c.last4) === detected);
          next = {
            ...next,
            cardLast4: detected,
            ...(cardMeta?.owner ? { loggedBy: cardMeta.owner } : {})
          };
          changed = true;
        }
      }

      if (changed) updatedTransactions.push(next);
      return next;
    });
  }

  let didRestoreXp = false;
  if (incoming.profile.settings.xpRestoreV38 !== true) {
    const g = incoming.profile.gamification;
    if ((g.xpTotal || 0) < 113) {
      g.xpTotal = 113;
      g.xpByMember = {
        Jesse: Math.max(Number(g.xpByMember?.Jesse) || 0, 113),
        Laurie: Number(g.xpByMember?.Laurie) || 0
      };
      const recent = Array.isArray(g.recentEvents) ? g.recentEvents : [];
      g.recentEvents = [
        { member: "Jesse", label: "Restored XP (Level 3.5)", xp: 113, date: "2026-12-20" },
        ...recent
      ].slice(0, 15);
    }
    incoming.profile.settings.xpRestoreV38 = true;
    didRestoreXp = true;
  }

  let didReworkCategories = false;
  if (incoming.profile.settings.categorySchemaVersion !== 4) {
    incoming.obligations = (incoming.obligations || []).map((ob) => {
      if (ob.id === "cap-dining-movies" || ob.category === "Dining Out & Movie Nights") {
        return {
          ...ob,
          name: ob.id === "cap-dining-movies" ? "Restaurants & Fast Food" : ob.name,
          category: "Restaurants & Fast Food",
          notes: ob.id === "cap-dining-movies" ? "Family restaurants, fast food, coffee & takeout" : ob.notes
        };
      }
      return ob;
    });

    if (Array.isArray(incoming.transactions)) {
      incoming.transactions = incoming.transactions.map((tx) => {
        const desc = tx.description || tx.merchant || "";
        const catRes = categorizeStatementDescription(desc, Math.abs(Number(tx.amount) || 0), incoming.profile.merchantRules || []);
        const shouldReclassify =
          tx.category === "Dining Out & Movie Nights" ||
          (catRes.matchedRule && tx.category !== catRes.category) ||
          (tx.category === "Groceries & Household" && catRes.category !== "Groceries & Household");

        if (shouldReclassify && !catRes.isExcludedBusiness) {
          const nextTx = {
            ...tx,
            category: tx.category === "Dining Out & Movie Nights" && !catRes.matchedRule
              ? "Restaurants & Fast Food"
              : catRes.category
          };
          updatedTransactions.push(nextTx);
          return nextTx;
        }
        return tx;
      });
    }

    incoming.profile.settings.categorySchemaVersion = 4;
    didReworkCategories = true;
  }

  return { state: incoming, didUpgradeIncome, didUpgradeUtilities, didCleanupCards, didRestoreXp, didReworkCategories, removedDuplicateBillIds, updatedTransactions };
}

export class HouseholdStore {
  constructor(todayIso = null) {
    const now = new Date();
    const localToday =
      todayIso ||
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

    this.todayIso = localToday;
    this.selectedMonth = localToday.slice(0, 7);
    this.activeTab = "dashboard";
    this.data = createInitialHouseholdSeed();
    this.syncStatus = { mode: "local", configured: false };
    this.lastDeletedTransaction = null;
    this._didRunUtilityUpgrade = false;
    this.listeners = new Set();

    this.adapter = new HouseholdSyncAdapter(
      (incomingData, source = "local_boot") => {
        const { state, didUpgradeIncome, didUpgradeUtilities, didCleanupCards, didRestoreXp, didReworkCategories, removedDuplicateBillIds, updatedTransactions } =
          upgradeHouseholdDataSchema(incomingData);
        this.data = state;

        // NEVER mark local dirty or fire writes during local_boot while Firebase Auth is still loading!
        // Only persist schema migrations once live Firestore data has arrived (or when Firebase is unconfigured).
        const isPreAuthLocalBoot = source === "local_boot" && this.syncStatus?.configured;
        if (!isPreAuthLocalBoot) {
          const ops = [];
          let needsProfile = false;
          if (didUpgradeUtilities && !this._didRunUtilityUpgrade) {
            this._didRunUtilityUpgrade = true;
            needsProfile = true;
            this.data.obligations
              .filter((o) => o.id === "bill-ninestar-electric" || o.id === "bill-centerpoint-gas")
              .forEach((item) => ops.push({ kind: "setObligation", item }));
            Object.entries(this.data.billStatuses).forEach(([key, item]) => ops.push({ kind: "setBillStatus", key, item }));
            this.data.transactions
              .filter((t) => String(t.id).startsWith("tx-seed-"))
              .forEach((item) => ops.push({ kind: "setTransaction", item }));
          } else if (didUpgradeIncome || didCleanupCards || didRestoreXp || didReworkCategories) {
            needsProfile = true;
          }
          if (didReworkCategories) {
            const cap = this.data.obligations.find((o) => o.id === "cap-dining-movies");
            if (cap) ops.push({ kind: "setObligation", item: cap });
          }
          if (removedDuplicateBillIds?.length) {
            removedDuplicateBillIds.forEach((dupId) => ops.push({ kind: "deleteObligation", id: dupId }));
          }
          if (updatedTransactions?.length) {
            updatedTransactions.forEach((tx) => ops.push({ kind: "setTransaction", item: tx }));
          }
          if (needsProfile) ops.unshift({ kind: "profileFields" });
          if (ops.length > 0 && source !== "local_boot") {
            this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
          }
        }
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
    // Never write device-local UI theme to shared Firestore settings (TH-1 fix)
    const { theme: _ignoredTheme, ...sharedSettings } = partialSettings;
    if (Object.keys(sharedSettings).length === 0) {
      this._notify();
      return;
    }
    this.data.profile.settings = {
      ...this.data.profile.settings,
      ...sharedSettings
    };
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "settings",
      value: this.data.profile.settings
    });
    this._notify();
  }

  async updateIncomeStreams(streams) {
    this.data.profile.incomeStreams = streams.map((s) => ({
      ...s,
      amount: roundCents(s.amount || 0),
      needsVerify: false
    }));
    this.data.profile.settings = { ...this.data.profile.settings, incomeSchemaVersion: 2 };
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "incomeStreams",
      value: this.data.profile.incomeStreams
    });
    this._notify();
  }

  async updateMemberStreamAmount(memberId, newAmount, cadence = null) {
    const existing = [...(this.data.profile.incomeStreams || [])];
    const idx = existing.findIndex((s) => s.member === memberId);
    if (idx !== -1) {
      existing[idx] = {
        ...existing[idx],
        amount: roundCents(newAmount),
        ...(cadence ? { cadence } : {}),
        needsVerify: false
      };
    } else {
      existing.push({
        id: `inc-${memberId.toLowerCase()}`,
        member: memberId,
        label: `${memberId} Net Stream`,
        amount: roundCents(newAmount),
        cadence: cadence || "monthly",
        needsVerify: false
      });
    }
    await this.updateIncomeStreams(existing);
  }

  async updateBankAccounts(accounts) {
    this.data.profile.bankAccounts = accounts.map((a) => ({
      ...a,
      balance: roundCents(a.balance || 0),
      updatedDate: a.updatedDate || this.todayIso,
      needsVerify: false
    }));
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "bankAccounts",
      value: this.data.profile.bankAccounts
    });
    this._notify();
  }

  async setBankAccountBalance(accountId, newBalance, asOfDate = null) {
    const targetId = normalizeAccountId(accountId);
    const existing = Array.isArray(this.data.profile.bankAccounts)
      ? [...this.data.profile.bankAccounts]
      : createDefaultBankAccounts();
    const existingIds = new Set(existing.map((a) => a.id));
    for (const def of createDefaultBankAccounts()) {
      if (!existingIds.has(def.id)) existing.push(def);
    }
    const updated = existing.map((a) =>
      a.id === targetId
        ? { ...a, balance: roundCents(newBalance), updatedDate: asOfDate || this.todayIso, needsVerify: false }
        : a
    );
    await this.updateBankAccounts(updated);
  }

  async setCheckingBalance(newBalance, asOfDate = null) {
    await this.setBankAccountBalance("acct-checking", newBalance, asOfDate);
  }

  async updateMortgage(partialMortgage, syncBillTotal = false) {
    this.data.profile.mortgage = {
      ...this.data.profile.mortgage,
      ...partialMortgage
    };
    this.data.profile.updatedAt = new Date().toISOString();

    const ops = [{ kind: "profileFields" }];
    if (syncBillTotal && Number.isFinite(Number(this.data.profile.mortgage.monthlyPayment))) {
      const idx = this.data.obligations.findIndex((o) => o.id === "bill-mortgage");
      if (idx !== -1) {
        this.data.obligations[idx] = {
          ...this.data.obligations[idx],
          amount: roundCents(this.data.profile.mortgage.monthlyPayment)
        };
        ops.push({ kind: "setObligation", item: this.data.obligations[idx] });
      }
    }

    await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
    this._notify();
  }

  async updateObligation(billId, updates) {
    const idx = this.data.obligations.findIndex((o) => o.id === billId);
    if (idx === -1) return;
    const prev = this.data.obligations[idx];
    const cleanAmt = updates.amount !== undefined ? roundCents(updates.amount) : prev.amount;

    // FA-2 fix: propagate modal edits to underlying cadence/pack fields so resolveObligationForMonth respects them!
    const extraSync = {};
    if (prev.isBubbaWetFood && updates.amount !== undefined) {
      if (this.data.profile.settings?.bubbaFoodMode === "per_shipment") {
        extraSync.perShipmentAmount = cleanAmt;
        extraSync.packPrice = cleanAmt;
      } else {
        extraSync.runRateAmount = cleanAmt;
      }
    }
    if (prev.id === "bill-cats-wet-food" && updates.amount !== undefined) {
      extraSync.customAmountOverride = cleanAmt;
    }
    if (prev.isPrimeToggleable && updates.annualAmount !== undefined) {
      extraSync.annualAmount = roundCents(updates.annualAmount);
    }
    if (prev.isCostcoToggleable && updates.renewalAmount !== undefined) {
      const rAmt = roundCents(updates.renewalAmount);
      if (this.data.profile.settings?.costcoTier === "executive") {
        extraSync.execAnnualAmount = rAmt;
      } else {
        extraSync.goldAnnualAmount = rAmt;
      }
      extraSync.renewalAmount = rAmt;
    }

    const updated = {
      ...prev,
      ...updates,
      ...extraSync,
      amount: cleanAmt
    };
    this.data.obligations[idx] = updated;
    await this.adapter.persistStateChange(this.data, { type: "obligation", item: updated });
    this._notify();
  }

  async addObligation(input = {}) {
    const cleanName = String(input.name || "").trim();
    if (!cleanName) return { error: "Please enter a bill or obligation name." };
    const bizMatch = containsExcludedBusinessKeyword(`${cleanName} ${input.notes || ""}`);
    if (bizMatch) {
      return {
        error: `Blocked Business Scope ("${bizMatch}") — GEMINI.md restricts this app strictly to unified household finances.`
      };
    }
    const cleanAmt = roundCents(input.amount || 0);
    if (!Number.isFinite(cleanAmt) || cleanAmt < 0) {
      return { error: "Please enter a valid non-negative amount." };
    }
    const existingMatch = findMatchingObligationForTransaction(
      { merchant: cleanName, description: `${cleanName} ${input.notes || ""}`, amount: cleanAmt },
      this.data.obligations
    );
    if (existingMatch) {
      return { error: `Already tracked as "${existingMatch.name}" (${existingMatch.amount ? `$${existingMatch.amount}` : "recurring bill"}).` };
    }
    const kind = input.kind === "sinking_fund" || input.kind === "budget_cap" ? input.kind : "fixed_bill";
    const group =
      input.group ||
      (kind === "sinking_fund" ? "sinking" : kind === "budget_cap" ? "caps" : "housing");
    const dueNum = parseInt(input.dueDay, 10);
    const dueDay = Number.isNaN(dueNum) ? null : Math.min(31, Math.max(1, dueNum));

    const newOb = {
      id: `bill-custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      category: input.category || "Housing & Utilities",
      kind,
      group,
      amount: cleanAmt,
      ...(kind === "sinking_fund" ? { sinkingMonthly: cleanAmt, sinkingSaved: 0 } : {}),
      dueDay,
      autoPay: Boolean(input.autoPay),
      needsVerify: false,
      notes: String(input.notes || "").trim(),
      matchKeywords: [cleanName.toLowerCase()]
    };

    this.data.obligations = [...this.data.obligations, newOb];
    await this.adapter.persistStateChange(this.data, { type: "obligation", item: newOb });
    this._notify();
    return { obligation: newOb };
  }

  async deleteObligation(billId) {
    const target = this.data.obligations.find((o) => o.id === billId);
    if (!target) return null;
    this.lastDeletedObligation = target;
    this.data.obligations = this.data.obligations.filter((o) => o.id !== billId);
    await this.adapter.persistStateChange(this.data, { type: "deleteObligation", id: billId });
    this._notify();
    return target;
  }

  async undoLastObligationDelete() {
    if (!this.lastDeletedObligation) return null;
    const restored = this.lastDeletedObligation;
    this.lastDeletedObligation = null;
    this.data.obligations = [...this.data.obligations, restored];
    await this.adapter.persistStateChange(this.data, { type: "obligation", item: restored });
    this._notify();
    return restored;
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

    const ops = [{ kind: "setBillStatus", key: statusKey, item: nextStatus }];
    if (updateSeasonalDefault) {
      const idx = this.data.obligations.findIndex((o) => o.id === "bill-centerpoint-gas");
      if (idx !== -1) {
        this.data.obligations[idx] = { ...this.data.obligations[idx], amount: cleanAmt };
        ops.push({ kind: "setObligation", item: this.data.obligations[idx] });
      }
    }
    await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
    this._notify();
  }

  async _revertPaidBillSideEffects(statusKey, existingStatus, ops) {
    if (!existingStatus) return;
    if (existingStatus.appliedPrincipalDelta || existingStatus.appliedEscrowDelta) {
      const curPrin = Number(this.data.profile.mortgage.principalBalance || 0);
      const curEsc = Number(this.data.profile.mortgage.escrowBalance || 0);
      this.data.profile.mortgage = {
        ...this.data.profile.mortgage,
        principalBalance: roundCents(curPrin + Number(existingStatus.appliedPrincipalDelta || 0)),
        escrowBalance: roundCents(Math.max(0, curEsc - Number(existingStatus.appliedEscrowDelta || 0)))
      };
      ops.push({ kind: "profileFields" });
    }

    if (existingStatus.appliedSinkingDelta || existingStatus.previousPaidThrough) {
      const obIdx = this.data.obligations.findIndex((o) => o.id === existingStatus.billId);
      if (obIdx !== -1) {
        const curSaved = Number(this.data.obligations[obIdx].sinkingSaved || 0);
        this.data.obligations[obIdx] = {
          ...this.data.obligations[obIdx],
          sinkingSaved: roundCents(Math.max(0, curSaved - Number(existingStatus.appliedSinkingDelta || 0))),
          ...(existingStatus.previousPaidThrough ? { paidThrough: existingStatus.previousPaidThrough } : {})
        };
        ops.push({ kind: "setObligation", item: this.data.obligations[obIdx] });
      }
    }

    const nextStatus =
      existingStatus.statementOverrideAmount != null
        ? {
            monthKey: existingStatus.monthKey,
            billId: existingStatus.billId,
            status: "pending",
            statementOverrideAmount: existingStatus.statementOverrideAmount
          }
        : null;

    if (nextStatus) {
      this.data.billStatuses[statusKey] = nextStatus;
      ops.push({ kind: "setBillStatus", key: statusKey, item: nextStatus });
    } else {
      delete this.data.billStatuses[statusKey];
      ops.push({ kind: "deleteBillStatus", key: statusKey });
    }
  }

  async toggleBillPaid(billId, monthKey, paidBy = null, customAmount = null, isPolicyRenewal = false) {
    const effectiveMember = paidBy || this.getDefaultMember();
    const statusKey = `${monthKey}_${billId}`;
    const existing = this.data.billStatuses[statusKey];
    const summary = computeMonthlySummary(this.data, monthKey, this.todayIso);
    const resolvedBill = [...summary.fixedBills, ...summary.sinkingFunds].find((b) => b.id === billId);
    if (!resolvedBill) return;

    const ops = [];

    // Reversible Undo (SB-2 fix)
    if (existing && existing.status === "paid") {
      if (existing.transactionId) {
        this.data.transactions = this.data.transactions.filter((t) => t.id !== existing.transactionId);
        ops.push({ kind: "deleteTransaction", id: existing.transactionId });
      }
      await this._revertPaidBillSideEffects(statusKey, existing, ops);
      await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
      this._notify();
      return;
    }

    const payAmount = roundCents(
      customAmount ?? (isPolicyRenewal && resolvedBill.renewalCashDue > 0 ? resolvedBill.renewalCashDue : resolvedBill.effectiveAmount)
    );
    const payDate =
      resolvedBill.autoPay && resolvedBill.dueDateIso
        ? resolvedBill.dueDateIso
        : monthKey === this.todayIso.slice(0, 7)
        ? this.todayIso
        : resolvedBill.dueDateIso || `${monthKey}-01`;
    const txId = `tx-bill-${monthKey}-${billId}-${Date.now()}`;

    const tx = {
      id: txId,
      date: payDate,
      merchant: resolvedBill.name,
      description: isPolicyRenewal ? `${resolvedBill.name} (Policy Renewal ${monthKey})` : `${resolvedBill.name} (${monthKey})`,
      amount: payAmount,
      category: resolvedBill.category,
      loggedBy: effectiveMember,
      loggedByEmail: this.syncStatus?.authUser?.email || null,
      source: "bill_pay",
      linkedBillId: billId,
      notes: isPolicyRenewal ? `Recorded policy renewal payment` : `Marked paid from Recurring Bills Calendar`,
      fingerprint: buildTransactionFingerprint(payDate, payAmount, resolvedBill.name),
      createdAt: new Date().toISOString()
    };

    let appliedPrincipalDelta = 0;
    let appliedEscrowDelta = 0;
    let appliedSinkingDelta = 0;
    let previousPaidThrough = null;

    if (billId === "bill-mortgage" && monthKey > "2026-11") {
      const mStats = summary.mortgageStats;
      const curBal = Number(this.data.profile.mortgage.principalBalance || 0);
      appliedPrincipalDelta = roundCents(Math.min(curBal, mStats.nextMonthTotalPrincipal));
      appliedEscrowDelta = roundCents(mStats.escrowMonthly);
      this.data.profile.mortgage = {
        ...this.data.profile.mortgage,
        principalBalance: roundCents(curBal - appliedPrincipalDelta),
        escrowBalance: roundCents(Number(this.data.profile.mortgage.escrowBalance || 0) + appliedEscrowDelta)
      };
      ops.push({ kind: "profileFields" });
    }

    if (resolvedBill.kind === "sinking_fund") {
      const obIdx = this.data.obligations.findIndex((o) => o.id === billId);
      if (obIdx !== -1) {
        const ob = this.data.obligations[obIdx];
        const curSaved = Number(ob.sinkingSaved || 0);
        if (isPolicyRenewal) {
          const drawn = Math.min(curSaved, payAmount);
          appliedSinkingDelta = -drawn;
          previousPaidThrough = ob.paidThrough || null;
          const stepMonths = ob.cadence === "six_month" ? 6 : 12;
          const nextRenewalMonth = shiftMonthKey((ob.paidThrough || `${monthKey}-01`).slice(0, 7), stepMonths);
          const daySuffix = (ob.paidThrough || "2027-02-01").slice(8, 10) || "01";
          this.data.obligations[obIdx] = {
            ...ob,
            sinkingSaved: roundCents(curSaved - drawn),
            paidThrough: `${nextRenewalMonth}-${daySuffix}`
          };
        } else {
          appliedSinkingDelta = payAmount;
          this.data.obligations[obIdx] = {
            ...ob,
            sinkingSaved: roundCents(curSaved + payAmount)
          };
        }
        ops.push({ kind: "setObligation", item: this.data.obligations[obIdx] });
      }
    }

    const nextStatus = {
      ...(existing || {}),
      monthKey,
      billId,
      status: "paid",
      paidAmount: payAmount,
      paidAt: payDate,
      paidBy: effectiveMember,
      transactionId: txId,
      appliedPrincipalDelta,
      appliedEscrowDelta,
      appliedSinkingDelta,
      ...(previousPaidThrough ? { previousPaidThrough } : {})
    };

    this.data.billStatuses[statusKey] = nextStatus;
    this.data.transactions = [tx, ...this.data.transactions];

    ops.push({ kind: "setBillStatus", key: statusKey, item: nextStatus });
    ops.push({ kind: "setTransaction", item: tx });

    const prevLvl = getLevelInfo(this.data.profile.gamification?.xpTotal || 0).level;
    const rewardRes = applyBillOnTimeReward(
      this.data.profile.gamification,
      resolvedBill,
      monthKey,
      this.todayIso,
      effectiveMember
    );
    if (rewardRes.awardedXp > 0) {
      this.data.profile.gamification = rewardRes.gamification;
      ops.push({ kind: "profileFields" });
    }

    await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
    this._notify();
    const newLvl = getLevelInfo(this.data.profile.gamification?.xpTotal || 0).level;
    return {
      awardedXp: rewardRes.awardedXp,
      onTime: rewardRes.onTime,
      leveledUp: newLvl > prevLvl,
      newLevel: newLvl
    };
  }

  async updateBillPaidDate(billId, monthKey, newPaidDateIso) {
    if (!newPaidDateIso || !/^\d{4}-\d{2}-\d{2}$/.test(newPaidDateIso)) return;
    const statusKey = `${monthKey}_${billId}`;
    const existing = this.data.billStatuses[statusKey];
    if (!existing || existing.status !== "paid") return;

    const updatedStatus = { ...existing, paidAt: newPaidDateIso };
    this.data.billStatuses[statusKey] = updatedStatus;
    const ops = [{ kind: "setBillStatus", key: statusKey, item: updatedStatus }];

    if (existing.transactionId) {
      const txIdx = this.data.transactions.findIndex((t) => t.id === existing.transactionId);
      if (txIdx !== -1) {
        const prevTx = this.data.transactions[txIdx];
        const nextTx = {
          ...prevTx,
          date: newPaidDateIso,
          fingerprint: buildTransactionFingerprint(newPaidDateIso, prevTx.amount, prevTx.merchant)
        };
        this.data.transactions[txIdx] = nextTx;
        ops.push({ kind: "setTransaction", item: nextTx });
      }
    }

    await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
    this._notify();
  }

  async checkInToday(reason = "Daily Check-In") {
    const member = this.getDefaultMember();
    const prevLvl = getLevelInfo(this.data.profile.gamification?.xpTotal || 0).level;
    const res = applyDailyCheckin(this.data.profile.gamification, this.todayIso, member, reason);
    if (res.alreadyCheckedIn || res.awardedXp === 0) {
      return { ...res, leveledUp: false, newLevel: prevLvl };
    }
    this.data.profile.gamification = res.gamification;
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "gamification",
      value: this.data.profile.gamification
    });
    this._notify();
    const newLvl = getLevelInfo(this.data.profile.gamification.xpTotal).level;
    return { ...res, leveledUp: newLvl > prevLvl, newLevel: newLvl };
  }

  async setMemberBadge(member, badgeId) {
    const g = normalizeGamificationState(this.data.profile.gamification);
    const who = member === "Laurie" ? "Laurie" : "Jesse";
    this.data.profile.gamification = {
      ...g,
      selectedBadgeByMember: {
        ...g.selectedBadgeByMember,
        [who]: badgeId
      }
    };
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "gamification",
      value: this.data.profile.gamification
    });
    this._notify();
  }

  async setMemberAvatar(member, dataUrl = null) {
    const g = normalizeGamificationState(this.data.profile.gamification);
    const who = member === "Laurie" ? "Laurie" : "Jesse";
    const isSafeRaster =
      typeof dataUrl === "string" && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(dataUrl);
    const safeUrl = isSafeRaster ? dataUrl : null;
    this.data.profile.gamification = {
      ...g,
      avatarByMember: {
        ...g.avatarByMember,
        [who]: safeUrl
      }
    };
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "gamification",
      value: this.data.profile.gamification
    });
    this._notify();
  }

  // Quick-Win #2: Custom Merchant Rule Learning
  async addMerchantRule({ pattern, category, cleanMerchant = null, cardLast4 = null }) {
    const cleanPattern = String(pattern || "").trim().toUpperCase();
    if (!cleanPattern || cleanPattern.length < 2 || !category) return null;
    const existing = Array.isArray(this.data.profile.merchantRules) ? [...this.data.profile.merchantRules] : [];
    const rule = {
      id: `mrule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      pattern: cleanPattern,
      category,
      cleanMerchant: cleanMerchant ? String(cleanMerchant).trim() : null,
      cardLast4: normalizeCardLast4(cardLast4) || null,
      createdAt: new Date().toISOString()
    };
    const filtered = existing.filter((r) => String(r.pattern || "").toUpperCase() !== cleanPattern);
    this.data.profile.merchantRules = [rule, ...filtered].slice(0, 150);
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "merchantRules",
      value: this.data.profile.merchantRules
    });
    this._notify();
    return rule;
  }

  async deleteMerchantRule(ruleId) {
    const existing = Array.isArray(this.data.profile.merchantRules) ? this.data.profile.merchantRules : [];
    this.data.profile.merchantRules = existing.filter((r) => r.id !== ruleId);
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "merchantRules",
      value: this.data.profile.merchantRules
    });
    this._notify();
  }

  async toggleCelebrations(enabled) {
    const g = normalizeGamificationState(this.data.profile.gamification);
    this.data.profile.gamification = {
      ...g,
      celebrationsEnabled: Boolean(enabled)
    };
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "gamification",
      value: this.data.profile.gamification
    });
    this._notify();
  }

  _ensureKnownPncCards(_last4List = []) {
    return false;
  }

  async updatePncCards(cards = []) {
    const cleaned = [];
    const seen = new Set();
    for (const c of cards) {
      const last4 = normalizeCardLast4(c.last4);
      if (!last4 || seen.has(last4)) continue;
      seen.add(last4);
      cleaned.push({
        id: c.id || `card-${last4}`,
        last4,
        label: String(c.label || "").trim() || `PNC •••• ${last4}`,
        owner: c.owner || "Shared",
        cardType: c.cardType || "debit"
      });
    }
    this.data.profile.pncCards = cleaned;
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "pncCards",
      value: this.data.profile.pncCards
    });
    this._notify();
  }

  async addTransaction(txInput) {
    const amount = roundCents(txInput.amount || 0);
    if (amount <= 0) return { error: "Amount must be greater than $0.00" };

    const merchant = String(txInput.merchant || "Household Purchase").trim();
    const notes = String(txInput.notes || "").trim();
    const bizMatch = containsExcludedBusinessKeyword(`${merchant} ${notes}`);
    if (bizMatch && !txInput.allowBusinessOverride) {
      return {
        error: `Blocked Business Scope ("${bizMatch}") — GEMINI.md restricts this app strictly to unified household finances.`
      };
    }

    const date = txInput.date || this.todayIso;
    const resolvedLoggedBy = txInput.loggedBy || this.getDefaultMember();
    const cardLast4 = normalizeCardLast4(txInput.cardLast4);
    const accountId = normalizeAccountId(txInput.accountId);
    const tx = {
      id: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      date,
      merchant,
      description: String(txInput.description || merchant).trim(),
      amount,
      category: txInput.category || "Groceries & Household",
      accountId,
      cardLast4: cardLast4 || null,
      loggedBy: resolvedLoggedBy,
      loggedByEmail: this.syncStatus?.authUser?.email || null,
      source: txInput.source || "quick_add",
      notes,
      fingerprint: buildTransactionFingerprint(date, amount, merchant),
      createdAt: new Date().toISOString()
    };

    if (cardLast4 && this._ensureKnownPncCards([cardLast4])) {
      await this.adapter.persistStateChange(this.data, {
        type: "profileField",
        field: "pncCards",
        value: this.data.profile.pncCards
      });
    }

    const prevLvl = getLevelInfo(this.data.profile.gamification?.xpTotal || 0).level;
    const rewardRes = applyInboxTagReward(
      this.data.profile.gamification,
      tx.id,
      resolvedLoggedBy,
      `Logged Receipt: ${merchant}`,
      this.todayIso
    );
    if (rewardRes.awardedXp > 0) {
      this.data.profile.gamification = rewardRes.gamification;
      await this.adapter.persistStateChange(this.data, {
        type: "profileField",
        field: "gamification",
        value: this.data.profile.gamification
      });
    }

    this.data.transactions = [tx, ...this.data.transactions];
    await this.adapter.persistStateChange(this.data, { type: "transaction", item: tx });
    this._notify();
    const newLvl = getLevelInfo(this.data.profile.gamification?.xpTotal || 0).level;
    return { transaction: tx, awardedXp: rewardRes.awardedXp, leveledUp: newLvl > prevLvl, newLevel: newLvl };
  }

  async updateTransaction(txId, updates) {
    const idx = this.data.transactions.findIndex((t) => t.id === txId);
    if (idx === -1) return null;
    const prev = this.data.transactions[idx];
    const nextDate = updates.date || prev.date;
    const nextAmt = updates.amount !== undefined ? roundCents(updates.amount) : prev.amount;
    const nextMerch = updates.merchant !== undefined ? String(updates.merchant).trim() : prev.merchant;
    const nextCard =
      updates.cardLast4 !== undefined ? normalizeCardLast4(updates.cardLast4) : prev.cardLast4 || null;
    const nextAccountId =
      updates.accountId !== undefined ? normalizeAccountId(updates.accountId) : normalizeAccountId(prev.accountId);

    if (nextCard && this._ensureKnownPncCards([nextCard])) {
      await this.adapter.persistStateChange(this.data, {
        type: "profileField",
        field: "pncCards",
        value: this.data.profile.pncCards
      });
    }

    const updated = {
      ...prev,
      ...updates,
      date: nextDate,
      amount: nextAmt,
      merchant: nextMerch,
      accountId: nextAccountId,
      cardLast4: nextCard || null,
      fingerprint: buildTransactionFingerprint(nextDate, nextAmt, nextMerch)
    };
    this.data.transactions[idx] = updated;

    const assignedNewCard = !normalizeCardLast4(prev.cardLast4) && Boolean(nextCard);
    const fixedCategory =
      (prev.category === "Uncategorized" || prev.category === "Other") &&
      updated.category &&
      updated.category !== prev.category;
    let awardedXp = 0;
    if (assignedNewCard || fixedCategory) {
      const rewardRes = applyInboxTagReward(
        this.data.profile.gamification,
        updated.id,
        this.getDefaultMember(),
        `Inbox Zero Tag: ${updated.merchant}`,
        this.todayIso
      );
      if (rewardRes.awardedXp > 0) {
        awardedXp = rewardRes.awardedXp;
        this.data.profile.gamification = rewardRes.gamification;
        await this.adapter.persistStateChange(this.data, {
          type: "profileField",
          field: "gamification",
          value: this.data.profile.gamification
        });
      }
    }

    await this.adapter.persistStateChange(this.data, { type: "transaction", item: updated });
    this._notify();
    return { ...updated, _awardedXp: awardedXp };
  }

  async batchImportTransactions(rowsToImport, loggedBy = null, defaultCardLast4 = null, accountId = "acct-checking") {
    if (!rowsToImport.length) return 0;
    const effectiveMember = loggedBy || this.getDefaultMember();
    const fallbackCard = normalizeCardLast4(defaultCardLast4);
    const resolvedAccountId = normalizeAccountId(accountId);
    const ops = [];
    const created = [];
    const seenCards = [];

    const knownCards = Array.isArray(this.data.profile?.pncCards) ? this.data.profile.pncCards : [];
    rowsToImport.forEach((row, idx) => {
      const txId = `tx-csv-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
      const cardLast4 = normalizeCardLast4(row.cardLast4) || fallbackCard || null;
      if (cardLast4) seenCards.push(cardLast4);
      const cardMeta = cardLast4
        ? knownCards.find((c) => normalizeCardLast4(c.last4) === cardLast4)
        : null;

      const tx = {
        id: txId,
        date: row.isoDate,
        merchant: row.cleanMerchant,
        description: row.rawDescription,
        amount: roundCents(row.amount),
        category: row.category,
        accountId: normalizeAccountId(row.accountId || resolvedAccountId),
        cardLast4: cardMeta ? cardLast4 : null,
        loggedBy: cardMeta?.owner || effectiveMember,
        loggedByEmail: this.syncStatus?.authUser?.email || null,
        source: row.simplefinTxId ? "simplefin_sync" : "csv_import",
        ...(row.simplefinTxId ? { simplefinTxId: row.simplefinTxId } : {}),
        linkedBillId: row.matchedBillId || null,
        notes: row.notes || "CSV Bank Statement Import",
        fingerprint: row.fingerprint,
        createdAt: new Date().toISOString()
      };
      created.push(tx);
      ops.push({ kind: "setTransaction", item: tx });

      // Auto-mark matched fixed bill as Paid in billStatuses so EOM never double-subtracts it!
      if (row.matchedBillId) {
        const mKey = row.isoDate.slice(0, 7);
        const sKey = `${mKey}_${row.matchedBillId}`;
        if (!this.data.billStatuses[sKey] || this.data.billStatuses[sKey].status !== "paid") {
          const nextStatus = {
            ...(this.data.billStatuses[sKey] || {}),
            monthKey: mKey,
            billId: row.matchedBillId,
            status: "paid",
            paidAmount: roundCents(row.amount),
            paidAt: row.isoDate,
            paidBy: effectiveMember,
            transactionId: txId,
            notes: "Auto-marked Paid via CSV Statement Import"
          };
          this.data.billStatuses[sKey] = nextStatus;
          ops.push({ kind: "setBillStatus", key: sKey, item: nextStatus });
        }
      }
    });

    if (this._ensureKnownPncCards(seenCards)) {
      ops.push({ kind: "profileFields" });
    }

    this.data.transactions = [...created, ...this.data.transactions];
    await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
    this._notify();
    return created.length;
  }

  async deleteTransaction(txId) {
    const target = this.data.transactions.find((t) => t.id === txId);
    if (!target) return null;

    this.lastDeletedTransaction = target;
    this.data.transactions = this.data.transactions.filter((t) => t.id !== txId);
    const ops = [{ kind: "deleteTransaction", id: txId }];

    // SB-2 fix: if this transaction marked a bill Paid, cleanly revert that billStatus & side effects!
    for (const [sKey, st] of Object.entries(this.data.billStatuses || {})) {
      if (st.transactionId === txId) {
        await this._revertPaidBillSideEffects(sKey, st, ops);
      }
    }

    await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
    this._notify();
    return target;
  }

  async undoLastDelete() {
    if (!this.lastDeletedTransaction) return null;
    const restored = this.lastDeletedTransaction;
    this.lastDeletedTransaction = null;
    this.data.transactions = [restored, ...this.data.transactions];
    await this.adapter.persistStateChange(this.data, { type: "transaction", item: restored });
    this._notify();
    return restored;
  }

  exportBackupJson() {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        app: "Hicks Household Financial Command Center",
        version: "1.2.0",
        data: this.data
      },
      null,
      2
    );
  }

  async importBackupJson(jsonText) {
    const parsed = JSON.parse(jsonText);
    const payload = parsed?.data && parsed.data.profile ? parsed.data : parsed;
    if (!payload?.profile || !Array.isArray(payload?.obligations)) {
      throw new Error("Invalid Hicks Budget backup file.");
    }
    const { state } = upgradeHouseholdDataSchema(payload);
    this.data = state;
    await this.adapter.persistStateChange(this.data, { type: "full" });
    this._notify();
  }

  async migrateLocalToCloud() {
    await this.adapter.migrateStateToFirebase(this.data, true);
    this._notify();
  }

  async askGemini(question) {
    const cleanQ = String(question || "").trim();
    if (!cleanQ) throw new Error("Please enter a question for Gemini.");

    const snap = this.getSnapshot();
    const s = snap.summary;
    const pncCards = snap.data.profile?.pncCards || [];
    const bankAccounts = snap.data.profile?.bankAccounts || [];

    const allBillsList = [...(s.fixedBills || []), ...(s.sinkingFunds || [])]
      .filter((b) => !b.isBeforeEffectiveStart && b.effectiveAmount > 0)
      .map((b) => {
        const status = b.isPaid || b.isReconciledByTx ? "PAID" : "UNPAID";
        const kindTag = b.kind === "sinking_fund" ? `sinking, saved $${Number(b.sinkingSaved || 0).toFixed(2)}` : "fixed";
        return `${b.name}: $${b.effectiveAmount.toFixed(2)} [${status}, ${kindTag}, due day ${b.clampedDueDay || "N/A"}]`;
      })
      .join("; ");

    const allCategories = Object.entries(s.spendByCategory || {})
      .sort((a, b) => b[1] - a[1])
      .map(([cat, amt]) => `${cat}: $${Number(amt).toFixed(2)}`)
      .join("; ");

    const cardSummary = (s.spendByCard || [])
      .map((c) => `${c.label}: $${c.total.toFixed(2)} (${c.count} tx)`)
      .join("; ");

    const allMonthTxs = [...(s.monthTransactions || [])].sort((a, b) =>
      String(b.date || "").localeCompare(String(a.date || ""))
    );
    const truncatedNote =
      allMonthTxs.length > 200 ? ` (showing newest 200 of ${allMonthTxs.length})` : "";
    const monthTxs = allMonthTxs
      .slice(0, 200)
      .map((tx) => {
        const acct = getBankAccountLabel(tx.accountId, bankAccounts);
        const card = tx.cardLast4 ? getCardDisplayLabel(tx.cardLast4, pncCards) : "No Card/ACH";
        const kindTag = tx.linkedBillId || tx.source === "bill_pay" ? "RECURRING BILL" : "One-time";
        const note = tx.notes ? ` | ${tx.notes}` : "";
        return `- ${tx.date} | ${tx.merchant} | $${Number(tx.amount || 0).toFixed(2)} | ${tx.category} | ${kindTag} | ${acct} | ${card} | ${tx.loggedBy || "Jesse"}${note}`;
      })
      .join("\n");

    const recentMonths = [-2, -1, 0].map((offset) => {
      const mKey = shiftMonthKey(this.selectedMonth, offset);
      const ms = computeMonthlySummary(this.data, mKey, this.todayIso);
      return `${ms.monthLabel}: Income $${ms.monthlyIncome.toFixed(2)}, Bills $${ms.fixedBillsTotal.toFixed(2)}, Variable $${ms.variableActualTotal.toFixed(2)}, Tracked $${ms.totalTrackedSpend.toFixed(2)}`;
    });

    const pendingHolds = (Array.isArray(snap.data.profile?.pendingTransactions) ? snap.data.profile.pendingTransactions : [])
      .filter((p) => !p.isCredit && String(p.date || "").startsWith(this.selectedMonth));
    const pendingLines = pendingHolds
      .map((p) => `- ${p.date} | ${p.merchant || p.description} | $${Number(p.amount || 0).toFixed(2)} | ${p.category || "Pending"} | PENDING HOLD`)
      .join("\n");

    const systemContext = [
      "You are the Hicks Household Financial Assistant for Jesse and Laurie (Greenfield, IN).",
      "Be concise, practical, and accurate using ONLY the live household numbers and itemized transactions below.",
      "When asked about spending in a category, merchant, card, or account, show BOTH the Posted subtotal AND any matching PENDING HOLD subtotal, plus the Combined Total.",
      `Month: ${s.monthLabel} (Today: ${snap.todayIso})`,
      `Balances — Checking (Main): $${s.checkingBalance.toFixed(2)}, Savings: $${s.savingsOnlyBalance.toFixed(2)}, Growth: $${s.growthBalance.toFixed(2)}`,
      `Projected Checking (Main) EOM: $${s.projectedCheckingEom.toFixed(2)} (Remaining month deposits: $${s.remainingPaychecksInMonth.toFixed(2)})`,
      `Month Income: $${s.monthlyIncome.toFixed(2)} | Fixed Bills Total: $${s.fixedBillsTotal.toFixed(2)} ($${s.unpaidFixedBillsRemaining.toFixed(2)} unpaid)`,
      `Variable Spend Actual: $${s.variableActualTotal.toFixed(2)} / Cap: $${s.variableBudgetCapTotal.toFixed(2)}`,
      `3-Month Trend: ${recentMonths.join(" | ")}`,
      allBillsList ? `Bills & Reserves: ${allBillsList}` : "No scheduled bills.",
      allCategories ? `Category Totals: ${allCategories}` : "No category spend logged yet.",
      cardSummary ? `Spend by PNC Card: ${cardSummary}` : "",
      monthTxs ? `Itemized Posted Transactions for ${s.monthLabel}${truncatedNote}:\n${monthTxs}` : `No posted transactions logged in ${s.monthLabel} yet.`,
      pendingLines ? `Pending Bank Holds (not yet posted):\n${pendingLines}` : ""
    ]
      .filter(Boolean)
      .join("\n");

    return this.adapter.askGemini(cleanQ, systemContext);
  }

  async removeDuplicateTransactions() {
    const txs = Array.isArray(this.data.transactions) ? [...this.data.transactions] : [];
    const dayMs = (iso) => {
      const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
      return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : 0;
    };
    const score = (tx) =>
      (tx.cardLast4 ? 4 : 0) +
      (tx.source === "csv_import" ? 3 : 0) +
      (tx.source === "simplefin_sync" ? 2 : 0) +
      (tx.linkedBillId ? 1 : 0);

    // Prefer keeping highest-quality record (with PNC card / CSV exact date)
    txs.sort((a, b) => score(b) - score(a) || String(a.date || "").localeCompare(String(b.date || "")));

    const kept = [];
    const deletedIds = [];
    for (const tx of txs) {
      const cents = Math.round(Math.abs(Number(tx.amount) || 0) * 100);
      const merch = String(tx.merchant || tx.description || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
      const tMs = dayMs(tx.date);
      const isDup = kept.some((k) => {
        if (k.id === tx.id) return true;
        const kCents = Math.round(Math.abs(Number(k.amount) || 0) * 100);
        if (kCents !== cents) return false;
        const kMerch = String(k.merchant || k.description || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
        if (!merch || merch !== kMerch) return false;
        const kMs = dayMs(k.date);
        return Math.abs(tMs - kMs) <= 86400000; // within ±1 calendar day (SimpleFIN vs CSV posting lag)
      });
      if (isDup) {
        deletedIds.push(tx.id);
      } else {
        kept.push(tx);
      }
    }

    if (deletedIds.length === 0) return { removedCount: 0 };
    this.data.transactions = kept;
    const ops = deletedIds.map((id) => ({ kind: "deleteTransaction", id }));
    await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
    this._notify();
    return { removedCount: deletedIds.length };
  }

  async updateSimplefinProxyUrl(proxyUrl) {
    const clean = String(proxyUrl || "").trim().replace(/\/+$/, "");
    this.data.profile.simplefinProxyUrl = clean;
    this.data.profile.updatedAt = new Date().toISOString();
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "simplefinProxyUrl",
      value: clean
    });
    this._notify();
    return clean;
  }

  async fetchSimplefinRaw(proxyUrl, days = 14) {
    return this.adapter.fetchSimplefinAccounts(proxyUrl || this.data.profile?.simplefinProxyUrl, days);
  }

  async setPendingTransactions(pendingList = []) {
    const clean = Array.isArray(pendingList) ? pendingList.slice(0, 100) : [];
    this.data.profile.pendingTransactions = clean;
    await this.adapter.persistStateChange(this.data, {
      type: "profileField",
      field: "pendingTransactions",
      value: clean
    });
    this._notify();
    return clean;
  }

  async applySimplefinSyncResult(sfMapped = {}) {
    const matchedAccounts = Array.isArray(sfMapped.matchedAccounts) ? sfMapped.matchedAccounts : [];
    const parsedTransactions = Array.isArray(sfMapped.parsedTransactions) ? sfMapped.parsedTransactions : [];
    const pendingTransactions = Array.isArray(sfMapped.pendingTransactions) ? sfMapped.pendingTransactions.slice(0, 100) : [];
    const dateUpdates = Array.isArray(sfMapped.dateUpdates) ? sfMapped.dateUpdates : [];
    const effectiveMember = this.getDefaultMember();
    const ops = [];

    // 1. Update matched bank account balances in memory
    let updatedAccts = 0;
    const existingAccounts = Array.isArray(this.data.profile.bankAccounts)
      ? [...this.data.profile.bankAccounts]
      : createDefaultBankAccounts();
    const existingIds = new Set(existingAccounts.map((a) => a.id));
    for (const def of createDefaultBankAccounts()) {
      if (!existingIds.has(def.id)) existingAccounts.push(def);
    }
    const nextAccounts = existingAccounts.map((acct) => {
      const match = matchedAccounts.find((a) => a.targetAccountId && normalizeAccountId(a.targetAccountId) === acct.id);
      if (!match) return acct;
      updatedAccts++;
      return {
        ...acct,
        balance: roundCents(match.availableBalance),
        updatedDate: match.balanceIsoDate || this.todayIso,
        needsVerify: false
      };
    });
    this.data.profile.bankAccounts = nextAccounts;
    this.data.profile.pendingTransactions = pendingTransactions;
    this.data.profile.updatedAt = new Date().toISOString();

    // 2. Import new posted SimpleFIN transactions
    const created = [];
    const knownCards = Array.isArray(this.data.profile?.pncCards) ? this.data.profile.pncCards : [];
    parsedTransactions.forEach((row, idx) => {
      const txId = `tx-csv-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
      const cardLast4 = normalizeCardLast4(row.cardLast4) || null;
      const cardMeta = cardLast4
        ? knownCards.find((c) => normalizeCardLast4(c.last4) === cardLast4)
        : null;
      const tx = {
        id: txId,
        date: row.isoDate,
        merchant: row.cleanMerchant,
        description: row.rawDescription,
        amount: roundCents(row.amount),
        category: row.category,
        accountId: normalizeAccountId(row.accountId || "acct-checking"),
        cardLast4: cardMeta ? cardLast4 : null,
        loggedBy: cardMeta?.owner || effectiveMember,
        loggedByEmail: this.syncStatus?.authUser?.email || null,
        source: row.simplefinTxId ? "simplefin_sync" : "csv_import",
        ...(row.simplefinTxId ? { simplefinTxId: row.simplefinTxId } : {}),
        linkedBillId: row.matchedBillId || null,
        notes: row.notes || "SimpleFIN Live Bank Sync",
        fingerprint: row.fingerprint,
        createdAt: new Date().toISOString()
      };
      created.push(tx);
      ops.push({ kind: "setTransaction", item: tx });

      if (row.matchedBillId) {
        const mKey = row.isoDate.slice(0, 7);
        const sKey = `${mKey}_${row.matchedBillId}`;
        if (!this.data.billStatuses[sKey] || this.data.billStatuses[sKey].status !== "paid") {
          const nextStatus = {
            ...(this.data.billStatuses[sKey] || {}),
            monthKey: mKey,
            billId: row.matchedBillId,
            status: "paid",
            paidAmount: roundCents(row.amount),
            paidAt: row.isoDate,
            paidBy: effectiveMember,
            transactionId: txId,
            notes: "Auto-marked Paid via SimpleFIN Sync"
          };
          this.data.billStatuses[sKey] = nextStatus;
          ops.push({ kind: "setBillStatus", key: sKey, item: nextStatus });
        }
      }
    });
    if (created.length) {
      this.data.transactions = [...created, ...this.data.transactions];
    }

    // 3. Apply any date corrections to previously-synced transactions
    let fixedDates = 0;
    if (dateUpdates.length) {
      const updateMap = new Map(dateUpdates.map((u) => [u.id, u.date]));
      this.data.transactions = this.data.transactions.map((tx) => {
        const nextDate = updateMap.get(tx.id);
        if (!nextDate || tx.date === nextDate) return tx;
        fixedDates++;
        const updatedTx = {
          ...tx,
          date: nextDate,
          fingerprint: buildTransactionFingerprint(nextDate, tx.amount, tx.description || tx.merchant)
        };
        ops.push({ kind: "setTransaction", item: updatedTx });
        return updatedTx;
      });
    }

    // 4. Daily Check-In (+15 XP)
    const prevLvl = getLevelInfo(this.data.profile.gamification?.xpTotal || 0).level;
    const checkinRes = applyDailyCheckin(
      this.data.profile.gamification,
      this.todayIso,
      effectiveMember,
      "SimpleFIN Live Bank Sync"
    );
    if (!checkinRes.alreadyCheckedIn && checkinRes.awardedXp > 0) {
      this.data.profile.gamification = checkinRes.gamification;
    }

    ops.push({ kind: "profileFields" });
    await this.adapter.persistStateChange(this.data, { type: "atomicBatch", ops });
    this._notify();

    const newLvl = getLevelInfo(this.data.profile.gamification?.xpTotal || 0).level;
    return {
      updatedAccts,
      imported: created.length,
      fixedDates,
      pendingCount: pendingTransactions.length,
      checkinRes: { ...checkinRes, leveledUp: newLvl > prevLvl, newLevel: newLvl }
    };
  }

  async resetDemoData() {
    this.data = this.adapter.resetLocalToSeed();
    await this.adapter.persistStateChange(this.data, { type: "full" });
    this._notify();
  }
}
