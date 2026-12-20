/**
 * Theme-Reactive Chart.js Analytics Controller
 * 1. Category Outflow Mix Doughnut Chart (aligned with computeMonthlySummary rollups)
 * 2. 6-Month Cash-Flow & Payday Forecast Bar Chart (reflecting exact 2- vs 3-paycheck months,
 *    Jan 2027 Laurie Insurance activation, and Feb 2027 Rogue Insurance renewal!)
 */

import { computeMonthlySummary, shiftMonthKey, formatShortMonthLabel, roundCents } from "./scheduler.js";

let doughnutChart = null;
let cashflowBarChart = null;
let cardSpendChart = null;

function getThemePalette() {
  const s = getComputedStyle(document.documentElement);
  const pick = (v, fb) => s.getPropertyValue(v).trim() || fb;
  return [
    pick("--accent-primary", "#E5A663"),
    pick("--accent-ok", "#8DB896"),
    pick("--accent-warn", "#F0CC73"),
    pick("--accent-alert", "#F08A70"),
    pick("--chart-5", "#84B4CC"),
    pick("--chart-6", "#D49BAE"),
    pick("--chart-7", "#B3A4FA"),
    pick("--chart-8", "#9AC978")
  ];
}

export function renderDashboardCharts(snapshot) {
  const ChartCtor = window.Chart;
  if (!ChartCtor) return;

  const { data, selectedMonth, todayIso, summary } = snapshot;
  const palette = getThemePalette();

  const doughnutCanvas = document.getElementById("category-doughnut-chart");
  if (doughnutCanvas) {
    const housingSum = summary.fixedBills
      .filter((b) => b.group === "housing")
      .reduce((acc, b) => acc + b.effectiveAmount, 0);
    const insSum =
      summary.fixedBills.filter((b) => b.group === "insurance").reduce((a, b) => a + b.effectiveAmount, 0) +
      summary.sinkingFunds.filter((b) => b.group === "insurance").reduce((a, b) => a + b.effectiveAmount + b.uncoveredRenewalCash, 0);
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
    const diningVal = Math.max(
      (summary.spendByCategory["Restaurants & Fast Food"] || 0) + (summary.spendByCategory["Dining Out & Movie Nights"] || 0),
      summary.budgetCaps.find((c) => c.id === "cap-dining-movies")?.effectiveAmount || 0
    );
    const entertainmentVal = summary.spendByCategory["Entertainment & Movie Nights"] || 0;
    const shoppingVal = summary.spendByCategory["Shopping & Misc."] || 0;
    const subsAndSinkingVal =
      summary.fixedBills.filter((b) => b.group === "subscriptions").reduce((a, b) => a + b.effectiveAmount, 0) +
      summary.sinkingFunds
        .filter((s) => s.group !== "insurance" && !s.category.includes("Pets"))
        .reduce((a, b) => a + b.effectiveAmount + b.uncoveredRenewalCash, 0) +
      Math.max(
        summary.spendByCategory["Home & Hardware"] || 0,
        summary.budgetCaps.find((c) => c.id === "cap-home-hardware")?.effectiveAmount || 0
      ) +
      entertainmentVal +
      shoppingVal +
      (summary.unlinkedFixedActuals || 0);

    const labels = [
      "Housing & Utilities",
      "Groceries & House",
      "Insurance & Rogue",
      "Pets (Bubba & Cats)",
      "Subs, Shop & Home",
      "Rogue Fuel/Maint",
      "Restaurants & Fast Food"
    ];
    const values = [
      housingSum,
      groceriesVal,
      insSum,
      petsSum,
      subsAndSinkingVal,
      rogueFuelVal,
      diningVal
    ].map((v) => roundCents(v));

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
          plugins: { centerTitle: "COMMITTED MIX" }
        }
      });
    }
  }

  const barCanvas = document.getElementById("cashflow-bar-chart");
  if (barCanvas) {
    const months = [-1, 0, 1, 2, 3, 4].map((offset) => shiftMonthKey(selectedMonth, offset));
    const labels = months.map((m) => formatShortMonthLabel(m));
    const incomeSeries = [];
    const outflowSeries = [];
    const fixedPlusSinkingSeries = [];

    months.forEach((mKey) => {
      const mSum = mKey === selectedMonth ? summary : computeMonthlySummary(data, mKey, todayIso);
      incomeSeries.push(mSum.monthlyIncome);
      fixedPlusSinkingSeries.push(roundCents(mSum.fixedBillsTotal + mSum.sinkingFundsTotal + mSum.renewalUncoveredCashDue));
      outflowSeries.push(
        roundCents(
          mSum.fixedBillsTotal +
            mSum.sinkingFundsTotal +
            mSum.renewalUncoveredCashDue +
            Math.max(mSum.variableBudgetCapTotal, mSum.variableActualTotal) +
            mSum.unlinkedFixedActuals
        )
      );
    });

    const datasets = [
      { label: "Actual Month Income", data: incomeSeries, backgroundColor: palette[1] },
      { label: "Fixed + Sinking", data: fixedPlusSinkingSeries, backgroundColor: palette[0] },
      { label: "Total Committed Outflow", data: outflowSeries, backgroundColor: palette[3] }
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

  const cardCanvas = document.getElementById("card-spend-chart");
  if (cardCanvas) {
    const cardRows = (summary.spendByCard || []).filter((c) => c.total > 0);
    if (cardRows.length === 0) {
      if (cardSpendChart) {
        cardSpendChart.destroy();
        cardSpendChart = null;
      }
    } else {
      const labels = cardRows.map((c) => c.label);
      const values = cardRows.map((c) => roundCents(c.total));
      if (cardSpendChart && cardSpendChart.canvas === cardCanvas) {
        cardSpendChart.data.labels = labels;
        cardSpendChart.data.datasets[0].data = values;
        cardSpendChart.data.datasets[0].backgroundColor = palette;
        cardSpendChart.update();
      } else {
        if (cardSpendChart) cardSpendChart.destroy();
        cardSpendChart = new ChartCtor(cardCanvas, {
          type: "doughnut",
          data: {
            labels,
            datasets: [{ data: values, backgroundColor: palette }]
          },
          options: {
            height: 210,
            plugins: { centerTitle: "BY PNC CARD" }
          }
        });
      }
    }
  }
}
