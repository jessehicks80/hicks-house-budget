/**
 * Hicks Household Recurring Bill Scheduler, Sinking Fund, Pet Math & Mortgage Engine
 * Pure ES6 functions — deterministic and testable in Node (`node --test`) and Browser.
 */

export function roundCents(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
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
  const d = new Date(year, month - 1 + deltaMonths, 1);
  return formatMonthKey(d.getFullYear(), d.getMonth() + 1);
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
 * Exact Pet Consumption Math (GEMINI.md Section 2)
 * - Bubba Wet Food: $45 / 12 cans @ 1/day = $112.50/mo (30-day average) or $45.00 per-shipment
 * - Bubba Chewy Vitamins: $50.91/mo
 * - Lylee & Dash Wet Food: $25 / 24 cans @ 1/day = $31.25/mo
 * Baseline Run-Rate Total = $194.66/mo
 */
export function calculatePetConsumption(settings = {}, obligations = []) {
  const mode = settings.bubbaFoodMode || "run_rate";
  const bubbaBill = obligations.find((o) => o.id === "bill-bubba-wet-food");
  const chewyBill = obligations.find((o) => o.id === "bill-bubba-vitamins");
  const catsBill = obligations.find((o) => o.id === "bill-cats-wet-food");
  const vetSink = obligations.find((o) => o.id === "sink-pet-vet");

  const bubbaRunRate = bubbaBill
    ? roundCents((Number(bubbaBill.packPrice || 45) / Number(bubbaBill.packCans || 12)) * Number(bubbaBill.cansPerDay || 1) * 30)
    : 112.50;
  const bubbaPerShipment = bubbaBill ? roundCents(bubbaBill.perShipmentAmount || bubbaBill.packPrice || 45) : 45.00;
  const bubbaEffective = mode === "per_shipment" ? bubbaPerShipment : bubbaRunRate;

  const chewyMonthly = chewyBill ? roundCents(chewyBill.amount) : 50.91;
  const catsRunRate = catsBill
    ? roundCents((Number(catsBill.packPrice || 25) / Number(catsBill.packCans || 24)) * Number(catsBill.cansPerDay || 1) * 30)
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
 * Computes effective monthly amount for an obligation in `monthKey` (`YYYY-MM`),
 * honoring effectiveStart (`2027-01-01` for Laurie's Insurance),
 * Bubba food toggle, Prime monthly/annual toggle, Costco tier, and statement overrides.
 */
export function resolveObligationForMonth(obligation, monthKey, settings = {}, billStatus = null) {
  const { year, month } = parseMonthKey(monthKey);
  const lastDay = daysInMonth(year, month);
  const clampedDueDay = obligation.dueDay ? Math.min(Number(obligation.dueDay), lastDay) : null;
  const dueDateIso = clampedDueDay
    ? `${monthKey}-${String(clampedDueDay).padStart(2, "0")}`
    : null;

  // Check effectiveStart gate (e.g. Laurie's Insurance starts 2027-01-01)
  let isBeforeEffectiveStart = false;
  if (obligation.effectiveStart) {
    const startMonthKey = obligation.effectiveStart.slice(0, 7);
    if (monthKey < startMonthKey) {
      isBeforeEffectiveStart = true;
    }
  }

  let effectiveAmount = roundCents(obligation.amount || 0);

  if (obligation.isBubbaWetFood) {
    effectiveAmount =
      settings.bubbaFoodMode === "per_shipment"
        ? roundCents(obligation.perShipmentAmount || 45.00)
        : roundCents(obligation.runRateAmount || 112.50);
  } else if (obligation.isPrimeToggleable) {
    effectiveAmount =
      settings.primeBillingMode === "annual"
        ? roundCents((obligation.annualAmount || 139.00) / 12)
        : roundCents(obligation.amount || 14.99);
  } else if (obligation.isCostcoToggleable) {
    effectiveAmount =
      settings.costcoTier === "executive"
        ? roundCents(130.00 / 12)
        : roundCents(65.00 / 12);
  }

  // Monthly email bill override (e.g. CenterPoint winter heating email statement)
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
    isBeforeEffectiveStart,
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

/**
 * Computes human-friendly due countdown & alert state relative to `todayIso` (`YYYY-MM-DD`).
 */
export function evaluateDueAlert(resolvedBill, todayIso) {
  if (resolvedBill.isBeforeEffectiveStart) {
    return {
      state: "upcoming_effective",
      label: "Upcoming Jan 1",
      daysDelta: null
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
  if (resolvedBill.isPaid) {
    return {
      state: "paid",
      label: resolvedBill.paidAt ? `Paid ✓ (${formatShortUsDate(resolvedBill.paidAt)})` : "Paid ✓",
      daysDelta: 0
    };
  }
  if (!resolvedBill.dueDateIso) {
    return { state: "reserve", label: "Monthly Reserve", daysDelta: null };
  }

  const diff = daysBetweenIso(todayIso, resolvedBill.dueDateIso);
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
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * Parses pasted CenterPoint Energy email statement text to extract amount & optional due date.
 */
export function parseCenterPointEmailStatement(rawText, fallbackYear = 2026) {
  const text = String(rawText || "");
  if (!text.trim()) return { amount: null, dueDate: null };

  // Prioritize amount near keywords ("Amount Due", "Total Due", "New Charges", "Balance")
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
 */
export function calculateMortgageProjection(mortgage = {}) {
  const balance = Math.max(0, Number(mortgage.principalBalance ?? 199649.55));
  const originalBalance = Math.max(balance, Number(mortgage.originalBalance ?? 205000));
  const annualRate = Math.max(0, Number(mortgage.interestRate ?? 6.675));
  const monthlyRate = annualRate / 100 / 12;
  const escrowMonthly = roundCents(mortgage.escrowMonthly ?? 441.08);
  const totalPayment = roundCents(mortgage.monthlyPayment ?? 1728.32);
  const basePiPayment = roundCents(mortgage.piPayment ?? Math.max(0, totalPayment - escrowMonthly));
  const extraPrincipal = roundCents(mortgage.extraPrincipal ?? 0);

  const nextMonthInterest = roundCents(balance * monthlyRate);
  const nextMonthBasePrincipal = roundCents(Math.max(0, basePiPayment - nextMonthInterest));
  const nextMonthTotalPrincipal = roundCents(nextMonthBasePrincipal + extraPrincipal);

  function simulate(extraMonthly) {
    let bal = balance;
    let months = 0;
    let totalInterest = 0;
    const pi = basePiPayment + extraMonthly;
    if (bal <= 0) return { months: 0, totalInterest: 0 };
    if (monthlyRate > 0 && pi <= bal * monthlyRate) {
      return { months: 600, totalInterest: roundCents(bal * monthlyRate * 600) };
    }
    while (bal > 0.005 && months < 600) {
      const interest = bal * monthlyRate;
      const principalPaid = Math.min(bal, pi - interest);
      totalInterest += interest;
      bal -= principalPaid;
      months++;
    }
    return { months, totalInterest: roundCents(totalInterest) };
  }

  const baselineSim = simulate(0);
  const acceleratedSim = simulate(extraPrincipal);
  const interestSaved = roundCents(Math.max(0, baselineSim.totalInterest - acceleratedSim.totalInterest));
  const monthsSaved = Math.max(0, baselineSim.months - acceleratedSim.months);

  const nowYear = 2026;
  const nowMonth = 11;
  const payoffDate = new Date(nowYear, nowMonth - 1 + acceleratedSim.months, 1);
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
    escrowBalance: roundCents(mortgage.escrowBalance ?? 2205.40),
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
 * Computes Monthly Household Summary Rollup for any `monthKey` (`YYYY-MM`).
 */
export function computeMonthlySummary(state, monthKey, todayIso = "2026-11-27") {
  const { profile, obligations, billStatuses, transactions } = state;
  const settings = profile?.settings || {};

  // 1. Monthly Income across paycheck streams
  const monthlyIncome = roundCents(
    (profile?.incomeStreams || []).reduce((sum, stream) => {
      const amt = Number(stream.amount) || 0;
      switch (stream.cadence) {
        case "weekly":
          return sum + (amt * 52) / 12;
        case "biweekly":
          return sum + (amt * 26) / 12;
        case "semimonthly":
          return sum + amt * 2;
        default:
          return sum + amt;
      }
    }, 0)
  );

  // 2. Resolve obligations for month
  const resolved = obligations.map((ob) => {
    const statusKey = `${monthKey}_${ob.id}`;
    const billStatus = billStatuses?.[statusKey] || null;
    const item = resolveObligationForMonth(ob, monthKey, settings, billStatus);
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
    fixedBills.reduce((sum, b) => sum + (b.isPaid ? Number(b.paidAmount ?? b.effectiveAmount) : 0), 0)
  );
  const unpaidFixedBillsRemaining = roundCents(
    fixedBills.reduce((sum, b) => sum + (!b.isPaid ? b.effectiveAmount : 0), 0)
  );

  // Bank Accounts Cash on Hand + Projected End-of-Month Balance
  // (Cleared CSV transactions are ALREADY reflected in today's bank balance, so EOM Cash = Current Bank Balance - Unpaid Bills Left!)
  const bankAccounts = Array.isArray(profile?.bankAccounts) ? profile.bankAccounts : [];
  const checkingBalance = roundCents(
    bankAccounts.filter((a) => a.type === "checking").reduce((s, a) => s + (Number(a.balance) || 0), 0)
  );
  const savingsBalance = roundCents(
    bankAccounts.filter((a) => a.type !== "checking").reduce((s, a) => s + (Number(a.balance) || 0), 0)
  );
  const totalBankBalance = roundCents(checkingBalance + savingsBalance);
  const hasBankBalanceConfigured = bankAccounts.some((a) => !a.needsVerify || Number(a.balance) !== 0);
  const projectedEomBankBalance = roundCents(totalBankBalance - unpaidFixedBillsRemaining);

  const sinkingFundsTotal = roundCents(
    sinkingFunds.reduce((sum, s) => sum + s.effectiveAmount, 0)
  );

  const variableBudgetCapTotal = roundCents(
    budgetCaps.reduce((sum, c) => sum + c.effectiveAmount, 0)
  );

  // 3. Month's actual transactions
  const monthTransactions = (transactions || [])
    .filter((tx) => String(tx.date || "").startsWith(monthKey))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  const fixedCategories = new Set(["Housing & Utilities", "Insurance & Health", "Pets (Bubba, Lylee & Dash)", "Subscriptions & Streaming"]);
  const sinkingCategories = new Set(["Sinking Funds & Bulk Reserve", "Credit Card Paydown"]);

  // Category spend map
  const spendByCategory = {};
  let variableActualTotal = 0;

  for (const tx of monthTransactions) {
    const amt = roundCents(tx.amount || 0);
    const cat = tx.category || "Groceries & Household";
    spendByCategory[cat] = roundCents((spendByCategory[cat] || 0) + amt);

    if (!tx.linkedBillId && !fixedCategories.has(cat) && !sinkingCategories.has(cat)) {
      variableActualTotal = roundCents(variableActualTotal + amt);
    }
  }

  // Budget limit progress bars (each variable cap + fixed groups)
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

  // Effective variable commitment = max(planned budget cap, actual variable spend) for safe cash-flow planning,
  // while also exposing actual-only net remaining!
  const plannedOutflowTotal = roundCents(fixedBillsTotal + sinkingFundsTotal + variableBudgetCapTotal);
  const effectiveVariableOutflow = Math.max(variableBudgetCapTotal, variableActualTotal);
  const netProjectedRemaining = roundCents(monthlyIncome - fixedBillsTotal - sinkingFundsTotal - effectiveVariableOutflow);
  const netActualCashRemaining = roundCents(monthlyIncome - fixedBillsTotal - sinkingFundsTotal - variableActualTotal);

  return {
    monthKey,
    monthLabel: formatMonthLabel(monthKey),
    monthlyIncome,
    fixedBills,
    sinkingFunds,
    budgetCaps,
    fixedBillsTotal,
    fixedBillsPaidTotal,
    unpaidFixedBillsRemaining,
    checkingBalance,
    savingsBalance,
    totalBankBalance,
    hasBankBalanceConfigured,
    projectedEomBankBalance,
    sinkingFundsTotal,
    variableBudgetCapTotal,
    variableActualTotal,
    plannedOutflowTotal,
    netProjectedRemaining,
    netActualCashRemaining,
    capProgress,
    spendByCategory,
    monthTransactions,
    petStats: calculatePetConsumption(settings, obligations),
    mortgageStats: calculateMortgageProjection(profile?.mortgage)
  };
}
