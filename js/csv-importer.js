/**
 * Hicks Household Smart CSV Bank & Credit Card Statement Importer
 * - Hardened RFC-4180 parser (handles unquoted mid-field quotes like `JOES 12" PIZZA`, trailing minus, DR/CR)
 * - Supports Single-Amount and Split Debit/Credit modes + Checking vs Credit Card sign modes
 * - Distinguishes Payroll/Child-Support Income vs Refunds vs Internal Transfers
 * - Auto-detects chronological sort order for exact closing Running Balance
 * - Matches recurring bills for optional auto-reconciliation & blocks side-hustle scope
 */

import { containsExcludedBusinessKeyword, normalizeCardLast4 } from "./seed-data.js";
import { roundCents, daysInMonth, findMatchingObligationForTransaction } from "./scheduler.js";

const KEYWORD_RULES = [
  // Housing & Utilities (space-tolerant for bank truncations like "NINE STAR CONNECT" & "CPE/BMC")
  { pattern: /\b(NEWREZ|RATE\s*MORTGAGE|GUARANTEED\s*RATE|SHELLPOINT|MTGE\s*PAYMT)\b/i, category: "Housing & Utilities", cleanMerchant: "Rate Mortgage" },
  { pattern: /\bNINE\s*STAR\b.*\b(FIBER|INTERNET|BROADBAND)\b/i, category: "Housing & Utilities", cleanMerchant: "NineStar Connect Fiber Internet" },
  { pattern: /\bNINE\s*STAR\b/i, category: "Housing & Utilities", cleanMerchant: "NineStar Connect" },
  { pattern: /\b(CENTER\s*POINT|VECTREN|CPE\/BMC)\b/i, category: "Housing & Utilities", cleanMerchant: "CenterPoint Energy" },
  { pattern: /\b(WASTE\s*MGMT|WASTE\s*MGT|WASTE\s*MANAGEMENT|REPUBLIC\s*SERV)\b/i, category: "Housing & Utilities", cleanMerchant: "Waste Management Trash" },
  { pattern: /\b(VERIZON|VZWRLSS|AT&T|T-?MOBILE|COMCAST|XFINITY|SPECTRUM|METRO\s*FIBER|METRONET)\b/i, category: "Housing & Utilities", cleanMerchant: null },

  // Insurance & Health (incl. IHCP CHIP Child Insurance, pharmacies, medical & orthodontics)
  { pattern: /\b(CONNER\s*INS|CONNER\s*AGENCY)\b/i, category: "Insurance & Health", cleanMerchant: "Conner Insurance (2019 Rogue)" },
  { pattern: /\bIHCP\s*CHIP\b/i, category: "Insurance & Health", cleanMerchant: "Child's Insurance (IHCP CHIP)" },
  { pattern: /\b(ROCHFORD\s*ORTHO\w*|SESAME\s*CARE|CVS|WALGREENS|RITE\s*AID|PHARMACY|HANCOCK\s*(?:HEALTH|WELLNE)|IU\s*HEALTH|URGENT\s*CARE|DENTAL|DENTIST|ORTHODONT\w*|OPTOM|EYE\s*CARE|CLINIC|HOSPITAL|MED\s*CENTER|QUEST\s*DIAG|LABCORP)\b/i, category: "Insurance & Health", cleanMerchant: null },

  // Pets (Bubba, Lylee & Dash) — includes "CHWY" & "1 800 PETMEDS"
  { pattern: /\b(CHEWY|CHWY)\b/i, category: "Pets (Bubba, Lylee & Dash)", cleanMerchant: "Chewy" },
  { pattern: /\b(PETSMART|PETCO|PETMEDS|PET\s*SUPPLIES|TRACTOR\s*SUPPLY\s*PET|VCA\s*ANIMAL|VET|VETERINAR|ANIMAL\s*HOSP|ANIMAL\s*CLINIC)\b/i, category: "Pets (Bubba, Lylee & Dash)", cleanMerchant: null },

  // Subscriptions & Streaming
  { pattern: /\b(YOUTUBE\s*PREMIUM|GOOGLE\s*\*?YOUTUBE)\b/i, category: "Subscriptions & Streaming", cleanMerchant: "YouTube" },
  { pattern: /\b(AMAZON\s*PRIME|AMZN\s*PRIME|PRIME\s*VIDEO)\b|\b(AMZN|AMAZON)\b.*\bPRIME\b/i, category: "Subscriptions & Streaming", cleanMerchant: "Amazon Prime" },
  { pattern: /\b(SUNO\s*INC|SUNO\.COM|SIMPLEFIN|NETFLIX|HULU|DISNEY\s*PLUS|DISNEY\+|MAX\.COM|HBO\s*MAX|PEACOCK|PARAMOUNT\+|SPOTIFY|PANDORA|AUDIBLE|APPLE\.COM\/BILL|GOOGLE\s*\*?(ONE|STORAGE|PLAY|TV)|OPENAI|CHATGPT|ANTHROPIC|MICROSOFT\s*\*?(365|OFFICE)|ADOBE|SIRIUSXM)\b/i, category: "Subscriptions & Streaming", cleanMerchant: null },

  // 2019 Nissan Rogue Fuel & Maint. (before Groceries so "Kroger #0912 Fuel" / "Costco *Gas" match here!)
  { pattern: /\bKROGER\b.*\bFUEL\b/i, category: "2019 Nissan Rogue Fuel & Maint.", cleanMerchant: "Kroger Fuel (2019 Rogue)" },
  { pattern: /\bCOSTCO\b.*\bGAS\b/i, category: "2019 Nissan Rogue Fuel & Maint.", cleanMerchant: "Costco Gas (2019 Rogue)" },
  { pattern: /\b(SPEEDWAY|SHELL|CASEY'?S|CIRCLE\s*K|GETGO|BP#|BP\s|MARATHON|SUNOCO|EXXON|MOBIL|LOVE'?S|FLYING\s*J|THORNTONS|RACETRAC|WAWA|QUIKTRIP|CHEVRON|TEXACO|PHILLIPS\s*66|CITGO|VALERO|JIFFY\s*LUBE|VALVOLINE|TAKE\s*5\s*OIL|DISCOUNT\s*TIRE|BELLE\s*TIRE|FIRESTONE|AUTOZONE|O'?REILLY|ADVANCE\s*AUTO|NAPA\s*AUTO|CAR\s*WASH|CREW\s*CARWASH|INDIANA\s*BMV|PARKING)\b/i, category: "2019 Nissan Rogue Fuel & Maint.", cleanMerchant: null },

  // Groceries & Household (Kroger, Aldi, Meijer, Costco, Saraga, Dollar Tree, Maxwell Meats)
  { pattern: /\b(KROGER|MEIJER|ALDI|SARAGA|DOLLAR\s*TREE|MAXWELL\s*MEATS)\b/i, category: "Groceries & Household", cleanMerchant: null },
  { pattern: /\bCOSTCO\b/i, category: "Groceries & Household", cleanMerchant: "Costco Wholesale" },

  // Restaurants & Fast Food (checked before Entertainment so "THEATER DISTRICT GRILL" & "ZOO CAFE" match Dining!)
  { pattern: /\b(MCDONALD'?S|MCDONALDS|CHICK-?FIL-?A|CULVER'?S|WENDY'?S|TACO\s*BELL|BURGER\s*KING|SUBWAY|JIMMY\s*JOHN|JERSEY\s*MIKE|FIREHOUSE\s*SUB|PANERA|CHIPOTLE|QDOBA|MOE'?S\s*SW|PIZZA|DOMINO'?S|PAPA\s*JOHN|LITTLE\s*CAESAR|MARCO'?S\s*PIZZA|PIZZA\s*HUT|JET'?S\s*PIZZA|DOORDASH|UBER\s*EATS|GRUBHUB|POSTMATES|STARBUCKS|DUNKIN|DUTCH\s*BROS|BIGGBY|SCOOTER'?S\s*COFFEE|COFFEE|TEXAS\s*ROADHOUSE|OUTBACK|LONGHORN|OLIVE\s*GARDEN|APPLEBEE'?S|CHILI'?S|CRACKER\s*BARREL|BOB\s*EVANS|RED\s*LOBSTER|RED\s*ROBIN|BUFFALO\s*WILD|BWW|WINGSTOP|DAIRY\s*QUEEN|SONIC\s*DRIVE|ARBY'?S|KFC|POPEYES|RAISING\s*CANE|ZAXBY'?S|PANDA\s*EXPRESS|STEAK[\s'-]*N[\s'-]*SHAKE|WAFFLE\s*HOUSE|IHOP|DENNY'?S|FIVE\s*GUYS|SHAKE\s*SHACK|NOODLES\s*&\s*CO|MOD\s*PIZZA|PENN\s*STATION|WHITE\s*CASTLE|FREDDY'?S|HARDY'?S|HARDEE'?S|JACK\s*IN\s*THE\s*BOX|EL\s*RODEO|CHUY'?S|SERO'?S|CHARLESTON'?S|TIAN\s*FU|COSTA\s*MEXICAN|GUADALAJARA|VALLE\s*GRILL|WINGS\s*ETC|MCALISTER'?S|MONTANA\s*MIKE'?S|CHEDDAR'?S|JAGGER'?S|WOODEN\s*BEAR|GREEKS\s*PIZZERIA|HACIENDA\s*VIEJA|BB\.?Q\s*CHICKEN|BIG\s*WOODS|FALLS\s*PERK|NEW\s*CHINA|CHINA\s*INN|KOBAYASHI|TAVERNS?|GRILL|BISTRO|DINER|CAFE|BAKERY|RESTAURANT|SUSHI|HIBACHI|THAI|RAMEN|TAQUERIA|BBQ|BARBEQUE|SMOKED|BREWERY|PUB|ICE\s*CREAM|HANDEL'?S|BRUSTER'?S)\b/i, category: "Restaurants & Fast Food", cleanMerchant: null },

  // Entertainment & Movie Nights (dedicated! Handles "AMC CASTLETON SQUARE 14", "PLAYSTATIO" truncation)
  { pattern: /\b(AMC\s+(?:[A-Z0-9\s]{0,24}?\d+|THEAT(?:ER|RE)?S?|DINE|CLASSIC|SHOWPLACE)|CINEMARK|FANDANGO|REGAL\s*CIN|MOVIE|THEATRE|THEATER|BOWLING|SKATELAND|TOP\s*GOLF|DAVE\s*&\s*BUSTER|TICKETMASTER|LIVE\s*NATION|STUBHUB|PLAYSTATIO\w*|XBOX|NINTENDO|STEAM\s*GAMES|STEAMPOWERED|ROBLOX|ARCADE|ZOO|MUSEUM|CONCERT|NEWFIELDS)\b/i, category: "Entertainment & Movie Nights", cleanMerchant: null },

  // Home & Hardware (House repair / house remodel: Home Depot, HOMEDEPOT.COM, Menards, Lowe's, Tile Shop)
  { pattern: /\b((?:THE\s+)?HOME\s*DEPOT|HOMEDEPOT\.COM|MENARDS|LOWE'?S|ACE\s*HARDWARE|HARBOR\s*FREIGHT|TRACTOR\s*SUPPLY|SHERWIN[\s-]*WILLIAMS|FLOOR\s*(?:&|AND)\s*DECOR|TILE\s*SHOP|RUSTYSANIMALCONTROL)\b/i, category: "Home & Hardware", cleanMerchant: null },

  // Sinking Funds & Bulk Reserve
  { pattern: /\b(VANSICKLE|LEONHARD)\b/i, category: "Sinking Funds & Bulk Reserve", cleanMerchant: "Vansickle-Leonhard Bulk Beef" },

  // Credit Card Paydown (includes MCM)
  { pattern: /\b(MCM|MIDLAND\s*CREDIT|CAPITAL\s*ONE|BEST\s*BUY\s*PMT|BEST\s*BUY\s*CARD|BEST\s*BUY\s*AUTOPAY|DISCOVER\s*(?:E?-?PAY|CAP\s*ONE)|CHASE\s*CREDIT|CITI\s*CARD|SYNCHRONY)\b/i, category: "Credit Card Paydown", cleanMerchant: null },

  // Shopping & Misc. (general retail, online marketplaces, big-box non-grocery)
  { pattern: /\b(AMZN|AMAZON|AMAZON\.COM|TARGET|WAL-?MART|WM\s*SUPERCENTER|BEST\s*BUY|KOHL'?S|TJ\s*MAXX|TJMAXX|MARSHALLS|ROSS\s*STORES|OLD\s*NAVY|GAP\s*INC|BURLINGTON|HOBBY\s*LOBBY|MICHAELS|BATH\s*&\s*BODY|ULTA|SEPHORA|ETSY|EBAY|PAYPAL|VENMO|CASH\s*APP|ZELLE)\b/i, category: "Shopping & Misc.", cleanMerchant: null }
];

export function normalizeMerchantToken(text) {
  return String(text || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 24);
}

export function buildTransactionFingerprint(isoDate, amount, descriptionOrMerchant) {
  const cents = Math.round(Math.abs(Number(amount) || 0) * 100);
  const norm = normalizeMerchantToken(descriptionOrMerchant);
  return `${isoDate}|${cents}|${norm}`;
}

/**
 * Hardened RFC-4180 CSV parser:
 * Only enters quoted mode when `"` appears at the start of an empty field (`field === ""`),
 * preventing unquoted mid-field quotes like `JOES 12" PIZZA` from swallowing the rest of the file.
 */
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
      } else if (ch === '"' && (next === "," || next === "\r" || next === "\n" || next === undefined)) {
        inQuotes = false;
      } else if (ch === '"') {
        field += '"';
      } else {
        field += ch;
      }
    } else {
      if (ch === '"' && field.trim().length === 0) {
        field = "";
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

  const dateCol = findCol([/^transaction\s*date$/, /^posted\s*date$/, /^posting\s*date$/, /\bdate\b/], 0);
  const descCol = findCol([/^description$/, /^merchant/, /^payee$/, /\bmemo\b/, /\bname\b/, /\bdetails\b/], Math.min(1, headers.length - 1));
  const amountCol = findCol([/^amount$/, /^transaction\s*amount$/, /\bamount\b/], -1);
  const debitCol = findCol([/^debits?$/, /^debit\s*amount$/, /^withdrawals?$/, /^outflows?$/, /^charges?$/], -1);
  const creditCol = findCol([/^credits?$/, /^credit\s*amount$/, /^deposits?$/, /^inflows?$/], -1);
  const balanceCol = findCol([/^balance$/, /^running\s*bal/, /^available\s*bal/, /\bbalance\b/], -1);
  const cardCol = findCol([/^card\s*(number|no|#|last\s*4)?$/, /\bcard\s*(number|no|#|last)/, /\bcard\b/, /^account\s*(number|no|#)$/], -1);
  const memoCol = findCol([/^memo$/, /\bmemo\b/, /\bnotes?\b/], -1);

  const isSplitMode = debitCol !== -1 && creditCol !== -1 && amountCol === -1;

  return {
    headers,
    mode: isSplitMode ? "split" : "single",
    dateCol,
    descCol,
    amountCol: amountCol !== -1 ? amountCol : (debitCol !== -1 ? debitCol : Math.min(2, headers.length - 1)),
    debitCol,
    creditCol,
    balanceCol,
    cardCol,
    memoCol
  };
}

/**
 * Extracts a 4-digit PNC card number from a dedicated CSV column or from Description / Memo text
 * (e.g. "CARD 1234", "XXXX1234", "****-1234", "DEBIT CARD #1234", "ENDING IN 1234").
 */
export function extractCardLast4(
  rawCardCell = "",
  rawDescription = "",
  rawMemo = "",
  knownCardLast4s = ["5182", "8167"]
) {
  const fromCell = normalizeCardLast4(rawCardCell);
  if (fromCell) return fromCell;

  const combined = `${String(rawDescription || "")} ${String(rawMemo || "")}`;
  const patterns = [
    /(?:CARD|CRD|DEBIT\s*CARD|CREDIT\s*CARD|CHECKCARD|VISA(?:\s*DDA)?|MASTERCARD|MC)\b[^0-9\n]{0,24}?[X*•#-]*(\d{4})\b/i,
    /(?:^|[\s(/\-])[X*•]{2,}[-\s]?(\d{4})\b/i,
    /\bENDING\s*(?:IN\s*)?(\d{4})\b/i
  ];
  for (const re of patterns) {
    const m = combined.match(re);
    if (m && m[1]) return m[1];
  }

  // Fallback: match any configured household card last-4 (e.g. 5182, 8167) anywhere with non-digit boundaries
  const known = Array.isArray(knownCardLast4s) ? knownCardLast4s : [];
  for (const raw4 of known) {
    const norm = normalizeCardLast4(raw4);
    if (!norm) continue;
    const re = new RegExp(`(?:^|\\D)${norm}(?:\\D|$)`);
    if (re.test(combined)) return norm;
  }
  return null;
}

/**
 * Deciphers whether an uploaded CSV belongs to Checking (Main), Savings, or Growth
 * using both the filename and CSV header/metadata cues.
 */
export function decipherCsvAccount(fileName = "", csvText = "") {
  const nameLower = String(fileName || "").toLowerCase();
  if (nameLower.includes("growth")) return "acct-growth";
  if (nameLower.includes("sav") || nameLower.includes("reserve")) return "acct-savings";
  if (nameLower.includes("check") || nameLower.includes("spend") || nameLower.includes("main")) return "acct-checking";

  const lines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 25);

  // Check metadata/header lines before or at the column header
  const metaSample = lines.slice(0, 4).join(" ").toLowerCase();
  if (/\bgrowth\b/.test(metaSample)) return "acct-growth";
  if (/\b(savings|reserve)\b/.test(metaSample)) return "acct-savings";
  if (/\b(checking|spend)\b/.test(metaSample)) return "acct-checking";

  const bodySample = lines.join("\n");
  if (/\b(DEBIT\s*CARD|POS\s*PURCHASE|CHECKCARD|RECURRING\s*DEBIT|VISA\s*DDA)\b/i.test(bodySample)) {
    return "acct-checking";
  }
  if (/\bgrowth\b/i.test(bodySample) && !/\b(checking|spend)\b/i.test(bodySample)) return "acct-growth";
  if (/\b(savings|reserve)\b/i.test(bodySample) && !/\b(checking|spend)\b/i.test(bodySample)) return "acct-savings";

  return "acct-checking";
}

export function normalizeDateToIso(rawDate) {
  const str = String(rawDate || "").trim();
  if (!str) return null;

  const validateYmd = (y, m, d) => {
    if (y < 1990 || y > 2100 || m < 1 || m > 12) return null;
    const maxD = daysInMonth(y, m);
    if (d < 1 || d > maxD) return null;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  };

  // YYYY-MM-DD or ISO timestamp
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return validateYmd(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  // MM/DD/YYYY or MM-DD-YY
  const usMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (usMatch) {
    let year = Number(usMatch[3]);
    if (year < 100) year += 2000;
    return validateYmd(year, Number(usMatch[1]), Number(usMatch[2]));
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    if (/Z$|[+-]\d{2}:?\d{2}$/.test(str)) {
      return validateYmd(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
    }
    return validateYmd(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
  }
  return null;
}

export function parseCurrencyAmount(rawVal) {
  if (rawVal === null || rawVal === undefined) return NaN;
  let str = String(rawVal).trim();
  if (!str) return NaN;

  let forceNegative = false;
  if (str.startsWith("(") && str.endsWith(")")) {
    forceNegative = true;
    str = str.slice(1, -1);
  } else if (str.endsWith("-")) {
    forceNegative = true;
    str = str.slice(0, -1);
  } else if (/\bDR\b$/i.test(str)) {
    forceNegative = true;
    str = str.replace(/\bDR\b$/i, "");
  } else if (/\bCR\b$/i.test(str)) {
    str = str.replace(/\bCR\b$/i, "");
  }

  str = str.replace(/[$,\s]/g, "");
  const num = Number(str);
  if (Number.isNaN(num)) return NaN;
  return forceNegative ? -Math.abs(num) : num;
}

export function categorizeStatementDescription(description, amount = 0, merchantRules = []) {
  const desc = String(description || "").trim();
  const upper = desc.toUpperCase();

  // 1. Strict GEMINI.md Business Scope Boundary (including spaceless/truncated strings)
  const bizHit = containsExcludedBusinessKeyword(desc);
  if (bizHit) {
    return {
      category: "Excluded Business Scope",
      cleanMerchant: desc,
      isExcludedBusiness: true,
      matchedRule: bizHit
    };
  }

  // 1b. User-learned Custom Merchant Rules (highest priority after business scope guard!)
  if (Array.isArray(merchantRules) && merchantRules.length > 0) {
    for (const rule of merchantRules) {
      const kw = String(rule?.pattern || "").trim().toUpperCase();
      if (!kw || !rule?.category) continue;
      if (upper.includes(kw)) {
        return {
          category: rule.category,
          cleanMerchant: rule.cleanMerchant || prettifyMerchant(desc),
          isExcludedBusiness: false,
          matchedRule: `USER_RULE:${kw}`,
          cardLast4Override: rule.cardLast4 || null
        };
      }
    }
  }

  // 2. NineStar disambiguation (matches "NINESTAR" AND "NINE STAR" with spaces!)
  if (/NINE\s*STAR/.test(upper)) {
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

  // 3. Amazon subscribe & save Bubba wet food (requires explicit pet keyword — no false price-only hijack!)
  if (/\b(AMZN|AMAZON)\b/i.test(upper) && /\b(DOG|PET|BUBBA|WET\s*FOOD)\b/i.test(upper)) {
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
    category: "Shopping & Misc.",
    cleanMerchant: prettifyMerchant(desc),
    isExcludedBusiness: false,
    matchedRule: null
  };
}

export function isInternalTransferDescription(rawDescription) {
  const desc = String(rawDescription || "");
  return /\b(ONLINE\s*(TRANSFER|XFER)|TRANSFER\s*(TO|FROM)\s*(SAV|SAVINGS|GROWTH|RESERVE|CHK|CHECKING|SPEND|INTERNAL)|SAVINGS\s*XFER|INTERNAL\s*TRANSFER|VIRTUAL\s*WALLET\s*TRANSFER|ACCT\s*TRANSFER)\b/i.test(
    desc
  );
}

export function detectRecurringDebitCandidate(rawDescription, amount, existingTransactions = [], currentMonthKey = "") {
  const desc = String(rawDescription || "");
  if (/\b(RECURRING|AUTOPAY|AUTO\s*PAY|AUTO-PAY|SUBSCRIPTION|MEMBERSHIP|MONTHLY\s*FEE|BILL\s*PAY)\b/i.test(desc)) {
    return { isRecurringCandidate: true, recurringReason: "Bank marked recurring / autopay" };
  }
  const token = normalizeMerchantToken(desc);
  if (token.length >= 4 && Array.isArray(existingTransactions) && existingTransactions.length > 0) {
    const absAmt = Math.abs(Number(amount) || 0);
    const priorMatch = existingTransactions.find((tx) => {
      if (currentMonthKey && String(tx.date || "").slice(0, 7) === currentMonthKey) return false;
      const txToken = normalizeMerchantToken(tx.merchant || tx.description || "");
      if (!txToken || txToken.length < 4) return false;
      const sameMerchant = txToken === token || txToken.includes(token) || token.includes(txToken);
      if (!sameMerchant) return false;
      const txAmt = Math.abs(Number(tx.amount) || 0);
      return Math.abs(txAmt - absAmt) <= Math.max(15, absAmt * 0.35);
    });
    if (priorMatch) {
      return { isRecurringCandidate: true, recurringReason: `Seen in ${String(priorMatch.date || "").slice(0, 7)}` };
    }
  }
  return { isRecurringCandidate: false, recurringReason: null };
}

function classifyCreditRow(rawDescription) {
  const desc = String(rawDescription || "");
  if (/\b(TRANSFER\s*(FROM|TO)|ONLINE\s*XFER|SAVINGS\s*XFER|PAYMENT\s*-?\s*THANK\s*YOU|AUTOPAY\s*PYMT|CARDMEMBER\s*SERV)\b/i.test(desc)) {
    return "transfer";
  }
  if (/\b(REFUND|RETURN|REVERSAL|REBATE|MERCHANDISE\s*CREDIT|CREDIT\s*ADJ|CR\s*ADJUSTMENT|CHARGEBACK|CASH\s*BACK|CASHBACK|PRICE\s*ADJ)\b/i.test(desc)) {
    return "refund";
  }
  return "payroll";
}

function prettifyMerchant(raw) {
  return String(raw || "Merchant")
    .replace(/\s+#?\d{3,}.*$/, "")
    .replace(/\b(POS|DEBIT|PURCHASE|ACH|CARD|SQ\s*\*|TST\s*\*)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim() || String(raw || "Merchant").trim();
}

/**
 * Full pipeline: parses CSV string, maps columns, categorizes, flags business exclusions,
 * classifies payroll vs refunds vs transfers, and detects chronological closing balance.
 */
export function analyzeCsvStatement(csvText, existingTransactions = [], columnOverrides = null, obligations = [], merchantRules = []) {
  const allRows = parseRfc4180Csv(csvText);
  if (allRows.length < 2) {
    return {
      headers: [],
      mapping: null,
      rows: [],
      detectedBalance: null,
      stats: { total: 0, ready: 0, duplicates: 0, excluded: 0, detectedDepositsTotal: 0, detectedRefundsTotal: 0 }
    };
  }

  const detected = detectCsvColumns(allRows[0]);
  const mapping = columnOverrides ? { ...detected, ...columnOverrides } : detected;
  const accountSignMode = mapping.accountSignMode || "auto"; // 'auto' | 'checking' | 'credit_card'

  const existingFingerprints = new Set(
    existingTransactions.map((tx) => tx.fingerprint || buildTransactionFingerprint(tx.date, tx.amount, tx.merchant))
  );
  const existingBillMonthSet = new Set(
    existingTransactions
      .filter((tx) => tx.linkedBillId && tx.date)
      .map((tx) => `${tx.date.slice(0, 7)}|${tx.linkedBillId}|${Math.round(Math.abs(Number(tx.amount) || 0) * 100)}`)
  );
  const batchFingerprints = new Set();

  const dataRows = allRows.slice(1);

  // Determine chronological sort order (ascending oldest->newest vs descending newest->oldest)
  const validDates = dataRows.map((r) => normalizeDateToIso(r[mapping.dateCol])).filter(Boolean);
  const isChronologicalAscending =
    validDates.length >= 2 && validDates[0] <= validDates[validDates.length - 1];

  // Smart sign-convention detector (CS-1 fix: never invert negative checking outflows on "ONLINE PAYMENT")
  let negativeCount = 0;
  let positiveCount = 0;
  let positivePayrollHits = 0;
  let negativeCcThankYouHits = 0;

  dataRows.forEach((r) => {
    const val = parseCurrencyAmount(r[mapping.amountCol]);
    const desc = String(r[mapping.descCol] || "");
    if (Number.isNaN(val) || val === 0) return;
    if (val < 0) {
      negativeCount++;
      if (/\b(PAYMENT\s*-?\s*THANK\s*YOU|PYMT\s*-?\s*THANK|CREDIT\s*BALANCE\s*REFUND)\b/i.test(desc)) {
        negativeCcThankYouHits++;
      }
    } else {
      positiveCount++;
      if (/\b(DIRECT\s*DEP|PAYROLL|PAYCHECK|CHILD\s*SUPP|IN\s*CS\s*DISB|ACH\s*CREDIT|MOBILE\s*DEPOSIT|INTEREST\s*PAID)\b/i.test(desc)) {
        positivePayrollHits++;
      }
    }
  });

  let bankNegativeDebitConvention = true;
  if (accountSignMode === "checking") {
    bankNegativeDebitConvention = true;
  } else if (accountSignMode === "credit_card") {
    bankNegativeDebitConvention = negativeCount > positiveCount && negativeCcThankYouHits === 0;
  } else {
    if (negativeCount === 0) {
      bankNegativeDebitConvention = false;
    } else if (positivePayrollHits > 0) {
      bankNegativeDebitConvention = true;
    } else if (negativeCcThankYouHits > 0 && positiveCount > negativeCount) {
      bankNegativeDebitConvention = false;
    } else {
      bankNegativeDebitConvention = negativeCount >= positiveCount;
    }
  }

  const parsedRows = [];
  let detectedBalance = null;
  let detectedDepositsTotal = 0;
  let detectedRefundsTotal = 0;

  const useSplitColumns =
    mapping.mode === "split" && mapping.debitCol !== -1 && mapping.creditCol !== -1;

  dataRows.forEach((cols, idx) => {
    const isoDate = normalizeDateToIso(cols[mapping.dateCol]);
    const rawDescription = String(cols[mapping.descCol] || "").trim();
    if (!isoDate || !rawDescription) return;

    // Closing Running Balance extractor honoring sort order (CS-5 fix)
    if (mapping.balanceCol !== undefined && mapping.balanceCol !== -1 && cols[mapping.balanceCol] !== undefined) {
      const balVal = parseCurrencyAmount(cols[mapping.balanceCol]);
      if (!Number.isNaN(balVal)) {
        if (
          !detectedBalance ||
          isoDate > detectedBalance.isoDate ||
          (isChronologicalAscending && isoDate === detectedBalance.isoDate)
        ) {
          detectedBalance = { amount: roundCents(balVal), isoDate };
        }
      }
    }

    let amount = NaN;
    let isDepositOrCredit = false;

    if (useSplitColumns) {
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

    if (
      /\b(DIRECT\s*DEP|PAYROLL|PAYCHECK|CHILD\s*SUPP|ACH\s*CREDIT|MOBILE\s*DEPOSIT)\b/i.test(rawDescription) ||
      isInternalTransferDescription(rawDescription)
    ) {
      isDepositOrCredit = true;
    }

    let creditKind = null;
    if (isDepositOrCredit) {
      creditKind = classifyCreditRow(rawDescription);
      if (creditKind === "payroll") {
        detectedDepositsTotal = roundCents(detectedDepositsTotal + amount);
      } else if (creditKind === "refund") {
        detectedRefundsTotal = roundCents(detectedRefundsTotal + amount);
      }
    }

    const catInfo = categorizeStatementDescription(rawDescription, amount, merchantRules);
    const matchedOb = !isDepositOrCredit && !catInfo.isExcludedBusiness
      ? findMatchingObligationForTransaction({ merchant: catInfo.cleanMerchant, description: rawDescription, amount }, obligations)
      : null;

    const recurringInfo =
      !isDepositOrCredit && !catInfo.isExcludedBusiness && !matchedOb
        ? detectRecurringDebitCandidate(rawDescription, amount, existingTransactions, isoDate.slice(0, 7))
        : { isRecurringCandidate: false, recurringReason: null };

    const fpRaw = buildTransactionFingerprint(isoDate, amount, rawDescription);
    const fpClean = buildTransactionFingerprint(isoDate, amount, catInfo.cleanMerchant);
    const billMonthKey = matchedOb ? `${isoDate.slice(0, 7)}|${matchedOb.id}|${Math.round(amount * 100)}` : null;

    const isExactDup =
      existingFingerprints.has(fpRaw) ||
      existingFingerprints.has(fpClean) ||
      batchFingerprints.has(fpRaw) ||
      Boolean(billMonthKey && existingBillMonthSet.has(billMonthKey));

    batchFingerprints.add(fpRaw);

    const shouldSelect = !isDepositOrCredit && !catInfo.isExcludedBusiness && !isExactDup;

    const rawCardCell =
      mapping.cardCol !== undefined && mapping.cardCol !== -1 ? cols[mapping.cardCol] : "";
    const rawMemoCell =
      mapping.memoCol !== undefined && mapping.memoCol !== -1 ? cols[mapping.memoCol] : "";
    const cardLast4 = extractCardLast4(rawCardCell, rawDescription, rawMemoCell);

    parsedRows.push({
      rowIndex: idx + 1,
      isoDate,
      rawDescription,
      cleanMerchant: catInfo.cleanMerchant,
      amount,
      category: matchedOb ? matchedOb.category : catInfo.category,
      cardLast4,
      matchedRule: catInfo.matchedRule,
      matchedBillId: matchedOb ? matchedOb.id : null,
      matchedBillName: matchedOb ? matchedOb.name : null,
      isRecurringCandidate: recurringInfo.isRecurringCandidate,
      recurringReason: recurringInfo.recurringReason,
      isExcludedBusiness: catInfo.isExcludedBusiness,
      isDepositOrCredit,
      creditKind,
      isDuplicate: isExactDup,
      selected: shouldSelect,
      fingerprint: fpRaw
    });
  });

  const detectedCards = Array.from(new Set(parsedRows.map((r) => r.cardLast4).filter(Boolean))).sort();

  const stats = {
    total: parsedRows.length,
    ready: parsedRows.filter((r) => r.selected).length,
    duplicates: parsedRows.filter((r) => r.isDuplicate).length,
    excluded: parsedRows.filter((r) => r.isExcludedBusiness || r.isDepositOrCredit).length,
    detectedDepositsTotal,
    detectedRefundsTotal,
    detectedCards
  };

  return { headers: detected.headers, mapping, rows: parsedRows, stats, detectedBalance };
}
