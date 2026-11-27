/**
 * Hicks Household Financial Command Center — Main Application Controller
 */

import { icon } from "../vendor/icons.js";
import { BUDGET_CATEGORIES, QUICK_ADD_MERCHANT_PRESETS } from "./seed-data.js";
import {
  shiftMonthKey,
  parseMonthKey,
  daysInMonth,
  parseCenterPointEmailStatement,
  formatUsDate
} from "./scheduler.js";
import { analyzeCsvStatement } from "./csv-importer.js";
import { HouseholdStore } from "./store.js";
import { renderDashboardCharts } from "./charts.js";

const THEMES = [
  { id: "lofi-cozy", label: "Lo-Fi Cozy", metaColor: "#1C1714" },
  { id: "sage-sand", label: "Sage & Sand Daylight", metaColor: "#F3EEE3" },
  { id: "crt-retro", label: "80s CRT Retro", metaColor: "#0B100D" },
  { id: "midnight-slate", label: "Midnight Slate", metaColor: "#0F172A" }
];

const store = new HouseholdStore();

// Ephemeral CSV preview state
let csvPreviewState = null;
let toastTimer = null;

function usd(val) {
  const num = Number(val) || 0;
  const sign = num < 0 ? "-" : "";
  return (
    sign +
    "$" +
    Math.abs(num).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(message) {
  const el = document.getElementById("toast-root");
  if (!el) return;
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3400);
}

/* ========================= THEME ENGINE ========================= */

function applyTheme(themeId, persist = true) {
  const found = THEMES.find((t) => t.id === themeId) || THEMES[0];
  document.documentElement.setAttribute("data-theme", found.id);
  const meta = document.getElementById("meta-theme-color");
  if (meta) meta.setAttribute("content", found.metaColor);
  const lbl = document.getElementById("theme-cycler-label");
  if (lbl) lbl.textContent = found.label;
  try {
    localStorage.setItem("hicks_active_theme", found.id);
  } catch { /* ignore */ }

  if (persist && store.data?.profile?.settings?.theme !== found.id) {
    store.updateSettings({ theme: found.id });
  } else {
    renderDashboardCharts(store.getSnapshot());
  }
}

function cycleTheme() {
  const cur = document.documentElement.getAttribute("data-theme") || "lofi-cozy";
  const idx = THEMES.findIndex((t) => t.id === cur);
  const next = THEMES[(idx + 1) % THEMES.length];
  applyTheme(next.id, true);
  showToast(`Switched theme to ${next.label}`);
}

/* ========================= STATIC CHROME ICONS ========================= */

function initStaticChrome() {
  document.getElementById("brand-crest-icon").innerHTML = icon("home", 22);
  document.getElementById("theme-cycler-icon").innerHTML = icon("palette", 17);
  document.getElementById("quick-add-btn-icon").innerHTML = icon("plus", 18);

  document.getElementById("tab-btn-dashboard").innerHTML = `${icon("chart", 17)}<span>Dashboard &amp; Analytics</span>`;
  document.getElementById("tab-btn-bills").innerHTML = `${icon("calendar", 17)}<span>Recurring Bills &amp; Calendar</span>`;
  document.getElementById("tab-btn-transactions").innerHTML = `${icon("receipt", 17)}<span>Household Ledger</span>`;
  document.getElementById("tab-btn-importer").innerHTML = `${icon("fileSpreadsheet", 17)}<span>CSV Bank Importer</span>`;

  document.getElementById("mnav-dashboard").innerHTML = `${icon("chart", 19)}<span>Dashboard</span>`;
  document.getElementById("mnav-bills").innerHTML = `${icon("calendar", 19)}<span>Bills</span>`;
  document.getElementById("mnav-quick-add").innerHTML = `${icon("plus", 21)}<span>Add</span>`;
  document.getElementById("mnav-transactions").innerHTML = `${icon("receipt", 19)}<span>Ledger</span>`;
  document.getElementById("mnav-importer").innerHTML = `${icon("upload", 19)}<span>CSV</span>`;

  document.getElementById("btn-prev-month").addEventListener("click", () => {
    store.setSelectedMonth(shiftMonthKey(store.selectedMonth, -1));
  });
  document.getElementById("btn-next-month").addEventListener("click", () => {
    store.setSelectedMonth(shiftMonthKey(store.selectedMonth, 1));
  });
  document.getElementById("btn-theme-cycler").addEventListener("click", cycleTheme);
  document.getElementById("btn-sync-status").addEventListener("click", () => openSyncModal());
  document.getElementById("btn-open-quick-add").addEventListener("click", () => openQuickAddModal());
  document.getElementById("mnav-quick-add").addEventListener("click", () => openQuickAddModal());

  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      store.setActiveTab(btn.getAttribute("data-tab"));
    });
  });
}

/* ========================= RENDER MASTER ========================= */

function renderApp(snapshot) {
  const { selectedMonth, activeTab, syncStatus, summary, data } = snapshot;

  // Header month + sync indicator
  document.getElementById("header-month-label").textContent = summary.monthLabel;

  const syncIconEl = document.getElementById("sync-status-icon");
  const syncLabelEl = document.getElementById("sync-status-label");
  if (syncStatus.mode === "firebase" && syncStatus.authUser) {
    syncIconEl.innerHTML = icon("cloud", 17);
    syncLabelEl.textContent = `${syncStatus.authUser.member} • Live Sync`;
  } else if (syncStatus.mode === "unauthorized") {
    syncIconEl.innerHTML = icon("alert", 17);
    syncLabelEl.textContent = "Unauthorized Account";
  } else if (syncStatus.configured) {
    syncIconEl.innerHTML = icon("shield", 17);
    syncLabelEl.textContent = "Sign in with Google";
  } else {
    syncIconEl.innerHTML = icon("cloudOff", 17);
    syncLabelEl.textContent = "Local-First";
  }

  // Surface persistent Unauthorized Household Account banner if a non-allowlisted Google account tried to sign in
  let unauthBanner = document.getElementById("unauthorized-account-banner");
  if (syncStatus.mode === "unauthorized") {
    if (!unauthBanner) {
      unauthBanner = document.createElement("div");
      unauthBanner.id = "unauthorized-account-banner";
      unauthBanner.className = "card";
      unauthBanner.style.cssText = "margin-bottom:16px;border-color:var(--accent-alert);background:color-mix(in srgb, var(--accent-alert) 14%, var(--bg-surface))";
      const mainEl = document.querySelector("main.app-container");
      mainEl.insertBefore(unauthBanner, mainEl.firstChild);
    }
    unauthBanner.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px">
        <div>
          <strong style="color:var(--accent-alert);display:flex;align-items:center;gap:6px">
            ${icon("alert", 18)} Unauthorized Household Account
          </strong>
          <div style="font-size:0.84rem;margin-top:3px">
            Signed out <strong>${escapeHtml(syncStatus.unauthorizedEmail || "account")}</strong> immediately. Access is restricted strictly to <code>jessehicks80@gmail.com</code> and <code>lauriejennifer2@gmail.com</code>.
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm tap-target" id="banner-switch-google-btn">
          Switch Google Account
        </button>
      </div>
    `;
    unauthBanner.querySelector("#banner-switch-google-btn")?.addEventListener("click", () => {
      store.adapter.signInWithGoogle(false);
    });
  } else if (unauthBanner) {
    unauthBanner.remove();
  }

  // Active tab visibility
  ["dashboard", "bills", "transactions", "importer"].forEach((t) => {
    const panel = document.getElementById(`view-${t}`);
    if (panel) panel.classList.toggle("hidden", t !== activeTab);
  });
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-tab") === activeTab);
  });

  renderKpiCards(summary, data);

  if (activeTab === "dashboard") {
    renderDashboardView(snapshot);
    requestAnimationFrame(() => renderDashboardCharts(snapshot));
  } else if (activeTab === "bills") {
    renderBillsAndCalendarView(snapshot);
  } else if (activeTab === "transactions") {
    renderTransactionsView(snapshot);
  } else if (activeTab === "importer") {
    renderCsvImporterView(snapshot);
  }
}

/* ========================= TOP 5 KPI CARDS ========================= */

function renderKpiCards(summary, data) {
  const grid = document.getElementById("kpi-summary-grid");
  const incomeNeedsVerify = (data.profile.incomeStreams || []).some((s) => s.needsVerify);
  const bankNeedsSet = !summary.hasBankBalanceConfigured;

  const bankBarVar = bankNeedsSet
    ? "var(--accent-warn)"
    : summary.projectedEomBankBalance >= 0
    ? "var(--accent-ok)"
    : "var(--accent-alert)";

  const netColorVar =
    summary.netProjectedRemaining < 0
      ? "var(--accent-alert)"
      : summary.netProjectedRemaining < 500
      ? "var(--accent-warn)"
      : "var(--accent-ok)";

  const laurieNote =
    summary.monthKey < "2027-01"
      ? "Laurie Ins. starts Jan 1"
      : "Incl. Laurie Ins. ($353.89)";

  grid.innerHTML = `
    <article class="kpi-card" style="--kpi-bar: ${bankBarVar}">
      <div class="kpi-label">
        <span>Bank Balance</span>
        <button type="button" class="pill ${bankNeedsSet ? "pill-warn" : "pill-ok"} pill-interactive" data-action="edit-bank-balance">
          ${bankNeedsSet ? "+ Set Balance" : "Update Cash"}
        </button>
      </div>
      <div class="kpi-value mono-num">${usd(summary.totalBankBalance)}</div>
      <div class="kpi-foot">
        <span>${bankNeedsSet ? "Click to enter/upload" : `Chk ${usd(summary.checkingBalance)}`}</span>
        <span class="mono-num" style="color:${summary.projectedEomBankBalance >= 0 ? "var(--accent-ok)" : "var(--accent-alert)"}">
          EOM: ${usd(summary.projectedEomBankBalance)}
        </span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: var(--accent-ok)">
      <div class="kpi-label">
        <span>Monthly Income</span>
        <button type="button" class="pill ${incomeNeedsVerify ? "pill-warn" : "pill-neutral"} pill-interactive" data-action="edit-income">
          ${incomeNeedsVerify ? "Verify Amount" : "Edit Paychecks"}
        </button>
      </div>
      <div class="kpi-value mono-num">${usd(summary.monthlyIncome)}</div>
      <div class="kpi-foot">
        <span>Jesse + Laurie Pool</span>
        <span>${(data.profile.incomeStreams || []).length} streams</span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: var(--accent-primary)">
      <div class="kpi-label">
        <span>Fixed Bills Total</span>
        <span class="pill pill-neutral">${usd(summary.unpaidFixedBillsRemaining)} left</span>
      </div>
      <div class="kpi-value mono-num">${usd(summary.fixedBillsTotal)}</div>
      <div class="kpi-foot">
        <span>${usd(summary.fixedBillsPaidTotal)} paid</span>
        <span>${laurieNote}</span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: var(--accent-warn)">
      <div class="kpi-label">
        <span>Variable Spending</span>
        <span class="pill pill-neutral">Cap ${usd(summary.variableBudgetCapTotal)}</span>
      </div>
      <div class="kpi-value mono-num">${usd(summary.variableActualTotal)}</div>
      <div class="kpi-foot">
        <span>Logged receipts/CSV</span>
        <span>${summary.variableBudgetCapTotal > 0 ? Math.round((summary.variableActualTotal / summary.variableBudgetCapTotal) * 100) : 0}% of cap</span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: var(--chart-5)">
      <div class="kpi-label">
        <span>Sinking Reserved</span>
        <span class="pill pill-ok">Rogue $99.33/mo</span>
      </div>
      <div class="kpi-value mono-num">${usd(summary.sinkingFundsTotal)}</div>
      <div class="kpi-foot">
        <span>Auto • Beef • Costco</span>
        <span>${summary.sinkingFunds.length} funds</span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: ${netColorVar}">
      <div class="kpi-label">
        <span>Monthly Cash Flow</span>
        <span class="pill ${summary.netProjectedRemaining >= 0 ? "pill-ok" : "pill-alert"}">
          ${summary.netProjectedRemaining >= 0 ? "Surplus" : "Over Cap"}
        </span>
      </div>
      <div class="kpi-value mono-num" style="color:${netColorVar}">${usd(summary.netProjectedRemaining)}</div>
      <div class="kpi-foot">
        <span>Income − Outflow</span>
        <span>${summary.hasBankBalanceConfigured ? `Bank EOM: ${usd(summary.projectedEomBankBalance)}` : `Net: ${usd(summary.netActualCashRemaining)}`}</span>
      </div>
    </article>
  `;

  grid.querySelector('[data-action="edit-bank-balance"]')?.addEventListener("click", () => openBankBalanceModal());
  grid.querySelector('[data-action="edit-income"]')?.addEventListener("click", () => openIncomeModal());
}

/* ========================= DASHBOARD VIEW ========================= */

function renderDashboardView(snapshot) {
  const container = document.getElementById("view-dashboard");
  const { summary, data } = snapshot;
  const mStats = summary.mortgageStats;
  const petStats = summary.petStats;
  const rogueSink = summary.sinkingFunds.find((s) => s.id === "sink-rogue-insurance");
  const centerPoint = summary.fixedBills.find((b) => b.id === "bill-centerpoint-gas");

  const rogueSaved = Number(rogueSink?.sinkingSaved || 298);
  const rogueGoal = Number(rogueSink?.renewalAmount || 596);
  const roguePct = Math.min(100, Math.round((rogueSaved / rogueGoal) * 100));

  container.innerHTML = `
    <!-- Row 1: Spending vs. Budget Progress Bars + Charts -->
    <div class="dashboard-grid-2">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("wallet", 19)} Spending vs. Budget Limits</h2>
            <p class="card-subtitle">80% amber warning &amp; 100% terracotta alert thresholds • Live Groceries slider</p>
          </div>
          <button type="button" class="btn btn-sm" data-goto-tab="bills">Manage All Caps →</button>
        </div>

        ${summary.capProgress
          .map((cap) => {
            const widthPct = Math.min(100, Math.max(2, cap.pct));
            const weeklyAmt = (cap.limit / 4.333).toFixed(0);
            const stateBadge =
              cap.severity === "alert"
                ? `<span class="pill pill-alert">100%+ Alert (${cap.pct}%)</span>`
                : cap.severity === "warn"
                ? `<span class="pill pill-warn">80%+ Warning (${cap.pct}%)</span>`
                : `<span class="pill pill-ok">${cap.pct}% Used</span>`;

            return `
              <div class="progress-row">
                <div class="progress-top">
                  <div>
                    <strong>${escapeHtml(cap.name)}</strong>
                    ${
                      cap.needsVerify
                        ? `<button type="button" class="pill pill-warn pill-interactive" data-edit-bill="${cap.id}">Verify Amount</button>`
                        : `<button type="button" class="pill pill-neutral pill-interactive" data-edit-bill="${cap.id}">Edit</button>`
                    }
                  </div>
                  <div class="mono-num" style="font-size:0.86rem">
                    <strong>${usd(cap.spent)}</strong> / ${usd(cap.limit)} ${stateBadge}
                  </div>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${cap.severity}" style="width:${cap.spent === 0 ? 0 : widthPct}%"></div>
                </div>
                ${
                  cap.id === "cap-groceries"
                    ? `
                    <div style="display:flex;align-items:center;gap:12px;margin-top:8px">
                      <span style="font-size:0.74rem;color:var(--text-secondary);white-space:nowrap">Cap Slider (~$${weeklyAmt}/wk):</span>
                      <input type="range" min="${cap.sliderMin}" max="${cap.sliderMax}" step="${cap.sliderStep}" value="${cap.limit}" id="slider-groceries-cap" aria-label="Groceries Monthly Budget Slider" />
                    </div>
                  `
                    : ""
                }
              </div>
            `;
          })
          .join("")}

        <!-- CenterPoint Quick Banner -->
        ${
          centerPoint
            ? `
          <div class="progress-row" style="margin-top:12px;border-color:var(--border-strong)">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px">
              <div>
                <div style="font-weight:700;display:flex;align-items:center;gap:6px">
                  ${icon("flame", 16)} CenterPoint Energy Natural Gas (${usd(centerPoint.effectiveAmount)})
                </div>
                <div style="font-size:0.76rem;color:var(--text-secondary)">
                  Due ${centerPoint.clampedDueDay}th • ${
                    centerPoint.hasStatementOverride
                      ? "Confirmed from email statement for " + summary.monthLabel
                      : "Seasonal placeholder — paste winter email bill when it arrives"
                  }
                </div>
              </div>
              <button type="button" class="btn btn-warn btn-sm tap-target" id="dash-btn-centerpoint">
                ${centerPoint.hasStatementOverride ? "✓ Email Bill Updated (Edit)" : "⚠️ Est. — Update from Email Bill"}
              </button>
            </div>
          </div>
        `
            : ""
        }
      </div>

      <!-- Charts Column -->
      <div style="display:flex;flex-direction:column;gap:18px">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">${icon("chart", 19)} Category Outflow Mix</h2>
              <p class="card-subtitle">Hover slices for USD &amp; share • Click legend items to toggle</p>
            </div>
          </div>
          <div>
            <canvas id="category-doughnut-chart" data-height="225"></canvas>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">${icon("calendar", 19)} 6-Month Cash-Flow Forecast</h2>
              <p class="card-subtitle">Automatically reflects Laurie's $353.89 insurance starting Jan 2027</p>
            </div>
          </div>
          <div>
            <canvas id="cashflow-bar-chart" data-height="215"></canvas>
          </div>
        </div>
      </div>
    </div>

    <!-- Row 2: Dedicated Trackers (Mortgage Amortization, 2019 Rogue Sinking Fund, Pets Run-Rate) -->
    <div class="dashboard-grid-3">
      <!-- 1. Rate / Newrez Mortgage Amortization Widget -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("home", 19)} Rate / Newrez Mortgage</h2>
            <p class="card-subtitle">${mStats.annualRate}% APR • Draft ACH Due 1st • ${usd(data.profile.mortgage.monthlyPayment)}/mo</p>
          </div>
          <button type="button" class="pill pill-neutral pill-interactive" id="btn-edit-mortgage">Details</button>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px">
          <span style="font-size:0.78rem;color:var(--text-secondary)">Remaining Principal</span>
          <strong class="mono-num" style="font-size:1.34rem;color:var(--accent-primary)">${usd(mStats.balance)}</strong>
        </div>
        <div class="progress-track" style="margin-bottom:10px">
          <div class="progress-fill ok" style="width:${Math.max(4, mStats.paidOffPct)}%"></div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:0.78rem;margin-bottom:12px">
          <div style="background:var(--bg-elevated);padding:8px 10px;border-radius:10px">
            <div style="color:var(--text-secondary)">Next P&amp;I Split</div>
            <div class="mono-num"><strong>${usd(mStats.nextMonthTotalPrincipal)}</strong> Prin / ${usd(mStats.nextMonthInterest)} Int</div>
          </div>
          <div style="background:var(--bg-elevated);padding:8px 10px;border-radius:10px">
            <div style="color:var(--text-secondary)">Escrow (${usd(mStats.escrowMonthly)}/mo)</div>
            <div class="mono-num">Bal: <strong>${usd(mStats.escrowBalance)}</strong></div>
          </div>
        </div>

        <div style="background:var(--bg-elevated);padding:10px 12px;border-radius:12px;border:1px solid var(--border-subtle)">
          <div style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px">
            <span>Extra Monthly Principal:</span>
            <strong class="mono-num" style="color:var(--accent-ok)">+${usd(mStats.extraPrincipal)}/mo</strong>
          </div>
          <input type="range" min="0" max="500" step="25" value="${mStats.extraPrincipal}" id="slider-extra-principal" aria-label="Extra Monthly Mortgage Principal" />
          <div style="display:flex;justify-content:space-between;font-size:0.75rem;color:var(--text-secondary);margin-top:4px">
            <span>Est. Payoff: <strong>${mStats.payoffLabel}</strong></span>
            <span>Saves <strong style="color:var(--accent-ok)">${usd(mStats.interestSaved)}</strong> (${mStats.monthsSaved} mo)</span>
          </div>
        </div>
      </div>

      <!-- 2. 2019 Nissan Rogue Auto Insurance Sinking Fund -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("car", 19)} 2019 Nissan Rogue Ins.</h2>
            <p class="card-subtitle">Conner Insurance • $596.00 / 6-Mo Renewal</p>
          </div>
          <span class="pill pill-ok">Paid Through 02/01/2027</span>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px">
          <span style="font-size:0.78rem;color:var(--text-secondary)">Sinking Reserve Saved</span>
          <strong class="mono-num" style="font-size:1.3rem">${usd(rogueSaved)} <span style="font-size:0.84rem;color:var(--text-secondary)">/ ${usd(rogueGoal)}</span></strong>
        </div>
        <div class="progress-track" style="margin-bottom:12px">
          <div class="progress-fill ok" style="width:${roguePct}%"></div>
        </div>

        <div style="background:var(--bg-elevated);padding:11px 12px;border-radius:12px;font-size:0.81rem;margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px">
            <span style="color:var(--text-secondary)">Auto Monthly Accrual:</span>
            <strong class="mono-num">${usd(rogueSink?.effectiveAmount || 99.33)}/mo</strong>
          </div>
          <div style="display:flex;justify-content:space-between">
            <span style="color:var(--text-secondary)">Next 6-Mo Policy Due:</span>
            <strong class="mono-num">02/01/2027 (${Math.max(0, rogueSink?.alert?.daysDelta ?? 66)}d)</strong>
          </div>
        </div>

        <button type="button" class="btn btn-sage tap-target" style="width:100%" data-mark-paid="sink-rogue-insurance">
          ${rogueSink?.isPaid ? "✓ $99.33 Reserve Logged This Month" : "+ Log $99.33 Monthly Reserve Transfer"}
        </button>
      </div>

      <!-- 3. Pet Consumption Run-Rate Engine (Bubba, Lylee & Dash) -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("paw", 19)} Pets Run-Rate Engine</h2>
            <p class="card-subtitle">Bubba (130-lb Black Lab), Lylee &amp; Dash</p>
          </div>
          <span class="pill pill-ok mono-num">${usd(petStats.activeFoodAndSupplements)}/mo</span>
        </div>

        <div style="display:flex;flex-direction:column;gap:7px;font-size:0.81rem;margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;background:var(--bg-elevated);padding:8px 10px;border-radius:10px">
            <span>Bubba Wet Food (Amazon S&amp;S)</span>
            <strong class="mono-num">${usd(petStats.bubbaEffective)}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;background:var(--bg-elevated);padding:8px 10px;border-radius:10px">
            <span>Bubba Chewy Vitamins (Auto-Ship)</span>
            <strong class="mono-num">${usd(petStats.chewyMonthly)}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;background:var(--bg-elevated);padding:8px 10px;border-radius:10px">
            <span>Lylee &amp; Dash Wet Food (24pk @ 1/d)</span>
            <strong class="mono-num">${usd(petStats.catsRunRate)}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;padding:4px 6px;color:var(--text-secondary)">
            <span>+ Vet / Preventatives Sinking Buffer:</span>
            <strong class="mono-num">${usd(petStats.vetBuffer)}/mo</strong>
          </div>
        </div>

        <div class="segmented-toggle" role="group" aria-label="Bubba Wet Food Calculation Mode">
          <button type="button" class="${petStats.mode === "run_rate" ? "active" : ""}" data-bubba-mode="run_rate">
            Run-Rate ($112.50)
          </button>
          <button type="button" class="${petStats.mode === "per_shipment" ? "active" : ""}" data-bubba-mode="per_shipment">
            Per-Pack ($45.00)
          </button>
        </div>
      </div>
    </div>
  `;

  // Wire dashboard interactive controls
  container.querySelector("#slider-groceries-cap")?.addEventListener("change", (e) => {
    const val = Number(e.target.value);
    store.updateObligation("cap-groceries", { amount: val, needsVerify: false });
    showToast(`Groceries & Household cap set to ${usd(val)}/mo`);
  });

  container.querySelector("#slider-extra-principal")?.addEventListener("input", (e) => {
    const val = Number(e.target.value);
    store.updateMortgage({ extraPrincipal: val });
  });

  container.querySelector("#dash-btn-centerpoint")?.addEventListener("click", () => openCenterPointModal());
  container.querySelector("#btn-edit-mortgage")?.addEventListener("click", () => openMortgageModal());

  container.querySelectorAll("[data-bubba-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-bubba-mode");
      store.updateSettings({ bubbaFoodMode: mode });
      showToast(
        mode === "run_rate"
          ? "Bubba Wet Food set to 30-day Run-Rate ($112.50/mo -> $194.66 Pet Baseline)"
          : "Bubba Wet Food set to Per-Shipment ($45.00)"
      );
    });
  });

  container.querySelectorAll("[data-edit-bill]").forEach((btn) => {
    btn.addEventListener("click", () => openEditObligationModal(btn.getAttribute("data-edit-bill")));
  });

  container.querySelectorAll("[data-mark-paid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      store.toggleBillPaid(btn.getAttribute("data-mark-paid"), snapshot.selectedMonth);
    });
  });

  container.querySelectorAll("[data-goto-tab]").forEach((btn) => {
    btn.addEventListener("click", () => store.setActiveTab(btn.getAttribute("data-goto-tab")));
  });
}

/* ========================= RECURRING BILLS & CALENDAR VIEW ========================= */

function renderBillsAndCalendarView(snapshot) {
  const container = document.getElementById("view-bills");
  const { selectedMonth, todayIso, summary, data } = snapshot;
  const { year, month } = parseMonthKey(selectedMonth);
  const totalDays = daysInMonth(year, month);
  const firstDow = new Date(year, month - 1, 1).getDay(); // 0=Sun

  // Map due day -> resolved items
  const byDay = {};
  [...summary.fixedBills, ...summary.sinkingFunds].forEach((item) => {
    if (!item.clampedDueDay) return;
    if (!byDay[item.clampedDueDay]) byDay[item.clampedDueDay] = [];
    byDay[item.clampedDueDay].push(item);
  });

  const cellsHtml = [];
  for (let i = 0; i < firstDow; i++) {
    cellsHtml.push(`<div class="cal-cell empty"></div>`);
  }
  for (let d = 1; d <= totalDays; d++) {
    const iso = `${selectedMonth}-${String(d).padStart(2, "0")}`;
    const isToday = iso === todayIso;
    const dayItems = byDay[d] || [];
    const chips = dayItems
      .map((item) => {
        const cls = item.isPaid
          ? "paid"
          : item.isBeforeEffectiveStart
          ? ""
          : item.alert.state === "overdue"
          ? "alert"
          : item.alert.state === "due_soon" || item.alert.state === "due_today"
          ? "warn"
          : "";
        const shortName = item.name.split("(")[0].trim().slice(0, 14);
        const dispAmt = item.isBeforeEffectiveStart ? "Jan 1" : `$${Math.round(item.effectiveAmount)}`;
        return `<div class="cal-chip ${cls}" title="${escapeHtml(item.name)}: ${usd(item.scheduledAmount)}">${escapeHtml(shortName)} · ${dispAmt}</div>`;
      })
      .join("");

    cellsHtml.push(`
      <div class="cal-cell ${isToday ? "today" : ""}" data-cal-day="${d}">
        <div class="cal-day-num mono-num">
          <span>${d}</span>
          ${isToday ? `<span style="color:var(--accent-primary)">Today</span>` : ""}
        </div>
        ${chips}
      </div>
    `);
  }

  const groups = [
    { key: "housing", title: "Housing & Utilities (Greenfield, IN)", items: summary.fixedBills.filter((b) => b.group === "housing") },
    {
      key: "insurance",
      title: "Insurance & Health (Includes 2019 Nissan Rogue Sinking Reserve)",
      items: [
        ...summary.fixedBills.filter((b) => b.group === "insurance"),
        ...summary.sinkingFunds.filter((s) => s.group === "insurance")
      ]
    },
    { key: "pets", title: "Pets Baseline — Bubba, Lylee & Dash ($194.66/mo Run-Rate)", items: summary.fixedBills.filter((b) => b.group === "pets") },
    { key: "subscriptions", title: "Discovered Subscriptions (Click 'Verify Amount' to Confirm)", items: summary.fixedBills.filter((b) => b.group === "subscriptions") },
    { key: "sinking", title: "Sinking Funds & Debt Paydown Trackers", items: summary.sinkingFunds.filter((s) => s.group !== "insurance") },
    { key: "caps", title: "Monthly Variable Spending Caps", items: summary.budgetCaps }
  ];

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">${icon("calendar", 19)} ${summary.monthLabel} Recurring Bill Timeline</h2>
          <p class="card-subtitle">Use ◀ ▶ in the top bar to preview January 2027 (Laurie's Insurance activation) &amp; February 2027 (Rogue Insurance renewal)</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm" data-jump-month="2026-11">Nov 2026</button>
          <button type="button" class="btn btn-sm" data-jump-month="2027-01">Jan 2027 (Laurie Ins.)</button>
          <button type="button" class="btn btn-sm" data-jump-month="2027-02">Feb 2027 (Rogue Renewal)</button>
        </div>
      </div>

      <div class="calendar-weekdays">
        <div>Sun</div><div>Mon</div><div>Tue</div><div>Wed</div><div>Thu</div><div>Fri</div><div>Sat</div>
      </div>
      <div class="calendar-grid">
        ${cellsHtml.join("")}
      </div>
    </div>

    ${groups
      .map(
        (grp) => `
      <div class="bill-group-section">
        <h3 class="bill-group-title">
          <span>${grp.title}</span>
          <span class="mono-num">${usd(grp.items.reduce((s, x) => s + x.effectiveAmount, 0))}/mo</span>
        </h3>
        <div class="bill-list">
          ${grp.items.map((item) => renderBillCardHtml(item, data.profile.settings)).join("")}
        </div>
      </div>
    `
      )
      .join("")}
  `;

  // Bind jump month buttons
  container.querySelectorAll("[data-jump-month]").forEach((btn) => {
    btn.addEventListener("click", () => store.setSelectedMonth(btn.getAttribute("data-jump-month")));
  });

  // Bind Mark Paid / Undo
  container.querySelectorAll("[data-bill-pay]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-bill-pay");
      store.toggleBillPaid(id, selectedMonth);
      showToast(`Updated bill payment & household ledger (${store.getDefaultMember()})`);
    });
  });

  // Bind CenterPoint Email Modal
  container.querySelectorAll("[data-centerpoint-modal]").forEach((btn) => {
    btn.addEventListener("click", () => openCenterPointModal());
  });

  // Bind Edit / Verify Amount Modal
  container.querySelectorAll("[data-edit-obligation]").forEach((btn) => {
    btn.addEventListener("click", () => openEditObligationModal(btn.getAttribute("data-edit-obligation")));
  });

  // Inline Bubba / Prime / Costco toggles
  container.querySelectorAll("[data-toggle-bubba]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextMode = data.profile.settings.bubbaFoodMode === "run_rate" ? "per_shipment" : "run_rate";
      store.updateSettings({ bubbaFoodMode: nextMode });
    });
  });

  container.querySelectorAll("[data-toggle-prime]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextMode = data.profile.settings.primeBillingMode === "monthly" ? "annual" : "monthly";
      store.updateSettings({ primeBillingMode: nextMode });
      showToast(`Amazon Prime switched to ${nextMode === "annual" ? "Annual ($11.58/mo)" : "Monthly ($14.99/mo)"}`);
    });
  });

  container.querySelectorAll("[data-toggle-costco]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTier = data.profile.settings.costcoTier === "gold" ? "executive" : "gold";
      store.updateSettings({ costcoTier: nextTier });
      showToast(`Costco Membership switched to ${nextTier === "executive" ? "$130/yr Executive ($10.83/mo)" : "$65/yr Gold Star ($5.42/mo)"}`);
    });
  });
}

function renderBillCardHtml(item, settings) {
  const alertPillClass =
    item.alert?.state === "paid" || item.alert?.state === "paid_through"
      ? "pill-ok"
      : item.alert?.state === "overdue"
      ? "pill-alert"
      : item.alert?.state === "due_today" || item.alert?.state === "due_soon" || item.alert?.state === "upcoming_effective"
      ? "pill-warn"
      : "pill-neutral";

  return `
    <article class="bill-item ${item.isPaid ? "paid" : ""} ${item.isBeforeEffectiveStart ? "inactive" : ""}" data-bill-id="${item.id}">
      <div>
        <div class="bill-top">
          <div style="display:flex;gap:10px;align-items:flex-start">
            <div class="bill-icon-box">${icon(item.icon || "receipt", 19)}</div>
            <div>
              <div style="font-weight:700;font-size:0.95rem">${escapeHtml(item.name)}</div>
              <div style="font-size:0.76rem;color:var(--text-secondary)">${escapeHtml(item.notes || "")}</div>
            </div>
          </div>
          <div style="text-align:right;flex-shrink:0">
            <div class="mono-num" style="font-weight:800;font-size:1.12rem">
              ${item.isBeforeEffectiveStart ? `<span style="color:var(--text-muted)">$0.00</span>` : usd(item.effectiveAmount)}
            </div>
            ${
              item.isBeforeEffectiveStart
                ? `<div class="mono-num" style="font-size:0.72rem;color:var(--accent-warn)">(${usd(item.scheduledAmount)} Jan 1)</div>`
                : `<div style="font-size:0.7rem;color:var(--text-secondary)">${item.clampedDueDay ? `Due ${item.clampedDueDay}th` : "Monthly Target"}</div>`
            }
          </div>
        </div>

        <div class="bill-badges">
          ${item.alert ? `<span class="pill ${alertPillClass}">${escapeHtml(item.alert.label)}</span>` : ""}
          ${item.autoPay ? `<span class="pill pill-ok">⚡ ${escapeHtml(item.autoPayLabel || "Auto-Pay")}</span>` : ""}
          ${item.badgeText ? `<span class="pill pill-neutral">${escapeHtml(item.badgeText)}</span>` : ""}
          ${
            item.isEstimatedEmailBill
              ? `<button type="button" class="pill ${item.hasStatementOverride ? "pill-ok" : "pill-warn"} pill-interactive" data-centerpoint-modal="1">
                  ${item.hasStatementOverride ? "✓ Updated from Email Bill" : "⚠️ Est. — Update from Email Bill"}
                </button>`
              : ""
          }
          ${
            item.needsVerify
              ? `<button type="button" class="pill pill-warn pill-interactive" data-edit-obligation="${item.id}">Verify Amount</button>`
              : ""
          }
          ${
            item.isBubbaWetFood
              ? `<button type="button" class="pill pill-neutral pill-interactive" data-toggle-bubba="1">
                  Mode: ${settings.bubbaFoodMode === "run_rate" ? "Monthly Run-Rate ($112.50)" : "Per-Shipment ($45.00)"} ⇄
                </button>`
              : ""
          }
          ${
            item.isPrimeToggleable
              ? `<button type="button" class="pill pill-neutral pill-interactive" data-toggle-prime="1">
                  ${settings.primeBillingMode === "annual" ? "Annual ($11.58/mo)" : "Monthly ($14.99)"} ⇄
                </button>`
              : ""
          }
          ${
            item.isCostcoToggleable
              ? `<button type="button" class="pill pill-neutral pill-interactive" data-toggle-costco="1">
                  ${settings.costcoTier === "executive" ? "$130/yr Executive" : "$65/yr Gold Star"} ⇄
                </button>`
              : ""
          }
        </div>
      </div>

      <div class="bill-actions">
        <button type="button" class="btn btn-sm" data-edit-obligation="${item.id}">
          ${icon("edit", 14)} <span>Edit</span>
        </button>
        ${
          item.kind === "budget_cap"
            ? `<span style="font-size:0.76rem;color:var(--text-secondary)">Tracked via receipts &amp; CSV</span>`
            : item.isBeforeEffectiveStart
            ? `<span class="pill pill-warn">Activates Jan 1, 2027</span>`
            : `<button type="button" class="btn ${item.isPaid ? "btn-sage" : "btn-primary"} btn-sm tap-target" data-bill-pay="${item.id}">
                ${icon("check", 15)}
                <span>${item.isPaid ? "Paid ✓ (Click to Undo)" : "Mark Paid / Log Transaction"}</span>
              </button>`
        }
      </div>
    </article>
  `;
}

/* ========================= TRANSACTIONS LEDGER VIEW ========================= */

let ledgerCategoryFilter = "ALL";
let ledgerMemberFilter = "ALL";

function renderTransactionsView(snapshot) {
  const container = document.getElementById("view-transactions");
  const allTx = snapshot.data.transactions || [];

  const filtered = allTx.filter((tx) => {
    if (ledgerCategoryFilter !== "ALL" && tx.category !== ledgerCategoryFilter) return false;
    if (ledgerMemberFilter !== "ALL" && tx.loggedBy !== ledgerMemberFilter) return false;
    return true;
  });

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">${icon("receipt", 19)} Unified Household Expense Ledger</h2>
          <p class="card-subtitle">Real-time shared log for Jesse &amp; Laurie • Excludes business/side-hustle accounts</p>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          <select id="filter-ledger-member" class="form-select" style="width:auto">
            <option value="ALL" ${ledgerMemberFilter === "ALL" ? "selected" : ""}>All Members (Jesse &amp; Laurie)</option>
            <option value="Jesse" ${ledgerMemberFilter === "Jesse" ? "selected" : ""}>Logged by Jesse</option>
            <option value="Laurie" ${ledgerMemberFilter === "Laurie" ? "selected" : ""}>Logged by Laurie</option>
          </select>
          <select id="filter-ledger-category" class="form-select" style="width:auto">
            <option value="ALL">All Categories</option>
            ${BUDGET_CATEGORIES.map(
              (c) => `<option value="${escapeHtml(c)}" ${ledgerCategoryFilter === c ? "selected" : ""}>${escapeHtml(c)}</option>`
            ).join("")}
          </select>
          <button type="button" class="btn btn-primary" id="ledger-btn-add">+ Add Expense</button>
        </div>
      </div>

      <div class="data-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Merchant / Description</th>
              <th>Category</th>
              <th>Logged By</th>
              <th>Amount</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${
              filtered.length === 0
                ? `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-secondary)">No transactions match this filter yet. Use Quick-Add or CSV Bank Importer!</td></tr>`
                : filtered
                    .map(
                      (tx) => `
                  <tr>
                    <td class="mono-num">${escapeHtml(tx.date)}</td>
                    <td>
                      <strong>${escapeHtml(tx.merchant)}</strong>
                      ${tx.notes ? `<div style="font-size:0.74rem;color:var(--text-secondary)">${escapeHtml(tx.notes)}</div>` : ""}
                    </td>
                    <td><span class="pill pill-neutral">${escapeHtml(tx.category)}</span></td>
                    <td>${escapeHtml(tx.loggedBy || "Jesse")}</td>
                    <td class="mono-num" style="font-weight:700">${usd(tx.amount)}</td>
                    <td>
                      <button type="button" class="btn btn-sm" data-del-tx="${tx.id}" title="Delete Transaction" aria-label="Delete Transaction">
                        ${icon("trash", 15)}
                      </button>
                    </td>
                  </tr>
                `
                    )
                    .join("")
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector("#filter-ledger-member")?.addEventListener("change", (e) => {
    ledgerMemberFilter = e.target.value;
    renderTransactionsView(store.getSnapshot());
  });
  container.querySelector("#filter-ledger-category")?.addEventListener("change", (e) => {
    ledgerCategoryFilter = e.target.value;
    renderTransactionsView(store.getSnapshot());
  });
  container.querySelector("#ledger-btn-add")?.addEventListener("click", () => openQuickAddModal());
  container.querySelectorAll("[data-del-tx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      store.deleteTransaction(btn.getAttribute("data-del-tx"));
      showToast("Transaction removed");
    });
  });
}

/* ========================= CSV BANK STATEMENT IMPORTER VIEW ========================= */

function renderCsvImporterView(snapshot) {
  const container = document.getElementById("view-importer");

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">${icon("fileSpreadsheet", 19)} Smart CSV Bank &amp; Credit Card Statement Importer</h2>
          <p class="card-subtitle">Auto-detects Date, Description &amp; Amount • Maps Greenfield merchants • Blocks side-hustle scope &amp; duplicates</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn tap-target" id="btn-importer-bank-balance">
            ${icon("wallet", 16)} <span>Set / Upload Bank Balance</span>
          </button>
          <button type="button" class="btn btn-sage tap-target" id="btn-load-sample-csv">
            ${icon("sparkles", 16)} <span>Load Greenfield Sample CSV</span>
          </button>
          <a href="./sample-data/hicks-sample-statement.csv" download class="btn btn-sm" style="text-decoration:none">
            ${icon("download", 15)} <span>Download Sample</span>
          </a>
        </div>
      </div>

      <div class="csv-dropzone" id="csv-dropzone">
        <div style="margin-bottom:8px;color:var(--accent-primary)">${icon("upload", 32)}</div>
        <div style="font-weight:700;font-size:1rem;margin-bottom:4px">Drag &amp; drop any Bank or Credit Card CSV file here</div>
        <div style="font-size:0.8rem;color:var(--text-secondary);margin-bottom:14px">
          Supports Chase, Capital One, Huntington, Greenfield local credit unions, Best Buy &amp; standard exports
        </div>
        <label class="btn btn-primary tap-target" style="cursor:pointer">
          <input type="file" accept=".csv,text/csv" id="csv-file-input" style="display:none" />
          <span>Choose CSV Statement File</span>
        </label>
      </div>

      ${csvPreviewState ? renderCsvPreviewTableHtml(csvPreviewState) : ""}
    </div>
  `;

  const dropzone = container.querySelector("#csv-dropzone");
  const fileInput = container.querySelector("#csv-file-input");

  const handleRawCsv = (csvText) => {
    csvPreviewState = analyzeCsvStatement(csvText, snapshot.data.transactions);
    csvPreviewState.rawText = csvText;
    csvPreviewState.loggedBy = store.getDefaultMember();
    csvPreviewState.applyDetectedBalance = Boolean(csvPreviewState.detectedBalance);
    renderCsvImporterView(store.getSnapshot());
    showToast(`Parsed ${csvPreviewState.stats.total} rows (${csvPreviewState.stats.ready} ready to import)`);
  };

  container.querySelector("#btn-importer-bank-balance")?.addEventListener("click", () => openBankBalanceModal());

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) file.text().then(handleRawCsv);
  });

  fileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) file.text().then(handleRawCsv);
  });

  container.querySelector("#btn-load-sample-csv")?.addEventListener("click", async () => {
    const res = await fetch("./sample-data/hicks-sample-statement.csv");
    const text = await res.text();
    handleRawCsv(text);
  });

  if (csvPreviewState) {
    // Column override selectors
    ["dateCol", "descCol", "amountCol"].forEach((colKey) => {
      container.querySelector(`[data-col-map="${colKey}"]`)?.addEventListener("change", (e) => {
        const nextOverrides = {
          dateCol: Number(container.querySelector('[data-col-map="dateCol"]').value),
          descCol: Number(container.querySelector('[data-col-map="descCol"]').value),
          amountCol: Number(container.querySelector('[data-col-map="amountCol"]').value)
        };
        const raw = csvPreviewState.rawText;
        csvPreviewState = analyzeCsvStatement(raw, snapshot.data.transactions, nextOverrides);
        csvPreviewState.rawText = raw;
        renderCsvImporterView(store.getSnapshot());
      });
    });

    container.querySelectorAll("[data-csv-check]").forEach((chk) => {
      chk.addEventListener("change", (e) => {
        const idx = Number(chk.getAttribute("data-csv-check"));
        csvPreviewState.rows[idx].selected = e.target.checked;
        csvPreviewState.stats.ready = csvPreviewState.rows.filter((r) => r.selected).length;
        renderCsvImporterView(store.getSnapshot());
      });
    });

    container.querySelectorAll("[data-csv-cat]").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const idx = Number(sel.getAttribute("data-csv-cat"));
        csvPreviewState.rows[idx].category = e.target.value;
      });
    });

    container.querySelector("#csv-import-member")?.addEventListener("change", (e) => {
      csvPreviewState.loggedBy = e.target.value;
    });

    container.querySelector("#csv-apply-detected-balance")?.addEventListener("change", (e) => {
      csvPreviewState.applyDetectedBalance = e.target.checked;
    });

    container.querySelector("#btn-apply-csv-deposits")?.addEventListener("click", async () => {
      const depTotal = csvPreviewState?.stats?.detectedDepositsTotal || 0;
      if (depTotal > 0) {
        await store.updateIncomeStreams([
          { id: "inc-jesse", member: "Jesse", label: "Imported Bank Statement Deposits", amount: depTotal, cadence: "monthly" }
        ]);
        showToast(`Monthly Income updated to ${usd(depTotal)} from CSV deposits!`);
      }
    });

    container.querySelector("#btn-commit-csv-import")?.addEventListener("click", async () => {
      const selectedRows = csvPreviewState.rows.filter((r) => r.selected);
      if (csvPreviewState.applyDetectedBalance && csvPreviewState.detectedBalance) {
        await store.setCheckingBalance(csvPreviewState.detectedBalance.amount, csvPreviewState.detectedBalance.isoDate);
      }
      const count = await store.batchImportTransactions(selectedRows, csvPreviewState.loggedBy || store.getDefaultMember());
      csvPreviewState = null;
      showToast(`Imported ${count} household transactions!`);
      store.setActiveTab("dashboard");
    });
  }
}

function renderCsvPreviewTableHtml(preview) {
  const { headers, mapping, rows, stats, detectedBalance } = preview;
  const headerOptions = (selectedIdx) =>
    headers.map((h, i) => `<option value="${i}" ${i === selectedIdx ? "selected" : ""}>${escapeHtml(h || `Column ${i + 1}`)}</option>`).join("");

  return `
    <div style="margin-top:20px">
      ${
        detectedBalance
          ? `
          <div style="background:color-mix(in srgb, var(--accent-ok) 15%, var(--bg-elevated));border:1px solid var(--accent-ok);padding:12px 14px;border-radius:12px;margin-bottom:12px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px">
            <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.86rem">
              <input type="checkbox" id="csv-apply-detected-balance" ${preview.applyDetectedBalance ? "checked" : ""} style="width:20px;height:20px" />
              <span><strong>Detected Bank Running Balance:</strong> Update Primary Checking Balance to <strong class="mono-num">${usd(detectedBalance.amount)}</strong> (as of ${escapeHtml(detectedBalance.isoDate)})</span>
            </label>
          </div>
        `
          : ""
      }

      ${
        stats.detectedDepositsTotal > 0
          ? `
          <div style="background:var(--bg-elevated);border:1px solid var(--border-strong);padding:11px 14px;border-radius:12px;margin-bottom:12px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;font-size:0.84rem">
            <span>💡 Detected <strong class="mono-num">${usd(stats.detectedDepositsTotal)}</strong> in Paychecks / Credits in this CSV (excluded from expenses).</span>
            <button type="button" class="btn btn-sm btn-sage" id="btn-apply-csv-deposits">Apply ${usd(stats.detectedDepositsTotal)} as Monthly Income</button>
          </div>
        `
          : ""
      }

      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px">
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          <span class="pill pill-neutral">${stats.total} Rows Parsed</span>
          <span class="pill pill-ok">${stats.ready} Ready to Import</span>
          <span class="pill pill-warn">${stats.duplicates} Duplicates Auto-Skipped</span>
          <span class="pill pill-alert">${stats.excluded} Business/Deposit Excluded</span>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
          <select id="csv-import-member" class="form-select" style="width:auto">
            <option value="Jesse" ${preview.loggedBy === "Jesse" ? "selected" : ""}>Tag: Jesse</option>
            <option value="Laurie" ${preview.loggedBy === "Laurie" ? "selected" : ""}>Tag: Laurie</option>
          </select>
          <button type="button" class="btn btn-primary tap-target" id="btn-commit-csv-import" ${stats.ready === 0 ? "disabled" : ""}>
            ${icon("check", 17)} <span>Batch Import ${stats.ready} Transactions</span>
          </button>
        </div>
      </div>

      <!-- Column Auto-Detection Bar -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:14px">
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Detected Date Column</label>
          <select class="form-select" data-col-map="dateCol">${headerOptions(mapping.dateCol)}</select>
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Detected Description Column</label>
          <select class="form-select" data-col-map="descCol">${headerOptions(mapping.descCol)}</select>
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Detected Amount Column</label>
          <select class="form-select" data-col-map="amountCol">${headerOptions(mapping.amountCol)}</select>
        </div>
      </div>

      <div class="data-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Import</th>
              <th>Date</th>
              <th>Statement Description → Clean Merchant</th>
              <th>Auto-Category</th>
              <th>Amount</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r, idx) => `
              <tr class="${r.isExcludedBusiness ? "excluded-row" : r.isDuplicate ? "dup-row" : ""}">
                <td>
                  <input type="checkbox" ${r.selected ? "checked" : ""} data-csv-check="${idx}" style="width:20px;height:20px;cursor:pointer" aria-label="Select Row ${idx + 1}" />
                </td>
                <td class="mono-num">${escapeHtml(r.isoDate)}</td>
                <td>
                  <strong>${escapeHtml(r.cleanMerchant)}</strong>
                  <div style="font-size:0.73rem;color:var(--text-secondary)">${escapeHtml(r.rawDescription)}</div>
                </td>
                <td>
                  <select class="form-select" data-csv-cat="${idx}" style="min-width:210px">
                    ${BUDGET_CATEGORIES.map(
                      (c) => `<option value="${escapeHtml(c)}" ${r.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`
                    ).join("")}
                  </select>
                </td>
                <td class="mono-num" style="font-weight:700">${usd(r.amount)}</td>
                <td>
                  ${
                    r.isExcludedBusiness
                      ? `<span class="pill pill-alert">Excluded Business Scope</span>`
                      : r.isDuplicate
                      ? `<span class="pill pill-warn">Duplicate Skipped</span>`
                      : r.isDepositOrCredit
                      ? `<span class="pill pill-neutral">Credit/Deposit</span>`
                      : `<span class="pill pill-ok">Ready</span>`
                  }
                </td>
              </tr>
            `
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

/* ========================= MODALS & MOBILE DRAWERS ========================= */

function closeModal() {
  const root = document.getElementById("modal-root");
  root.classList.add("hidden");
  root.innerHTML = "";
}

function showModalHtml(innerHtml) {
  const root = document.getElementById("modal-root");
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop-close">
      <div class="modal-panel" onclick="event.stopPropagation()">
        ${innerHtml}
      </div>
    </div>
  `;
  root.classList.remove("hidden");
  root.querySelector("#modal-backdrop-close")?.addEventListener("click", closeModal);
  root.querySelectorAll("[data-close-modal]").forEach((b) => b.addEventListener("click", closeModal));
}

/* 1. Quick-Add Mobile Drawer / Modal (9 One-Tap Merchant Presets + Touch Keypad) */
function openQuickAddModal() {
  let amountStr = "";
  let selectedMember = store.getDefaultMember();
  const signedInUser = store.syncStatus?.authUser;

  showModalHtml(`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.1rem">${icon("plus", 18)} Quick-Add Household Expense</h3>
      <button type="button" class="btn btn-sm" data-close-modal="1">${icon("x", 16)}</button>
    </div>

    <div style="font-size:0.76rem;font-weight:700;color:var(--text-secondary);margin-bottom:6px">1-TAP GREENFIELD MERCHANT PRESETS</div>
    <div class="preset-grid" id="qa-preset-grid">
      ${QUICK_ADD_MERCHANT_PRESETS.map(
        (p, idx) => `
        <button type="button" class="preset-chip" data-preset-idx="${idx}" title="${escapeHtml(p.hint)}">
          ${escapeHtml(p.label)}
        </button>
      `
      ).join("")}
    </div>

    <div class="form-field">
      <label for="qa-amount">Amount (USD)</label>
      <input type="text" inputmode="decimal" id="qa-amount" class="form-input mono-num" placeholder="0.00" style="font-size:1.5rem;font-weight:800;text-align:right" />
    </div>

    <div class="keypad-grid" id="qa-keypad">
      ${["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"]
        .map((k) => `<button type="button" class="keypad-key" data-key="${k}">${k}</button>`)
        .join("")}
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <div class="form-field">
        <label for="qa-merchant">Merchant</label>
        <input type="text" id="qa-merchant" class="form-input" placeholder="e.g. Kroger Greenfield" />
      </div>
      <div class="form-field">
        <label for="qa-date">Date</label>
        <input type="date" id="qa-date" class="form-input mono-num" value="${store.todayIso}" />
      </div>
    </div>

    <div class="form-field">
      <label for="qa-category">Budget Category</label>
      <select id="qa-category" class="form-select">
        ${BUDGET_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}
      </select>
    </div>

    <div class="form-field">
      <label>Logged By ${signedInUser ? `(Auto-matched from ${escapeHtml(signedInUser.email)})` : ""}</label>
      <div class="segmented-toggle" id="qa-member-toggle">
        <button type="button" class="${selectedMember === "Jesse" ? "active" : ""}" data-member="Jesse">Jesse (TheSloth)</button>
        <button type="button" class="${selectedMember === "Laurie" ? "active" : ""}" data-member="Laurie">Laurie</button>
      </div>
    </div>

    <div class="form-field">
      <label for="qa-notes">Receipt Notes (Optional)</label>
      <input type="text" id="qa-notes" class="form-input" placeholder="e.g. Thanksgiving groceries / Rogue tank fill" />
    </div>

    <button type="button" class="btn btn-primary tap-target" id="qa-submit" style="width:100%;margin-top:6px">
      ${icon("check", 18)} <span>Save Expense to Household Pool</span>
    </button>
  `);

  const root = document.getElementById("modal-root");
  const amtInput = root.querySelector("#qa-amount");
  const merchInput = root.querySelector("#qa-merchant");
  const catSelect = root.querySelector("#qa-category");

  root.querySelectorAll("[data-preset-idx]").forEach((chip) => {
    chip.addEventListener("click", () => {
      root.querySelectorAll("[data-preset-idx]").forEach((c) => c.classList.remove("selected"));
      chip.classList.add("selected");
      const preset = QUICK_ADD_MERCHANT_PRESETS[Number(chip.getAttribute("data-preset-idx"))];
      merchInput.value = preset.merchant;
      catSelect.value = preset.category;
      if (preset.defaultAmount && !amtInput.value) {
        amountStr = String(preset.defaultAmount);
        amtInput.value = amountStr;
      }
    });
  });

  root.querySelectorAll("[data-key]").forEach((keyBtn) => {
    keyBtn.addEventListener("click", () => {
      const k = keyBtn.getAttribute("data-key");
      amountStr = amtInput.value;
      if (k === "⌫") {
        amountStr = amountStr.slice(0, -1);
      } else if (k === "." && amountStr.includes(".")) {
        return;
      } else {
        amountStr += k;
      }
      amtInput.value = amountStr;
    });
  });

  root.querySelectorAll("[data-member]").forEach((mBtn) => {
    mBtn.addEventListener("click", () => {
      root.querySelectorAll("[data-member]").forEach((b) => b.classList.remove("active"));
      mBtn.classList.add("active");
      selectedMember = mBtn.getAttribute("data-member");
    });
  });

  root.querySelector("#qa-submit").addEventListener("click", async () => {
    const val = parseFloat(amtInput.value);
    if (!val || val <= 0) {
      showToast("Please enter an amount greater than $0.00");
      return;
    }
    const dateVal = root.querySelector("#qa-date").value || store.todayIso;
    await store.addTransaction({
      amount: val,
      merchant: merchInput.value || catSelect.value,
      category: catSelect.value,
      date: dateVal,
      loggedBy: selectedMember,
      notes: root.querySelector("#qa-notes").value
    });
    closeModal();
    showToast(`Logged ${usd(val)} (${selectedMember})`);
  });
}

/* 2. CenterPoint Energy Email Statement Quick-Update Modal */
function openCenterPointModal() {
  const snap = store.getSnapshot();
  const cp = snap.summary.fixedBills.find((b) => b.id === "bill-centerpoint-gas");

  showModalHtml(`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("flame", 18)} Update CenterPoint Natural Gas Bill</h3>
      <button type="button" class="btn btn-sm" data-close-modal="1">${icon("x", 16)}</button>
    </div>

    <p style="font-size:0.83rem;color:var(--text-secondary);margin-top:0">
      Paste the text from your monthly CenterPoint Energy email notification below to auto-extract the winter heating statement amount for <strong>${snap.summary.monthLabel}</strong>, or enter the exact figure directly.
    </p>

    <div class="form-field">
      <label for="cp-email-paste">Paste CenterPoint Email Statement Text (Optional Auto-Extract)</label>
      <textarea id="cp-email-paste" class="form-textarea" placeholder="Example: CenterPoint Energy Indiana — Total Amount Due: $158.40 — Due Date: 11/30/2026"></textarea>
    </div>

    <div class="form-field">
      <label for="cp-amount-input">Confirmed Amount for ${snap.summary.monthLabel} (USD)</label>
      <input type="number" step="0.01" id="cp-amount-input" class="form-input mono-num" value="${cp?.effectiveAmount ?? 100}" />
    </div>

    <label style="display:flex;align-items:center;gap:10px;font-size:0.84rem;margin-bottom:16px;cursor:pointer">
      <input type="checkbox" id="cp-update-default" style="width:18px;height:18px" />
      <span>Also update future months' seasonal baseline (currently $${cp?.amount?.toFixed(2) || "100.00"})</span>
    </label>

    <button type="button" class="btn btn-primary tap-target" id="cp-save-btn" style="width:100%">
      ${icon("check", 18)} <span>Confirm ${snap.summary.monthLabel} CenterPoint Bill</span>
    </button>
  `);

  const root = document.getElementById("modal-root");
  const pasteArea = root.querySelector("#cp-email-paste");
  const amtInput = root.querySelector("#cp-amount-input");

  pasteArea.addEventListener("input", () => {
    const parsed = parseCenterPointEmailStatement(pasteArea.value);
    if (parsed.amount !== null) {
      amtInput.value = parsed.amount.toFixed(2);
    }
  });

  root.querySelector("#cp-save-btn").addEventListener("click", async () => {
    const val = parseFloat(amtInput.value);
    if (Number.isNaN(val) || val < 0) return;
    const updateBaseline = root.querySelector("#cp-update-default").checked;
    await store.updateCenterPointBill(snap.selectedMonth, val, updateBaseline);
    closeModal();
    showToast(`CenterPoint Energy updated to ${usd(val)} for ${snap.summary.monthLabel}`);
  });
}

/* 3. Edit / Verify Obligation Modal */
function openEditObligationModal(billId) {
  const ob = store.data.obligations.find((o) => o.id === billId);
  if (!ob) return;

  showModalHtml(`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.06rem">${icon("edit", 18)} Verify / Edit Obligation</h3>
      <button type="button" class="btn btn-sm" data-close-modal="1">${icon("x", 16)}</button>
    </div>

    <div class="form-field">
      <label for="ed-ob-name">Name</label>
      <input type="text" id="ed-ob-name" class="form-input" value="${escapeHtml(ob.name)}" />
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <div class="form-field">
        <label for="ed-ob-amount">Monthly Amount / Cap (USD)</label>
        <input type="number" step="0.01" id="ed-ob-amount" class="form-input mono-num" value="${ob.amount}" />
      </div>
      <div class="form-field">
        <label for="ed-ob-due">Due Day of Month (1–31)</label>
        <input type="number" min="1" max="31" id="ed-ob-due" class="form-input mono-num" value="${ob.dueDay || ""}" placeholder="Optional" />
      </div>
    </div>

    <div class="form-field">
      <label for="ed-ob-notes">Notes</label>
      <input type="text" id="ed-ob-notes" class="form-input" value="${escapeHtml(ob.notes || "")}" />
    </div>

    <label style="display:flex;align-items:center;gap:10px;font-size:0.85rem;margin-bottom:16px;cursor:pointer">
      <input type="checkbox" id="ed-ob-autopay" ${ob.autoPay ? "checked" : ""} style="width:18px;height:18px" />
      <span>Auto-Pay / Auto-Draft Enabled</span>
    </label>

    <button type="button" class="btn btn-primary tap-target" id="ed-ob-save" style="width:100%">
      ${icon("check", 18)} <span>Save &amp; Mark Amount Verified</span>
    </button>
  `);

  const root = document.getElementById("modal-root");
  root.querySelector("#ed-ob-save").addEventListener("click", async () => {
    const newAmt = parseFloat(root.querySelector("#ed-ob-amount").value) || 0;
    const dueVal = parseInt(root.querySelector("#ed-ob-due").value, 10);
    await store.updateObligation(billId, {
      name: root.querySelector("#ed-ob-name").value.trim() || ob.name,
      amount: newAmt,
      ...(ob.kind === "sinking_fund" ? { sinkingMonthly: newAmt } : {}),
      dueDay: Number.isNaN(dueVal) ? null : Math.min(31, Math.max(1, dueVal)),
      notes: root.querySelector("#ed-ob-notes").value.trim(),
      autoPay: root.querySelector("#ed-ob-autopay").checked,
      needsVerify: false
    });
    closeModal();
    showToast(`Verified ${ob.name} (${usd(newAmt)})`);
  });
}

/* 4. Household Income / Paycheck Schedule Editor */
function openBankBalanceModal() {
  const snap = store.getSnapshot();
  const accounts = snap.data.profile.bankAccounts || [];
  const checking = accounts.find((a) => a.type === "checking") || {
    id: "acct-checking",
    name: "Primary Household Checking",
    type: "checking",
    balance: 0,
    updatedDate: snap.todayIso
  };
  const savings = accounts.find((a) => a.type !== "checking") || {
    id: "acct-savings",
    name: "Household Savings / Reserve",
    type: "savings",
    balance: 0,
    updatedDate: snap.todayIso
  };

  showModalHtml(`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("wallet", 18)} Household Bank Account Balances</h3>
      <button type="button" class="btn btn-sm" data-close-modal="1">${icon("x", 16)}</button>
    </div>

    <p style="font-size:0.82rem;color:var(--text-secondary);margin-top:0">
      Enter your current Checking &amp; Savings balances—or drop/select a bank CSV with a <code>Balance</code> column to auto-fill. Since imported statement purchases have <strong>already cleared</strong> your bank, your Projected End-of-Month Cash only subtracts <strong>unpaid bills remaining</strong> this month!
    </p>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <strong>Primary Household Checking</strong>
        <label class="pill pill-ok pill-interactive" style="cursor:pointer">
          <input type="file" accept=".csv,text/csv" id="bank-bal-csv-file" style="display:none" />
          <span>📄 Auto-Read from Bank CSV</span>
        </label>
      </div>
      <div style="display:grid;grid-template-columns:1.2fr 0.8fr;gap:8px">
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Current Available Balance (USD)</label>
          <input type="number" step="0.01" id="bank-checking-amt" class="form-input mono-num" value="${checking.balance}" style="font-weight:700;font-size:1.08rem" />
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">As of Date</label>
          <input type="date" id="bank-checking-date" class="form-input mono-num" value="${checking.updatedDate || snap.todayIso}" />
        </div>
      </div>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:14px">
      <strong>Household Savings / Buffer Reserve (Optional)</strong>
      <div style="margin-top:8px">
        <label style="font-size:0.74rem;color:var(--text-secondary)">Current Savings Balance (USD)</label>
        <input type="number" step="0.01" id="bank-savings-amt" class="form-input mono-num" value="${savings.balance}" />
      </div>
    </div>

    <div id="bank-eom-preview" style="background:var(--bg-input);border:1px solid var(--border-strong);padding:12px;border-radius:12px;margin-bottom:16px;font-size:0.83rem"></div>

    <button type="button" class="btn btn-primary tap-target" id="bank-save-btn" style="width:100%">
      ${icon("check", 18)} <span>Save Household Bank Balances</span>
    </button>
  `);

  const root = document.getElementById("modal-root");
  const chkInput = root.querySelector("#bank-checking-amt");
  const savInput = root.querySelector("#bank-savings-amt");
  const dateInput = root.querySelector("#bank-checking-date");
  const previewBox = root.querySelector("#bank-eom-preview");

  const updatePreview = () => {
    const chk = parseFloat(chkInput.value) || 0;
    const sav = parseFloat(savInput.value) || 0;
    const total = chk + sav;
    const unpaid = snap.summary.unpaidFixedBillsRemaining;
    const eom = total - unpaid;
    previewBox.innerHTML = `
      <div style="display:flex;justify-content:space-between;margin-bottom:4px">
        <span>Total Cash on Hand:</span>
        <strong class="mono-num">${usd(total)}</strong>
      </div>
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;color:var(--text-secondary)">
        <span>− Unpaid Fixed Bills Left (${snap.summary.monthLabel}):</span>
        <span class="mono-num">-${usd(unpaid)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;padding-top:6px;border-top:1px solid var(--border-subtle)">
        <strong>Projected End-of-Month Bank Balance:</strong>
        <strong class="mono-num" style="color:${eom >= 0 ? "var(--accent-ok)" : "var(--accent-alert)"}">${usd(eom)}</strong>
      </div>
    `;
  };

  chkInput.addEventListener("input", updatePreview);
  savInput.addEventListener("input", updatePreview);
  updatePreview();

  root.querySelector("#bank-bal-csv-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = analyzeCsvStatement(text, snap.data.transactions);
    if (parsed.detectedBalance) {
      chkInput.value = parsed.detectedBalance.amount.toFixed(2);
      dateInput.value = parsed.detectedBalance.isoDate;
      updatePreview();
      showToast(`Auto-filled ${usd(parsed.detectedBalance.amount)} from CSV Balance column!`);
    } else {
      showToast("No 'Balance' column found in that CSV — please type your current balance directly.");
    }
  });

  root.querySelector("#bank-save-btn").addEventListener("click", async () => {
    await store.updateBankAccounts([
      {
        id: "acct-checking",
        name: "Primary Household Checking",
        type: "checking",
        balance: parseFloat(chkInput.value) || 0,
        updatedDate: dateInput.value || snap.todayIso
      },
      {
        id: "acct-savings",
        name: "Household Savings / Reserve",
        type: "savings",
        balance: parseFloat(savInput.value) || 0,
        updatedDate: dateInput.value || snap.todayIso
      }
    ]);
    closeModal();
    showToast("Household bank balances updated!");
  });
}

function openIncomeModal() {
  const streams = store.data.profile.incomeStreams || [];
  const jesse = streams.find((s) => s.member === "Jesse") || { id: "inc-jesse", member: "Jesse", label: "Jesse Net Pay", amount: 4100, cadence: "monthly" };
  const laurie = streams.find((s) => s.member === "Laurie") || { id: "inc-laurie", member: "Laurie", label: "Laurie Net Pay", amount: 2700, cadence: "monthly" };

  const cadenceOpts = (cur) =>
    [
      ["monthly", "Monthly Total"],
      ["biweekly", "Bi-Weekly Paycheck (×26/12)"],
      ["semimonthly", "Semi-Monthly (2×/mo)"],
      ["weekly", "Weekly Paycheck (×52/12)"]
    ]
      .map(([v, lbl]) => `<option value="${v}" ${cur === v ? "selected" : ""}>${lbl}</option>`)
      .join("");

  showModalHtml(`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("wallet", 18)} Household Net Paycheck Schedule</h3>
      <button type="button" class="btn btn-sm" data-close-modal="1">${icon("x", 16)}</button>
    </div>
    <p style="font-size:0.81rem;color:var(--text-secondary);margin-top:0">
      Unified household budget pool ONLY (strictly excludes side-hustle accounts).
    </p>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:12px">
      <strong>Jesse (TheSloth)</strong>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Net Amount</label>
          <input type="number" step="0.01" id="inc-jesse-amt" class="form-input mono-num" value="${jesse.amount}" />
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Pay Cadence</label>
          <select id="inc-jesse-cad" class="form-select">${cadenceOpts(jesse.cadence)}</select>
        </div>
      </div>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:16px">
      <strong>Laurie</strong>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Net Amount</label>
          <input type="number" step="0.01" id="inc-laurie-amt" class="form-input mono-num" value="${laurie.amount}" />
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Pay Cadence</label>
          <select id="inc-laurie-cad" class="form-select">${cadenceOpts(laurie.cadence)}</select>
        </div>
      </div>
    </div>

    <button type="button" class="btn btn-primary tap-target" id="inc-save-btn" style="width:100%">
      ${icon("check", 18)} <span>Save &amp; Verify Household Income</span>
    </button>
  `);

  const root = document.getElementById("modal-root");
  root.querySelector("#inc-save-btn").addEventListener("click", async () => {
    await store.updateIncomeStreams([
      {
        id: "inc-jesse",
        member: "Jesse",
        label: "Jesse Net Paycheck",
        amount: parseFloat(root.querySelector("#inc-jesse-amt").value) || 0,
        cadence: root.querySelector("#inc-jesse-cad").value
      },
      {
        id: "inc-laurie",
        member: "Laurie",
        label: "Laurie Net Paycheck",
        amount: parseFloat(root.querySelector("#inc-laurie-amt").value) || 0,
        cadence: root.querySelector("#inc-laurie-cad").value
      }
    ]);
    closeModal();
    showToast("Household paycheck schedule updated");
  });
}

/* 5. Rate / Newrez Mortgage Details Modal */
function openMortgageModal() {
  const m = store.data.profile.mortgage;
  const last = m.lastStatementPayment || {};

  showModalHtml(`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("home", 18)} Rate / Newrez Mortgage &amp; Escrow</h3>
      <button type="button" class="btn btn-sm" data-close-modal="1">${icon("x", 16)}</button>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:14px;font-size:0.81rem">
      <div style="font-weight:700;margin-bottom:4px">Last Statement Applied (${formatUsDate(last.effectiveDate || "2026-11-02")} — Draft ACH)</div>
      <div class="mono-num">Principal: <strong>$175.71</strong> • Interest: <strong>$1,111.53</strong> • Escrow: <strong>$441.08</strong> = <strong>$1,728.32</strong></div>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <div class="form-field">
        <label>Current Principal Balance</label>
        <input type="number" step="0.01" id="mg-prin" class="form-input mono-num" value="${m.principalBalance}" />
      </div>
      <div class="form-field">
        <label>Note Interest Rate (APR %)</label>
        <input type="number" step="0.001" id="mg-rate" class="form-input mono-num" value="${m.interestRate}" />
      </div>
      <div class="form-field">
        <label>Monthly P&amp;I Portion</label>
        <input type="number" step="0.01" id="mg-pi" class="form-input mono-num" value="${m.piPayment}" />
      </div>
      <div class="form-field">
        <label>Monthly Escrow Portion</label>
        <input type="number" step="0.01" id="mg-escrow" class="form-input mono-num" value="${m.escrowMonthly}" />
      </div>
      <div class="form-field">
        <label>Current Escrow Balance</label>
        <input type="number" step="0.01" id="mg-escrow-bal" class="form-input mono-num" value="${m.escrowBalance}" />
      </div>
      <div class="form-field">
        <label>Extra Principal / Mo</label>
        <input type="number" step="10" id="mg-extra" class="form-input mono-num" value="${m.extraPrincipal || 0}" />
      </div>
    </div>

    <button type="button" class="btn btn-primary tap-target" id="mg-save" style="width:100%">
      ${icon("check", 18)} <span>Save Mortgage Settings</span>
    </button>
  `);

  const root = document.getElementById("modal-root");
  root.querySelector("#mg-save").addEventListener("click", async () => {
    const pi = parseFloat(root.querySelector("#mg-pi").value) || 1287.24;
    const esc = parseFloat(root.querySelector("#mg-escrow").value) || 441.08;
    const total = Math.round((pi + esc) * 100) / 100;
    await store.updateMortgage({
      principalBalance: parseFloat(root.querySelector("#mg-prin").value) || 199649.55,
      interestRate: parseFloat(root.querySelector("#mg-rate").value) || 6.675,
      piPayment: pi,
      escrowMonthly: esc,
      monthlyPayment: total,
      escrowBalance: parseFloat(root.querySelector("#mg-escrow-bal").value) || 2205.40,
      extraPrincipal: parseFloat(root.querySelector("#mg-extra").value) || 0
    });
    await store.updateObligation("bill-mortgage", { amount: total });
    closeModal();
    showToast("Mortgage & escrow settings saved");
  });
}

/* 6. Firebase Google Sign-In Allowlist & Cloud Sync Modal */
function openSyncModal() {
  const { syncStatus } = store.getSnapshot();
  const authUser = syncStatus.authUser;

  showModalHtml(`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("cloud", 18)} Household Google Sign-In &amp; Cloud Sync</h3>
      <button type="button" class="btn btn-sm" data-close-modal="1">${icon("x", 16)}</button>
    </div>

    ${
      syncStatus.mode === "unauthorized"
        ? `
        <div style="background:color-mix(in srgb, var(--accent-alert) 16%, var(--bg-elevated));border:1px solid var(--accent-alert);padding:12px;border-radius:12px;margin-bottom:14px;font-size:0.84rem">
          <strong style="color:var(--accent-alert)">⚠️ Unauthorized Household Account</strong>
          <div style="margin-top:4px">
            <code>${escapeHtml(syncStatus.unauthorizedEmail || "")}</code> was signed out immediately. Only <strong>jessehicks80@gmail.com</strong> and <strong>lauriejennifer2@gmail.com</strong> are authorized.
          </div>
        </div>
      `
        : ""
    }

    <div style="background:var(--bg-elevated);padding:13px;border-radius:12px;margin-bottom:14px;font-size:0.84rem">
      <div><strong>Sync Status:</strong> ${
        syncStatus.mode === "firebase" && authUser
          ? `<span class="pill pill-ok">Live Firestore Sync (${escapeHtml(authUser.member)})</span>`
          : `<span class="pill pill-neutral">Local-First Mode (Sign in with Google for Live Sync)</span>`
      }</div>
      ${
        authUser
          ? `<div style="margin-top:6px"><strong>Signed In As:</strong> <code>${escapeHtml(authUser.email)}</code> → Auto-tags <code>loggedBy: "${escapeHtml(authUser.member)}"</code></div>`
          : `<div style="margin-top:6px;color:var(--text-secondary)">Allowed Accounts: <code>jessehicks80@gmail.com</code> &amp; <code>lauriejennifer2@gmail.com</code></div>`
      }
      <div style="margin-top:6px;color:var(--text-secondary)">
        Firestore Path: <code class="mono-num">households/${escapeHtml(syncStatus.householdId || "hicks-household-greenfield")}</code>
      </div>
      ${
        syncStatus.lastError && syncStatus.mode !== "unauthorized"
          ? `<div style="margin-top:8px;color:var(--accent-alert)">${escapeHtml(syncStatus.lastError)}</div>`
          : ""
      }
    </div>

    <div style="display:flex;flex-direction:column;gap:10px">
      ${
        authUser
          ? `
            <button type="button" class="btn btn-primary tap-target" id="btn-migrate-cloud">
              ${icon("upload", 17)} <span>Sync / Migrate Local Data to Firestore</span>
            </button>
            <button type="button" class="btn tap-target" id="btn-google-signout">
              ${icon("x", 16)} <span>Sign Out (${escapeHtml(authUser.email)})</span>
            </button>
          `
          : `
            <button type="button" class="btn btn-primary tap-target" id="btn-google-popup" ${!syncStatus.configured ? "disabled" : ""}>
              ${icon("shield", 18)} <span>Sign in with Google (Jesse or Laurie)</span>
            </button>
            <button type="button" class="btn btn-sm tap-target" id="btn-google-redirect" ${!syncStatus.configured ? "disabled" : ""}>
              <span>Use Mobile Redirect Sign-In (Fallback if Popup Blocked)</span>
            </button>
          `
      }

      <button type="button" class="btn btn-sm" id="btn-reset-demo">
        ${icon("refresh", 15)} <span>Reset Local Cache to Baseline Hicks Seed</span>
      </button>
    </div>
  `);

  const root = document.getElementById("modal-root");

  root.querySelector("#btn-google-popup")?.addEventListener("click", async () => {
    await store.adapter.signInWithGoogle(false);
    const snap = store.getSnapshot();
    if (snap.syncStatus.mode === "firebase" && snap.syncStatus.authUser) {
      closeModal();
      showToast(`Signed in as ${snap.syncStatus.authUser.member} (${snap.syncStatus.authUser.email})`);
    } else {
      openSyncModal();
    }
  });

  root.querySelector("#btn-google-redirect")?.addEventListener("click", async () => {
    await store.adapter.signInWithGoogle(true);
  });

  root.querySelector("#btn-migrate-cloud")?.addEventListener("click", async () => {
    await store.migrateLocalToCloud();
    closeModal();
    showToast("Household data synced to Firebase Firestore!");
  });

  root.querySelector("#btn-google-signout")?.addEventListener("click", async () => {
    await store.adapter.signOutHousehold();
    closeModal();
    showToast("Signed out of Google Cloud Sync");
  });

  root.querySelector("#btn-reset-demo")?.addEventListener("click", async () => {
    await store.resetDemoData();
    closeModal();
    showToast("Reset local data to Hicks baseline seed");
  });
}

/* ========================= BOOTSTRAP & PWA REGISTRATION ========================= */

async function bootstrap() {
  initStaticChrome();

  // Restore theme immediately before store render
  const savedTheme = localStorage.getItem("hicks_active_theme") || "lofi-cozy";
  applyTheme(savedTheme, false);

  store.subscribe((snapshot) => {
    if (snapshot.data?.profile?.settings?.theme) {
      const targetTheme = snapshot.data.profile.settings.theme;
      if (document.documentElement.getAttribute("data-theme") !== targetTheme) {
        applyTheme(targetTheme, false);
      }
    }
    renderApp(snapshot);
  });

  await store.init();

  // Support PWA manifest shortcuts (?action=quick-add or ?tab=bills)
  const params = new URLSearchParams(window.location.search);
  if (params.get("tab") && ["dashboard", "bills", "transactions", "importer"].includes(params.get("tab"))) {
    store.setActiveTab(params.get("tab"));
  }
  if (params.get("action") === "quick-add") {
    openQuickAddModal();
  }

  // Register Offline-First Service Worker
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

bootstrap();
