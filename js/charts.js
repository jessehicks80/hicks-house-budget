/**
 * Theme-Reactive Chart.js Analytics Controller
 * Renders:
 * 1. Category Breakdown Doughnut Chart
 * 2. 6-Month Cash-Flow & Obligation Forecast Bar Chart (showing Jan 2027 Laurie Ins activation!)
 */

import { computeMonthlySummary, shiftMonthKey, formatShortMonthLabel } from "./scheduler.js";

let doughnutChart = null;
let cashflowBarChart = null;

function getThemePalette() {
  const s = getComputedStyle(document.documentElement);
  const pick = (v, fb) => s.getPropertyValue(v).trim() || fb;
  return [
    pick("--accent-primary", "#E09F5A"),
    pick("--accent-ok", "#84A98C"),
    pick("--accent-warn", "#E9C46A"),
    pick("--accent-alert", "#D96B52"),
    pick("--chart-5", "#7EA8BE"),
    pick("--chart-6", "#B5838D"),
    pick("--chart-7", "#9C89B8"),
    pick("--chart-8", "#6D9DC5")
  ];
}

export function renderDashboardCharts(snapshot) {
  const ChartCtor = window.Chart;
  if (!ChartCtor) return;

  const { data, selectedMonth, todayIso, summary } = snapshot;
  const palette = getThemePalette();

  // 1. Category Breakdown Doughnut (Combines planned fixed/sinking by group + variable spend/caps)
  const doughnutCanvas = document.getElementById("category-doughnut-chart");
  if (doughnutCanvas) {
    const housingSum = summary.fixedBills
      .filter((b) => b.group === "housing")
      .reduce((acc, b) => acc + b.effectiveAmount, 0);
    const insSum =
      summary.fixedBills.filter((b) => b.group === "insurance").reduce((a, b) => a + b.effectiveAmount, 0) +
      summary.sinkingFunds.filter((b) => b.group === "insurance").reduce((a, b) => a + b.effectiveAmount, 0);
    const petsSum =
      summary.fixedBills.filter((b) => b.group === "pets").reduce((a, b) => a + b.effectiveAmount, 0) +
      summary.sinkingFunds.filter((b) => b.category.includes("Pets")).reduce((a, b) => a + b.effectiveAmount, 0);
    const groceriesVal = Math.max(
      summary.spendByCategory["Groceries & Household"] || 0,
      summary.budgetCaps.find((c) => c.id === "cap-groceries")?.effectiveAmount || 0
    );
    const rogueFuelVal = Math.max(
      summary.spendByCategory["2019 Nissan Rogue Fuel & Maint."] || 0,
      summary.budgetCaps.find((c) => c.id === "cap-rogue-fuel")?.effectiveAmount || 0
    );
    const diningMoviesVal = Math.max(
      summary.spendByCategory["Dining Out & Movie Nights"] || 0,
      summary.budgetCaps.find((c) => c.id === "cap-dining-movies")?.effectiveAmount || 0
    );
    const subsAndSinkingVal =
      summary.fixedBills.filter((b) => b.group === "subscriptions").reduce((a, b) => a + b.effectiveAmount, 0) +
      summary.sinkingFunds
        .filter((s) => s.group !== "insurance" && !s.category.includes("Pets"))
        .reduce((a, b) => a + b.effectiveAmount, 0) +
      Math.max(
        summary.spendByCategory["Home & Hardware"] || 0,
        summary.budgetCaps.find((c) => c.id === "cap-home-hardware")?.effectiveAmount || 0
      );

    const labels = [
      "Housing & Utilities",
      "Groceries & House",
      "Insurance & Rogue",
      "Pets (Bubba & Cats)",
      "Subs & Sinking",
      "Rogue Fuel/Maint",
      "Dining & Movies"
    ];
    const values = [
      housingSum,
      groceriesVal,
      insSum,
      petsSum,
      subsAndSinkingVal,
      rogueFuelVal,
      diningMoviesVal
    ].map((v) => Math.round(v * 100) / 100);

    if (doughnutChart && doughnutChart.canvas === doughnutCanvas) {
      doughnutChart.data.labels = labels;
      doughnutChart.data.datasets[0].data = values;
      doughnutChart.data.datasets[0].backgroundColor = palette;
      doughnutChart.update();
    } else {
      if (doughnutChart) doughnutChart.destroy();
      doughnutChart = new ChartCtor(doughnutCanvas, {
        type: "doughnut",
        data: {
          labels,
          datasets: [{ data: values, backgroundColor: palette }]
        },
        options: {
          height: 235,
          plugins: { centerTitle: "PLANNED MIX" }
        }
      });
    }
  }

  // 2. 6-Month Cash-Flow Trend Bar Chart (Selected Month -1 to +4, showing Jan 2027 step-up!)
  const barCanvas = document.getElementById("cashflow-bar-chart");
  if (barCanvas) {
    const months = [-1, 0, 1, 2, 3, 4].map((offset) => shiftMonthKey(selectedMonth, offset));
    const labels = months.map((m) => formatShortMonthLabel(m));
    const incomeSeries = [];
    const outflowSeries = [];
    const fixedPlusSinkingSeries = [];

    months.forEach((mKey) => {
      const mSum = computeMonthlySummary(data, mKey, todayIso);
      incomeSeries.push(mSum.monthlyIncome);
      fixedPlusSinkingSeries.push(Math.round((mSum.fixedBillsTotal + mSum.sinkingFundsTotal) * 100) / 100);
      outflowSeries.push(
        Math.round(
          (mSum.fixedBillsTotal + mSum.sinkingFundsTotal + Math.max(mSum.variableBudgetCapTotal, mSum.variableActualTotal)) * 100
        ) / 100
      );
    });

    const datasets = [
      { label: "Net Income", data: incomeSeries, backgroundColor: palette[1] },
      { label: "Fixed + Sinking", data: fixedPlusSinkingSeries, backgroundColor: palette[0] },
      { label: "Total Planned Outflow", data: outflowSeries, backgroundColor: palette[3] }
    ];

    if (cashflowBarChart && cashflowBarChart.canvas === barCanvas) {
      cashflowBarChart.data.labels = labels;
      cashflowBarChart.data.datasets = datasets;
      cashflowBarChart.update();
    } else {
      if (cashflowBarChart) cashflowBarChart.destroy();
      cashflowBarChart = new ChartCtor(barCanvas, {
        type: "bar",
        data: { labels, datasets },
        options: { height: 235 }
      });
    }
  }
}
