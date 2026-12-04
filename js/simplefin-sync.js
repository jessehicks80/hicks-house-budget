/**
 * SimpleFIN Bridge Mapper for Hicks Household Financial Command Center
 * Maps SimpleFIN `/accounts` payload into Checking (Main), Savings, and Growth
 * balances + deduplicated, scope-guarded household transactions.
 */

import { containsExcludedBusinessKeyword } from "./seed-data.js";
import {
  buildTransactionFingerprint,
  categorizeStatementDescription,
  extractCardLast4
} from "./csv-importer.js";
import { roundCents } from "./scheduler.js";

function epochSecondsToIsoDate(sec) {
  const num = Number(sec);
  if (!Number.isFinite(num) || num <= 0) {
    return new Date().toISOString().slice(0, 10);
  }
  return new Date(num * 1000).toISOString().slice(0, 10);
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
  accountIdOverrides = {}
) {
  const accountsRaw = Array.isArray(sfPayload?.accounts) ? sfPayload.accounts : [];
  const errors = Array.isArray(sfPayload?.errors) ? sfPayload.errors : [];

  const existingFingerprints = new Set(
    (existingTransactions || []).map(
      (tx) => tx.fingerprint || buildTransactionFingerprint(tx.date, tx.amount, tx.merchant || tx.description)
    )
  );
  const existingSfIds = new Set(
    (existingTransactions || []).map((tx) => tx.simplefinTxId).filter(Boolean)
  );

  const matchedAccounts = [];
  const parsedTransactions = [];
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
    const rawAvail = acct["available-balance"];
    const hasExplicitAvail =
      rawAvail !== undefined &&
      rawAvail !== null &&
      String(rawAvail).trim() !== "" &&
      Number.isFinite(parseFloat(rawAvail));
    let availableBalance = hasExplicitAvail
      ? roundCents(parseFloat(rawAvail))
      : roundCents(ledgerBalance + pendingDelta);
    if (hasExplicitAvail && Math.abs(availableBalance - ledgerBalance) < 0.01 && Math.abs(pendingDelta) >= 0.01) {
      availableBalance = roundCents(ledgerBalance + pendingDelta);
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

    txs.forEach((t) => {
      if (t.pending) return; // Skip pending holds until posted
      const rawAmt = parseFloat(t.amount);
      if (!Number.isFinite(rawAmt) || rawAmt === 0) return;

      // SimpleFIN uses negative for outflows/debits, positive for deposits/credits
      if (rawAmt > 0) return;

      const absAmt = roundCents(Math.abs(rawAmt));
      const isoDate = epochSecondsToIsoDate(t.posted || t.transacted_at);
      const rawDesc = String(t.description || t.payee || "").trim();
      if (!rawDesc) return;

      const bizKeyword = containsExcludedBusinessKeyword(rawDesc);
      if (bizKeyword) {
        excludedCount++;
        return;
      }

      const sfTxId = t.id ? `sf-${acct.id || "acct"}-${t.id}` : null;
      const fingerprint = buildTransactionFingerprint(isoDate, absAmt, rawDesc);
      if ((sfTxId && existingSfIds.has(sfTxId)) || existingFingerprints.has(fingerprint)) {
        duplicateCount++;
        return;
      }

      const catResult = categorizeStatementDescription(rawDesc, -absAmt);
      if (catResult.isDepositOrCredit || catResult.isExcludedBusiness) {
        excludedCount++;
        return;
      }

      const cardLast4 = extractCardLast4("", rawDesc, t.memo || "");
      let matchedBillId = null;
      const descLower = rawDesc.toLowerCase();
      for (const ob of obligations || []) {
        if (ob.kind === "budget_cap") continue;
        const keywords = Array.isArray(ob.matchKeywords) ? ob.matchKeywords : [];
        if (keywords.some((kw) => kw && descLower.includes(String(kw).toLowerCase()))) {
          matchedBillId = ob.id;
          break;
        }
      }

      parsedTransactions.push({
        isoDate,
        rawDescription: rawDesc,
        cleanMerchant: catResult.cleanMerchant,
        amount: absAmt,
        category: catResult.category,
        accountId: targetAccountId || "acct-checking",
        cardLast4,
        matchedBillId,
        simplefinTxId: sfTxId,
        fingerprint,
        notes: "SimpleFIN Live Bank Sync",
        selected: true
      });
    });
  });

  return {
    errors,
    matchedAccounts,
    parsedTransactions,
    duplicateCount,
    excludedCount
  };
}
