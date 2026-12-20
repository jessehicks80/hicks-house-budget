/**
 * Hicks Household Recurring Bill Scheduler, Payday Calendar, Sinking Fund, Pet Math & Mortgage Engine
 * Pure ES6 functions — deterministic and verified in Node (`node --test`) and Browser.
 */

import { normalizeCardLast4, getCardDisplayLabel, normalizeAccountId } from "./seed-data.js";

export function roundCents(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return 0;
  return (Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-9)) / 100;
}

export function daysInMonth(year, month1Based) {
  return new Date(year, month1Based, 0).getDate();
}

export function parseMonthKey(monthKey) {
  const [yStr, mStr] = String(monthKey).split("-");
  return { year: Number(yStr), month: Number(mStr) };
}

export function formatMonthKey(year, month1Based) {
  return `${year}-${String(month1Based).padStart(2, "0")}`;
}

export function shiftMonthKey(monthKey, deltaMonths) {
  const { year, month } = parseMonthKey(monthKey);
  const total = year * 12 + (month - 1) + Number(deltaMonths || 0);
  const nextYear = Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  return formatMonthKey(nextYear, nextMonth);
}

export function formatMonthLabel(monthKey) {
  const { year, month } = parseMonthKey(monthKey);
  const dt = new Date(year, month - 1, 1);
  return dt.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export function formatShortMonthLabel(monthKey) {
  const { year, month } = parseMonthKey(monthKey);
  const dt = new Date(year, month - 1, 1);
  return dt.toLocaleDateString("en-US", { month: "short", year: "2-digit" });
}

/**
 * Computes exact deposit dates & cash landing in `monthKey` (`YYYY-MM`) for an income stream.
 * Supports exact `anchorDate` stepping for `weekly` (7d) and `biweekly` (14d) streams
 * so 2-paycheck months ($6,016) and bonus paycheck months (Mar 2027 $9,024, Aug 2027 $6,774, Sep 2027 $8,266) are exact!
 */
export function computeStreamPaydaysForMonth(stream, monthKey) {
  const amt = roundCents(stream?.amount || 0);
  const cadence = stream?.cadence || "monthly";
  const { year, month } = parseMonthKey(monthKey);
  const monthStartUtc = Date.UTC(year, month - 1, 1);
  const lastDay = daysInMonth(year, month);
  const monthEndUtc = Date.UTC(year, month - 1, lastDay);

  let annualizedMonthly = amt;
  if (cadence === "weekly") annualizedMonthly = roundCents((amt * 52) / 12);
  else if (cadence === "biweekly") annualizedMonthly = roundCents((amt * 26) / 12);
  else if (cadence === "semimonthly") annualizedMonthly = roundCents(amt * 2);
  else if (cadence === "annual") annualizedMonthly = roundCents(amt / 12);

  if ((cadence === "biweekly" || cadence === "weekly") && stream?.anchorDate && /^\d{4}-\d{2}-\d{2}$/.test(stream.anchorDate)) {
    const stepDays = cadence === "weekly" ? 7 : 14;
    const stepMs = stepDays * 86400000;
    const [ay, am, ad] = stream.anchorDate.split("-").map(Number);
    const anchorUtc = Date.UTC(ay, am - 1, ad);

    // Jump directly to first payday >= monthStartUtc
    const diffMs = monthStartUtc - anchorUtc;
    const kStart = Math.ceil(diffMs / stepMs);
    let curUtc = anchorUtc + kStart * stepMs;
    while (curUtc < monthStartUtc) curUtc += stepMs;

    const paydates = [];
    while (curUtc <= monthEndUtc) {
      const d = new Date(curUtc);
      const iso = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
      paydates.push(iso);
      curUtc += stepMs;
    }

    return {
      streamId: stream.id,
      member: stream.member || "Jesse",
      label: stream.label || `${stream.member} Income`,
      perDepositAmount: amt,
      cadence,
      paydates,
      depositCount: paydates.length,
      isBonusPaycheckMonth: (cadence === "biweekly" && paydates.length >= 3) || (cadence === "weekly" && paydates.length >= 5),
      actualMonthAmount: roundCents(amt * paydates.length),
      annualizedMonthly
    };
  }

  if (cadence === "semimonthly") {
    const paydates = [`${monthKey}-01`, `${monthKey}-15`];
    return {
      streamId: stream.id,
      member: stream.member || "Jesse",
      label: stream.label || `${stream.member} Income`,
      perDepositAmount: amt,
      cadence,
      paydates,
      depositCount: 2,
      isBonusPaycheckMonth: false,
      actualMonthAmount: roundCents(amt * 2),
      annualizedMonthly
    };
  }

  // Monthly or un-anchored fallback
  const fallbackDay = stream?.anchorDate && /^\d{4}-\d{2}-\d{2}$/.test(stream.anchorDate)
    ? Math.min(Number(stream.anchorDate.slice(8, 10)), lastDay)
    : 1;
  const iso = `${monthKey}-${String(fallbackDay).padStart(2, "0")}`;
  const effectiveAmt = cadence === "annual" ? annualizedMonthly : (cadence === "biweekly" || cadence === "weekly" ? annualizedMonthly : amt);

  return {
    streamId: stream.id,
    member: stream.member || "Jesse",
    label: stream.label || `${stream.member} Income`,
    perDepositAmount: effectiveAmt,
    cadence,
    paydates: [iso],
    depositCount: 1,
    isBonusPaycheckMonth: false,
    actualMonthAmount: effectiveAmt,
    annualizedMonthly
  };
}

/**
 * Exact Pet Consumption Math (GEMINI.md Section 2)
 */
export function calculatePetConsumption(settings = {}, obligations = []) {
  const mode = settings.bubbaFoodMode || "run_rate";
  const bubbaBill = obligations.find((o) => o.id === "bill-bubba-wet-food");
  const chewyBill = obligations.find((o) => o.id === "bill-bubba-vitamins");
  const catsBill = obligations.find((o) => o.id === "bill-cats-wet-food");
  const vetSink = obligations.find((o) => o.id === "sink-pet-vet");

  const bubbaRunRate = bubbaBill
    ? roundCents(
        bubbaBill.runRateAmount ??
          (Number(bubbaBill.packPrice ?? 45) / Number(bubbaBill.packCans ?? 12)) * Number(bubbaBill.cansPerDay ?? 1) * 30
      )
    : 112.50;
  const bubbaPerShipment = bubbaBill
    ? roundCents(bubbaBill.perShipmentAmount ?? bubbaBill.packPrice ?? 45)
    : 45.00;
  const bubbaEffective = mode === "per_shipment" ? bubbaPerShipment : bubbaRunRate;

  const chewyMonthly = chewyBill ? roundCents(chewyBill.amount) : 50.91;
  const catsRunRate = catsBill
    ? roundCents(
        catsBill.customAmountOverride ??
          (Number(catsBill.packPrice ?? 25) / Number(catsBill.packCans ?? 24)) * Number(catsBill.cansPerDay ?? 1) * 30
      )
    : 31.25;
  const vetBuffer = vetSink ? roundCents(vetSink.amount) : 0;

  const baselineRunRateTotal = roundCents(bubbaRunRate + chewyMonthly + catsRunRate); // $194.66
  const activeFoodAndSupplements = roundCents(bubbaEffective + chewyMonthly + catsRunRate);

  return {
    mode,
    bubbaRunRate,
    bubbaPerShipment,
    bubbaEffective,
    chewyMonthly,
    catsRunRate,
    baselineRunRateTotal,
    activeFoodAndSupplements,
    vetBuffer,
    totalWithVetBuffer: roundCents(activeFoodAndSupplements + vetBuffer)
  };
}

/**
 * Shifts weekend auto-pay dates to Monday for accurate due/overdue alerts (e.g. Nov 1 Sun -> Nov 2 Mon).
 */
export function shiftWeekendToBusinessDayIso(isoDate) {
  if (!isoDate) return null;
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  if (dow === 6) dt.setUTCDate(dt.getUTCDate() + 2);
  else if (dow === 0) dt.setUTCDate(dt.getUTCDate() + 1);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Computes effective monthly amount & renewal status for an obligation in `monthKey` (`YYYY-MM`).
 */
export function resolveObligationForMonth(obligation, monthKey, settings = {}, billStatus = null) {
  const { year, month } = parseMonthKey(monthKey);
  const lastDay = daysInMonth(year, month);
  const clampedDueDay = obligation.dueDay ? Math.min(Number(obligation.dueDay), lastDay) : null;
  const dueDateIso = clampedDueDay
    ? `${monthKey}-${String(clampedDueDay).padStart(2, "0")}`
    : null;
  const effectiveDraftDateIso = obligation.autoPay && dueDateIso
    ? shiftWeekendToBusinessDayIso(dueDateIso)
    : dueDateIso;

  let isBeforeEffectiveStart = false;
  if (obligation.effectiveStart) {
    const startMonthKey = obligation.effectiveStart.slice(0, 7);
    if (monthKey < startMonthKey) {
      isBeforeEffectiveStart = true;
    }
  }

  let effectiveAmount = roundCents(obligation.amount ?? 0);

  if (
    obligation.seasonalMonthlySchedule &&
    typeof obligation.seasonalMonthlySchedule === "object" &&
    obligation.seasonalMonthlySchedule[month] !== undefined
  ) {
    effectiveAmount = roundCents(obligation.seasonalMonthlySchedule[month]);
  }

  if (obligation.isBubbaWetFood) {
    effectiveAmount =
      settings.bubbaFoodMode === "per_shipment"
        ? roundCents(obligation.perShipmentAmount ?? 45.00)
        : roundCents(obligation.runRateAmount ?? obligation.amount ?? 112.50);
  } else if (obligation.isPrimeToggleable) {
    effectiveAmount =
      settings.primeBillingMode === "annual"
        ? roundCents((obligation.annualAmount ?? 139.00) / 12)
        : roundCents(obligation.amount ?? 14.99);
  } else if (obligation.isCostcoToggleable) {
    const annualBase =
      settings.costcoTier === "executive"
        ? Number(obligation.execAnnualAmount ?? 130.00)
        : Number(obligation.goldAnnualAmount ?? obligation.renewalAmount ?? 65.00);
    effectiveAmount = roundCents(annualBase / 12);
  }

  // Check if a 6-month or annual sinking policy hits its renewal month (e.g., Rogue $596.00 in 2027-02)
  const isRenewalMonth = Boolean(
    obligation.paidThrough &&
    obligation.kind === "sinking_fund" &&
    obligation.renewalAmount &&
    obligation.paidThrough.slice(0, 7) === monthKey
  );
  const renewalCashDue = isRenewalMonth ? roundCents(obligation.renewalAmount) : 0;
  const uncoveredRenewalCash = isRenewalMonth
    ? roundCents(Math.max(0, renewalCashDue - Number(obligation.sinkingSaved || 0)))
    : 0;

  const hasStatementOverride =
    billStatus &&
    billStatus.statementOverrideAmount !== undefined &&
    billStatus.statementOverrideAmount !== null;

  if (hasStatementOverride) {
    effectiveAmount = roundCents(billStatus.statementOverrideAmount);
  }

  const budgetContribution = isBeforeEffectiveStart ? 0 : effectiveAmount;

  return {
    ...obligation,
    monthKey,
    clampedDueDay,
    dueDateIso,
    effectiveDraftDateIso,
    isBeforeEffectiveStart,
    isRenewalMonth,
    renewalCashDue,
    uncoveredRenewalCash,
    scheduledAmount: effectiveAmount,
    effectiveAmount: budgetContribution,
    hasStatementOverride,
    isPaid: Boolean(billStatus && billStatus.status === "paid"),
    paidAmount: billStatus?.paidAmount ?? null,
    paidAt: billStatus?.paidAt ?? null,
    paidBy: billStatus?.paidBy ?? null,
    statusNotes: billStatus?.notes ?? ""
  };
}

export function evaluateDueAlert(resolvedBill, todayIso) {
  if (resolvedBill.isBeforeEffectiveStart) {
    return {
      state: "upcoming_effective",
      label: "Upcoming Jan 1",
      daysDelta: null
    };
  }
  if (resolvedBill.isPaid) {
    return {
      state: "paid",
      label: resolvedBill.paidAt ? `Paid ✓ (${formatShortUsDate(resolvedBill.paidAt)})` : "Paid ✓",
      daysDelta: 0
    };
  }
  if (resolvedBill.isRenewalMonth) {
    const diff = resolvedBill.dueDateIso ? daysBetweenIso(todayIso, resolvedBill.dueDateIso) : 0;
    return {
      state: diff < 0 ? "overdue" : "due_soon",
      label: `Renewal Due ${formatShortUsDate(resolvedBill.paidThrough)} ($${resolvedBill.renewalCashDue.toFixed(2)})`,
      daysDelta: diff
    };
  }
  if (resolvedBill.paidThrough && resolvedBill.kind === "sinking_fund") {
    const renewalMonth = resolvedBill.paidThrough.slice(0, 7);
    if (resolvedBill.monthKey < renewalMonth) {
      return {
        state: "paid_through",
        label: `Paid Through ${formatUsDate(resolvedBill.paidThrough)}`,
        daysDelta: daysBetweenIso(todayIso, resolvedBill.paidThrough)
      };
    }
  }
  if (!resolvedBill.dueDateIso) {
    return { state: "reserve", label: "Monthly Reserve", daysDelta: null };
  }

  const compareIso = resolvedBill.effectiveDraftDateIso || resolvedBill.dueDateIso;
  const diff = daysBetweenIso(todayIso, compareIso);
  if (diff < 0) {
    return {
      state: "overdue",
      label: `Overdue by ${Math.abs(diff)}d`,
      daysDelta: diff
    };
  }
  if (diff === 0) {
    return { state: "due_today", label: "Due Today", daysDelta: 0 };
  }
  if (diff <= 5) {
    return { state: "due_soon", label: `Due in ${diff}d`, daysDelta: diff };
  }
  return { state: "scheduled", label: `Due ${ordinal(resolvedBill.clampedDueDay)}`, daysDelta: diff };
}

export function daysBetweenIso(fromIso, toIso) {
  const [fy, fm, fd] = fromIso.split("-").map(Number);
  const [ty, tm, td] = toIso.split("-").map(Number);
  const utcFrom = Date.UTC(fy, fm - 1, fd);
  const utcTo = Date.UTC(ty, tm - 1, td);
  return Math.round((utcTo - utcFrom) / 86400000);
}

export function formatUsDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}

export function formatShortUsDate(iso) {
  if (!iso) return "";
  const [, m, d] = iso.split("-");
  return `${Number(m)}/${Number(d)}`;
}

export function ordinal(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "";
  const s = ["th", "st", "nd", "rd"];
  const v = num % 100;
  return num + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function parseCenterPointEmailStatement(rawText, fallbackYear = 2026) {
  const text = String(rawText || "");
  if (!text.trim()) return { amount: null, dueDate: null };

  const contextualMatch = text.match(
    /(?:amount\s*due|total\s*(?:amount\s*)?due|current\s*charges|new\s*charges|bill\s*amount|pay\s*this\s*amount)[^$\d]{0,35}\$?\s*(\d{1,4}(?:,\d{3})*\.\d{2})/i
  );
  let amount = null;
  if (contextualMatch) {
    amount = roundCents(contextualMatch[1].replace(/,/g, ""));
  } else {
    const genericDollar = text.match(/\$\s*(\d{1,4}(?:,\d{3})*\.\d{2})/);
    const bareNumber = text.match(/^\s*\$?\s*(\d{1,4}(?:\.\d{1,2})?)\s*$/);
    if (genericDollar) amount = roundCents(genericDollar[1].replace(/,/g, ""));
    else if (bareNumber) amount = roundCents(bareNumber[1]);
  }

  let dueDate = null;
  const isoMatch = text.match(/(\d{4}-\d{2}-\d{2})/);
  const slashMatch = text.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (isoMatch) {
    dueDate = isoMatch[1];
  } else if (slashMatch) {
    const mm = String(slashMatch[1]).padStart(2, "0");
    const dd = String(slashMatch[2]).padStart(2, "0");
    let yyyy = slashMatch[3] ? Number(slashMatch[3]) : fallbackYear;
    if (yyyy < 100) yyyy += 2000;
    dueDate = `${yyyy}-${mm}-${dd}`;
  }

  return { amount, dueDate };
}

/**
 * Exact Mortgage Amortization Calculator (Rate / Newrez — 6.675% APR, $199,649.55 Principal)
 * Rounds interest & principal per month to cents and anchors payoff date dynamically.
 */
export function calculateMortgageProjection(mortgage = {}, referenceIso = "2026-11-27") {
  const balance = Math.max(0, Number.isFinite(Number(mortgage.principalBalance)) ? Number(mortgage.principalBalance) : 199649.55);
  const originalBalance = Math.max(balance, Number.isFinite(Number(mortgage.originalBalance)) ? Number(mortgage.originalBalance) : 205000);
  const annualRate = Math.max(0, Number.isFinite(Number(mortgage.interestRate)) ? Number(mortgage.interestRate) : 6.675);
  const monthlyRate = annualRate / 100 / 12;
  const escrowMonthly = roundCents(Number.isFinite(Number(mortgage.escrowMonthly)) ? Number(mortgage.escrowMonthly) : 441.08);
  const totalPayment = roundCents(Number.isFinite(Number(mortgage.monthlyPayment)) ? Number(mortgage.monthlyPayment) : 1728.32);
  const basePiPayment = roundCents(
    Number.isFinite(Number(mortgage.piPayment)) ? Number(mortgage.piPayment) : Math.max(0, totalPayment - escrowMonthly)
  );
  const extraPrincipal = roundCents(Number.isFinite(Number(mortgage.extraPrincipal)) ? Math.max(0, Number(mortgage.extraPrincipal)) : 0);

  const nextMonthInterest = roundCents(balance * monthlyRate);
  const nextMonthBasePrincipal = roundCents(Math.max(0, basePiPayment - nextMonthInterest));
  const nextMonthTotalPrincipal = roundCents(nextMonthBasePrincipal + extraPrincipal);

  function simulate(extraMonthly) {
    let bal = roundCents(balance);
    let months = 0;
    let totalInterest = 0;
    const pi = roundCents(basePiPayment + extraMonthly);
    if (bal <= 0) return { months: 0, totalInterest: 0 };
    if (monthlyRate > 0 && pi <= roundCents(bal * monthlyRate)) {
      return { months: 600, totalInterest: roundCents(bal * monthlyRate * 600) };
    }
    while (bal > 0.005 && months < 600) {
      const interest = roundCents(bal * monthlyRate);
      const principalPaid = roundCents(Math.min(bal, Math.max(0.01, pi - interest)));
      totalInterest = roundCents(totalInterest + interest);
      bal = roundCents(bal - principalPaid);
      months++;
    }
    return { months, totalInterest };
  }

  const baselineSim = simulate(0);
  const acceleratedSim = simulate(extraPrincipal);
  const interestSaved = roundCents(Math.max(0, baselineSim.totalInterest - acceleratedSim.totalInterest));
  const monthsSaved = Math.max(0, baselineSim.months - acceleratedSim.months);

  const refMonthKey = String(referenceIso || "2026-11-27").slice(0, 7);
  const { year: refYear, month: refMonth } = parseMonthKey(refMonthKey);
  const payoffDate = new Date(refYear, refMonth - 1 + acceleratedSim.months, 1);
  const payoffLabel = payoffDate.toLocaleDateString("en-US", { month: "short", year: "numeric" });
  const paidOffPct = originalBalance > 0
    ? roundCents(((originalBalance - balance) / originalBalance) * 100)
    : 0;

  return {
    balance: roundCents(balance),
    originalBalance: roundCents(originalBalance),
    annualRate,
    basePiPayment,
    escrowMonthly,
    escrowBalance: roundCents(Number.isFinite(Number(mortgage.escrowBalance)) ? Number(mortgage.escrowBalance) : 2205.40),
    totalMonthlyWithExtra: roundCents(totalPayment + extraPrincipal),
    extraPrincipal,
    nextMonthInterest,
    nextMonthBasePrincipal,
    nextMonthTotalPrincipal,
    baselineMonths: baselineSim.months,
    acceleratedMonths: acceleratedSim.months,
    monthsSaved,
    baselineTotalInterest: baselineSim.totalInterest,
    acceleratedTotalInterest: acceleratedSim.totalInterest,
    interestSaved,
    payoffLabel,
    paidOffPct
  };
}

/**
 * Matches a ledger/CSV transaction against recurring obligations so CSV-cleared bills aren't double-counted.
 */
export function findMatchingObligationForTransaction(tx, obligations = []) {
  if (!tx) return null;
  if (tx.linkedBillId) {
    return obligations.find((o) => o.id === tx.linkedBillId) || null;
  }
  const haystack = `${tx.merchant || ""} ${tx.description || ""}`.toUpperCase();
  const haystackCompact = haystack.replace(/[^A-Z0-9]/g, "");
  const amt = Math.abs(Number(tx.amount) || 0);

  for (const ob of obligations) {
    if (ob.kind === "budget_cap") continue;
    const kws = ob.matchKeywords || [];
    if (
      kws.some((kw) => {
        const kwUp = String(kw || "").trim().toUpperCase();
        if (!kwUp) return false;
        // Guard against bare short tokens colliding with unrelated merchants (e.g. "DASH" vs "DOORDASH", "VET" vs "VELVET")
        if (kwUp === "DASH" && haystack.includes("DOORDASH")) return false;
        if (kwUp.length <= 5 && /^[A-Z]+$/.test(kwUp)) {
          const wb = new RegExp(`\\b${kwUp}\\b`);
          return wb.test(haystack);
        }
        const kwCompact = kwUp.replace(/[^A-Z0-9]/g, "");
        return haystack.includes(kwUp) || (kwCompact.length >= 5 && haystackCompact.includes(kwCompact));
      })
    ) {
      const target = Number(ob.perShipmentAmount || ob.renewalAmount || ob.amount || 0);
      if (target <= 0 || Math.abs(amt - target) <= Math.max(35, target * 0.35) || ob.id === "bill-centerpoint-gas" || ob.id === "bill-ninestar-electric") {
        return ob;
      }
    }
  }
  return null;
}

/**
 * Computes Monthly Household Summary Rollup for any `monthKey` (`YYYY-MM`).
 */
export function computeMonthlySummary(state, monthKey, todayIso = "2026-11-27") {
  const { profile, obligations, billStatuses, transactions } = state;
  const settings = profile?.settings || {};

  // 1. Exact Payday Schedule & Monthly Income
  const streamSchedules = (profile?.incomeStreams || []).map((s) => computeStreamPaydaysForMonth(s, monthKey));
  const monthlyIncome = roundCents(streamSchedules.reduce((sum, s) => sum + s.actualMonthAmount, 0));
  const annualizedMonthlyIncome = roundCents(streamSchedules.reduce((sum, s) => sum + s.annualizedMonthly, 0));
  const isBonusPaycheckMonth = streamSchedules.some((s) => s.isBonusPaycheckMonth);

  const paydayEvents = [];
  streamSchedules.forEach((sched) => {
    sched.paydates.forEach((iso) => {
      paydayEvents.push({
        isoDate: iso,
        day: Number(iso.slice(8, 10)),
        member: sched.member,
        label: sched.label,
        amount: sched.perDepositAmount
      });
    });
  });
  paydayEvents.sort((a, b) => a.isoDate.localeCompare(b.isoDate));

  // 2. Month's actual transactions
  const monthTransactions = (transactions || [])
    .filter((tx) => String(tx.date || "").startsWith(monthKey))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  // Auto-reconcile CSV/Quick-Add transactions that clearly paid a fixed bill in `monthKey` (single pass!)
  const txMatchedObByTx = new Map();
  const txMatchedBillMap = new Map();
  const txMatchedSumByBill = new Map();
  monthTransactions.forEach((tx) => {
    const matched = findMatchingObligationForTransaction(tx, obligations);
    if (matched) {
      txMatchedObByTx.set(tx, matched);
      if (!txMatchedBillMap.has(matched.id)) {
        txMatchedBillMap.set(matched.id, tx);
      }
      txMatchedSumByBill.set(
        matched.id,
        roundCents((txMatchedSumByBill.get(matched.id) || 0) + roundCents(tx.amount || 0))
      );
    }
  });

  // 3. Resolve obligations for month
  const resolved = obligations.map((ob) => {
    const statusKey = `${monthKey}_${ob.id}`;
    const billStatus = billStatuses?.[statusKey] || null;
    const item = resolveObligationForMonth(ob, monthKey, settings, billStatus);
    const matchedTx = txMatchedBillMap.get(ob.id);
    if (!item.isPaid && matchedTx && item.kind === "fixed_bill") {
      item.isReconciledByTx = true;
      item.reconciledAmount = roundCents(matchedTx.amount);
      item.reconciledDate = matchedTx.date;
    }
    item.alert = evaluateDueAlert(item, todayIso);
    return item;
  });

  const fixedBills = resolved.filter((r) => r.kind === "fixed_bill");
  const sinkingFunds = resolved.filter((r) => r.kind === "sinking_fund");
  const budgetCaps = resolved.filter((r) => r.kind === "budget_cap");

  const fixedBillsTotal = roundCents(
    fixedBills.reduce((sum, b) => sum + b.effectiveAmount, 0)
  );
  const fixedBillsPaidTotal = roundCents(
    fixedBills.reduce(
      (sum, b) =>
        sum +
        (b.isPaid
          ? Number(b.paidAmount ?? b.effectiveAmount)
          : b.isReconciledByTx
          ? Number(b.reconciledAmount ?? b.effectiveAmount)
          : 0),
      0
    )
  );
  const unpaidFixedBillsRemaining = roundCents(
    fixedBills.reduce((sum, b) => sum + (!b.isPaid && !b.isReconciledByTx ? b.effectiveAmount : 0), 0)
  );

  const sinkingFundsTotal = roundCents(
    sinkingFunds.reduce((sum, s) => sum + s.effectiveAmount, 0)
  );
  const renewalUncoveredCashDue = roundCents(
    sinkingFunds.reduce((sum, s) => sum + (!s.isPaid ? s.uncoveredRenewalCash : 0), 0)
  );
  const unpaidCashSinkingOutflows = roundCents(
    sinkingFunds.reduce((sum, s) => {
      if (s.isPaid || !s.isCashOutflowSinking) return sum;
      const matchedSum = txMatchedSumByBill.get(s.id) || 0;
      return sum + Math.max(0, roundCents(s.effectiveAmount - matchedSum));
    }, 0)
  );

  const variableBudgetCapTotal = roundCents(
    budgetCaps.reduce((sum, c) => sum + c.effectiveAmount, 0)
  );

  // 4. Category spend & Variable vs Unlinked Fixed overage rollup (EP-2 fix) + PNC Card Spend Breakdown
  const spendByCategory = {};
  const spendByCardMap = new Map();
  const pncCards = Array.isArray(profile?.pncCards) ? profile.pncCards : [];
  let variableActualTotal = 0;
  let unlinkedFixedActuals = 0;
  let totalTrackedSpend = 0;
  const capCategories = new Set(budgetCaps.map((c) => c.category));

  for (const tx of monthTransactions) {
    const amt = roundCents(tx.amount || 0);
    const cat = tx.category || "Shopping & Misc.";
    spendByCategory[cat] = roundCents((spendByCategory[cat] || 0) + amt);
    totalTrackedSpend = roundCents(totalTrackedSpend + amt);

    const cardLast4 = normalizeCardLast4(tx.cardLast4);
    const cardKey = cardLast4 || "UNASSIGNED";
    const cardMeta = cardLast4
      ? pncCards.find((c) => normalizeCardLast4(c.last4) === cardLast4)
      : null;
    const prevCard = spendByCardMap.get(cardKey) || {
      cardKey,
      cardLast4,
      label: getCardDisplayLabel(cardLast4, pncCards),
      owner: cardMeta?.owner || (cardLast4 ? null : "Household"),
      cardType: cardMeta?.cardType || null,
      total: 0,
      count: 0
    };
    prevCard.total = roundCents(prevCard.total + amt);
    prevCard.count += 1;
    spendByCardMap.set(cardKey, prevCard);

    const matchedOb = txMatchedObByTx.get(tx) || null;
    if (capCategories.has(cat) && !matchedOb) {
      variableActualTotal = roundCents(variableActualTotal + amt);
    } else if (!matchedOb) {
      unlinkedFixedActuals = roundCents(unlinkedFixedActuals + amt);
    }
  }

  const spendByCard = Array.from(spendByCardMap.values())
    .map((entry) => ({
      ...entry,
      pct: totalTrackedSpend > 0 ? roundCents((entry.total / totalTrackedSpend) * 100) : 0
    }))
    .sort((a, b) => b.total - a.total);

  // 5. Spendable Checking EOM vs Protected Savings & Growth Separation (EP-1 fix)
  const bankAccounts = Array.isArray(profile?.bankAccounts) ? profile.bankAccounts : [];
  const checkingAcct = bankAccounts.find((a) => a.type === "checking" || a.id === "acct-checking");
  const checkingUpdatedDate = checkingAcct?.updatedDate || todayIso;
  const checkingBalance = roundCents(
    bankAccounts.filter((a) => a.type === "checking" || a.id === "acct-checking").reduce((s, a) => s + (Number(a.balance) || 0), 0)
  );
  const savingsOnlyBalance = roundCents(
    bankAccounts.filter((a) => a.type === "savings" || a.id === "acct-savings").reduce((s, a) => s + (Number(a.balance) || 0), 0)
  );
  const growthBalance = roundCents(
    bankAccounts.filter((a) => a.type === "growth" || a.id === "acct-growth").reduce((s, a) => s + (Number(a.balance) || 0), 0)
  );
  const savingsBalance = roundCents(
    bankAccounts.filter((a) => a.type !== "checking" && a.id !== "acct-checking").reduce((s, a) => s + (Number(a.balance) || 0), 0)
  );
  const totalBankBalance = roundCents(checkingBalance + savingsBalance);
  const hasBankBalanceConfigured = Boolean(
    (checkingAcct && !checkingAcct.needsVerify) || checkingBalance !== 0 || savingsBalance !== 0
  );

  // Paychecks in `monthKey` arriving AFTER `checkingUpdatedDate`
  const remainingPaychecksInMonth = roundCents(
    paydayEvents
      .filter((p) => p.isoDate > checkingUpdatedDate)
      .reduce((s, p) => s + p.amount, 0)
  );

  // Unlinked Quick-Add receipts dated AFTER `checkingUpdatedDate` on Checking (Main)
  // AND any fixed-bill payments dated AFTER `checkingUpdatedDate` (not yet reflected in Checking snapshot!)
  const postSnapshotUnlinkedSpend = roundCents(
    monthTransactions
      .filter(
        (tx) =>
          tx.date > checkingUpdatedDate &&
          normalizeAccountId(tx.accountId) === "acct-checking" &&
          !txMatchedObByTx.has(tx)
      )
      .reduce((s, tx) => s + roundCents(tx.amount || 0), 0)
  );
  const postSnapshotPaidBillOutflows = roundCents(
    fixedBills.reduce((sum, b) => {
      if (b.isPaid && b.paidAt && b.paidAt > checkingUpdatedDate) {
        return sum + roundCents(b.paidAmount ?? b.effectiveAmount);
      }
      if (!b.isPaid && b.isReconciledByTx && b.reconciledDate && b.reconciledDate > checkingUpdatedDate) {
        const tx = txMatchedBillMap.get(b.id);
        if (!tx || normalizeAccountId(tx.accountId) === "acct-checking") {
          return sum + roundCents(b.reconciledAmount ?? b.effectiveAmount);
        }
      }
      return sum;
    }, 0)
  );

  // Spendable Checking EOM = Checking Snapshot + Remaining Month Paychecks - Unpaid Fixed Bills - Post-Snapshot Paid Bills - Unpaid CC Paydown - Uncovered Policy Renewals - Post-Snapshot Receipts
  const checkingMonthKey = checkingUpdatedDate.slice(0, 7);
  const isCrossMonthProjection = monthKey !== checkingMonthKey;
  const projectedCheckingEom = roundCents(
    checkingBalance +
      remainingPaychecksInMonth -
      unpaidFixedBillsRemaining -
      postSnapshotPaidBillOutflows -
      unpaidCashSinkingOutflows -
      renewalUncoveredCashDue -
      postSnapshotUnlinkedSpend
  );
  const projectedEomBankBalance = roundCents(projectedCheckingEom + savingsBalance);

  // Quick-Win #1: Safe-to-Spend Daily & Until-Next-Payday Allowance
  const { year: mYear, month: mNum } = parseMonthKey(monthKey);
  const totalDaysInMonth = daysInMonth(mYear, mNum);
  const isCurrentMonth = monthKey === todayIso.slice(0, 7);
  const todayDayNum = Number(todayIso.slice(8, 10)) || 1;
  const daysLeftInMonth = isCurrentMonth ? Math.max(1, totalDaysInMonth - todayDayNum + 1) : totalDaysInMonth;
  const futurePaydays = [
    ...paydayEvents.filter((p) => p.isoDate > todayIso),
    ...(profile?.incomeStreams || [])
      .filter((s) => Number(s.amount) > 0)
      .flatMap((s) => computeStreamPaydaysForMonth(s, shiftMonthKey(monthKey, 1)))
      .filter((p) => p.isoDate > todayIso)
  ].sort((a, b) => a.isoDate.localeCompare(b.isoDate));
  const nextPayday = futurePaydays[0] || null;
  const daysUntilNextPayday = nextPayday
    ? Math.max(
        1,
        Math.round(
          (Date.UTC(...nextPayday.isoDate.split("-").map((v, i) => (i === 1 ? Number(v) - 1 : Number(v)))) -
            Date.UTC(...todayIso.split("-").map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))))) /
            86400000
        )
      )
    : daysLeftInMonth;
  const safeToSpend = {
    totalBuffer: projectedCheckingEom,
    dailyAllowance: roundCents(Math.max(0, projectedCheckingEom) / daysLeftInMonth),
    daysLeftInMonth,
    nextPaydayDate: nextPayday?.isoDate || null,
    nextPaydayAmount: nextPayday?.amount || 0,
    nextPaydayMember: nextPayday?.member || null,
    daysUntilNextPayday,
    untilPaydayAllowance: roundCents(Math.max(0, projectedCheckingEom) / daysUntilNextPayday),
    isCrossMonthProjection
  };

  // Quick-Win #3: Bill-Price-Hike & Anomaly Alerts (compare current paid/override amount vs prior 3-month avg)
  const billPriceAlerts = [];
  for (const b of fixedBills) {
    if (b.isBeforeEffectiveStart) continue;
    const currentAmt = b.isPaid
      ? roundCents(b.paidAmount ?? b.effectiveAmount)
      : b.isReconciledByTx
      ? roundCents(b.reconciledAmount ?? b.effectiveAmount)
      : b.hasStatementOverride
      ? roundCents(b.effectiveAmount)
      : null;
    if (currentAmt === null || currentAmt <= 0) continue;
    const priorAmts = [];
    for (let offset = 1; offset <= 3; offset++) {
      const pmKey = shiftMonthKey(monthKey, -offset);
      const st = billStatuses?.[`${pmKey}_${b.id}`];
      const val = st?.paidAmount ?? st?.statementOverrideAmount ?? null;
      if (val !== null && Number(val) > 0) priorAmts.push(Number(val));
    }
    if (priorAmts.length === 0) continue;
    const avg = roundCents(priorAmts.reduce((s, v) => s + v, 0) / priorAmts.length);
    const delta = roundCents(currentAmt - avg);
    const pct = avg > 0 ? roundCents((delta / avg) * 100) : 0;
    if (delta >= 10 || (delta >= 3 && pct >= 12)) {
      billPriceAlerts.push({
        billId: b.id,
        billName: b.name,
        currentAmt,
        avgAmt: avg,
        delta,
        pct,
        monthsCompared: priorAmts.length
      });
    }
  }

  // Budget limit progress bars
  const capProgress = budgetCaps.map((cap) => {
    const spent = roundCents(spendByCategory[cap.category] || 0);
    const limit = cap.effectiveAmount;
    const pct = limit > 0 ? roundCents((spent / limit) * 100) : 0;
    const severity = pct >= 100 ? "alert" : pct >= 80 ? "warn" : "ok";
    return {
      id: cap.id,
      name: cap.name,
      category: cap.category,
      spent,
      limit,
      pct,
      severity,
      sliderMin: cap.sliderMin,
      sliderMax: cap.sliderMax,
      sliderStep: cap.sliderStep,
      needsVerify: cap.needsVerify
    };
  });

  const effectiveFixedBillsTotal = roundCents(fixedBillsPaidTotal + unpaidFixedBillsRemaining);
  const plannedOutflowTotal = roundCents(
    fixedBillsTotal + sinkingFundsTotal + renewalUncoveredCashDue + variableBudgetCapTotal
  );
  const effectiveVariableOutflow = Math.max(variableBudgetCapTotal, variableActualTotal);
  const netProjectedRemaining = roundCents(
    monthlyIncome - effectiveFixedBillsTotal - sinkingFundsTotal - renewalUncoveredCashDue - effectiveVariableOutflow - unlinkedFixedActuals
  );
  const netActualCashRemaining = roundCents(
    monthlyIncome - effectiveFixedBillsTotal - sinkingFundsTotal - renewalUncoveredCashDue - variableActualTotal - unlinkedFixedActuals
  );

  return {
    monthKey,
    monthLabel: formatMonthLabel(monthKey),
    monthlyIncome,
    annualizedMonthlyIncome,
    isBonusPaycheckMonth,
    streamSchedules,
    paydayEvents,
    remainingPaychecksInMonth,
    fixedBills,
    sinkingFunds,
    budgetCaps,
    fixedBillsTotal,
    fixedBillsPaidTotal,
    unpaidFixedBillsRemaining,
    unpaidCashSinkingOutflows,
    renewalUncoveredCashDue,
    bankAccounts,
    checkingBalance,
    checkingUpdatedDate,
    savingsOnlyBalance,
    growthBalance,
    savingsBalance,
    totalBankBalance,
    hasBankBalanceConfigured,
    projectedCheckingEom,
    projectedEomBankBalance,
    isCrossMonthProjection,
    postSnapshotPaidBillOutflows,
    safeToSpend,
    billPriceAlerts,
    sinkingFundsTotal,
    variableBudgetCapTotal,
    variableActualTotal,
    unlinkedFixedActuals,
    plannedOutflowTotal,
    netProjectedRemaining,
    netActualCashRemaining,
    capProgress,
    spendByCategory,
    spendByCard,
    totalTrackedSpend,
    monthTransactions,
    petStats: calculatePetConsumption(settings, obligations),
    mortgageStats: calculateMortgageProjection(profile?.mortgage, todayIso)
  };
}
