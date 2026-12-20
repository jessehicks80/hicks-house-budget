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
  parseCenterPointEmailStatement
} from "../js/scheduler.js";
import { analyzeCsvStatement } from "../js/csv-importer.js";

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

  const decSummary = computeMonthlySummary(seed, "2026-12", "2026-12-20");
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
  const proj = calculateMortgageProjection(seed.profile.mortgage, "2026-11-27");

  assert.equal(proj.balance, 199649.55);
  assert.equal(proj.escrowMonthly, 441.08);
  assert.equal(proj.escrowBalance, 2205.40);
  assert.equal(proj.nextMonthInterest, 1110.55);
  assert.equal(proj.nextMonthBasePrincipal, 176.69);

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
  // In Nov 2026, Mortgage ($1,728.32), NineStar Electric ($349.00), and CenterPoint Gas ($20.93) are verified Paid!
  // Unpaid Fixed Bills = $451.61 + Unpaid Cash Sinking (CC Paydown $200.00) = $651.61
  // Spendable Checking EOM = $3,500.00 - $651.61 = $2,848.39 (Savings $1,000 NOT commingled!)
  assert.equal(novSummary.unpaidFixedBillsRemaining, 451.61);
  assert.equal(novSummary.projectedCheckingEom, 2848.39);
  assert.equal(novSummary.projectedEomBankBalance, 3848.39);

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

test("12-Month Seasonal Utility Curve & Verified Dec/Jan Statements (NineStar TOU + CenterPoint HDD)", () => {
  const seed = createInitialHouseholdSeed();

  // Dec 2026: NineStar $295.00 (Paid) + CenterPoint $69.19 (Paid 12/19, dueDay 28)
  const dec = computeMonthlySummary(seed, "2026-12", "2026-12-20");
  const cpDec = dec.fixedBills.find((b) => b.id === "bill-centerpoint-gas");
  const nsDec = dec.fixedBills.find((b) => b.id === "bill-ninestar-electric");
  assert.equal(cpDec.clampedDueDay, 28);
  assert.equal(cpDec.effectiveAmount, 69.19);
  assert.equal(cpDec.isPaid, true);
  assert.equal(nsDec.effectiveAmount, 295.00);
  assert.equal(nsDec.isPaid, true);

  // Jan 2027: NineStar verified $290.00 due 01/05/2027 + CenterPoint peak winter projection $124.00
  const jan = computeMonthlySummary(seed, "2027-01", "2026-12-20");
  const cpJan = jan.fixedBills.find((b) => b.id === "bill-centerpoint-gas");
  const nsJan = jan.fixedBills.find((b) => b.id === "bill-ninestar-electric");
  assert.equal(nsJan.effectiveAmount, 290.00);
  assert.equal(nsJan.isPaid, false);
  assert.equal(cpJan.effectiveAmount, 124.00);

  // July 2027: CenterPoint drops to $17.03 zero-therm base while NineStar rises to $385.00 summer A/C
  const jul = computeMonthlySummary(seed, "2027-07", "2026-12-20");
  const cpJul = jul.fixedBills.find((b) => b.id === "bill-centerpoint-gas");
  const nsJul = jul.fixedBills.find((b) => b.id === "bill-ninestar-electric");
  assert.equal(cpJul.effectiveAmount, 17.03);
  assert.equal(nsJul.effectiveAmount, 385.00);
});
