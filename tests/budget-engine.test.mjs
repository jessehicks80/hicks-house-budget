import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createInitialHouseholdSeed, containsExcludedBusinessKeyword } from "../js/seed-data.js";
import {
  resolveHouseholdMemberByEmail,
  isAuthorizedHouseholdEmail
} from "../firebase-config.js";
import {
  roundCents,
  calculatePetConsumption,
  calculateMortgageProjection,
  computeMonthlySummary,
  parseCenterPointEmailStatement,
  findMatchingObligationForTransaction
} from "../js/scheduler.js";
import { analyzeCsvStatement, decipherCsvAccount, extractCardLast4 } from "../js/csv-importer.js";
import { mapSimplefinPayloadToHousehold } from "../js/simplefin-sync.js";
import {
  createDefaultGamificationState,
  applyDailyCheckin,
  applyInboxTagReward,
  applyBillOnTimeReward,
  getUnlockedPerks,
  computeNoSpendPunchCard
} from "../js/rewards.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("Symmetric roundCents handles positive and negative half-cents accurately (FA-3)", () => {
  assert.equal(roundCents(1.005), 1.01);
  assert.equal(roundCents(-1.005), -1.01);
  assert.equal(roundCents(0), 0);
});

test("Confirmed Bi-Weekly Income Schedule ($2,250 Jesse 11/25 & $758 Laurie Child Support 11/24)", () => {
  const seed = createInitialHouseholdSeed();

  // Nov 2026: Laurie 11/10 & 11/24 ($1,516) + Jesse 11/11 & 11/25 ($4,500) = $6,016.00
  const nov = computeMonthlySummary(seed, "2026-11", "2026-11-27");
  assert.equal(nov.monthlyIncome, 6016.00);
  assert.equal(nov.isBonusPaycheckMonth, false);
  assert.equal(nov.paydayEvents.length, 4);
  // As of 11/27/2026, all 4 Nov deposits have already landed -> $0 remaining in Nov
  assert.equal(nov.remainingPaychecksInMonth, 0);

  // March 2027: 3-Paycheck Bonus Month! Laurie (3/2, 3/16, 3/30 = $2,274) + Jesse (3/3, 3/17, 3/31 = $6,750) = $9,024.00
  const mar27 = computeMonthlySummary(seed, "2027-03", "2027-03-01");
  assert.equal(mar27.monthlyIncome, 9024.00);
  assert.equal(mar27.isBonusPaycheckMonth, true);
  assert.equal(mar27.paydayEvents.length, 6);
});

test("GEMINI.md Pet Consumption Math equals exact $194.66/mo baseline & toggles cleanly", () => {
  const seed = createInitialHouseholdSeed();

  const runRateStats = calculatePetConsumption({ bubbaFoodMode: "run_rate" }, seed.obligations);
  assert.equal(runRateStats.bubbaRunRate, 112.50);
  assert.equal(runRateStats.chewyMonthly, 50.91);
  assert.equal(runRateStats.catsRunRate, 31.25);
  assert.equal(runRateStats.baselineRunRateTotal, 194.66);
  assert.equal(runRateStats.activeFoodAndSupplements, 194.66);

  const perShipmentStats = calculatePetConsumption({ bubbaFoodMode: "per_shipment" }, seed.obligations);
  assert.equal(perShipmentStats.bubbaEffective, 45.00);
  assert.equal(perShipmentStats.activeFoodAndSupplements, 127.16);
});

test("Laurie's Insurance ($353.89) is Upcoming ($0) in Nov/Dec 2026 and activates Jan 1, 2027", () => {
  const seed = createInitialHouseholdSeed();

  const novSummary = computeMonthlySummary(seed, "2026-11", "2026-11-27");
  const laurieNov = novSummary.fixedBills.find((b) => b.id === "bill-laurie-insurance");
  assert.equal(laurieNov.isBeforeEffectiveStart, true);
  assert.equal(laurieNov.effectiveAmount, 0);
  assert.equal(laurieNov.alert.label, "Upcoming Jan 1");

  const decSummary = computeMonthlySummary(seed, "2026-12", "2026-11-27");
  const janSummary = computeMonthlySummary(seed, "2027-01", "2026-12-20");
  const laurieJan = janSummary.fixedBills.find((b) => b.id === "bill-laurie-insurance");
  assert.equal(laurieJan.isBeforeEffectiveStart, false);
  assert.equal(laurieJan.effectiveAmount, 353.89);
  // Jan Fixed Bills steps up by Laurie's $353.89 + seasonal utility curve delta ($290+$124 vs $295+$69.19 = +$49.81) = +$403.70
  assert.equal(roundCents(janSummary.fixedBillsTotal - decSummary.fixedBillsTotal), 403.70);
});

test("2019 Nissan Rogue Auto Insurance reserves $99.33/mo and triggers $596.00 renewal in Feb 2027 (SB-1)", () => {
  const seed = createInitialHouseholdSeed();
  const novSummary = computeMonthlySummary(seed, "2026-11", "2026-11-27");
  const rogueNov = novSummary.sinkingFunds.find((s) => s.id === "sink-rogue-insurance");
  assert.equal(rogueNov.effectiveAmount, 99.33);
  assert.equal(rogueNov.isRenewalMonth, false);
  assert.equal(rogueNov.alert.label, "Paid Through 02/01/2027");

  const febSummary = computeMonthlySummary(seed, "2027-02", "2027-02-01");
  const rogueFeb = febSummary.sinkingFunds.find((s) => s.id === "sink-rogue-insurance");
  assert.equal(rogueFeb.isRenewalMonth, true);
  assert.equal(rogueFeb.renewalCashDue, 596.00);
  // Seeded sinkingSaved is $298.00 -> uncovered cash due = $298.00
  assert.equal(rogueFeb.uncoveredRenewalCash, 298.00);
});

test("Rate / Newrez Mortgage Amortization matches exact 6.675% APR statement math", () => {
  const seed = createInitialHouseholdSeed();
  const nov2Mortgage = { ...seed.profile.mortgage, principalBalance: 199649.55, escrowBalance: 2205.40 };
  const proj = calculateMortgageProjection(nov2Mortgage, "2026-11-27");

  assert.equal(proj.balance, 199649.55);
  assert.equal(proj.escrowMonthly, 441.08);
  assert.equal(proj.escrowBalance, 2205.40);
  assert.equal(proj.nextMonthInterest, 1110.55);
  assert.equal(proj.nextMonthBasePrincipal, 176.69);

  // Seed reflects pre-marked Dec 1, 2026 payment
  assert.equal(seed.profile.mortgage.principalBalance, 199472.86);
  assert.equal(seed.profile.mortgage.escrowBalance, 2646.48);

  const withExtra = calculateMortgageProjection({ ...seed.profile.mortgage, extraPrincipal: 150 }, "2026-11-27");
  assert.ok(withExtra.monthsSaved > 0);
  assert.ok(withExtra.interestSaved > 10000);
});

test("CenterPoint Energy email statement parser extracts winter bill amount & due date", () => {
  const sampleEmail = `
    CenterPoint Energy Indiana Natural Gas Billing Notification
    Service Address: Greenfield, IN
    Total Amount Due: $164.82
    Payment Due Date: 12/30/2026
  `;
  const parsed = parseCenterPointEmailStatement(sampleEmail, 2026);
  assert.equal(parsed.amount, 164.82);
  assert.equal(parsed.dueDate, "2026-12-30");
});

test("Smart CSV Importer categorizes Greenfield merchants, skips duplicates, and blocks side-hustle scope", () => {
  const seed = createInitialHouseholdSeed();
  const csvPath = path.join(__dirname, "..", "sample-data", "hicks-sample-statement.csv");
  const csvText = fs.readFileSync(csvPath, "utf8");

  const result = analyzeCsvStatement(csvText, seed.transactions, null, seed.obligations);
  assert.equal(result.rows.length, 15);

  const mortgageRow = result.rows.find((r) => r.rawDescription.includes("NEWREZ"));
  assert.equal(mortgageRow.isDuplicate, true);
  assert.equal(mortgageRow.selected, false);

  const meijerRows = result.rows.filter((r) => r.rawDescription.includes("MEIJER"));
  assert.equal(meijerRows.length, 2);
  assert.equal(meijerRows[0].isDuplicate, false);
  assert.equal(meijerRows[1].isDuplicate, true);

  const bizRow = result.rows.find((r) => r.rawDescription.includes("LAYZY LOUNGE"));
  assert.equal(bizRow.isExcludedBusiness, true);
  assert.equal(bizRow.selected, false);
  assert.ok(containsExcludedBusinessKeyword("LAYZYLOUNGE LLC"));
  assert.ok(containsExcludedBusinessKeyword("ARTISAN CRAFTSMAN"));

  const nineElec = result.rows.find((r) => r.rawDescription.includes("ELECTRIC"));
  const nineFiber = result.rows.find((r) => r.rawDescription.includes("FIBER"));
  assert.equal(nineElec.cleanMerchant, "NineStar Connect Electric");
  assert.equal(nineElec.matchedBillId, "bill-ninestar-electric");
  assert.equal(nineFiber.cleanMerchant, "NineStar Connect Fiber Internet");
});

test("Hardened CSV Importer prevents ONLINE PAYMENT inversion (CS-1) & mid-field quote drops (CS-3)", () => {
  const reproCsv = [
    "Date,Description,Amount",
    "2026-11-02,NEWREZ MORTGAGE,-1728.32",
    "2026-11-15,CAPITAL ONE ONLINE PAYMENT,-500.00",
    '2026-11-20,JOES 12" PIZZA GREENFIELD,-34.50'
  ].join("\n");

  const parsed = analyzeCsvStatement(reproCsv, []);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.stats.ready, 3);
  assert.equal(parsed.stats.detectedDepositsTotal, 0);
  assert.equal(parsed.rows[2].amount, 34.50);
});

test("Google Sign-In Allowlist strictly authorizes Jesse & Laurie and rejects all other accounts", () => {
  assert.equal(isAuthorizedHouseholdEmail("jessehicks80@gmail.com"), true);
  assert.equal(resolveHouseholdMemberByEmail("JESSEHICKS80@GMAIL.COM"), "Jesse");
  assert.equal(isAuthorizedHouseholdEmail("lauriejennifer2@gmail.com"), true);
  assert.equal(resolveHouseholdMemberByEmail("  LaurieJennifer2@gmail.com "), "Laurie");
  assert.equal(isAuthorizedHouseholdEmail("someoneelse@gmail.com"), false);
});

test("Separated Spendable Checking EOM vs Protected Savings & Chronological CSV Running Balance (EP-1, CS-5)", () => {
  const seed = createInitialHouseholdSeed();
  seed.profile.bankAccounts = [
    { id: "acct-checking", name: "Primary Household Checking", type: "checking", balance: 3500.00, updatedDate: "2026-11-27", needsVerify: false },
    { id: "acct-savings", name: "Household Savings / Reserve", type: "savings", balance: 1000.00, updatedDate: "2026-11-27", needsVerify: false }
  ];

  const novSummary = computeMonthlySummary(seed, "2026-11", "2026-11-27");
  assert.equal(novSummary.checkingBalance, 3500.00);
  assert.equal(novSummary.savingsBalance, 1000.00);
  assert.equal(novSummary.totalBankBalance, 4500.00);
  // Unpaid Fixed Bills = $850.63 + Unpaid Cash Sinking (CC Paydown $200.00) = $1,050.63
  // Spendable Checking EOM = $3,500.00 - $1,050.63 = $2,449.37 (Savings $1,000 NOT commingled!)
  // Nov 2026 has Mortgage ($1,728.32), NineStar Electric ($349.00), and CenterPoint Gas ($20.93) pre-marked Paid!
  assert.equal(novSummary.projectedCheckingEom, 2882.37);
  assert.equal(novSummary.projectedEomBankBalance, 3882.37);

  // Chronological oldest->newest CSV with two same-day rows on 11-24 -> picks LAST closing balance ($4,800.00)
  const csvAscending = [
    "Date,Description,Amount,Running Balance",
    "2026-11-24,IN CHILD SUPP DEPOSIT,758.00,4978.30",
    "2026-11-24,KROGER #0912 GREENFIELD,-178.30,4800.00"
  ].join("\n");

  const parsed = analyzeCsvStatement(csvAscending, []);
  assert.equal(parsed.detectedBalance.amount, 4800.00);
  assert.equal(parsed.detectedBalance.isoDate, "2026-11-24");
  assert.equal(parsed.stats.detectedDepositsTotal, 758.00);
});

test("PNC Card Number Extraction (Column + Description/Memo) & Spend Breakdown Rollup", () => {
  const pncCsvWithCol = [
    "Transaction Date,Description,Amount,Card Number",
    "2026-11-10,KROGER #0912 GREENFIELD IN,-120.00,XXXX-XXXX-XXXX-1234",
    "2026-11-12,MEIJER #238 CUMBERLAND IN,-80.00,****5678",
    "2026-11-15,SPEEDWAY 06142 DEBIT CARD #1234,-45.50,"
  ].join("\n");

  const parsed = analyzeCsvStatement(pncCsvWithCol, []);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].cardLast4, "1234");
  assert.equal(parsed.rows[1].cardLast4, "5678");
  assert.equal(parsed.rows[2].cardLast4, "1234");
  assert.deepEqual(parsed.stats.detectedCards, ["1234", "5678"]);

  const seed = createInitialHouseholdSeed();
  seed.profile.pncCards = [
    { id: "card-1234", last4: "1234", label: "Jesse Debit •1234", owner: "Jesse", cardType: "debit" },
    { id: "card-5678", last4: "5678", label: "Laurie •5678", owner: "Laurie", cardType: "debit" }
  ];
  seed.transactions = [
    { id: "t1", date: "2026-11-10", merchant: "Kroger", amount: 120.00, category: "Groceries & Household", cardLast4: "1234" },
    { id: "t2", date: "2026-11-12", merchant: "Meijer", amount: 80.00, category: "Groceries & Household", cardLast4: "5678" },
    { id: "t3", date: "2026-11-15", merchant: "Speedway", amount: 45.50, category: "2019 Nissan Rogue Fuel & Maint.", cardLast4: "1234" },
    { id: "t4", date: "2026-11-18", merchant: "NineStar", amount: 54.50, category: "Housing & Utilities", cardLast4: null }
  ];

  const summary = computeMonthlySummary(seed, "2026-11", "2026-11-27");
  assert.equal(summary.totalTrackedSpend, 300.00);
  assert.equal(summary.spendByCard.length, 3);
  assert.equal(summary.spendByCard[0].label, "Jesse Debit •1234");
  assert.equal(summary.spendByCard[0].total, 165.50);
  assert.equal(summary.spendByCard[0].count, 2);
  assert.equal(summary.spendByCard[1].label, "Laurie •5678");
  assert.equal(summary.spendByCard[1].total, 80.00);
  assert.equal(summary.spendByCard[2].cardKey, "UNASSIGNED");
  assert.equal(summary.spendByCard[2].total, 54.50);
});

test("Checking (Main), Savings, and Growth 3-Account Tracking & EOM Isolation", () => {
  const seed = createInitialHouseholdSeed();
  assert.equal(seed.profile.bankAccounts.length, 3);
  assert.deepEqual(
    seed.profile.bankAccounts.map((a) => a.id),
    ["acct-checking", "acct-savings", "acct-growth"]
  );

  seed.profile.bankAccounts = [
    { id: "acct-checking", name: "Checking (Main)", type: "checking", balance: 1500.00, updatedDate: "2026-11-27", needsVerify: false },
    { id: "acct-savings", name: "Savings", type: "savings", balance: 2500.00, updatedDate: "2026-11-27", needsVerify: false },
    { id: "acct-growth", name: "Growth", type: "growth", balance: 5000.00, updatedDate: "2026-11-27", needsVerify: false }
  ];
  seed.billStatuses = {};
  // Mark all obligations paid so only post-snapshot Checking receipts affect EOM
  seed.obligations.forEach((ob) => {
    seed.billStatuses[`2026-11_${ob.id}`] = { status: "paid", monthKey: "2026-11", billId: ob.id };
  });
  seed.transactions = [
    { id: "chk-1", date: "2026-11-28", merchant: "Kroger", amount: 100.00, category: "Groceries & Household", accountId: "acct-checking" },
    { id: "sav-1", date: "2026-11-28", merchant: "Savings Transfer", amount: 250.00, category: "Sinking Funds & Bulk Reserve", accountId: "acct-savings" },
    { id: "gro-1", date: "2026-11-28", merchant: "Growth Transfer", amount: 400.00, category: "Sinking Funds & Bulk Reserve", accountId: "acct-growth" }
  ];

  const summary = computeMonthlySummary(seed, "2026-11", "2026-11-27");
  assert.equal(summary.checkingBalance, 1500.00);
  assert.equal(summary.savingsOnlyBalance, 2500.00);
  assert.equal(summary.growthBalance, 5000.00);
  assert.equal(summary.savingsBalance, 7500.00);
  assert.equal(summary.totalBankBalance, 9000.00);
  // Only the $100 Checking (Main) receipt reduces projectedCheckingEom, not Savings/Growth!
  assert.equal(summary.projectedCheckingEom, 1400.00);
  assert.equal(summary.projectedEomBankBalance, 8900.00);
});

test("Batch CSV Account Deciphering (Filename & Content Cues for Checking, Savings, Growth)", () => {
  assert.equal(decipherCsvAccount("PNC_Spend_Checking_Nov.csv", ""), "acct-checking");
  assert.equal(decipherCsvAccount("VirtualWallet_Reserve_Savings.csv", ""), "acct-savings");
  assert.equal(decipherCsvAccount("PNC_Growth_2026.csv", ""), "acct-growth");
  assert.equal(
    decipherCsvAccount("accountActivityExport.csv", "Account Name: Virtual Wallet Growth\nDate,Description,Amount,Balance\n11/28/2026,Interest,12.50,5012.50"),
    "acct-growth"
  );
  assert.equal(
    decipherCsvAccount("export(1).csv", "Account: Household Savings Reserve\nDate,Description,Amount,Balance\n11/28/2026,Transfer,100.00,2600.00"),
    "acct-savings"
  );
  assert.equal(
    decipherCsvAccount("export(2).csv", "Date,Description,Amount,Balance\n11/28/2026,DEBIT CARD PURCHASE KROGER,-45.20,1454.80"),
    "acct-checking"
  );
});

test("SimpleFIN Bridge 3-Account Mapper (Checking, Savings, Growth + Dedupe + Scope Guard)", () => {
  const samplePayload = {
    errors: [],
    accounts: [
      {
        id: "sf-spend",
        name: "Virtual Wallet Spend",
        org: { name: "PNC Bank" },
        balance: "2150.45",
        "balance-date": 1796000000,
        transactions: [
          { id: "tx1", posted: 1795900000, amount: "-84.20", description: "DEBIT CARD PURCHASE KROGER CARD 1234" },
          { id: "tx2", posted: 1795900000, amount: "-40.00", description: "LAYZY LOUNGE MERCH" },
          { id: "tx3", posted: 1795900000, amount: "2250.00", description: "PAYROLL DIRECT DEPOSIT" }
        ]
      },
      {
        id: "sf-res",
        name: "Virtual Wallet Reserve Savings",
        org: { name: "PNC Bank" },
        balance: "3100.00",
        "balance-date": 1796000000,
        transactions: []
      },
      {
        id: "sf-gro",
        name: "Virtual Wallet Growth",
        org: { name: "PNC Bank" },
        balance: "6400.00",
        "balance-date": 1796000000,
        transactions: []
      }
    ]
  };

  const mapped = mapSimplefinPayloadToHousehold(samplePayload, [
    { id: "existing", simplefinTxId: "sf-sf-spend-dup", date: "2026-11-01", amount: 10, merchant: "Test" }
  ]);

  assert.equal(mapped.matchedAccounts.length, 3);
  assert.equal(mapped.matchedAccounts[0].targetAccountId, "acct-checking");
  assert.equal(mapped.matchedAccounts[0].balance, 2150.45);
  assert.equal(mapped.matchedAccounts[1].targetAccountId, "acct-savings");
  assert.equal(mapped.matchedAccounts[1].balance, 3100.00);
  assert.equal(mapped.matchedAccounts[2].targetAccountId, "acct-growth");
  assert.equal(mapped.matchedAccounts[2].balance, 6400.00);
  assert.equal(mapped.parsedTransactions.length, 1);
  assert.equal(mapped.parsedTransactions[0].category, "Groceries & Household");
  assert.equal(mapped.parsedTransactions[0].cleanMerchant, "KROGER");
  assert.equal(mapped.parsedTransactions[0].cardLast4, "1234");
  assert.equal(mapped.parsedTransactions[0].accountId, "acct-checking");
  assert.equal(mapped.excludedCount, 1); // Layzy Lounge blocked

  // Verify pending=true transactions reduce availableBalance when available-balance is omitted,
  // and explicit available-balance takes precedence when provided
  const pendingPayload = {
    accounts: [
      {
        id: "sf-1",
        name: "Checking (Main)",
        balance: "1000.00",
        transactions: [
          { id: "p1", pending: true, amount: "-125.50", description: "PENDING KROGER" }
        ]
      },
      {
        id: "sf-2",
        name: "Virtual Wallet Spend",
        balance: "2000.00",
        "available-balance": "1850.25",
        transactions: []
      }
    ]
  };
  const pendingMapped = mapSimplefinPayloadToHousehold(pendingPayload, []);
  assert.equal(pendingMapped.matchedAccounts[0].availableBalance, 874.50);
  assert.equal(pendingMapped.matchedAccounts[0].ledgerBalance, 1000.00);
  assert.equal(pendingMapped.matchedAccounts[1].availableBalance, 1850.25);
});

test("Audit Fixes: Internal Transfers Excluded, Positive absAmt Rules, & Recurring Debit Detection", () => {
  const seed = createInitialHouseholdSeed();
  const payload = {
    accounts: [
      {
        id: "sf-chk",
        name: "Virtual Wallet Spend",
        balance: "2000.00",
        transactions: [
          { id: "t-xfer", posted: 1795900000, amount: "-500.00", description: "ONLINE TRANSFER TO SAVINGS XXXXX1234" },
          { id: "t-fiber", posted: 1795900000, amount: "-109.50", description: "NINESTAR CONNECT" },
          { id: "t-sub", posted: 1795900000, amount: "-15.99", description: "RECURRING DEBIT NETFLIX.COM" }
        ]
      },
      {
        id: "sf-ign",
        name: "Some Other Card",
        balance: "100.00",
        transactions: [
          { id: "t-ign", posted: 1795900000, amount: "-25.00", description: "IGNORED TX" }
        ]
      }
    ]
  };

  const mapped = mapSimplefinPayloadToHousehold(payload, [], seed.obligations, { "sf-ign": null });
  assert.equal(mapped.excludedCount, 1); // Internal transfer excluded
  assert.equal(mapped.parsedTransactions.length, 2); // Ignored account txs skipped
  assert.equal(mapped.parsedTransactions[0].category, "Housing & Utilities");
  assert.equal(mapped.parsedTransactions[1].isRecurringCandidate, true);
  assert.equal(mapped.parsedTransactions[1].recurringReason, "Bank marked recurring / autopay");
});

test("Laurie (8167) & Jesse (5182) PNC card extraction and Guaranteed Rate mortgage matching", () => {
  const seed = createInitialHouseholdSeed();
  assert.equal(seed.profile.pncCards.length, 2);
  assert.equal(seed.profile.pncCards[0].last4, "5182");
  assert.equal(seed.profile.pncCards[1].last4, "8167");

  // PNC card patterns (including space before **** or * or CHECKCARD / DEBIT CARD PURCHASE)
  assert.equal(extractCardLast4("", "DEBIT CARD PURCHASE ****8167 KROGER"), "8167");
  assert.equal(extractCardLast4("", "POS PURCHASE *8167 TARGET"), "8167");
  assert.equal(extractCardLast4("", "CHECKCARD 8167 AMAZON"), "8167");
  assert.equal(extractCardLast4("", "VISA DDA PUR 5182 MEIJER"), "5182");
  // ACH ref *4089 should NOT be misidentified as a debit card
  assert.equal(extractCardLast4("", "*4089 MTGE PAYMTGUARANTEED RATE WEB GUARANTEED PAYMT"), null);

  // Guaranteed Rate ACH matches canonical bill-mortgage (never duplicated)
  const matched = findMatchingObligationForTransaction(
    {
      merchant: "Rate / Newrez Mortgage",
      description: "*4089 MTGE PAYMTGUARANTEED RATE WEB GUARANTEED PAYMT",
      amount: 1728.32
    },
    seed.obligations
  );
  assert.equal(matched?.id, "bill-mortgage");
});

test("Rewards Engine: Daily Check-In +15 XP, 1-Day Weekend Grace, Inbox Zero +10 XP, Bill On Time +25 XP & No-Spend Punch Card", () => {
  let g = createDefaultGamificationState();

  // Friday 2026-12-04 check-in (+15 XP, streak 1)
  let res = applyDailyCheckin(g, "2026-12-04", "Jesse");
  assert.equal(res.awardedXp, 15);
  assert.equal(res.gamification.streak, 1);
  g = res.gamification;

  // Duplicate same-day check-in awards 0 XP
  res = applyDailyCheckin(g, "2026-12-04", "Laurie");
  assert.equal(res.awardedXp, 0);
  assert.equal(res.alreadyCheckedIn, true);

  // Skip Saturday 2026-12-05, check in Sunday 2026-12-06 -> Weekend Grace preserves streak!
  res = applyDailyCheckin(g, "2026-12-06", "Laurie");
  assert.equal(res.awardedXp, 15);
  assert.equal(res.graceUsed, true);
  assert.equal(res.gamification.streak, 2);
  g = res.gamification;

  // Inbox Zero +10 XP (once per tx)
  const tag1 = applyInboxTagReward(g, "tx-100", "Laurie", "Tagged 8167", "2026-12-06");
  assert.equal(tag1.awardedXp, 10);
  const tagDup = applyInboxTagReward(tag1.gamification, "tx-100", "Laurie", "Tagged 8167", "2026-12-06");
  assert.equal(tagDup.awardedXp, 0);
  g = tag1.gamification;

  // Bill Paid On Time +25 XP (dueDay 15, paid on 2026-12-06)
  const billRes = applyBillOnTimeReward(g, { id: "bill-test", name: "NineStar", dueDay: 15 }, "2026-12", "2026-12-06", "Jesse");
  assert.equal(billRes.awardedXp, 25);
  assert.equal(billRes.onTime, true);
  g = billRes.gamification;
  assert.equal(g.xpTotal, 65);

  // 7-day streak unlocks Secret 24K Gold Vault theme & Streak Keeper badge
  const perks = getUnlockedPerks({ ...g, bestStreak: 7 });
  assert.equal(perks.secretThemeUnlocked, true);
  assert.equal(perks.badges.find((b) => b.id === "shield")?.unlocked, true);

  // No-Spend Punch Card excludes scheduled bills (linkedBillId)
  const punch = computeNoSpendPunchCard(
    [
      { date: "2026-12-04", amount: 1728.32, linkedBillId: "bill-mortgage", merchant: "Rate Mortgage" },
      { date: "2026-12-03", amount: 42.5, merchant: "Kroger" }
    ],
    [],
    "2026-12-04",
    7
  );
  assert.equal(punch.cells.find((c) => c.iso === "2026-12-04")?.isNoSpend, true);
  assert.equal(punch.cells.find((c) => c.iso === "2026-12-03")?.isNoSpend, false);
  assert.equal(punch.noSpendCount, 6);
});

test("SimpleFIN Date Matching: Uses Indiana local time for non-UTC-midnight timestamps, handles ISO strings, and emits dateUpdates", () => {
  const seed = createInitialHouseholdSeed();
  // 2026-12-08T01:00:00Z is 2026-12-07 20:00 EST in Greenfield, IN (NOT Dec 8)
  const dec7EveningEst = Math.floor(Date.UTC(2026, 11, 8, 1, 0, 0) / 1000);
  // 2026-12-05T00:00:00Z is exact UTC midnight -> 2026-12-05
  const dec5UtcMidnight = Math.floor(Date.UTC(2026, 11, 5, 0, 0, 0) / 1000);

  const payload = {
    accounts: [
      {
        id: "sf-chk",
        name: "Spend Checking",
        balance: "2000.00",
        transactions: [
          { id: "tx-est", posted: dec7EveningEst, amount: "-45.00", description: "KROGER #0912" },
          { id: "tx-str", posted: "2026-12-06", amount: "-19.99", description: "CHEWY.COM" },
          { id: "tx-0", posted: 0, transacted_at: dec5UtcMidnight, amount: "-12.00", description: "MEIJER" },
          { id: "tx-pend", pending: true, transacted_at: dec5UtcMidnight, amount: "-33.50", description: "SPEEDWAY *8167" }
        ]
      }
    ]
  };

  const existing = [
    {
      id: "existing-1",
      date: "2026-12-08",
      amount: 45,
      merchant: "Kroger",
      simplefinTxId: "sf-sf-chk-tx-est",
      fingerprint: "2026-12-08|4500|KROGER"
    }
  ];

  const mapped = mapSimplefinPayloadToHousehold(payload, existing, seed.obligations);
  assert.equal(mapped.dateUpdates.length, 1);
  assert.deepEqual(mapped.dateUpdates[0], { id: "existing-1", date: "2026-12-07" });
  assert.equal(mapped.parsedTransactions.length, 2);
  assert.equal(mapped.parsedTransactions[0].isoDate, "2026-12-06");
  assert.equal(mapped.parsedTransactions[1].isoDate, "2026-12-05");
  assert.equal(mapped.pendingTransactions.length, 1);
  assert.equal(mapped.pendingTransactions[0].amount, 33.5);
  assert.equal(mapped.pendingTransactions[0].cardLast4, "8167");
});
