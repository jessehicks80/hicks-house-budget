import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createInitialHouseholdSeed } from "../js/seed-data.js";
import {
  resolveHouseholdMemberByEmail,
  isAuthorizedHouseholdEmail
} from "../firebase-config.js";
import {
  calculatePetConsumption,
  calculateMortgageProjection,
  computeMonthlySummary,
  parseCenterPointEmailStatement
} from "../js/scheduler.js";
import { analyzeCsvStatement } from "../js/csv-importer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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
  const laurieDec = decSummary.fixedBills.find((b) => b.id === "bill-laurie-insurance");
  assert.equal(laurieDec.effectiveAmount, 0);

  const janSummary = computeMonthlySummary(seed, "2027-01", "2026-11-27");
  const laurieJan = janSummary.fixedBills.find((b) => b.id === "bill-laurie-insurance");
  assert.equal(laurieJan.isBeforeEffectiveStart, false);
  assert.equal(laurieJan.effectiveAmount, 353.89);

  // Fixed bills total jumps by exactly $353.89 in Jan 2027
  assert.equal(Number((janSummary.fixedBillsTotal - decSummary.fixedBillsTotal).toFixed(2)), 353.89);
});

test("2019 Nissan Rogue Auto Insurance (Conner Insurance) reserves $99.33/mo through 02/01/2027", () => {
  const seed = createInitialHouseholdSeed();
  const novSummary = computeMonthlySummary(seed, "2026-11", "2026-11-27");
  const rogue = novSummary.sinkingFunds.find((s) => s.id === "sink-rogue-insurance");

  assert.ok(rogue);
  assert.equal(rogue.effectiveAmount, 99.33);
  assert.equal(rogue.renewalAmount, 596.00);
  assert.equal(rogue.alert.label, "Paid Through 02/01/2027");
});

test("Rate / Newrez Mortgage Amortization matches exact 6.675% APR statement math", () => {
  const seed = createInitialHouseholdSeed();
  const proj = calculateMortgageProjection(seed.profile.mortgage);

  // Starting principal $199,649.55 at 6.675% -> Dec 2026 interest = $1,110.55, principal = $176.69
  assert.equal(proj.balance, 199649.55);
  assert.equal(proj.escrowMonthly, 441.08);
  assert.equal(proj.escrowBalance, 2205.40);
  assert.equal(proj.nextMonthInterest, 1110.55);
  assert.equal(proj.nextMonthBasePrincipal, 176.69);

  const withExtra = calculateMortgageProjection({ ...seed.profile.mortgage, extraPrincipal: 150 });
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

  const result = analyzeCsvStatement(csvText, seed.transactions);
  assert.equal(result.rows.length, 15);

  // 1. Nov 2 Rate/Newrez ($1,728.32) matches pre-seeded Nov 2 mortgage payment -> flagged duplicate
  const mortgageRow = result.rows.find((r) => r.rawDescription.includes("NEWREZ"));
  assert.equal(mortgageRow.isDuplicate, true);
  assert.equal(mortgageRow.selected, false);

  // 2. Duplicate Meijer row in same CSV batch -> flagged duplicate
  const meijerRows = result.rows.filter((r) => r.rawDescription.includes("MEIJER"));
  assert.equal(meijerRows.length, 2);
  assert.equal(meijerRows[0].isDuplicate, false);
  assert.equal(meijerRows[1].isDuplicate, true);

  // 3. Layzy Lounge business expense -> flagged excluded business scope & unchecked!
  const bizRow = result.rows.find((r) => r.rawDescription.includes("LAYZY LOUNGE"));
  assert.equal(bizRow.isExcludedBusiness, true);
  assert.equal(bizRow.selected, false);

  // 4. NineStar Electric vs Fiber disambiguated cleanly
  const nineElec = result.rows.find((r) => r.rawDescription.includes("ELECTRIC"));
  const nineFiber = result.rows.find((r) => r.rawDescription.includes("FIBER"));
  assert.equal(nineElec.cleanMerchant, "NineStar Connect Electric");
  assert.equal(nineFiber.cleanMerchant, "NineStar Connect Fiber Internet");

  // 5. Chewy & Amazon $45 Bubba wet food mapped to Pets
  const chewy = result.rows.find((r) => r.rawDescription.includes("CHEWY"));
  const bubbaAmzn = result.rows.find((r) => r.rawDescription.includes("BUBBA"));
  assert.equal(chewy.category, "Pets (Bubba, Lylee & Dash)");
  assert.equal(bubbaAmzn.category, "Pets (Bubba, Lylee & Dash)");
});

test("Google Sign-In Allowlist strictly authorizes Jesse & Laurie and rejects all other accounts", () => {
  assert.equal(isAuthorizedHouseholdEmail("jessehicks80@gmail.com"), true);
  assert.equal(resolveHouseholdMemberByEmail("JESSEHICKS80@GMAIL.COM"), "Jesse");

  assert.equal(isAuthorizedHouseholdEmail("lauriejennifer2@gmail.com"), true);
  assert.equal(resolveHouseholdMemberByEmail("  LaurieJennifer2@gmail.com "), "Laurie");

  assert.equal(isAuthorizedHouseholdEmail("someoneelse@gmail.com"), false);
  assert.equal(resolveHouseholdMemberByEmail("layzylounge@gmail.com"), null);
  assert.equal(resolveHouseholdMemberByEmail(""), null);
});

test("Bank Balance tracker computes Projected EOM Cash & CSV Importer detects Running Balance + Deposits", () => {
  const seed = createInitialHouseholdSeed();
  seed.profile.bankAccounts = [
    { id: "acct-checking", name: "Primary Household Checking", type: "checking", balance: 3500.00, updatedDate: "2026-11-27", needsVerify: false },
    { id: "acct-savings", name: "Household Savings / Reserve", type: "savings", balance: 1000.00, updatedDate: "2026-11-27", needsVerify: false }
  ];

  const novSummary = computeMonthlySummary(seed, "2026-11", "2026-11-27");
  assert.equal(novSummary.totalBankBalance, 4500.00);
  // Nov Fixed Bills = $2,612.93; Mortgage ($1,728.32) is already paid -> Unpaid left = $884.61
  assert.equal(novSummary.unpaidFixedBillsRemaining, 884.61);
  // Projected EOM Bank Balance = $4,500.00 - $884.61 = $3,615.39
  assert.equal(novSummary.projectedEomBankBalance, 3615.39);

  const csvWithBalance = [
    "Date,Description,Amount,Running Balance",
    "2026-11-20,DIRECT DEPOSIT PAYROLL,2450.00,5120.40",
    "2026-11-24,KROGER #0912 GREENFIELD,-142.10,4978.30"
  ].join("\n");

  const parsed = analyzeCsvStatement(csvWithBalance, []);
  assert.ok(parsed.detectedBalance);
  assert.equal(parsed.detectedBalance.amount, 4978.30);
  assert.equal(parsed.detectedBalance.isoDate, "2026-11-24");
  assert.equal(parsed.stats.detectedDepositsTotal, 2450.00);
});
