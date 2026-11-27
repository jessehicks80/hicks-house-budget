/**
 * Hicks Household Smart CSV Bank Statement Importer
 * - Full RFC-4180 CSV parser (handles quoted commas, multiline fields, BOM)
 * - Auto-detects Date, Description/Merchant, and Amount (or Debit/Credit) columns
 * - Smart Greenfield, IN / Hicks household keyword auto-categorizer
 * - Enforces GEMINI.md Scope Boundary: flags & unchecks side-hustle/business rows
 * - Deterministic duplicate detection against existing household ledger
 */

import { EXCLUDED_BUSINESS_KEYWORDS } from "./seed-data.js";
import { roundCents } from "./scheduler.js";

const KEYWORD_RULES = [
  { pattern: /\b(NEWREZ|RATE\s*MORTGAGE|GUARANTEED\s*RATE)\b/i, category: "Housing & Utilities", cleanMerchant: "Rate / Newrez Mortgage" },
  { pattern: /\bNINESTAR\b.*\b(FIBER|INTERNET|BROADBAND)\b/i, category: "Housing & Utilities", cleanMerchant: "NineStar Connect Fiber" },
  { pattern: /\bNINESTAR\b/i, category: "Housing & Utilities", cleanMerchant: "NineStar Connect" },
  { pattern: /\b(CENTERPOINT|VECTREN)\b/i, category: "Housing & Utilities", cleanMerchant: "CenterPoint Energy" },
  { pattern: /\b(WASTE\s*MGMT|WASTE\s*MANAGEMENT)\b/i, category: "Housing & Utilities", cleanMerchant: "Waste Management Trash" },
  { pattern: /\b(CONNER\s*INS|CONNER\s*AGENCY)\b/i, category: "Insurance & Health", cleanMerchant: "Conner Insurance (2019 Rogue)" },
  { pattern: /\bCHEWY\b/i, category: "Pets (Bubba, Lylee & Dash)", cleanMerchant: "Chewy" },
  { pattern: /\b(PETSMART|PETCO|VET|ANIMAL\s*HOSP)\b/i, category: "Pets (Bubba, Lylee & Dash)", cleanMerchant: "Pet Care / Supply" },
  { pattern: /\b(YOUTUBE\s*PREMIUM|GOOGLE\s*\*YOUTUBE)\b/i, category: "Subscriptions & Streaming", cleanMerchant: "YouTube Premium Family" },
  { pattern: /\b(AMAZON\s*PRIME|AMZN\s*PRIME|PRIME\s*VIDEO)\b/i, category: "Subscriptions & Streaming", cleanMerchant: "Amazon Prime" },
  { pattern: /\bPANDORA\b/i, category: "Subscriptions & Streaming", cleanMerchant: "Pandora" },
  { pattern: /\b(AMZN|AMAZON|AMAZON\.COM)\b/i, category: "Groceries & Household", cleanMerchant: "Amazon" },
  { pattern: /\bKROGER\s*FUEL\b/i, category: "2019 Nissan Rogue Fuel & Maint.", cleanMerchant: "Kroger Fuel (2019 Rogue)" },
  { pattern: /\bCOSTCO\s*GAS\b/i, category: "2019 Nissan Rogue Fuel & Maint.", cleanMerchant: "Costco Gas (2019 Rogue)" },
  { pattern: /\b(KROGER|MEIJER|ALDI|WAL-?MART|WM\s*SUPERCENTER|TRADER\s*JOE)\b/i, category: "Groceries & Household", cleanMerchant: null },
  { pattern: /\bCOSTCO\b/i, category: "Groceries & Household", cleanMerchant: "Costco Wholesale" },
  { pattern: /\b(AMC\s*THEAT|AMC\s*\d+|CINEMARK|FANDANGO)\b/i, category: "Dining Out & Movie Nights", cleanMerchant: "AMC / Cinemark Movie Night" },
  { pattern: /\b(CHICK-FIL-A|CULVERS|PANERA|CHIPOTLE|PIZZA|DOORDASH|TEXAS\s*ROADHOUSE|OLIVE\s*GARDEN|STARBUCKS)\b/i, category: "Dining Out & Movie Nights", cleanMerchant: null },
  { pattern: /\b(HOME\s*DEPOT|MENARDS|LOWE'?S|ACE\s*HARDWARE)\b/i, category: "Home & Hardware", cleanMerchant: null },
  { pattern: /\b(SPEEDWAY|SHELL|CASEY'?S|CIRCLE\s*K|GETGO|BP#|MARATHON|JIFFY\s*LUBE|DISCOUNT\s*TIRE|AUTOZONE)\b/i, category: "2019 Nissan Rogue Fuel & Maint.", cleanMerchant: null },
  { pattern: /\b(VANSICKLE|LEONHARD)\b/i, category: "Sinking Funds & Bulk Reserve", cleanMerchant: "Vansickle-Leonhard Bulk Beef" },
  { pattern: /\b(CAPITAL\s*ONE|BEST\s*BUY\s*PMT|BEST\s*BUY\s*CARD)\b/i, category: "Credit Card Paydown", cleanMerchant: null }
];

export function normalizeMerchantToken(text) {
  return String(text || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 24);
}

export function buildTransactionFingerprint(isoDate, amount, descriptionOrMerchant) {
  const cents = Math.round(Math.abs(Number(amount) || 0) * 100);
  // Normalize common statement noise words so 'Rate / Newrez Mortgage' and 'NEWREZ MORTGAGE DRAFT ACH' can also match if identical merchant,
  // while keeping distinct purchases separate.
  const norm = normalizeMerchantToken(descriptionOrMerchant);
  return `${isoDate}|${cents}|${norm}`;
}

export function parseRfc4180Csv(csvText) {
  const clean = String(csvText || "").replace(/^\uFEFF/, "").trim();
  if (!clean) return [];

  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field.trim());
        field = "";
      } else if (ch === "\r" && next === "\n") {
        row.push(field.trim());
        if (row.some((c) => c !== "")) rows.push(row);
        row = [];
        field = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        row.push(field.trim());
        if (row.some((c) => c !== "")) rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  row.push(field.trim());
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

export function detectCsvColumns(headerRow = []) {
  const headers = headerRow.map((h) => String(h || "").trim());
  const lower = headers.map((h) => h.toLowerCase());

  const findCol = (patterns, fallbackIdx) => {
    for (const p of patterns) {
      const idx = lower.findIndex((h) => p.test(h));
      if (idx !== -1) return idx;
    }
    return fallbackIdx;
  };

  const dateCol = findCol([/^transaction\s*date$/, /^posted\s*date$/, /\bdate\b/], 0);
  const descCol = findCol([/^description$/, /^merchant/, /^payee$/, /\bmemo\b/, /\bname\b/, /\bdetails\b/], Math.min(1, headers.length - 1));
  const amountCol = findCol([/^amount$/, /^transaction\s*amount$/, /\bamount\b/], -1);
  const debitCol = findCol([/^debit$/, /^withdrawal/, /^charge/], -1);
  const creditCol = findCol([/^credit$/, /^deposit/], -1);

  return {
    headers,
    dateCol,
    descCol,
    amountCol: amountCol !== -1 ? amountCol : (debitCol !== -1 ? debitCol : Math.min(2, headers.length - 1)),
    debitCol,
    creditCol
  };
}

export function normalizeDateToIso(rawDate) {
  const str = String(rawDate || "").trim();
  if (!str) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${String(isoMatch[2]).padStart(2, "0")}-${String(isoMatch[3]).padStart(2, "0")}`;
  }

  // MM/DD/YYYY or MM-DD-YY
  const usMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (usMatch) {
    let year = Number(usMatch[3]);
    if (year < 100) year += 2000;
    return `${year}-${String(usMatch[1]).padStart(2, "0")}-${String(usMatch[2]).padStart(2, "0")}`;
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
  }
  return null;
}

export function parseCurrencyAmount(rawVal) {
  if (rawVal === null || rawVal === undefined) return NaN;
  let str = String(rawVal).trim();
  if (!str) return NaN;

  let isParenNegative = false;
  if (str.startsWith("(") && str.endsWith(")")) {
    isParenNegative = true;
    str = str.slice(1, -1);
  }
  str = str.replace(/[$,\s]/g, "");
  const num = Number(str);
  if (Number.isNaN(num)) return NaN;
  return isParenNegative ? -Math.abs(num) : num;
}

export function categorizeStatementDescription(description, amount = 0) {
  const desc = String(description || "").trim();
  const upper = desc.toUpperCase();

  // 1. Check GEMINI.md Business Scope Boundary FIRST
  for (const kw of EXCLUDED_BUSINESS_KEYWORDS) {
    if (upper.includes(kw)) {
      return {
        category: "Excluded Business Scope",
        cleanMerchant: desc,
        isExcludedBusiness: true,
        matchedRule: kw
      };
    }
  }

  // 2. Special NineStar disambiguation ($109.50 Fiber vs ~$333 Electric)
  if (upper.includes("NINESTAR")) {
    if (upper.includes("FIBER") || upper.includes("INTERNET") || (amount >= 95 && amount <= 130)) {
      return {
        category: "Housing & Utilities",
        cleanMerchant: "NineStar Connect Fiber Internet",
        isExcludedBusiness: false,
        matchedRule: "NINESTAR_FIBER"
      };
    }
    return {
      category: "Housing & Utilities",
      cleanMerchant: "NineStar Connect Electric",
      isExcludedBusiness: false,
      matchedRule: "NINESTAR_ELECTRIC"
    };
  }

  // 3. Special Amazon subscribe & save Bubba wet food ($45 pack proximity)
  if (/\b(AMZN|AMAZON)\b/i.test(upper) && (upper.includes("DOG") || upper.includes("PET") || Math.abs(amount - 45) <= 2.5)) {
    return {
      category: "Pets (Bubba, Lylee & Dash)",
      cleanMerchant: "Amazon (Bubba Wet Food S&S)",
      isExcludedBusiness: false,
      matchedRule: "AMAZON_BUBBA_FOOD"
    };
  }

  // 4. General Keyword Rules
  for (const rule of KEYWORD_RULES) {
    if (rule.pattern.test(desc)) {
      return {
        category: rule.category,
        cleanMerchant: rule.cleanMerchant || prettifyMerchant(desc),
        isExcludedBusiness: false,
        matchedRule: rule.pattern.source
      };
    }
  }

  return {
    category: "Groceries & Household",
    cleanMerchant: prettifyMerchant(desc),
    isExcludedBusiness: false,
    matchedRule: null
  };
}

function prettifyMerchant(raw) {
  return String(raw || "Merchant")
    .replace(/\s+#?\d{3,}.*$/, "")
    .replace(/\b(POS|DEBIT|PURCHASE|ACH|CARD|SQ\s*\*|TST\s*\*)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim() || String(raw || "Merchant").trim();
}

/**
 * Full pipeline: parses CSV string, maps columns, categorizes, flags business exclusions & duplicates.
 */
export function analyzeCsvStatement(csvText, existingTransactions = [], columnOverrides = null) {
  const allRows = parseRfc4180Csv(csvText);
  if (allRows.length < 2) {
    return { headers: [], mapping: null, rows: [], stats: { total: 0, ready: 0, duplicates: 0, excluded: 0 } };
  }

  const detected = detectCsvColumns(allRows[0]);
  const mapping = columnOverrides ? { ...detected, ...columnOverrides } : detected;

  // Build existing fingerprint lookup + loose same-date/same-cents lookup for bill-paid items
  const existingFingerprints = new Set(
    existingTransactions.map((tx) => tx.fingerprint || buildTransactionFingerprint(tx.date, tx.amount, tx.merchant))
  );
  const existingDateCents = new Set(
    existingTransactions.map((tx) => `${tx.date}|${Math.round(Math.abs(Number(tx.amount) || 0) * 100)}`)
  );
  const batchFingerprints = new Set();

  const dataRows = allRows.slice(1);

  // Detect sign convention: in many bank exports charges are negative (-45.00) and deposits positive (+2100.00);
  // in credit card exports charges are positive (45.00) and payments negative (-500.00).
  const rawNums = dataRows
    .map((r) => parseCurrencyAmount(r[mapping.amountCol]))
    .filter((n) => !Number.isNaN(n) && n !== 0);
  const negativeCount = rawNums.filter((n) => n < 0).length;
  const bankNegativeDebitConvention = negativeCount > rawNums.length / 2;

  const parsedRows = [];

  dataRows.forEach((cols, idx) => {
    const isoDate = normalizeDateToIso(cols[mapping.dateCol]);
    const rawDescription = String(cols[mapping.descCol] || "").trim();
    if (!isoDate || !rawDescription) return;

    let amount = NaN;
    let isDepositOrCredit = false;

    if (mapping.debitCol !== -1 && mapping.creditCol !== -1 && !columnOverrides?.amountCol) {
      const deb = parseCurrencyAmount(cols[mapping.debitCol]);
      const cred = parseCurrencyAmount(cols[mapping.creditCol]);
      if (!Number.isNaN(deb) && Math.abs(deb) > 0) {
        amount = Math.abs(deb);
      } else if (!Number.isNaN(cred) && Math.abs(cred) > 0) {
        amount = Math.abs(cred);
        isDepositOrCredit = true;
      }
    } else {
      const rawAmt = parseCurrencyAmount(cols[mapping.amountCol]);
      if (Number.isNaN(rawAmt) || rawAmt === 0) return;
      if (bankNegativeDebitConvention) {
        if (rawAmt > 0) isDepositOrCredit = true;
        amount = Math.abs(rawAmt);
      } else {
        if (rawAmt < 0) isDepositOrCredit = true;
        amount = Math.abs(rawAmt);
      }
    }

    if (Number.isNaN(amount) || amount <= 0) return;
    amount = roundCents(amount);

    const catInfo = categorizeStatementDescription(rawDescription, amount);
    const fpRaw = buildTransactionFingerprint(isoDate, amount, rawDescription);
    const fpClean = buildTransactionFingerprint(isoDate, amount, catInfo.cleanMerchant);
    const dateCentsKey = `${isoDate}|${Math.round(amount * 100)}`;

    const isExactDup =
      existingFingerprints.has(fpRaw) ||
      existingFingerprints.has(fpClean) ||
      batchFingerprints.has(fpRaw) ||
      (catInfo.cleanMerchant.includes("Newrez") && existingDateCents.has(dateCentsKey));

    batchFingerprints.add(fpRaw);

    const shouldSelect = !isDepositOrCredit && !catInfo.isExcludedBusiness && !isExactDup;

    parsedRows.push({
      rowIndex: idx + 1,
      isoDate,
      rawDescription,
      cleanMerchant: catInfo.cleanMerchant,
      amount,
      category: catInfo.isExcludedBusiness ? "Groceries & Household" : catInfo.category,
      matchedRule: catInfo.matchedRule,
      isExcludedBusiness: catInfo.isExcludedBusiness,
      isDepositOrCredit,
      isDuplicate: isExactDup,
      selected: shouldSelect,
      fingerprint: fpRaw
    });
  });

  const stats = {
    total: parsedRows.length,
    ready: parsedRows.filter((r) => r.selected).length,
    duplicates: parsedRows.filter((r) => r.isDuplicate).length,
    excluded: parsedRows.filter((r) => r.isExcludedBusiness || r.isDepositOrCredit).length
  };

  return { headers: detected.headers, mapping, rows: parsedRows, stats };
}
