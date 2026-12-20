/**
 * Hicks Household Baseline Seed Data (Greenfield, IN)
 * Strictly adheres to GEMINI.md household rules, exact Rate/Newrez statement math,
 * and confirmed bi-weekly household income schedules.
 */

export const HOUSEHOLD_MEMBERS = [
  { id: "Jesse", displayName: "Jesse (TheSloth)", role: "Adult" },
  { id: "Laurie", displayName: "Laurie", role: "Adult" },
  { id: "Annabelle", displayName: "Annabelle (16)", role: "Teen" },
  { id: "Natalya", displayName: "Natalya (13)", role: "Teen" }
];

export const HOUSEHOLD_PETS = [
  { name: "Bubba", species: "130-lb Black Lab" },
  { name: "Lylee", species: "Cat" },
  { name: "Dash", species: "Cat" }
];

export const ACTIVE_VEHICLE = "2019 Nissan Rogue";

// Strictly excluded side-hustle/business accounts (GEMINI.md Rule 1)
export const EXCLUDED_BUSINESS_KEYWORDS = [
  "LAYZY LOUNGE",
  "LAYZYLOUNGE",
  "LAYZY GAMER",
  "LAYZYGAMER",
  "L.H. SAUCE",
  "LH SAUCE",
  "LHSAUCE",
  "ARTISAN OUTDOOR",
  "ARTISAN CRAFTSMAN",
  "ARTISANCRAFTSMAN"
];

export function containsExcludedBusinessKeyword(text) {
  const rawUpper = String(text || "").toUpperCase();
  const compact = rawUpper.replace(/[^A-Z0-9]/g, "");
  for (const kw of EXCLUDED_BUSINESS_KEYWORDS) {
    const kwCompact = kw.replace(/[^A-Z0-9]/g, "");
    if (rawUpper.includes(kw) || (kwCompact.length >= 6 && compact.includes(kwCompact))) {
      return kw;
    }
  }
  return null;
}

export const BUDGET_CATEGORIES = [
  "Housing & Utilities",
  "Insurance & Health",
  "Pets (Bubba, Lylee & Dash)",
  "Groceries & Household",
  "Restaurants & Fast Food",
  "Entertainment & Movie Nights",
  "2019 Nissan Rogue Fuel & Maint.",
  "Subscriptions & Streaming",
  "Shopping & Misc.",
  "Home & Hardware",
  "Sinking Funds & Bulk Reserve",
  "Credit Card Paydown"
];

export const QUICK_ADD_MERCHANT_PRESETS = [
  { label: "NineStar", merchant: "NineStar Connect", category: "Housing & Utilities", hint: "Electric / Fiber Internet" },
  { label: "CenterPoint", merchant: "CenterPoint Energy", category: "Housing & Utilities", hint: "Natural Gas" },
  { label: "Chewy", merchant: "Chewy", category: "Pets (Bubba, Lylee & Dash)", defaultAmount: 50.91, hint: "Bubba Vitamins" },
  { label: "Amazon", merchant: "Amazon", category: "Shopping & Misc.", hint: "Retail / Bubba Wet Food ($45)" },
  { label: "Kroger/Meijer", merchant: "Kroger / Meijer", category: "Groceries & Household", hint: "Weekly Family Groceries" },
  { label: "Costco", merchant: "Costco Wholesale", category: "Groceries & Household", hint: "Bulk Pantry & Household" },
  { label: "Gas - Rogue", merchant: "Fuel — 2019 Nissan Rogue", category: "2019 Nissan Rogue Fuel & Maint.", hint: "2019 Nissan Rogue ONLY" },
  { label: "Restaurant", merchant: "Restaurant / Fast Food", category: "Restaurants & Fast Food", hint: "Dining Out & Takeout" },
  { label: "AMC/Cinemark", merchant: "AMC / Cinemark Theatres", category: "Entertainment & Movie Nights", hint: "Family Movie Night" },
  { label: "Home Depot/Menards", merchant: "Home Depot / Menards", category: "Home & Hardware", hint: "Home Upkeep & Repairs" }
];

export function createDefaultBankAccounts() {
  return [
    {
      id: "acct-checking",
      name: "Checking (Main)",
      type: "checking",
      balance: 0,
      updatedDate: "2026-11-27",
      needsVerify: true
    },
    {
      id: "acct-savings",
      name: "Savings",
      type: "savings",
      balance: 0,
      updatedDate: "2026-11-27",
      needsVerify: false
    },
    {
      id: "acct-growth",
      name: "Growth",
      type: "growth",
      balance: 0,
      updatedDate: "2026-11-27",
      needsVerify: false
    }
  ];
}

export function createConfirmedIncomeStreams() {
  return [
    {
      id: "inc-jesse",
      member: "Jesse",
      label: "Jesse Bi-Weekly Net Paycheck",
      amount: 2250.00,
      cadence: "biweekly",
      anchorDate: "2026-11-25",
      isApproximate: true,
      needsVerify: false
    },
    {
      id: "inc-laurie",
      member: "Laurie",
      label: "Laurie Child Support (Bi-Weekly)",
      amount: 758.00,
      cadence: "biweekly",
      anchorDate: "2026-11-24",
      isApproximate: false,
      needsVerify: false
    }
  ];
}

export function normalizeCardLast4(raw) {
  const str = String(raw || "").trim();
  if (!str) return null;
  const digitsOnly = str.replace(/\D/g, "");
  if (digitsOnly.length === 4) return digitsOnly;
  const tailMatch = str.match(/(\d{4})\s*$/);
  return tailMatch ? tailMatch[1] : null;
}

export function getCardDisplayLabel(cardLast4, pncCards = []) {
  const norm = normalizeCardLast4(cardLast4);
  if (!norm) return "Unassigned / ACH";
  const found = (Array.isArray(pncCards) ? pncCards : []).find(
    (c) => normalizeCardLast4(c.last4) === norm
  );
  if (found && String(found.label || "").trim()) {
    return String(found.label).trim();
  }
  return `PNC •••• ${norm}`;
}

export function normalizeAccountId(raw) {
  const str = String(raw || "").trim().toLowerCase();
  if (!str) return "acct-checking";
  if (str === "acct-growth" || str === "growth" || str.includes("growth")) return "acct-growth";
  if (str === "acct-savings" || str === "savings" || str.includes("sav") || str.includes("reserve")) return "acct-savings";
  return "acct-checking";
}

export function getBankAccountLabel(accountId, bankAccounts = []) {
  const norm = normalizeAccountId(accountId);
  const defaults = createDefaultBankAccounts();
  const list = Array.isArray(bankAccounts) && bankAccounts.length ? bankAccounts : defaults;
  const found = list.find((a) => a.id === norm) || defaults.find((a) => a.id === norm);
  return found?.name || "Checking (Main)";
}

export function createDefaultPncCards() {
  return [
    { id: "card-5182", last4: "5182", label: "Jesse •5182", owner: "Jesse", cardType: "debit" },
    { id: "card-8167", last4: "8167", label: "Laurie •8167", owner: "Laurie", cardType: "debit" }
  ];
}

export function createInitialHouseholdSeed() {
  return {
    profile: {
      householdName: "Hicks Household Financial Command Center",
      location: "Greenfield, IN",
      activeVehicle: ACTIVE_VEHICLE,
      bankAccounts: createDefaultBankAccounts(),
      pncCards: createDefaultPncCards(),
      incomeStreams: createConfirmedIncomeStreams(),
      gamification: {
        xpTotal: 0,
        xpByMember: { Jesse: 0, Laurie: 0 },
        streak: 0,
        bestStreak: 0,
        lastCheckinDate: null,
        weekendGraceWeek: null,
        checkinHistory: [],
        taggedTxIds: [],
        onTimeBillKeys: [],
        selectedBadgeByMember: { Jesse: "sloth", Laurie: "spark" },
        celebrationsEnabled: true,
        recentEvents: []
      },
      merchantRules: [],
      mortgage: {
        lender: "Rate",
        paymentMethod: "Draft ACH",
        originalBalance: 205000.00,
        principalBalance: 199472.86,
        monthlyPayment: 1728.32,
        piPayment: 1287.24,
        interestRate: 6.675,
        escrowMonthly: 441.08,
        escrowBalance: 2646.48,
        extraPrincipal: 0,
        lastStatementPayment: {
          dueDate: "2026-11-01",
          effectiveDate: "2026-11-02",
          explanation: "11/01 Cash Receipts — Draft ACH",
          total: 1728.32,
          principal: 175.71,
          interest: 1111.53,
          escrow: 441.08
        }
      },
      settings: {
        bubbaFoodMode: "run_rate", // 'run_rate' ($112.50/mo) | 'per_shipment' ($45.00)
        primeBillingMode: "monthly", // 'monthly' ($14.99) | 'annual' ($139/yr = $11.58/mo)
        costcoTier: "gold", // 'gold' ($65/yr = $5.42/mo) | 'executive' ($130/yr = $10.83/mo)
        incomeSchemaVersion: 2,
        utilitySchemaVersion: 2
      },
      updatedAt: "2026-12-20T17:30:00.000Z"
    },

    obligations: [
      // ==================== HOUSING & UTILITIES ====================
      {
        id: "bill-mortgage",
        name: "Mortgage & Home Insurance (Rate)",
        group: "housing",
        kind: "fixed_bill",
        category: "Housing & Utilities",
        amount: 1728.32,
        dueDay: 1,
        cadence: "monthly",
        autoPay: true,
        autoPayLabel: "Draft ACH",
        matchKeywords: ["NEWREZ", "RATE MORTGAGE", "SHELLPOINT", "GUARANTEED RATE", "MTGE PAYMT", "GUARANTEED PAYMT"],
        icon: "home",
        notes: "$1,287.24 P&I (6.675% APR) + $441.08 Escrow | Prin Bal: $199,649.55",
        needsVerify: false
      },
      {
        id: "bill-ninestar-electric",
        name: "NineStar Connect Electric",
        group: "housing",
        kind: "fixed_bill",
        category: "Housing & Utilities",
        amount: 290.00,
        seasonalMonthlySchedule: {
          1: 290.00, // Verified 12/14/26 bill due 01/05/2027 (1,652 kWh)
          2: 305.00,
          3: 290.00,
          4: 280.00,
          5: 285.00,
          6: 330.00,
          7: 385.00,
          8: 395.00,
          9: 392.00, // Verified Sep 2026 bill (2,402 kWh)
          10: 349.00,
          11: 349.00, // Verified 10/16/26 bill due 11/05/2026 (2,041 kWh)
          12: 295.00  // Verified 11/13/26 bill due 12/05/2026 (1,663 kWh)
        },
        dueDay: 5,
        cadence: "monthly",
        autoPay: false,
        badgeText: "3-Tier TOU Curve",
        matchKeywords: ["NINESTAR CONNECT ELECTRIC", "NINESTAR ELECTRIC"],
        icon: "zap",
        notes: "3-Tier Real-Time TOU (Acct #1216602006) — Jan 5 bill confirmed at $290.00 (1,652 kWh)",
        needsVerify: false
      },
      {
        id: "bill-ninestar-fiber",
        name: "NineStar Connect Fiber Internet",
        group: "housing",
        kind: "fixed_bill",
        category: "Housing & Utilities",
        amount: 109.50,
        dueDay: 17,
        cadence: "monthly",
        autoPay: false,
        matchKeywords: ["NINESTAR CONNECT FIBER", "NINESTAR FIBER"],
        icon: "wifi",
        notes: "High-speed household fiber internet",
        needsVerify: false
      },
      {
        id: "bill-waste-mgmt",
        name: "Waste Management Trash",
        group: "housing",
        kind: "fixed_bill",
        category: "Housing & Utilities",
        amount: 28.48,
        dueDay: 22,
        cadence: "monthly",
        autoPay: true,
        autoPayLabel: "Auto-Pay",
        matchKeywords: ["WASTE MGMT", "WASTE MANAGEMENT"],
        icon: "trash",
        notes: "Residential curbside trash service",
        needsVerify: false
      },
      {
        id: "bill-centerpoint-gas",
        name: "CenterPoint Energy Natural Gas",
        group: "housing",
        kind: "fixed_bill",
        category: "Housing & Utilities",
        amount: 69.19,
        seasonalMonthlySchedule: {
          1: 124.00, // Peak winter (~107 THM @ $1/THM + $17.03 base)
          2: 118.00, // Peak winter (~101 THM)
          3: 78.00,
          4: 42.00,
          5: 17.03,
          6: 17.03,
          7: 17.03,
          8: 17.03,
          9: 17.03,
          10: 17.03, // Verified 09/09-10/08 bill (0 THM)
          11: 20.93, // Verified 10/09-11/06 bill due 11/30 (3.18 THM)
          12: 69.19  // Verified 11/07-12/07 bill due 12/28 (51.99 THM)
        },
        dueDay: 28,
        cadence: "monthly",
        autoPay: false,
        badgeText: "Seasonal HDD Curve",
        isEstimatedEmailBill: true,
        matchKeywords: ["CENTERPOINT", "VECTREN"],
        icon: "flame",
        notes: "Furnace-only gas (Acct #6404449067-6) — $17.03 summer base; Dec bill $69.19 paid 12/19",
        needsVerify: false
      },

      // ==================== INSURANCE & HEALTH ====================
      {
        id: "bill-child-insurance",
        name: "Child's Insurance",
        group: "insurance",
        kind: "fixed_bill",
        category: "Insurance & Health",
        amount: 70.00,
        dueDay: 1,
        cadence: "monthly",
        autoPay: false,
        matchKeywords: ["CHILD'S INSURANCE", "CHILDS INSURANCE", "CHILD INSURANCE"],
        icon: "shield",
        notes: "Monthly coverage for Annabelle & Natalya",
        needsVerify: false
      },
      {
        id: "bill-laurie-insurance",
        name: "Laurie's Insurance",
        group: "insurance",
        kind: "fixed_bill",
        category: "Insurance & Health",
        amount: 353.89,
        dueDay: 1,
        cadence: "monthly",
        autoPay: false,
        effectiveStart: "2027-01-01",
        matchKeywords: ["LAURIE'S INSURANCE", "LAURIES INSURANCE", "LAURIE INSURANCE"],
        icon: "shield",
        notes: "Effective January 1, 2027 — excluded from Nov/Dec 2026 monthly totals",
        needsVerify: false
      },
      {
        id: "sink-rogue-insurance",
        name: "2019 Nissan Rogue Auto Insurance (Conner Insurance)",
        group: "insurance",
        kind: "sinking_fund",
        category: "Insurance & Health",
        amount: 99.33,
        renewalAmount: 596.00,
        sinkingMonthly: 99.33,
        sinkingSaved: 298.00,
        paidThrough: "2027-02-01",
        dueDay: 1,
        cadence: "six_month",
        autoPay: false,
        matchKeywords: ["CONNER INS", "CONNER AGENCY"],
        icon: "car",
        notes: "$596.00 every 6 months — Paid in full through 02/01/2027; accruing $99.33/mo reserve",
        needsVerify: false
      },

      // ==================== PETS (BUBBA, LYLEE & DASH) ====================
      {
        id: "bill-bubba-vitamins",
        name: "Bubba Chewy Vitamins",
        group: "pets",
        kind: "fixed_bill",
        category: "Pets (Bubba, Lylee & Dash)",
        amount: 50.91,
        dueDay: 12,
        cadence: "monthly",
        autoPay: true,
        autoPayLabel: "Auto-Ship",
        matchKeywords: ["CHEWY"],
        icon: "paw",
        notes: "Chewy monthly supplement auto-ship for Bubba (130-lb Black Lab)",
        needsVerify: false
      },
      {
        id: "bill-bubba-wet-food",
        name: "Bubba Amazon Wet Food Subscription",
        group: "pets",
        kind: "fixed_bill",
        category: "Pets (Bubba, Lylee & Dash)",
        amount: 112.50,
        runRateAmount: 112.50,
        perShipmentAmount: 45.00,
        packPrice: 45.00,
        packCans: 12,
        cansPerDay: 1,
        dueDay: 15,
        cadence: "run_rate",
        autoPay: true,
        autoPayLabel: "Subscribe & Save",
        isBubbaWetFood: true,
        matchKeywords: ["BUBBA WET FOOD", "AMAZON (BUBBA WET FOOD"],
        icon: "paw",
        notes: "$45.00 per 12-pack @ 1 can/day = $112.50/mo 30-day run-rate",
        needsVerify: false
      },
      {
        id: "bill-cats-wet-food",
        name: "Lylee & Dash Cat Food",
        group: "pets",
        kind: "fixed_bill",
        category: "Pets (Bubba, Lylee & Dash)",
        amount: 31.25,
        packPrice: 25.00,
        packCans: 24,
        cansPerDay: 1,
        dueDay: 18,
        cadence: "run_rate",
        autoPay: true,
        autoPayLabel: "Run-Rate",
        matchKeywords: ["CAT FOOD", "LYLEE & DASH", "DASH CAT"],
        icon: "paw",
        notes: "$25.00 per 24-pack (3oz cans) @ 1 can/day = $31.25/mo 30-day run-rate",
        needsVerify: false
      },

      // ==================== SUBSCRIPTIONS (VERIFY AMOUNT) ====================
      {
        id: "sub-amazon-prime",
        name: "Amazon Prime",
        group: "subscriptions",
        kind: "fixed_bill",
        category: "Subscriptions & Streaming",
        amount: 14.99,
        annualAmount: 139.00,
        dueDay: 14,
        cadence: "monthly",
        autoPay: true,
        autoPayLabel: "Auto-Pay",
        isPrimeToggleable: true,
        matchKeywords: ["AMAZON PRIME", "AMZN PRIME"],
        icon: "sparkles",
        notes: "Toggle Monthly ($14.99) or Annual ($139/yr = $11.58/mo)",
        needsVerify: true
      },

      // ==================== SINKING FUNDS & PAYDOWN (VERIFY AMOUNT) ====================
      {
        id: "sink-costco",
        name: "Costco Membership",
        group: "sinking",
        kind: "sinking_fund",
        category: "Sinking Funds & Bulk Reserve",
        amount: 5.42,
        sinkingMonthly: 5.42,
        renewalAmount: 65.00,
        goldAnnualAmount: 65.00,
        execAnnualAmount: 130.00,
        sinkingSaved: 32.50,
        cadence: "annual",
        isCostcoToggleable: true,
        matchKeywords: ["COSTCO MEMBERSHIP", "COSTCO RENEWAL"],
        icon: "piggy",
        notes: "Annual membership reserve ($65/yr Gold Star or $130/yr Executive)",
        needsVerify: true
      },
      {
        id: "sink-bulk-beef",
        name: "Vansickle-Leonhard Bulk Beef Sinking Fund",
        group: "sinking",
        kind: "sinking_fund",
        category: "Sinking Funds & Bulk Reserve",
        amount: 75.00,
        sinkingMonthly: 75.00,
        renewalAmount: 900.00,
        sinkingSaved: 225.00,
        cadence: "sinking",
        matchKeywords: ["VANSICKLE", "LEONHARD"],
        icon: "piggy",
        notes: "Monthly chest freezer reserve for quarter/half cow restock",
        needsVerify: true
      },
      {
        id: "sink-cc-paydown",
        name: "Credit Card / Discretionary Paydown (Capital One / Best Buy)",
        group: "sinking",
        kind: "sinking_fund",
        category: "Credit Card Paydown",
        amount: 200.00,
        sinkingMonthly: 200.00,
        targetBalance: 1800.00,
        sinkingSaved: 0,
        dueDay: 25,
        isCashOutflowSinking: true,
        cadence: "monthly",
        matchKeywords: ["CAPITAL ONE", "BEST BUY PMT", "BEST BUY CARD", "BEST BUY AUTOPAY", "BEST BUY PYMT", "CITI BEST BUY"],
        icon: "wallet",
        notes: "Monthly paydown target for Capital One / Best Buy balances",
        needsVerify: true
      },
      {
        id: "sink-pet-vet",
        name: "Pet Vet & Preventatives Buffer (Bubba, Lylee & Dash)",
        group: "sinking",
        kind: "sinking_fund",
        category: "Pets (Bubba, Lylee & Dash)",
        amount: 35.00,
        sinkingMonthly: 35.00,
        renewalAmount: 420.00,
        sinkingSaved: 105.00,
        cadence: "sinking",
        matchKeywords: ["VETERINARY", "VETERINARIAN", "ANIMAL HOSP", "ANIMAL CLINIC", "PET VET", "HEARTWORM", "SIMPARICA", "NEXGARD"],
        icon: "paw",
        notes: "Configurable annual vet visit & heartworm/flea buffer beyond $194.66/mo food baseline",
        needsVerify: true
      },

      // ==================== VARIABLE BUDGET CAPS ====================
      {
        id: "cap-groceries",
        name: "Groceries & Household",
        group: "caps",
        kind: "budget_cap",
        category: "Groceries & Household",
        amount: 1200.00,
        sliderMin: 400,
        sliderMax: 2200,
        sliderStep: 25,
        icon: "receipt",
        notes: "4-person household cap (~$276.92/wk at Kroger, Meijer, Costco)",
        needsVerify: true
      },
      {
        id: "cap-rogue-fuel",
        name: "2019 Nissan Rogue Fuel & Maintenance",
        group: "caps",
        kind: "budget_cap",
        category: "2019 Nissan Rogue Fuel & Maint.",
        amount: 220.00,
        sliderMin: 80,
        sliderMax: 600,
        sliderStep: 10,
        icon: "car",
        notes: "Fuel, oil changes & tire care for 2019 Nissan Rogue ONLY",
        needsVerify: true
      },
      {
        id: "cap-dining-movies",
        name: "Restaurants & Fast Food",
        group: "caps",
        kind: "budget_cap",
        category: "Restaurants & Fast Food",
        amount: 180.00,
        sliderMin: 50,
        sliderMax: 600,
        sliderStep: 10,
        icon: "sparkles",
        notes: "Family restaurants, fast food, coffee & takeout",
        needsVerify: true
      },
      {
        id: "cap-home-hardware",
        name: "Home & Hardware (Home Depot / Menards)",
        group: "caps",
        kind: "budget_cap",
        category: "Home & Hardware",
        amount: 100.00,
        sliderMin: 0,
        sliderMax: 500,
        sliderStep: 10,
        icon: "home",
        notes: "Seasonal filters, lawn, and Greenfield home upkeep",
        needsVerify: true
      }
    ],

    // Pre-seed confirmed Rate mortgage & verified NineStar + CenterPoint statements
    billStatuses: {
      "2026-11_bill-mortgage": {
        monthKey: "2026-11",
        billId: "bill-mortgage",
        status: "paid",
        paidAmount: 1728.32,
        paidAt: "2026-11-02",
        paidBy: "Jesse",
        transactionId: "tx-seed-mortgage-2026-11",
        notes: "Applied Nov 2, 2026 — Draft ACH ($175.71 Prin / $1,111.53 Int / $441.08 Escrow)"
      },
      "2026-11_bill-ninestar-electric": {
        monthKey: "2026-11",
        billId: "bill-ninestar-electric",
        status: "paid",
        paidAmount: 349.00,
        statementOverrideAmount: 349.00,
        paidAt: "2026-11-05",
        paidBy: "Jesse",
        transactionId: "tx-seed-ninestar-2026-11",
        notes: "Verified NineStar statement (2,041 kWh, 09/09–10/09) — Paid"
      },
      "2026-11_bill-centerpoint-gas": {
        monthKey: "2026-11",
        billId: "bill-centerpoint-gas",
        status: "paid",
        paidAmount: 20.93,
        statementOverrideAmount: 20.93,
        paidAt: "2026-11-14",
        paidBy: "Jesse",
        transactionId: "tx-seed-centerpoint-2026-11",
        notes: "Verified CenterPoint statement (3.18 THM) — Paid 11/14/2026"
      },
      "2026-12_bill-mortgage": {
        monthKey: "2026-12",
        billId: "bill-mortgage",
        status: "paid",
        paidAmount: 1728.32,
        paidAt: "2026-12-01",
        paidBy: "Jesse",
        transactionId: "tx-seed-mortgage-2026-12",
        appliedPrincipalDelta: 176.69,
        appliedEscrowDelta: 441.08,
        notes: "Confirmed paid 12/01/2026 — Draft ACH ($176.69 Prin / $1,110.55 Int / $441.08 Escrow)"
      },
      "2026-12_bill-ninestar-electric": {
        monthKey: "2026-12",
        billId: "bill-ninestar-electric",
        status: "paid",
        paidAmount: 295.00,
        statementOverrideAmount: 295.00,
        paidAt: "2026-12-05",
        paidBy: "Jesse",
        transactionId: "tx-seed-ninestar-2026-12",
        notes: "Verified NineStar statement (1,663 kWh, 10/09–11/09) — Paid"
      },
      "2026-12_bill-centerpoint-gas": {
        monthKey: "2026-12",
        billId: "bill-centerpoint-gas",
        status: "paid",
        paidAmount: 69.19,
        statementOverrideAmount: 69.19,
        paidAt: "2026-12-19",
        paidBy: "Jesse",
        transactionId: "tx-seed-centerpoint-2026-12",
        notes: "Verified CenterPoint statement (51.99 THM, due 12/28) — Paid 12/19/2026"
      },
      "2027-01_bill-ninestar-electric": {
        monthKey: "2027-01",
        billId: "bill-ninestar-electric",
        status: "pending",
        statementOverrideAmount: 290.00,
        notes: "Verified 12/14/2026 NineStar statement (1,652 kWh, 11/09–12/09) — Due 01/05/2027"
      }
    },

    transactions: [
      {
        id: "tx-seed-centerpoint-2026-12",
        date: "2026-12-19",
        merchant: "CenterPoint Energy Natural Gas",
        description: "CenterPoint Energy Natural Gas (2026-12 — 51.99 THM)",
        amount: 69.19,
        category: "Housing & Utilities",
        loggedBy: "Jesse",
        source: "bill_pay",
        linkedBillId: "bill-centerpoint-gas",
        notes: "11/07–12/07 statement (due 12/28/2026) — Paid 12/19/2026",
        fingerprint: "2026-12-19|6919|CENTERPOINTENERGYNATURAL",
        createdAt: "2026-12-19T15:00:00.000Z"
      },
      {
        id: "tx-seed-ninestar-2026-12",
        date: "2026-12-05",
        merchant: "NineStar Connect Electric",
        description: "NineStar Connect Electric (2026-12 — 1,663 kWh)",
        amount: 295.00,
        category: "Housing & Utilities",
        loggedBy: "Jesse",
        source: "bill_pay",
        linkedBillId: "bill-ninestar-electric",
        notes: "10/09–11/09 statement (1,663 kWh) — Paid",
        fingerprint: "2026-12-05|29500|NINESTARCONNECTELECTRIC",
        createdAt: "2026-12-05T12:00:00.000Z"
      },
      {
        id: "tx-seed-mortgage-2026-12",
        date: "2026-12-01",
        merchant: "Rate Mortgage",
        description: "Rate Mortgage (2026-12 — Draft ACH)",
        amount: 1728.32,
        category: "Housing & Utilities",
        loggedBy: "Jesse",
        source: "bill_pay",
        linkedBillId: "bill-mortgage",
        notes: "Confirmed paid 12/01/2026 — Draft ACH",
        fingerprint: "2026-12-01|172832|RATEMORTGAGE",
        createdAt: "2026-12-01T09:00:00.000Z"
      },
      {
        id: "tx-seed-centerpoint-2026-11",
        date: "2026-11-14",
        merchant: "CenterPoint Energy Natural Gas",
        description: "CenterPoint Energy Natural Gas (2026-11 — 3.18 THM)",
        amount: 20.93,
        category: "Housing & Utilities",
        loggedBy: "Jesse",
        source: "bill_pay",
        linkedBillId: "bill-centerpoint-gas",
        notes: "10/09–11/06 statement (3.18 THM) — Paid 11/14/2026",
        fingerprint: "2026-11-14|2093|CENTERPOINTENERGYNATURAL",
        createdAt: "2026-11-14T12:00:00.000Z"
      },
      {
        id: "tx-seed-ninestar-2026-11",
        date: "2026-11-05",
        merchant: "NineStar Connect Electric",
        description: "NineStar Connect Electric (2026-11 — 2,041 kWh)",
        amount: 349.00,
        category: "Housing & Utilities",
        loggedBy: "Jesse",
        source: "bill_pay",
        linkedBillId: "bill-ninestar-electric",
        notes: "09/09–10/09 statement (2,041 kWh) — Paid",
        fingerprint: "2026-11-05|34900|NINESTARCONNECTELECTRIC",
        createdAt: "2026-11-05T12:00:00.000Z"
      },
      {
        id: "tx-seed-mortgage-2026-11",
        date: "2026-11-02",
        merchant: "Rate Mortgage",
        description: "11/01 Cash Receipts — Draft ACH",
        amount: 1728.32,
        category: "Housing & Utilities",
        loggedBy: "Jesse",
        source: "bill_pay",
        linkedBillId: "bill-mortgage",
        notes: "Principal $175.71 | Interest $1,111.53 | Escrow $441.08",
        fingerprint: "2026-11-02|172832|RATENEWREZMORTGAGE",
        createdAt: "2026-11-02T09:00:00.000Z"
      }
    ]
  };
}
