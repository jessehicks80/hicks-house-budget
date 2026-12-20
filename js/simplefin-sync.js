/**
 * SimpleFIN Bridge Mapper for Hicks Household Financial Command Center
 * Maps SimpleFIN `/accounts` payload into Checking (Main), Savings, and Growth
 * balances + deduplicated, scope-guarded household transactions.
 */

import { containsExcludedBusinessKeyword } from "./seed-data.js";
import {
  buildTransactionFingerprint,
  categorizeStatementDescription,
  extractCardLast4,
  isInternalTransferDescription,
  detectRecurringDebitCandidate,
  normalizeDateToIso
} from "./csv-importer.js";
import { roundCents, findMatchingObligationForTransaction } from "./scheduler.js";

function formatIndianaIsoDate(ms) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Indiana/Indianapolis",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function epochSecondsToIsoDate(rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === "" || rawVal === 0) {
    return formatIndianaIsoDate(Date.now());
  }
  if (typeof rawVal === "string" && !/^\d+(\.\d+)?$/.test(rawVal.trim())) {
    const parsedStr = normalizeDateToIso(rawVal);
    if (parsedStr) return parsedStr;
  }
  let num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) {
    return formatIndianaIsoDate(Date.now());
  }
  // Support millisecond timestamps if a bridge sends ms instead of seconds
  if (num > 1e12) num = Math.floor(num / 1000);
  const ms = num * 1000;
  // If exact UTC midnight, the bridge encoded a calendar date in UTC
  if (Math.floor(num) % 86400 === 0) {
    return new Date(ms).toISOString().slice(0, 10);
  }
  return formatIndianaIsoDate(ms);
}

export function matchSimplefinAccountId(sfAccount = {}) {
  const name = String(sfAccount.name || "").toLowerCase();
  const orgName = String(sfAccount.org?.name || "").toLowerCase();
  const combined = `${name} ${orgName}`;

  if (/\bgrowth\b/.test(combined)) return "acct-growth";
  if (/\b(savings|reserve)\b/.test(combined)) return "acct-savings";
  if (/\b(spend|checking|main)\b/.test(combined)) return "acct-checking";
  return null;
}

export function mapSimplefinPayloadToHousehold(
  sfPayload,
  existingTransactions = [],
  obligations = [],
  accountIdOverrides = {},
  merchantRules = []
) {
  const accountsRaw = Array.isArray(sfPayload?.accounts) ? sfPayload.accounts : [];
  const errors = Array.isArray(sfPayload?.errors) ? sfPayload.errors : [];
  const multiShipmentBillIds = new Set(
    (obligations || []).filter((o) => o.cadence === "run_rate" || o.isBubbaWetFood).map((o) => o.id)
  );

  const existingFingerprints = new Set(
    (existingTransactions || []).map(
      (tx) => tx.fingerprint || buildTransactionFingerprint(tx.date, tx.amount, tx.merchant || tx.description)
    )
  );
  const existingSfTxById = new Map();
  (existingTransactions || []).forEach((tx) => {
    if (tx.simplefinTxId) existingSfTxById.set(tx.simplefinTxId, tx);
  });
  const existingBillMonthSet = new Set(
    (existingTransactions || [])
      .filter((tx) => tx.linkedBillId && tx.date && !multiShipmentBillIds.has(tx.linkedBillId))
      .map((tx) => `${String(tx.date).slice(0, 7)}|${tx.linkedBillId}|${Math.round(Math.abs(Number(tx.amount) || 0) * 100)}`)
  );

  const matchedAccounts = [];
  const parsedTransactions = [];
  const pendingTransactions = [];
  const dateUpdates = [];
  let duplicateCount = 0;
  let excludedCount = 0;

  accountsRaw.forEach((acct) => {
    const sfId = String(acct.id || acct.name || "");
    const targetAccountId =
      accountIdOverrides[sfId] !== undefined
        ? accountIdOverrides[sfId]
        : matchSimplefinAccountId(acct);

    const txs = Array.isArray(acct.transactions) ? acct.transactions : [];
    const ledgerBalance = roundCents(parseFloat(acct.balance) || 0);
    const pendingTxs = txs.filter((t) => Boolean(t.pending));
    const pendingDelta = roundCents(
      pendingTxs.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0)
    );
    // Only subtract pending DEBITS (holds/outflows) when computing availableBalance —
    // never inflate spendable checking cash with pending payroll/deposits!
    const pendingDebitDelta = roundCents(
      pendingTxs.reduce((sum, t) => {
        const val = parseFloat(t.amount) || 0;
        return val < 0 ? sum + val : sum;
      }, 0)
    );
    const rawAvail = acct["available-balance"];
    const hasExplicitAvail =
      rawAvail !== undefined &&
      rawAvail !== null &&
      String(rawAvail).trim() !== "" &&
      Number.isFinite(parseFloat(rawAvail));
    let availableBalance = hasExplicitAvail
      ? roundCents(parseFloat(rawAvail))
      : roundCents(ledgerBalance + pendingDebitDelta);
    if (hasExplicitAvail && Math.abs(availableBalance - ledgerBalance) < 0.01 && Math.abs(pendingDebitDelta) >= 0.01) {
      availableBalance = roundCents(ledgerBalance + pendingDebitDelta);
    }
    const balanceIsoDate = epochSecondsToIsoDate(acct["balance-date"]);

    matchedAccounts.push({
      sfId,
      sfName: String(acct.name || "Bank Account"),
      orgName: String(acct.org?.name || ""),
      targetAccountId,
      balance: availableBalance,
      ledgerBalance,
      availableBalance,
      pendingDelta,
      pendingCount: pendingTxs.length,
      balanceIsoDate,
      txCount: txs.length
    });

    if (targetAccountId === null) {
      return; // User explicitly chose (Ignore) for this account
    }

    txs.forEach((t, idx) => {
      if (t.pending) {
        const pRawAmt = parseFloat(t.amount);
        const pDesc = String(t.description || t.payee || "").trim();
        if (Number.isFinite(pRawAmt) && pRawAmt !== 0 && pDesc && !isInternalTransferDescription(pDesc) && !containsExcludedBusinessKeyword(pDesc)) {
          const pCat = categorizeStatementDescription(pDesc, Math.abs(pRawAmt), merchantRules);
          const pRawDate = t.transacted_at || t.posted;
          const pRawCard = extractCardLast4("", pDesc, t.memo || "");
          pendingTransactions.push({
            id: `sf-pending-${acct.id || "acct"}-${t.id || idx}`,
            date: epochSecondsToIsoDate(pRawDate),
            merchant: pCat.cleanMerchant,
            description: pDesc,
            amount: roundCents(Math.abs(pRawAmt)),
            isCredit: pRawAmt > 0,
            category: pCat.category,
            accountId: targetAccountId || "acct-checking",
            cardLast4: pRawCard === "5182" || pRawCard === "8167" ? pRawCard : null
          });
        }
        return; // Keep pending holds separate until posted
      }
      const rawAmt = parseFloat(t.amount);
      if (!Number.isFinite(rawAmt) || rawAmt === 0) return;

      // SimpleFIN uses negative for outflows/debits, positive for deposits/credits
      if (rawAmt > 0) return;

      const absAmt = roundCents(Math.abs(rawAmt));
      const rawDateVal = t.posted !== undefined && t.posted !== null && Number(t.posted) !== 0 && t.posted !== ""
        ? t.posted
        : t.transacted_at;
      const isoDate = epochSecondsToIsoDate(rawDateVal);
      const rawDesc = String(t.description || t.payee || "").trim();
      if (!rawDesc) return;

      if (isInternalTransferDescription(rawDesc)) {
        excludedCount++;
        return;
      }

      const bizKeyword = containsExcludedBusinessKeyword(rawDesc);
      if (bizKeyword) {
        excludedCount++;
        return;
      }

      const catResult = categorizeStatementDescription(rawDesc, absAmt, merchantRules);
      if (catResult.isExcludedBusiness) {
        excludedCount++;
        return;
      }

      const matchedOb = findMatchingObligationForTransaction(
        { merchant: catResult.cleanMerchant, description: rawDesc, amount: absAmt },
        obligations
      );

      const sfTxId = t.id ? `sf-${acct.id || "acct"}-${t.id}` : null;
      const fpRaw = buildTransactionFingerprint(isoDate, absAmt, rawDesc);
      const fpClean = buildTransactionFingerprint(isoDate, absAmt, catResult.cleanMerchant);
      const billMonthKey =
        matchedOb && !multiShipmentBillIds.has(matchedOb.id)
          ? `${isoDate.slice(0, 7)}|${matchedOb.id}|${Math.round(absAmt * 100)}`
          : null;

      const existingBySf = sfTxId ? existingSfTxById.get(sfTxId) : null;
      const merchKey = String(catResult.cleanMerchant || rawDesc || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
      const txCents = Math.round(absAmt * 100);
      const isoMs = Date.UTC(...isoDate.split("-").map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))));
      const fuzzyDup = (existingTransactions || []).some((etx) => {
        if (Math.round(Math.abs(Number(etx.amount) || 0) * 100) !== txCents) return false;
        const eMerch = String(etx.merchant || etx.description || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
        if (!merchKey || eMerch !== merchKey) return false;
        const m = String(etx.date || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!m) return false;
        const eMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        return Math.abs(isoMs - eMs) <= 86400000; // ±1 day posting lag between PNC CSV & SimpleFIN
      });
      if (
        existingBySf ||
        existingFingerprints.has(fpRaw) ||
        existingFingerprints.has(fpClean) ||
        fuzzyDup ||
        (billMonthKey && existingBillMonthSet.has(billMonthKey))
      ) {
        if (existingBySf && existingBySf.date !== isoDate) {
          dateUpdates.push({ id: existingBySf.id, date: isoDate });
        }
        duplicateCount++;
        return;
      }

      const recurringInfo = !matchedOb
        ? detectRecurringDebitCandidate(rawDesc, absAmt, existingTransactions, isoDate.slice(0, 7))
        : { isRecurringCandidate: false, recurringReason: null };

      const cardLast4 = extractCardLast4("", rawDesc, t.memo || "");

      parsedTransactions.push({
        isoDate,
        rawDescription: rawDesc,
        cleanMerchant: catResult.cleanMerchant,
        amount: absAmt,
        category: matchedOb ? matchedOb.category : catResult.category,
        accountId: targetAccountId || "acct-checking",
        cardLast4,
        matchedBillId: matchedOb ? matchedOb.id : null,
        matchedBillName: matchedOb ? matchedOb.name : null,
        isRecurringCandidate: recurringInfo.isRecurringCandidate,
        recurringReason: recurringInfo.recurringReason,
        simplefinTxId: sfTxId,
        fingerprint: fpRaw,
        notes: matchedOb ? `SimpleFIN Sync • ${matchedOb.name}` : "SimpleFIN Live Bank Sync",
        selected: true
      });
    });
  });

  return {
    errors,
    matchedAccounts,
    parsedTransactions,
    pendingTransactions,
    dateUpdates,
    duplicateCount,
    excludedCount
  };
}
