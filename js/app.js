/**
 * Hicks Household Financial Command Center — Main Application Controller (v1.2 Hardened)
 */

import { icon } from "../vendor/icons.js";
import {
  BUDGET_CATEGORIES,
  QUICK_ADD_MERCHANT_PRESETS,
  normalizeCardLast4,
  getCardDisplayLabel,
  normalizeAccountId,
  getBankAccountLabel
} from "./seed-data.js";
import {
  shiftMonthKey,
  parseMonthKey,
  daysInMonth,
  ordinal,
  calculateMortgageProjection,
  parseCenterPointEmailStatement,
  formatUsDate
} from "./scheduler.js";
import { analyzeCsvStatement, decipherCsvAccount } from "./csv-importer.js";
import { mapSimplefinPayloadToHousehold } from "./simplefin-sync.js";
import { HouseholdStore } from "./store.js";
import { renderDashboardCharts } from "./charts.js";
import {
  AVATAR_BADGES,
  normalizeGamificationState,
  getLevelInfo,
  getUnlockedPerks
} from "./rewards.js";

const THEMES = [
  { id: "lofi-cozy", label: "Lo-Fi Cozy", metaColor: "#1C1714" },
  { id: "sage-sand", label: "Sage & Sand Daylight", metaColor: "#F3EEE3" },
  { id: "crt-retro", label: "80s CRT Retro", metaColor: "#0B100D" },
  { id: "midnight-slate", label: "Midnight Slate", metaColor: "#0F172A" },
  { id: "obsidian-mono", label: "Obsidian Monochrome", metaColor: "#0D0D0D" },
  { id: "arcade-neon", label: "Layzy Arcade", metaColor: "#110E1F" },
  { id: "cedar-cabin", label: "Cedar & Pine", metaColor: "#121A16" },
  { id: "gold-luxe", label: "24K Gold Vault", metaColor: "#0E0B07", secret: true }
];

const store = new HouseholdStore();

const VIEW_MODE_STORAGE_KEY = "hicks_budget_view_mode_v1";
let uiViewMode = (() => {
  try {
    return localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "detailed" ? "detailed" : "simple";
  } catch {
    return "simple";
  }
})();

let csvBatchQueue = [];
let csvBatchActiveIdx = 0;
let csvPreviewState = null;
let geminiLastPrompt = "";
let geminiLastAnswer = "";
let toastTimer = null;
let chartRafId = null;
let lastModalTriggerEl = null;

// Ledger filters (scoped to selectedMonth by default per ER-3)
let ledgerScopeMode = "MONTH"; // 'MONTH' | 'ALL'
let ledgerCategoryFilter = "ALL";
let ledgerMemberFilter = "ALL";
let ledgerAccountFilter = "ALL";
let ledgerCardFilter = "ALL";
let ledgerSearchQuery = "";
let ledgerSortMode = "DATE_DESC"; // 'DATE_DESC' | 'DATE_ASC' | 'AMOUNT_DESC' | 'CARD'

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
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeRasterAvatarUrl(url) {
  return typeof url === "string" && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(url);
}

function showToast(message, actionLabel = null, onAction = null) {
  const el = document.getElementById("toast-root");
  if (!el) return;
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  if (actionLabel && typeof onAction === "function") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm btn-primary";
    btn.style.minHeight = "44px";
    btn.textContent = actionLabel;
    btn.addEventListener("click", () => {
      el.classList.add("hidden");
      onAction();
    });
    el.appendChild(btn);
  }
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), actionLabel ? 5500 : 3400);
}

/* ========================= DEVICE-LOCAL THEME ENGINE (TH-1) ========================= */

function applyTheme(themeId) {
  const found = THEMES.find((t) => t.id === themeId) || THEMES[0];
  document.documentElement.setAttribute("data-theme", found.id);
  const meta = document.getElementById("meta-theme-color");
  if (meta) meta.setAttribute("content", found.metaColor);
  const lbl = document.getElementById("theme-cycler-label");
  if (lbl) lbl.textContent = found.label;
  document.getElementById("btn-theme-cycler")?.setAttribute("aria-label", `Theme: ${found.label}. Click to cycle.`);
  try {
    localStorage.setItem("hicks_active_theme", found.id);
  } catch { /* ignore */ }
  if (store.activeTab === "dashboard" && uiViewMode !== "simple" && document.getElementById("category-doughnut-chart")) {
    renderDashboardCharts(store.getSnapshot());
  }
}

function getAvailableThemes() {
  const perks = getUnlockedPerks(store.data?.profile?.gamification);
  return THEMES.filter((t) => !t.secret || perks.secretThemeUnlocked);
}

function cycleTheme() {
  const pool = getAvailableThemes();
  const cur = document.documentElement.getAttribute("data-theme") || "lofi-cozy";
  const idx = pool.findIndex((t) => t.id === cur);
  const next = pool[(idx + 1) % pool.length];
  applyTheme(next.id);
  showToast(`Theme set to ${next.label} (saved on this device)`);
}

function launchCelebrationConfetti() {
  const g = normalizeGamificationState(store.data?.profile?.gamification);
  if (!g.celebrationsEnabled) return;
  const burst = document.createElement("div");
  burst.className = "confetti-burst";
  const colors = ["var(--accent-primary)", "var(--accent-ok)", "var(--accent-warn)", "#FF6EC7", "#38BDF8"];
  for (let i = 0; i < 24; i++) {
    const piece = document.createElement("span");
    piece.className = "confetti-piece";
    const angle = (Math.PI * 2 * i) / 24 + (Math.random() - 0.5) * 0.35;
    const dist = 90 + Math.random() * 190;
    piece.style.setProperty("--dx", `${Math.round(Math.cos(angle) * dist)}px`);
    piece.style.setProperty("--dy", `${Math.round(Math.sin(angle) * dist - 40)}px`);
    piece.style.setProperty("--rot", `${Math.round((Math.random() - 0.5) * 540)}deg`);
    piece.style.background = colors[i % colors.length];
    burst.appendChild(piece);
  }
  document.body.appendChild(burst);
  setTimeout(() => burst.remove(), 1400);
}

function renderMemberAvatar(member, gamification, size = 20) {
  const g = normalizeGamificationState(gamification);
  const who = member === "Laurie" ? "Laurie" : "Jesse";
  const customUrl = g.avatarByMember?.[who];
  if (isSafeRasterAvatarUrl(customUrl)) {
    return `<img src="${escapeHtml(customUrl)}" alt="${escapeHtml(who)}" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;vertical-align:middle;border:1px solid var(--border-strong);flex-shrink:0" />`;
  }
  const badgeId = g.selectedBadgeByMember?.[who] || (who === "Laurie" ? "spark" : "sloth");
  const badge = AVATAR_BADGES.find((b) => b.id === badgeId) || AVATAR_BADGES[0];
  return `<span style="font-size:${Math.round(size * 0.85)}px;line-height:1">${badge.emoji}</span>`;
}

async function compressImageToAvatarDataUrl(file, size = 128) {
  const isGif = file.type === "image/gif" || /\.gif$/i.test(file.name || "");
  if (isGif) {
    if (file.size > 350 * 1024) {
      throw new Error("GIF is over 350 KB — please use a smaller GIF so it syncs cleanly.");
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read GIF file"));
      reader.readAsDataURL(file);
    });
  }
  const bitmap = await createImageBitmap(file).catch(
    () =>
      new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
          URL.revokeObjectURL(url);
          resolve(img);
        };
        img.onerror = (err) => {
          URL.revokeObjectURL(url);
          reject(err);
        };
        img.src = url;
      })
  );
  const w = bitmap.width || 1;
  const h = bitmap.height || 1;
  const side = Math.min(w, h);
  const sx = Math.floor((w - side) / 2);
  const sy = Math.floor((h - side) / 2);

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
  if (typeof bitmap.close === "function") bitmap.close();

  const webp = canvas.toDataURL("image/webp", 0.82);
  if (webp.startsWith("data:image/webp")) return webp;
  return canvas.toDataURL("image/jpeg", 0.84);
}

function applyViewModeUi() {
  const isSimple = uiViewMode === "simple";
  const modeIcon = document.getElementById("view-mode-icon");
  const modeLabel = document.getElementById("view-mode-label");
  if (modeIcon) modeIcon.innerHTML = icon(isSimple ? "sparkles" : "chart", 16);
  if (modeLabel) modeLabel.textContent = isSimple ? "Simple View" : "Detailed View";

  const kpiGrid = document.getElementById("kpi-summary-grid");
  if (kpiGrid) kpiGrid.classList.toggle("hidden", isSimple);

  const tabDash = document.getElementById("tab-btn-dashboard");
  const tabBills = document.getElementById("tab-btn-bills");
  const tabTx = document.getElementById("tab-btn-transactions");
  const tabImp = document.getElementById("tab-btn-importer");
  const mDash = document.getElementById("mnav-dashboard");
  const mBills = document.getElementById("mnav-bills");
  const mTx = document.getElementById("mnav-transactions");
  const mImp = document.getElementById("mnav-importer");

  if (tabDash) tabDash.innerHTML = `${icon(isSimple ? "home" : "chart", 17)}<span>${isSimple ? "Home" : "Dashboard &amp; Analytics"}</span>`;
  if (tabBills) tabBills.innerHTML = `${icon("calendar", 17)}<span>${isSimple ? "Bills" : "Recurring Bills &amp; Paydays"}</span>`;
  if (tabTx) tabTx.innerHTML = `${icon("receipt", 17)}<span>${isSimple ? "Spending" : "Household Ledger"}</span>`;
  if (tabImp) {
    tabImp.innerHTML = `${icon("fileSpreadsheet", 17)}<span>CSV Bank Importer</span>`;
    tabImp.classList.toggle("hidden", isSimple);
  }
  if (mDash) mDash.innerHTML = `${icon(isSimple ? "home" : "chart", 19)}<span>${isSimple ? "Home" : "Dashboard"}</span>`;
  if (mBills) mBills.innerHTML = `${icon("calendar", 19)}<span>Bills</span>`;
  if (mTx) mTx.innerHTML = `${icon("receipt", 19)}<span>${isSimple ? "Spending" : "Ledger"}</span>`;
  if (mImp) mImp.classList.toggle("hidden", isSimple);
  document.querySelector(".mobile-bottom-nav")?.classList.toggle("simple-nav", isSimple);

  if (isSimple && store.activeTab === "importer") {
    store.setActiveTab("dashboard");
  }
}

function toggleViewMode() {
  uiViewMode = uiViewMode === "simple" ? "detailed" : "simple";
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, uiViewMode);
  } catch {
    /* ignore */
  }
  applyViewModeUi();
  renderApp(store.getSnapshot());
  showToast(uiViewMode === "simple" ? "Switched to Simple View" : "Switched to Detailed View");
}

/* ========================= STATIC CHROME & GLOBAL ESCAPE ========================= */

function initStaticChrome() {
  document.getElementById("brand-crest-icon").innerHTML = icon("home", 22);
  document.getElementById("theme-cycler-icon").innerHTML = icon("palette", 17);
  document.getElementById("quick-add-btn-icon").innerHTML = icon("plus", 18);

  document.getElementById("mnav-quick-add").innerHTML = `${icon("plus", 21)}<span>Add</span>`;
  document.getElementById("mnav-importer").innerHTML = `${icon("upload", 19)}<span>CSV</span>`;
  applyViewModeUi();

  document.getElementById("btn-prev-month").addEventListener("click", () => {
    store.setSelectedMonth(shiftMonthKey(store.selectedMonth, -1));
  });
  document.getElementById("btn-next-month").addEventListener("click", () => {
    store.setSelectedMonth(shiftMonthKey(store.selectedMonth, 1));
  });
  document.getElementById("btn-rewards-pill")?.addEventListener("click", (e) => openRewardsModal(e.currentTarget));
  document.getElementById("btn-view-mode").addEventListener("click", toggleViewMode);
  document.getElementById("btn-theme-cycler").addEventListener("click", cycleTheme);
  document.getElementById("btn-sync-status").addEventListener("click", (e) => openSyncModal(e.currentTarget));
  document.getElementById("btn-open-quick-add").addEventListener("click", (e) => openQuickAddModal(e.currentTarget));
  document.getElementById("mnav-quick-add").addEventListener("click", (e) => openQuickAddModal(e.currentTarget));

  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      store.setActiveTab(btn.getAttribute("data-tab"));
    });
  });

  // Global Escape key closes active modal & restores focus (TH-3)
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const modalRoot = document.getElementById("modal-root");
      if (modalRoot && !modalRoot.classList.contains("hidden")) {
        closeModal();
      }
    }
  });
}

/* ========================= RENDER MASTER ========================= */

function renderApp(snapshot) {
  const { activeTab, syncStatus, summary, data } = snapshot;

  document.getElementById("header-month-label").textContent = summary.monthLabel;

  const rewardsPillEl = document.getElementById("rewards-pill-label");
  if (rewardsPillEl) {
    const g = normalizeGamificationState(data.profile?.gamification);
    const lvl = getLevelInfo(g.xpTotal);
    const member = store.getDefaultMember();
    rewardsPillEl.innerHTML = `<span style="display:inline-flex;align-items:center;gap:6px">${renderMemberAvatar(member, g, 20)}<span>🔥 ${g.streak}d • Lv ${lvl.level} • ${g.xpTotal} XP</span></span>`;
  }

  const brandCrestEl = document.getElementById("brand-crest-icon");
  if (brandCrestEl) {
    const g = normalizeGamificationState(data.profile?.gamification);
    const member = store.getDefaultMember();
    const customUrl = g.avatarByMember?.[member];
    if (isSafeRasterAvatarUrl(customUrl)) {
      brandCrestEl.innerHTML = `<img src="${escapeHtml(customUrl)}" alt="${escapeHtml(member)}" style="width:100%;height:100%;object-fit:cover;display:block" />`;
    } else {
      brandCrestEl.innerHTML = icon("home", 22);
    }
  }

  const syncIconEl = document.getElementById("sync-status-icon");
  const syncLabelEl = document.getElementById("sync-status-label");
  if (syncStatus.mode === "firebase" && syncStatus.authUser) {
    if (syncStatus.pendingWriteWarning || syncStatus.hasUnsyncedEdits) {
      syncIconEl.innerHTML = icon("alert", 17);
      syncLabelEl.textContent = "Unsynced • Tap";
    } else {
      syncIconEl.innerHTML = icon("cloud", 17);
      syncLabelEl.textContent = `${syncStatus.authUser.member} • Saved`;
    }
  } else if (syncStatus.mode === "offline_cached" && syncStatus.authUser) {
    syncIconEl.innerHTML = icon("cloudOff", 17);
    syncLabelEl.textContent = `${syncStatus.authUser.member} • Offline Cache`;
  } else if (syncStatus.mode === "connecting") {
    syncIconEl.innerHTML = icon("refresh", 17);
    syncLabelEl.textContent = "Connecting...";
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

  const syncBtn = document.getElementById("btn-sync-status");
  if (syncBtn && syncLabelEl) {
    syncBtn.setAttribute("aria-label", `Sync Status: ${syncLabelEl.textContent}`);
  }
  let unauthBanner = document.getElementById("unauthorized-account-banner");
  if (syncStatus.mode === "unauthorized") {
    if (!unauthBanner) {
      unauthBanner = document.createElement("div");
      unauthBanner.id = "unauthorized-account-banner";
      unauthBanner.className = "card";
      unauthBanner.style.cssText =
        "margin-bottom:16px;border-color:var(--accent-alert);background:color-mix(in srgb, var(--accent-alert) 14%, var(--bg-surface))";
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

  // Active tab visibility + ARIA state
  ["dashboard", "bills", "transactions", "importer"].forEach((t) => {
    const panel = document.getElementById(`view-${t}`);
    if (panel) panel.classList.toggle("hidden", t !== activeTab);
  });
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    const isAct = btn.getAttribute("data-tab") === activeTab;
    btn.classList.toggle("active", isAct);
    if (btn.getAttribute("role") === "tab") {
      btn.setAttribute("aria-selected", isAct ? "true" : "false");
    } else {
      if (isAct) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    }
  });

  applyViewModeUi();
  const kpiGrid = document.getElementById("kpi-summary-grid");
  if (kpiGrid) {
    kpiGrid.classList.toggle("compact-mobile-kpis", activeTab !== "dashboard");
  }
  renderAccountBalancesStrip(summary, data);
  if (uiViewMode !== "simple") {
    renderKpiCards(summary, data);
  }

  if (activeTab === "dashboard") {
    if (uiViewMode === "simple") {
      renderSimpleDashboardView(snapshot);
    } else {
      const prevFocusedId = document.activeElement?.id || null;
      renderDashboardView(snapshot);
      if (prevFocusedId && (prevFocusedId === "slider-extra-principal" || prevFocusedId === "slider-groceries-cap")) {
        document.getElementById(prevFocusedId)?.focus();
      }
      if (chartRafId) cancelAnimationFrame(chartRafId);
      chartRafId = requestAnimationFrame(() => renderDashboardCharts(snapshot));
    }
  } else if (activeTab === "bills") {
    renderBillsAndCalendarView(snapshot);
  } else if (activeTab === "transactions") {
    renderTransactionsView(snapshot);
  } else if (activeTab === "importer") {
    renderCsvImporterView(snapshot);
  }
}

/* ========================= TOP 3 SEPARATE ACCOUNT BALANCES ========================= */

function renderAccountBalancesStrip(summary, data) {
  const strip = document.getElementById("account-balances-strip");
  if (!strip) return;

  const isSimple = uiViewMode === "simple";
  const accounts = Array.isArray(data.profile?.bankAccounts) ? data.profile.bankAccounts : [];
  const checkingAcct = accounts.find((a) => a.id === "acct-checking" || a.type === "checking") || {};
  const savingsAcct = accounts.find((a) => a.id === "acct-savings" || a.type === "savings") || {};
  const growthAcct = accounts.find((a) => a.id === "acct-growth" || a.type === "growth") || {};

  const chkBarVar = !summary.hasBankBalanceConfigured
    ? "var(--accent-warn)"
    : summary.projectedCheckingEom >= 0
    ? "var(--accent-ok)"
    : "var(--accent-alert)";

  const cards = [
    {
      id: "acct-checking",
      title: "Checking (Main)",
      balance: summary.checkingBalance,
      updatedDate: checkingAcct.updatedDate || summary.checkingUpdatedDate,
      barVar: chkBarVar,
      simpleSub: "Available for bills & spending",
      rightNote: `<span class="mono-num" style="color:${summary.projectedCheckingEom >= 0 ? "var(--accent-ok)" : "var(--accent-alert)"}">Chk EOM: ${usd(summary.projectedCheckingEom)}</span>`
    },
    {
      id: "acct-savings",
      title: "Savings",
      balance: summary.savingsOnlyBalance,
      updatedDate: savingsAcct.updatedDate || summary.checkingUpdatedDate,
      barVar: "var(--chart-3, var(--accent-primary))",
      simpleSub: "Protected savings",
      rightNote: `<span>Separate Reserve</span>`
    },
    {
      id: "acct-growth",
      title: "Growth",
      balance: summary.growthBalance,
      updatedDate: growthAcct.updatedDate || summary.checkingUpdatedDate,
      barVar: "var(--chart-5, var(--accent-sage))",
      simpleSub: "Long-term growth",
      rightNote: `<span>Separate Growth</span>`
    }
  ];

  strip.innerHTML = cards
    .map(
      (c) => `
      <article class="kpi-card" style="--kpi-bar: ${c.barVar}">
        <div class="kpi-label">
          <span>${escapeHtml(c.title)}</span>
          <div style="display:flex;gap:6px;align-items:center">
            ${
              isSimple
                ? ""
                : `<label class="pill pill-ok pill-interactive file-upload-label" style="cursor:pointer" title="Upload ${escapeHtml(c.title)} CSV">
                    <input type="file" accept=".csv,text/csv" data-strip-csv="${c.id}" class="sr-only" />
                    <span>Upload CSV</span>
                  </label>`
            }
            <button type="button" class="pill pill-neutral pill-interactive" data-action="edit-bank-balance" title="Update Account Balances">
              ${isSimple ? "Update" : "Edit"}
            </button>
          </div>
        </div>
        <div class="kpi-value mono-num">${usd(c.balance)}</div>
        <div class="kpi-foot">
          <span>${isSimple ? escapeHtml(c.simpleSub) : `As of ${escapeHtml(c.updatedDate || "—")}`}</span>
          ${isSimple ? `<span>${escapeHtml(c.updatedDate || "")}</span>` : c.rightNote}
        </div>
      </article>
    `
    )
    .join("");

  strip.querySelectorAll('[data-action="edit-bank-balance"]').forEach((btn) => {
    btn.addEventListener("click", (e) => openBankBalanceModal(e.currentTarget));
  });

  strip.querySelectorAll("[data-strip-csv]").forEach((inp) => {
    inp.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const acctId = inp.getAttribute("data-strip-csv") || "acct-checking";
      const csvText = await file.text();
      const snap = store.getSnapshot();
      const parsed = analyzeCsvStatement(csvText, snap.data.transactions, null, snap.data.obligations, snap.data.profile?.merchantRules || []);
      parsed.rawText = csvText;
      parsed.fileName = file.name;
      parsed.targetAccountId = acctId;
      parsed.loggedBy = store.getDefaultMember();
      parsed.defaultCardLast4 = "";
      parsed.applyDetectedBalance = Boolean(parsed.detectedBalance);
      csvBatchQueue = [parsed];
      csvBatchActiveIdx = 0;
      csvPreviewState = parsed;
      store.setActiveTab("importer");
      showToast(`Loaded ${file.name} for ${getBankAccountLabel(acctId, snap.data.profile?.bankAccounts || [])}`);
    });
  });
}

/* ========================= TOP 6 KPI CARDS ========================= */

function renderKpiCards(summary, data) {
  const grid = document.getElementById("kpi-summary-grid");
  const incomeNeedsVerify = (data.profile.incomeStreams || []).some((s) => s.needsVerify);
  const bankNeedsSet = !summary.hasBankBalanceConfigured;

  const bankBarVar = bankNeedsSet
    ? "var(--accent-warn)"
    : summary.projectedCheckingEom >= 0
    ? "var(--accent-ok)"
    : "var(--accent-alert)";

  const netColorVar =
    summary.netProjectedRemaining < 0
      ? "var(--accent-alert)"
      : summary.netProjectedRemaining < 400
      ? "var(--accent-warn)"
      : "var(--accent-ok)";

  const laurieNote =
    summary.monthKey < "2027-01"
      ? "Laurie Ins. starts Jan 1"
      : "Incl. Laurie Ins. ($353.89)";

  const reserveParts = [];
  if (summary.savingsOnlyBalance > 0) reserveParts.push(`Sav ${usd(summary.savingsOnlyBalance)}`);
  if (summary.growthBalance > 0) reserveParts.push(`Growth ${usd(summary.growthBalance)}`);
  const reserveSummaryText = reserveParts.length ? reserveParts.join(" • ") : "Checking (Main)";

  grid.innerHTML = `
    <article class="kpi-card" style="--kpi-bar: ${bankBarVar}">
      <div class="kpi-label">
        <span>Checking (Main)</span>
        <button type="button" class="pill ${bankNeedsSet ? "pill-warn" : "pill-ok"} pill-interactive" data-action="edit-bank-balance">
          ${bankNeedsSet ? "+ Set Balance" : "3 Accounts"}
        </button>
      </div>
      <div class="kpi-value mono-num">${usd(summary.checkingBalance)}</div>
      <div class="kpi-foot">
        <span>${reserveSummaryText}</span>
        <span class="mono-num" style="color:${summary.projectedCheckingEom >= 0 ? "var(--accent-ok)" : "var(--accent-alert)"}">
          Chk EOM: ${usd(summary.projectedCheckingEom)}
        </span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: var(--accent-ok)">
      <div class="kpi-label">
        <span>Month Income</span>
        <button type="button" class="pill ${summary.isBonusPaycheckMonth ? "pill-ok" : incomeNeedsVerify ? "pill-warn" : "pill-neutral"} pill-interactive" data-action="edit-income">
          ${summary.isBonusPaycheckMonth ? "3-Paycheck Mo!" : incomeNeedsVerify ? "Verify" : `${summary.paydayEvents.length} Deposits`}
        </button>
      </div>
      <div class="kpi-value mono-num">${usd(summary.monthlyIncome)}</div>
      <div class="kpi-foot">
        <span>Avg ${usd(summary.annualizedMonthlyIncome)}/mo</span>
        <span>${summary.remainingPaychecksInMonth > 0 ? `+${usd(summary.remainingPaychecksInMonth)} left` : "All received"}</span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: var(--accent-primary)">
      <div class="kpi-label">
        <span>Fixed Bills</span>
        <span class="pill pill-neutral">${usd(summary.unpaidFixedBillsRemaining)} unpaid</span>
      </div>
      <div class="kpi-value mono-num">${usd(summary.fixedBillsTotal)}</div>
      <div class="kpi-foot">
        <span>${usd(summary.fixedBillsPaidTotal)} settled</span>
        <span>${laurieNote}</span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: var(--accent-warn)">
      <div class="kpi-label">
        <span>Variable Spend</span>
        <span class="pill pill-neutral">Cap ${usd(summary.variableBudgetCapTotal)}</span>
      </div>
      <div class="kpi-value mono-num">${usd(summary.variableActualTotal)}</div>
      <div class="kpi-foot">
        <span>Receipts &amp; CSV</span>
        <span>${summary.variableBudgetCapTotal > 0 ? Math.round((summary.variableActualTotal / summary.variableBudgetCapTotal) * 100) : 0}% of cap</span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: var(--chart-5)">
      <div class="kpi-label">
        <span>Sinking Funds</span>
        <span class="pill pill-ok">Rogue $99.33/mo</span>
      </div>
      <div class="kpi-value mono-num">${usd(summary.sinkingFundsTotal)}</div>
      <div class="kpi-foot">
        <span>${summary.renewalUncoveredCashDue > 0 ? `Renewal +${usd(summary.renewalUncoveredCashDue)}` : "Auto • Beef • CC"}</span>
        <span>${summary.sinkingFunds.length} reserves</span>
      </div>
    </article>

    <article class="kpi-card" style="--kpi-bar: ${netColorVar}">
      <div class="kpi-label">
        <span>Monthly Cash Flow</span>
        <span class="pill ${summary.netProjectedRemaining >= 0 ? "pill-ok" : "pill-alert"}">
          ${summary.netProjectedRemaining >= 0 ? "Surplus" : "Tight / Over"}
        </span>
      </div>
      <div class="kpi-value mono-num" style="color:${netColorVar}">${usd(summary.netProjectedRemaining)}</div>
      <div class="kpi-foot">
        <span>After caps</span>
        <span>Actual net: ${usd(summary.netActualCashRemaining)}</span>
      </div>
    </article>
  `;

  grid.querySelector('[data-action="edit-bank-balance"]')?.addEventListener("click", (e) => openBankBalanceModal(e.currentTarget));
  grid.querySelector('[data-action="edit-income"]')?.addEventListener("click", (e) => openIncomeModal(e.currentTarget));
}

function renderRewardsDashboardCard(snapshot) {
  const g = normalizeGamificationState(snapshot.data.profile?.gamification);
  const perks = getUnlockedPerks(g);
  const lvl = perks.levelInfo;
  const checkedInToday = g.lastCheckinDate === snapshot.todayIso;

  return `
    <div class="card" style="margin-top:16px">
      <div class="card-header">
        <div>
          <h2 class="card-title">🏆 Daily Streak &amp; Household Rewards</h2>
          <p class="card-subtitle">
            Level <strong>${lvl.level}</strong> (${g.xpTotal} XP • ${lvl.xpToNext} XP to Lv ${lvl.level + 1})
            • Streak: <strong>🔥 ${g.streak} day${g.streak === 1 ? "" : "s"}</strong>
            ${perks.secretThemeUnlocked ? ' • <span style="color:var(--accent-ok)">24K Gold Vault Unlocked!</span>' : " • Unlock Secret Theme at Lv 5 / 7d streak"}
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn ${checkedInToday ? "btn-sm" : "btn-primary"} tap-target" id="btn-daily-checkin" ${checkedInToday ? "disabled" : ""}>
            ${checkedInToday ? "✓ Checked In Today (+15 XP)" : "⚡ Check In Today (+15 XP)"}
          </button>
          <button type="button" class="btn btn-sm tap-target" id="btn-open-rewards-modal">
            Badges &amp; Perks
          </button>
        </div>
      </div>

      <div class="progress-track" style="height:8px;margin-bottom:10px">
        <div class="progress-fill ok" style="width:${lvl.pct}%"></div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:0.8rem;color:var(--text-secondary)">
        <span style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="display:inline-flex;align-items:center;gap:5px">${renderMemberAvatar("Jesse", g, 22)} Jesse: <strong class="mono-num" style="color:var(--text-primary)">${g.xpByMember.Jesse || 0} XP</strong></span>
          <span>•</span>
          <span style="display:inline-flex;align-items:center;gap:5px">${renderMemberAvatar("Laurie", g, 22)} Laurie: <strong class="mono-num" style="color:var(--text-primary)">${g.xpByMember.Laurie || 0} XP</strong></span>
        </span>
        <span>🛡️ 1-Day Weekend Grace Active • +10 XP Receipt Tag • +25 XP On-Time Bill</span>
      </div>
    </div>
  `;
}

function bindRewardsDashboardEvents(container) {
  container.querySelector("#btn-daily-checkin")?.addEventListener("click", async () => {
    const res = await store.checkInToday("Daily Check-In");
    if (res.awardedXp > 0) {
      launchCelebrationConfetti();
      showToast(
        res.graceUsed
          ? `+${res.awardedXp} XP! Weekend Grace saved your streak (🔥 ${res.gamification.streak}d)!`
          : res.leveledUp
          ? `LEVEL UP! Lv ${res.newLevel} reached (+${res.awardedXp} XP)!`
          : `+${res.awardedXp} XP! Daily streak: 🔥 ${res.gamification.streak}d`
      );
    }
  });
  container.querySelector("#btn-open-rewards-modal")?.addEventListener("click", (e) => openRewardsModal(e.currentTarget));
}

/* ========================= SIMPLE HOME VIEW (CALM, PLAIN-ENGLISH) ========================= */

function renderSimpleDashboardView(snapshot) {
  const container = document.getElementById("view-dashboard");
  const { summary } = snapshot;
  const member = store.getDefaultMember();
  const grocCap = summary.capProgress.find((c) => c.id === "cap-groceries") || {
    spent: 0,
    limit: 1100,
    pct: 0,
    severity: "ok"
  };
  const grocLeft = Math.max(0, grocCap.limit - grocCap.spent);
  const unpaidBills = [...(summary.fixedBills || []), ...(summary.sinkingFunds || [])]
    .filter((b) => !b.isPaid && !b.isReconciledByTx && !b.isBeforeEffectiveStart && b.effectiveAmount > 0)
    .sort((a, b) => (a.clampedDueDay || 99) - (b.clampedDueDay || 99))
    .slice(0, 5);
  const recentTxs = [...(summary.monthTransactions || [])]
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
    .slice(0, 5);

  const safeColor = summary.projectedCheckingEom >= 0 ? "var(--accent-ok)" : "var(--accent-alert)";

  const s2s = summary.safeToSpend || {
    dailyAllowance: 0,
    daysLeftInMonth: 1,
    untilPaydayAllowance: 0,
    daysUntilNextPayday: 1,
    nextPaydayDate: null
  };
  const simplePriceAlertsHtml =
    (summary.billPriceAlerts || []).length > 0
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">
          ${summary.billPriceAlerts
            .map(
              (a) => `<span class="pill pill-warn mono-num">⚠ ${escapeHtml(a.billName)}: +${usd(a.delta)} vs ${a.monthsCompared}-mo avg</span>`
            )
            .join("")}
        </div>`
      : "";

  container.innerHTML = `
    <div class="card" style="margin-bottom:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:14px">
        <div>
          <h2 style="margin:0 0 4px;font-size:1.25rem">Hi ${escapeHtml(member)} — ${escapeHtml(summary.monthLabel)}</h2>
          <p style="margin:0;color:var(--text-secondary);font-size:0.92rem">
            ${
              summary.unpaidFixedBillsRemaining > 0
                ? `<strong class="mono-num" style="color:var(--text-primary)">${usd(summary.unpaidFixedBillsRemaining)}</strong> in bills left to pay this month`
                : `All scheduled bills are paid for ${escapeHtml(summary.monthLabel)}!`
            }
            • Estimated Checking left after bills:
            <strong class="mono-num" style="color:${safeColor}">${usd(summary.projectedCheckingEom)}</strong>
          </p>
          <p style="margin:6px 0 0;font-size:0.86rem;color:var(--text-secondary)">
            Safe to spend: <strong class="mono-num" style="color:${safeColor}">${usd(s2s.dailyAllowance)}/day</strong> (${s2s.daysLeftInMonth}d left in mo)
            • <strong class="mono-num" style="color:var(--text-primary)">${usd(s2s.untilPaydayAllowance)}/day</strong> until next payday (${s2s.daysUntilNextPayday}d${s2s.nextPaydayDate ? `, ${escapeHtml(s2s.nextPaydayDate.slice(5))}` : ""})
          </p>
          ${simplePriceAlertsHtml}
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary tap-target" id="simple-btn-quick-add" style="min-height:48px;padding:0 18px;font-size:0.95rem">
            ${icon("plus", 18)} <span>Log a Purchase</span>
          </button>
          <button type="button" class="btn btn-sage tap-target" id="simple-btn-sync-bank" style="min-height:48px">
            ${icon("refreshCw", 17)} <span>Sync Bank</span>
          </button>
          <button type="button" class="btn tap-target" data-goto-tab="bills" style="min-height:48px">
            ${icon("calendar", 17)} <span>See All Bills</span>
          </button>
        </div>
      </div>
    </div>

    <div class="dashboard-grid-2">
      <!-- Spending Budgets (All Variable Caps) -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("shoppingBag", 18)} Monthly Spending Budgets</h2>
            <p class="card-subtitle">${usd(grocCap.spent)} of ${usd(grocCap.limit)} Groceries &amp; Household</p>
          </div>
          <span class="pill ${grocCap.severity === "alert" ? "pill-alert" : grocCap.severity === "warn" ? "pill-warn" : "pill-ok"}">
            ${usd(grocLeft)} left
          </span>
        </div>
        <div class="progress-track" style="height:12px">
          <div class="progress-fill ${grocCap.severity}" style="width:${Math.min(100, grocCap.pct)}%"></div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin-top:12px">
          ${summary.capProgress
            .filter((c) => c.id !== "cap-groceries")
            .map((c) => {
              const left = Math.max(0, c.limit - c.spent);
              return `
                <div style="background:var(--bg-elevated);padding:8px 10px;border-radius:10px;font-size:0.78rem">
                  <div style="font-weight:700;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(c.name)}</div>
                  <div style="color:var(--text-secondary);margin-top:2px">${usd(c.spent)} / ${usd(c.limit)} • <strong style="color:${c.severity === "alert" ? "var(--accent-alert)" : "var(--accent-ok)"}">${usd(left)} left</strong></div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>

      <!-- Upcoming Unpaid Bills -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("calendar", 18)} Bills Coming Up</h2>
            <p class="card-subtitle">${unpaidBills.length === 0 ? "Nothing left unpaid!" : "Tap Mark Paid when a bill clears"}</p>
          </div>
          <button type="button" class="btn btn-sm tap-target" data-goto-tab="bills">All Bills</button>
        </div>
        ${
          unpaidBills.length === 0
            ? `<div style="padding:14px 0;color:var(--text-secondary);font-size:0.9rem">All bills for ${escapeHtml(summary.monthLabel)} are marked paid.</div>`
            : `<div style="display:flex;flex-direction:column;gap:8px">
                ${unpaidBills
                  .map(
                    (b) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;background:var(--bg-elevated);padding:10px 12px;border-radius:12px">
                    <div style="min-width:0">
                      <div style="font-weight:700;font-size:0.92rem">${escapeHtml(b.name)}</div>
                      <div style="font-size:0.76rem;color:var(--text-secondary)">${b.clampedDueDay ? `Due ${ordinal(b.clampedDueDay)}` : "Monthly"}</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
                      <span class="mono-num" style="font-weight:800">${usd(b.effectiveAmount)}</span>
                      <button type="button" class="btn btn-sm btn-primary tap-target" data-mark-paid="${b.id}">Mark Paid</button>
                    </div>
                  </div>
                `
                  )
                  .join("")}
              </div>`
        }
      </div>
    </div>

    ${renderRewardsDashboardCard(snapshot)}

    <div class="dashboard-grid-2" style="margin-top:16px">
      <!-- Recent Purchases -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("receipt", 18)} Recent Purchases</h2>
            <p class="card-subtitle">Latest household spending in ${escapeHtml(summary.monthLabel)}</p>
          </div>
          <button type="button" class="btn btn-sm tap-target" data-goto-tab="transactions">See All</button>
        </div>
        ${
          recentTxs.length === 0
            ? `<div style="padding:14px 0;color:var(--text-secondary);font-size:0.9rem">No purchases logged yet this month. Tap <strong>Log a Purchase</strong> above to add one!</div>`
            : `<div style="display:flex;flex-direction:column;gap:8px">
                ${recentTxs
                  .map(
                    (tx) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;background:var(--bg-elevated);padding:10px 12px;border-radius:12px">
                    <div style="min-width:0">
                      <div style="font-weight:700;font-size:0.9rem">${escapeHtml(tx.merchant)}</div>
                      <div style="font-size:0.76rem;color:var(--text-secondary)">${escapeHtml(tx.date)} • ${escapeHtml(tx.loggedBy || "Jesse")}</div>
                    </div>
                    <span class="mono-num" style="font-weight:800">${usd(tx.amount)}</span>
                  </div>
                `
                  )
                  .join("")}
              </div>`
        }
      </div>

      <!-- Plain-English Gemini Helper -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("sparkles", 18)} Ask a Question</h2>
            <p class="card-subtitle">Ask anything about our bills or spending in plain English</p>
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
          <button type="button" class="pill pill-neutral pill-interactive" data-gemini-preset="Are all our bills covered before the next paycheck?">Are bills covered?</button>
          <button type="button" class="pill pill-neutral pill-interactive" data-gemini-preset="How much have we spent on Groceries & Household this month?">Groceries total</button>
          <button type="button" class="pill pill-neutral pill-interactive" data-gemini-preset="What bills are still unpaid this month?">Unpaid bills</button>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="text" id="input-gemini-prompt" class="form-input" style="flex:1;min-width:180px" placeholder="e.g. How much did we spend at Kroger?" value="${escapeHtml(geminiLastPrompt)}" aria-label="Ask a question" />
          <button type="button" class="btn btn-primary tap-target" id="btn-ask-gemini">
            ${icon("sparkles", 16)} <span>Ask</span>
          </button>
        </div>
        <div id="gemini-response-box" class="${geminiLastAnswer ? "" : "hidden"}" style="margin-top:12px;background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:12px;padding:12px 14px;font-size:0.88rem;line-height:1.5;white-space:pre-wrap">${escapeHtml(geminiLastAnswer)}</div>
      </div>
    </div>
  `;

  bindRewardsDashboardEvents(container);

  container.querySelector("#simple-btn-quick-add")?.addEventListener("click", (e) => {
    openQuickAddModal(e.currentTarget);
  });
  container.querySelector("#simple-btn-sync-bank")?.addEventListener("click", (e) => {
    openSimplefinModal(e.currentTarget);
  });
  container.querySelectorAll("[data-goto-tab]").forEach((btn) => {
    btn.addEventListener("click", () => store.setActiveTab(btn.getAttribute("data-goto-tab")));
  });
  container.querySelectorAll("[data-mark-paid]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const bId = btn.getAttribute("data-mark-paid");
      const res = await store.toggleBillPaid(bId, snapshot.selectedMonth);
      if (res?.awardedXp > 0) {
        launchCelebrationConfetti();
        showToast(`Bill paid on time! +${res.awardedXp} XP${res.leveledUp ? ` • LEVEL ${res.newLevel}!` : ""}`, "Undo", () => {
          store.toggleBillPaid(bId, snapshot.selectedMonth);
          showToast("Restored bill to unpaid");
        });
      } else {
        showToast("Marked bill as paid!", "Undo", () => {
          store.toggleBillPaid(bId, snapshot.selectedMonth);
          showToast("Restored bill to unpaid");
        });
      }
    });
  });

  const geminiInput = container.querySelector("#input-gemini-prompt");
  const geminiBtn = container.querySelector("#btn-ask-gemini");
  const geminiBox = container.querySelector("#gemini-response-box");

  const runSimpleGemini = async (q) => {
    const prompt = String(q || geminiInput?.value || "").trim();
    if (!prompt) {
      showToast("Type a question first.");
      return;
    }
    geminiLastPrompt = prompt;
    if (geminiInput) geminiInput.value = prompt;
    if (geminiBtn) {
      geminiBtn.disabled = true;
      geminiBtn.querySelector("span").textContent = "Thinking...";
    }
    if (geminiBox) {
      geminiBox.classList.remove("hidden");
      geminiBox.textContent = "Checking your household budget...";
    }
    try {
      const answer = await store.askGemini(prompt);
      geminiLastAnswer = answer;
      if (geminiBox) geminiBox.textContent = answer;
    } catch (err) {
      const msg = err?.message || "Could not reach Gemini.";
      geminiLastAnswer = `Error: ${msg}`;
      if (geminiBox) geminiBox.textContent = geminiLastAnswer;
      showToast(msg);
    } finally {
      if (geminiBtn) {
        geminiBtn.disabled = false;
        geminiBtn.querySelector("span").textContent = "Ask";
      }
    }
  };

  geminiBtn?.addEventListener("click", () => runSimpleGemini());
  geminiInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runSimpleGemini();
    }
  });
  container.querySelectorAll("[data-gemini-preset]").forEach((btn) => {
    btn.addEventListener("click", () => runSimpleGemini(btn.getAttribute("data-gemini-preset")));
  });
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
  const roguePaidThroughStr = formatUsDate(rogueSink?.paidThrough || "2027-02-01");

  const s2s = summary.safeToSpend || {
    totalBuffer: summary.projectedCheckingEom,
    dailyAllowance: 0,
    daysLeftInMonth: 1,
    daysUntilNextPayday: 1,
    untilPaydayAllowance: 0,
    nextPaydayDate: null,
    nextPaydayMember: null
  };
  const priceAlertsHtml =
    (summary.billPriceAlerts || []).length > 0
      ? `
    <div class="card" style="margin-bottom:16px;border-color:color-mix(in srgb, var(--accent-warn) 55%, var(--border-subtle))">
      <div style="display:flex;align-items:center;gap:8px;font-weight:700;color:var(--accent-warn);margin-bottom:8px">
        ${icon("alert", 17)} <span>Bill Price-Hike Alerts (${summary.billPriceAlerts.length})</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        ${summary.billPriceAlerts
          .map(
            (a) => `<span class="pill pill-warn mono-num">${escapeHtml(a.billName)}: ${usd(a.currentAmt)} (+${usd(a.delta)} vs ${a.monthsCompared}-mo avg ${usd(a.avgAmt)})</span>`
          )
          .join("")}
      </div>
    </div>`
      : "";

  const safeToSpendBannerHtml = `
    <div class="card" style="margin-bottom:16px;border-color:color-mix(in srgb, var(--accent-ok) 35%, var(--border-subtle))">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px">
        <div>
          <div style="font-size:0.75rem;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-secondary);font-weight:700">Safe-to-Spend Allowance</div>
          <div class="mono-num" style="font-size:1.35rem;font-weight:800;color:${s2s.totalBuffer >= 0 ? "var(--accent-ok)" : "var(--accent-alert)"}">
            ${usd(s2s.dailyAllowance)}<span style="font-size:0.84rem;font-weight:600;color:var(--text-secondary)"> / day (${s2s.daysLeftInMonth}d left in mo)</span>
          </div>
          ${s2s.isCrossMonthProjection ? `<div style="font-size:0.72rem;color:var(--accent-warn);margin-top:2px">Viewing future month relative to Checking snapshot date (${escapeHtml(summary.checkingUpdatedDate)})</div>` : ""}
        </div>
        <div style="text-align:right">
          <div style="font-size:0.75rem;color:var(--text-secondary)">Until Next Payday${s2s.nextPaydayDate ? ` (${escapeHtml(s2s.nextPaydayDate.slice(5))} • ${escapeHtml(s2s.nextPaydayMember || "")})` : ""}</div>
          <div class="mono-num" style="font-size:1.1rem;font-weight:800;color:var(--text-primary)">
            ${usd(s2s.untilPaydayAllowance)} / day <span style="font-size:0.78rem;font-weight:600;color:var(--text-secondary)">(${s2s.daysUntilNextPayday}d)</span>
          </div>
        </div>
      </div>
    </div>`;

  container.innerHTML = `
    ${safeToSpendBannerHtml}
    ${priceAlertsHtml}
    <div class="dashboard-grid-2">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("wallet", 19)} Spending vs. Budget Limits</h2>
            <p class="card-subtitle">80% amber warning &amp; 100% terracotta alert thresholds • Live Groceries slider</p>
          </div>
          <button type="button" class="btn btn-sm tap-target" data-goto-tab="bills">Manage All Caps →</button>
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
                    <strong>${usd(cap.spent)}</strong> / <span id="lbl-limit-${cap.id}">${usd(cap.limit)}</span> ${stateBadge}
                  </div>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${cap.severity}" style="width:${cap.spent === 0 ? 0 : widthPct}%"></div>
                </div>
                ${
                  cap.id === "cap-groceries"
                    ? `
                    <div style="display:flex;align-items:center;gap:12px;margin-top:8px">
                      <span id="lbl-groceries-wk" style="font-size:0.74rem;color:var(--text-secondary);white-space:nowrap">Cap Slider (~$${weeklyAmt}/wk):</span>
                      <input type="range" min="${cap.sliderMin}" max="${cap.sliderMax}" step="${cap.sliderStep}" value="${cap.limit}" id="slider-groceries-cap" aria-label="Groceries Monthly Budget Slider" />
                    </div>
                  `
                    : ""
                }
              </div>
            `;
          })
          .join("")}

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
                  Due ${ordinal(centerPoint.clampedDueDay)} • ${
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

      <div style="display:flex;flex-direction:column;gap:18px">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">${icon("chart", 19)} Category Outflow Mix</h2>
              <p class="card-subtitle">Tap or hover slices for USD &amp; share • Click legend items to toggle</p>
            </div>
          </div>
          <div>
            <canvas id="category-doughnut-chart" data-height="225"></canvas>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">${icon("calendar", 19)} 6-Month Income &amp; Outflow Forecast</h2>
              <p class="card-subtitle">Shows 2- vs 3-paycheck months (Mar '27 $9,024!), Jan '27 Laurie Ins. &amp; Feb '27 Rogue renewal</p>
            </div>
          </div>
          <div>
            <canvas id="cashflow-bar-chart" data-height="215"></canvas>
          </div>
        </div>
      </div>
    </div>

    <div class="dashboard-grid-3">
      <!-- 1. Rate Mortgage Amortization Widget -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${icon("home", 19)} ${escapeHtml(data.profile.mortgage.lender || "Rate")} Mortgage</h2>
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

        <div class="form-grid-2" style="font-size:0.78rem;margin-bottom:12px">
          <div style="background:var(--bg-elevated);padding:8px 10px;border-radius:10px">
            <div style="color:var(--text-secondary)">Next P&amp;I Split</div>
            <div class="mono-num"><strong id="mg-live-prin">${usd(mStats.nextMonthTotalPrincipal)}</strong> Prin / ${usd(mStats.nextMonthInterest)} Int</div>
          </div>
          <div style="background:var(--bg-elevated);padding:8px 10px;border-radius:10px">
            <div style="color:var(--text-secondary)">Escrow (${usd(mStats.escrowMonthly)}/mo)</div>
            <div class="mono-num">Bal: <strong>${usd(mStats.escrowBalance)}</strong></div>
          </div>
        </div>

        <div style="background:var(--bg-elevated);padding:10px 12px;border-radius:12px;border:1px solid var(--border-subtle)">
          <div style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:4px">
            <span>Extra Monthly Principal:</span>
            <strong id="mg-live-extra" class="mono-num" style="color:var(--accent-ok)">+${usd(mStats.extraPrincipal)}/mo</strong>
          </div>
          <input type="range" min="0" max="500" step="25" value="${mStats.extraPrincipal}" id="slider-extra-principal" aria-label="Extra Monthly Mortgage Principal" />
          <div id="mg-live-summary" style="display:flex;justify-content:space-between;font-size:0.75rem;color:var(--text-secondary);margin-top:4px">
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
            <p class="card-subtitle">Conner Insurance • ${usd(rogueGoal)} / 6-Mo Renewal</p>
          </div>
          <span class="pill ${rogueSink?.isRenewalMonth ? "pill-warn" : "pill-ok"}">
            ${rogueSink?.isRenewalMonth ? `Renewal Due ${roguePaidThroughStr}` : `Paid Through ${roguePaidThroughStr}`}
          </span>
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
            <strong class="mono-num">${roguePaidThroughStr} (${Math.max(0, rogueSink?.alert?.daysDelta ?? 0)}d)</strong>
          </div>
        </div>

        ${
          rogueSink?.isRenewalMonth && !rogueSink?.isPaid
            ? `<button type="button" class="btn btn-primary tap-target" style="width:100%" id="btn-rogue-record-renewal">
                Record ${usd(rogueGoal)} 6-Mo Policy Renewal
              </button>`
            : `<button type="button" class="btn btn-sage tap-target" style="width:100%" data-mark-paid="sink-rogue-insurance">
                ${rogueSink?.isPaid ? "✓ $99.33 Reserve Logged (Click to Undo)" : "+ Log $99.33 Monthly Reserve Transfer"}
              </button>`
        }
      </div>

      <!-- 3. Pet Consumption Run-Rate Engine -->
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
            Run-Rate (${usd(petStats.bubbaRunRate)})
          </button>
          <button type="button" class="${petStats.mode === "per_shipment" ? "active" : ""}" data-bubba-mode="per_shipment">
            Per-Pack (${usd(petStats.bubbaPerShipment)})
          </button>
        </div>
      </div>
    </div>

    <!-- Spend by PNC Card Breakdown -->
    <div class="card" style="margin-top:18px">
      <div class="card-header">
        <div>
          <h2 class="card-title">${icon("creditCard", 19)} Spend by PNC Card</h2>
          <p class="card-subtitle">${escapeHtml(summary.monthLabel)} • ${usd(summary.totalTrackedSpend || 0)} across ${(summary.monthTransactions || []).length} tracked transactions</p>
        </div>
        <button type="button" class="btn btn-sm tap-target" id="btn-manage-pnc-cards">
          ${icon("edit", 14)} <span>Manage PNC Cards</span>
        </button>
      </div>

      ${
        !summary.spendByCard || summary.spendByCard.length === 0
          ? `<div style="padding:18px 12px;text-align:center;color:var(--text-secondary);font-size:0.86rem">
              No tracked transactions in ${escapeHtml(summary.monthLabel)} yet. Import a PNC CSV statement or tag a Quick-Add receipt with a PNC card to see your per-card breakdown.
            </div>`
          : `<div class="dashboard-grid-2" style="align-items:center">
              <div>
                <canvas id="card-spend-chart" data-height="210"></canvas>
              </div>
              <div style="display:flex;flex-direction:column;gap:8px">
                ${summary.spendByCard
                  .map(
                    (c) => `
                  <button type="button" class="btn-card-row" data-filter-card="${escapeHtml(c.cardKey)}" style="display:flex;justify-content:space-between;align-items:center;gap:10px;width:100%;text-align:left;background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:12px;padding:10px 12px;cursor:pointer;color:var(--text-primary)">
                    <div style="min-width:0">
                      <div style="font-weight:700;font-size:0.9rem;display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                        <span>${escapeHtml(c.label)}</span>
                        ${c.cardLast4 ? `<span class="pill pill-neutral mono-num">•••• ${escapeHtml(c.cardLast4)}</span>` : ""}
                        ${c.owner ? `<span class="pill pill-neutral">${escapeHtml(c.owner)}</span>` : ""}
                      </div>
                      <div style="font-size:0.75rem;color:var(--text-secondary);margin-top:2px">
                        ${c.count} transaction${c.count === 1 ? "" : "s"} • ${c.pct}% of month spend
                      </div>
                    </div>
                    <div class="mono-num" style="font-weight:800;font-size:1rem;color:var(--accent-primary);white-space:nowrap">
                      ${usd(c.total)}
                    </div>
                  </button>
                `
                  )
                  .join("")}
              </div>
            </div>`
      }
    </div>

    ${renderRewardsDashboardCard(snapshot)}

    <!-- Ask Gemini — Household Budget Assistant (Firebase AI Logic) -->
    <div class="card" style="margin-top:16px">
      <div class="card-header">
        <div>
          <h2 class="card-title">${icon("sparkles", 19)} Ask Gemini — Household Budget Assistant</h2>
          <p class="card-subtitle">Powered by Firebase AI Logic • Grounded in your live ${escapeHtml(summary.monthLabel)} numbers</p>
        </div>
        <span class="pill ${snapshot.syncStatus?.authUser ? "pill-ok" : "pill-warn"}">
          ${snapshot.syncStatus?.authUser ? "AI Ready" : "Sign in with Google"}
        </span>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
        <button type="button" class="pill pill-neutral pill-interactive" data-gemini-preset="Am I on track for Checking (Main) EOM?">Checking EOM check</button>
        <button type="button" class="pill pill-neutral pill-interactive" data-gemini-preset="What bills are still unpaid this month?">Unpaid bills left</button>
        <button type="button" class="pill pill-neutral pill-interactive" data-gemini-preset="Where is most of our variable spending going?">Top spend breakdown</button>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input type="text" id="input-gemini-prompt" class="form-input" style="flex:1;min-width:220px" placeholder="Ask about your bills, Checking EOM, or spending..." value="${escapeHtml(geminiLastPrompt)}" aria-label="Ask Gemini a question" />
        <button type="button" class="btn btn-primary tap-target" id="btn-ask-gemini">
          ${icon("sparkles", 16)} <span>Ask Gemini</span>
        </button>
      </div>

      <div id="gemini-response-box" class="${geminiLastAnswer ? "" : "hidden"}" style="margin-top:12px;background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:12px;padding:12px 14px;font-size:0.88rem;line-height:1.5;white-space:pre-wrap">${escapeHtml(geminiLastAnswer)}</div>
    </div>
  `;

  bindRewardsDashboardEvents(container);

  // Smooth slider drag: update readout in-place on `input`, commit store only on `change` (UX-2 fix!)
  const grocSlider = container.querySelector("#slider-groceries-cap");
  grocSlider?.addEventListener("input", (e) => {
    const val = Number(e.target.value);
    const wk = (val / 4.333).toFixed(0);
    const lblLim = container.querySelector("#lbl-limit-cap-groceries");
    const lblWk = container.querySelector("#lbl-groceries-wk");
    if (lblLim) lblLim.textContent = usd(val);
    if (lblWk) lblWk.textContent = `Cap Slider (~$${wk}/wk):`;
  });
  grocSlider?.addEventListener("change", (e) => {
    const val = Number(e.target.value);
    store.updateObligation("cap-groceries", { amount: val, needsVerify: false });
    showToast(`Groceries & Household cap set to ${usd(val)}/mo`);
  });

  const extraSlider = container.querySelector("#slider-extra-principal");
  extraSlider?.addEventListener("input", (e) => {
    const val = Number(e.target.value);
    const preview = calculateMortgageProjection({ ...data.profile.mortgage, extraPrincipal: val }, snapshot.todayIso);
    const lblExtra = container.querySelector("#mg-live-extra");
    const lblPrin = container.querySelector("#mg-live-prin");
    const lblSum = container.querySelector("#mg-live-summary");
    if (lblExtra) lblExtra.textContent = `+${usd(val)}/mo`;
    if (lblPrin) lblPrin.textContent = usd(preview.nextMonthTotalPrincipal);
    if (lblSum) {
      lblSum.innerHTML = `
        <span>Est. Payoff: <strong>${preview.payoffLabel}</strong></span>
        <span>Saves <strong style="color:var(--accent-ok)">${usd(preview.interestSaved)}</strong> (${preview.monthsSaved} mo)</span>
      `;
    }
  });
  extraSlider?.addEventListener("change", (e) => {
    store.updateMortgage({ extraPrincipal: Number(e.target.value) });
  });

  container.querySelector("#dash-btn-centerpoint")?.addEventListener("click", (e) => openCenterPointModal(e.currentTarget));
  container.querySelector("#btn-edit-mortgage")?.addEventListener("click", (e) => openMortgageModal(e.currentTarget));
  container.querySelector("#btn-rogue-record-renewal")?.addEventListener("click", () => {
    store.toggleBillPaid("sink-rogue-insurance", snapshot.selectedMonth, null, null, true);
    showToast("Recorded $596.00 6-month policy renewal & advanced Paid-Through date!");
  });

  container.querySelectorAll("[data-bubba-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-bubba-mode");
      store.updateSettings({ bubbaFoodMode: mode });
      showToast(
        mode === "run_rate"
          ? `Bubba Wet Food set to 30-day Run-Rate (${usd(petStats.bubbaRunRate)}/mo)`
          : `Bubba Wet Food set to Per-Shipment (${usd(petStats.bubbaPerShipment)})`
      );
    });
  });

  container.querySelectorAll("[data-edit-bill]").forEach((btn) => {
    btn.addEventListener("click", (e) => openEditObligationModal(btn.getAttribute("data-edit-bill"), e.currentTarget));
  });

  container.querySelectorAll("[data-mark-paid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      store.toggleBillPaid(btn.getAttribute("data-mark-paid"), snapshot.selectedMonth);
    });
  });

  container.querySelectorAll("[data-goto-tab]").forEach((btn) => {
    btn.addEventListener("click", () => store.setActiveTab(btn.getAttribute("data-goto-tab")));
  });

  container.querySelector("#btn-manage-pnc-cards")?.addEventListener("click", (e) => {
    openPncCardsModal(e.currentTarget);
  });

  container.querySelectorAll("[data-filter-card]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ledgerCardFilter = btn.getAttribute("data-filter-card") || "ALL";
      ledgerScopeMode = "MONTH";
      store.setActiveTab("transactions");
    });
  });

  const geminiInput = container.querySelector("#input-gemini-prompt");
  const geminiBtn = container.querySelector("#btn-ask-gemini");
  const geminiBox = container.querySelector("#gemini-response-box");

  const runGeminiQuestion = async (q) => {
    const prompt = String(q || geminiInput?.value || "").trim();
    if (!prompt) {
      showToast("Enter a question for Gemini first.");
      return;
    }
    geminiLastPrompt = prompt;
    if (geminiInput) geminiInput.value = prompt;
    if (geminiBtn) {
      geminiBtn.disabled = true;
      geminiBtn.querySelector("span").textContent = "Thinking...";
    }
    if (geminiBox) {
      geminiBox.classList.remove("hidden");
      geminiBox.textContent = "Asking Gemini...";
    }
    try {
      const answer = await store.askGemini(prompt);
      geminiLastAnswer = answer;
      if (geminiBox) geminiBox.textContent = answer;
    } catch (err) {
      const msg = err?.message || "Could not reach Gemini.";
      geminiLastAnswer = `Error: ${msg}`;
      if (geminiBox) geminiBox.textContent = geminiLastAnswer;
      showToast(msg);
    } finally {
      if (geminiBtn) {
        geminiBtn.disabled = false;
        geminiBtn.querySelector("span").textContent = "Ask Gemini";
      }
    }
  };

  geminiBtn?.addEventListener("click", () => runGeminiQuestion());
  geminiInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runGeminiQuestion();
    }
  });
  container.querySelectorAll("[data-gemini-preset]").forEach((btn) => {
    btn.addEventListener("click", () => runGeminiQuestion(btn.getAttribute("data-gemini-preset")));
  });
}

/* ========================= RECURRING BILLS & PAYDAY CALENDAR VIEW ========================= */

function renderBillsAndCalendarView(snapshot) {
  const container = document.getElementById("view-bills");
  const { selectedMonth, todayIso, summary, data } = snapshot;
  const { year, month } = parseMonthKey(selectedMonth);
  const totalDays = daysInMonth(year, month);
  const firstDow = new Date(year, month - 1, 1).getDay();

  const byDay = {};
  [...summary.fixedBills, ...summary.sinkingFunds].forEach((item) => {
    if (!item.clampedDueDay) return;
    if (!byDay[item.clampedDueDay]) byDay[item.clampedDueDay] = [];
    byDay[item.clampedDueDay].push(item);
  });

  const paydaysByDay = {};
  (summary.paydayEvents || []).forEach((p) => {
    if (!paydaysByDay[p.day]) paydaysByDay[p.day] = [];
    paydaysByDay[p.day].push(p);
  });

  const cellsHtml = [];
  for (let i = 0; i < firstDow; i++) {
    cellsHtml.push(`<div class="cal-cell empty"></div>`);
  }
  for (let d = 1; d <= totalDays; d++) {
    const iso = `${selectedMonth}-${String(d).padStart(2, "0")}`;
    const isToday = iso === todayIso;
    const dayPays = paydaysByDay[d] || [];
    const dayItems = byDay[d] || [];

    const payChips = dayPays
      .map(
        (p) =>
          `<div class="cal-chip payday" title="${escapeHtml(p.label)}: +${usd(p.amount)}">+${usd(p.amount).replace(".00", "")} ${escapeHtml(p.member)}</div>`
      )
      .join("");

    const billChips = dayItems
      .map((item) => {
        const isPaidChip = Boolean(item.isPaid || item.isReconciledByTx);
        const cls = isPaidChip
          ? "paid"
          : item.isBeforeEffectiveStart
          ? ""
          : item.alert.state === "overdue"
          ? "alert"
          : item.alert.state === "due_soon" || item.alert.state === "due_today"
          ? "warn"
          : "";
        const shortName = item.name.split("(")[0].trim().slice(0, 12);
        const amtNum = item.isRenewalMonth ? item.renewalCashDue : item.effectiveAmount;
        const dispAmt = item.isBeforeEffectiveStart
          ? "Jan 1"
          : amtNum % 1 === 0
          ? `$${amtNum}`
          : `$${amtNum.toFixed(2)}`;
        const checkPrefix = isPaidChip ? "✓ " : "";
        return `<div class="cal-chip ${cls}" title="${escapeHtml(item.name)}: ${usd(amtNum)}${isPaidChip ? " (Paid)" : ""}">${checkPrefix}${escapeHtml(shortName)} · ${dispAmt}</div>`;
      })
      .join("");

    cellsHtml.push(`
      <div class="cal-cell ${isToday ? "today" : ""}" data-cal-day="${d}">
        <div class="cal-day-num mono-num">
          <span>${d}</span>
          ${isToday ? `<span style="color:var(--accent-primary)">Today</span>` : ""}
        </div>
        ${payChips}
        ${billChips}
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
    { key: "pets", title: `Pets Baseline — Bubba, Lylee & Dash (${usd(summary.petStats.activeFoodAndSupplements)}/mo)`, items: summary.fixedBills.filter((b) => b.group === "pets") },
    { key: "subscriptions", title: "Discovered Subscriptions (Click 'Verify Amount' to Confirm)", items: summary.fixedBills.filter((b) => b.group === "subscriptions") },
    { key: "sinking", title: "Sinking Funds & Debt Paydown Trackers", items: summary.sinkingFunds.filter((s) => s.group !== "insurance") },
    { key: "caps", title: "Monthly Variable Spending Caps", items: summary.budgetCaps }
  ];

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">${icon("calendar", 19)} ${summary.monthLabel} Payday &amp; Recurring Bill Timeline</h2>
          <p class="card-subtitle">Shows exact bi-weekly paydays (+$758 Laurie, +$2,250 Jesse) &amp; due dates • Preview Jan/Feb/Mar 2027 below</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary btn-sm tap-target" id="btn-add-bill">
            ${icon("plus", 15)} <span>Add Bill</span>
          </button>
          <button type="button" class="btn btn-sm tap-target" data-jump-month="2026-11">Nov 2026</button>
                    <button type="button" class="btn btn-sm tap-target" data-jump-month="2026-12">Dec 2026 (Now)</button>
          <button type="button" class="btn btn-sm tap-target" data-jump-month="2027-01">Jan 2027 (Laurie Ins.)</button>
          <button type="button" class="btn btn-sm tap-target" data-jump-month="2027-02">Feb 2027 (Rogue $596)</button>
          <button type="button" class="btn btn-sm btn-sage tap-target" data-jump-month="2027-03">Mar 2027 (3-Paycheck Mo!)</button>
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

  container.querySelector("#btn-add-bill")?.addEventListener("click", (e) => {
    openAddObligationModal(e.currentTarget);
  });

  container.querySelectorAll("[data-jump-month]").forEach((btn) => {
    btn.addEventListener("click", () => store.setSelectedMonth(btn.getAttribute("data-jump-month")));
  });

  container.querySelectorAll("[data-bill-pay]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-bill-pay");
      const isRenewal = btn.getAttribute("data-is-renewal") === "1";
      store.toggleBillPaid(id, selectedMonth, null, null, isRenewal);
      showToast(`Updated bill status & ledger (${store.getDefaultMember()})`);
    });
  });

  container.querySelectorAll("[data-edit-paid-date]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      openEditPaidDateModal(btn.getAttribute("data-edit-paid-date"), selectedMonth, e.currentTarget);
    });
  });

  container.querySelectorAll("[data-centerpoint-modal]").forEach((btn) => {
    btn.addEventListener("click", (e) => openCenterPointModal(e.currentTarget));
  });

  container.querySelectorAll("[data-edit-obligation]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const bId = btn.getAttribute("data-edit-obligation");
      if (bId === "bill-mortgage") openMortgageModal(e.currentTarget);
      else openEditObligationModal(bId, e.currentTarget);
    });
  });

  container.querySelectorAll("[data-delete-obligation]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const bId = btn.getAttribute("data-delete-obligation");
      const target = (data.obligations || []).find((o) => o.id === bId);
      if (!target) return;
      if (!window.confirm(`Delete "${target.name}" from household bills?`)) return;
      const deleted = await store.deleteObligation(bId);
      if (deleted) {
        showToast(`Deleted ${deleted.name}`, "Undo", async () => {
          await store.undoLastObligationDelete();
          showToast(`Restored ${deleted.name}!`);
        });
      }
    });
  });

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
      showToast(`Amazon Prime switched to ${nextMode === "annual" ? "Annual" : "Monthly"}`);
    });
  });

  container.querySelectorAll("[data-toggle-costco]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTier = data.profile.settings.costcoTier === "gold" ? "executive" : "gold";
      store.updateSettings({ costcoTier: nextTier });
      showToast(`Costco Membership switched to ${nextTier === "executive" ? "Executive" : "Gold Star"}`);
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

  const displayTopAmount = item.isRenewalMonth ? item.renewalCashDue : item.effectiveAmount;

  return `
    <article class="bill-item ${item.isPaid || item.isReconciledByTx ? "paid" : ""} ${item.isBeforeEffectiveStart ? "inactive" : ""}" data-bill-id="${item.id}">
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
              ${item.isBeforeEffectiveStart ? `<span style="color:var(--text-muted)">$0.00</span>` : usd(displayTopAmount)}
            </div>
            ${
              item.isBeforeEffectiveStart
                ? `<div class="mono-num" style="font-size:0.72rem;color:var(--accent-warn)">(${usd(item.scheduledAmount)} Jan 1)</div>`
                : `<div style="font-size:0.7rem;color:var(--text-secondary)">${
                    item.clampedDueDay ? `Due ${ordinal(item.clampedDueDay)}` : "Monthly Target"
                  }</div>`
            }
          </div>
        </div>

        <div class="bill-badges">
          ${
            item.alert
              ? item.isPaid
                ? `<button type="button" class="pill ${alertPillClass} pill-interactive" data-edit-paid-date="${item.id}" title="Click to change paid date">${escapeHtml(item.alert.label)} ✎</button>`
                : `<span class="pill ${alertPillClass}">${escapeHtml(item.alert.label)}</span>`
              : ""
          }
          ${item.isReconciledByTx && !item.isPaid ? `<span class="pill pill-ok">✓ Matched in CSV (${usd(item.reconciledAmount)})</span>` : ""}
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
                  Mode: ${settings.bubbaFoodMode === "run_rate" ? `Run-Rate (${usd(item.runRateAmount ?? 112.5)})` : `Per-Pack (${usd(item.perShipmentAmount ?? 45)})`} ⇄
                </button>`
              : ""
          }
          ${
            item.isPrimeToggleable
              ? `<button type="button" class="pill pill-neutral pill-interactive" data-toggle-prime="1">
                  ${settings.primeBillingMode === "annual" ? `Annual (${usd((item.annualAmount || 139) / 12)}/mo)` : `Monthly (${usd(item.amount)})`} ⇄
                </button>`
              : ""
          }
          ${
            item.isCostcoToggleable
              ? `<button type="button" class="pill pill-neutral pill-interactive" data-toggle-costco="1">
                  ${settings.costcoTier === "executive" ? "Executive Tier" : "Gold Star Tier"} ⇄
                </button>`
              : ""
          }
        </div>
      </div>

      <div class="bill-actions">
        <button type="button" class="btn btn-sm tap-target" data-edit-obligation="${item.id}">
          ${icon("edit", 14)} <span>Edit</span>
        </button>
        <button type="button" class="btn btn-sm tap-target" data-delete-obligation="${item.id}" title="Delete Bill" aria-label="Delete ${escapeHtml(item.name)}">
          ${icon("trash", 14)}
        </button>
        ${
          item.kind === "budget_cap"
            ? `<span style="font-size:0.76rem;color:var(--text-secondary)">Tracked via receipts &amp; CSV</span>`
            : item.isBeforeEffectiveStart
            ? `<span class="pill pill-warn">Activates Jan 1, 2027</span>`
            : `<button type="button" class="btn ${item.isPaid ? "btn-sage" : "btn-primary"} btn-sm tap-target" data-bill-pay="${item.id}" data-is-renewal="${item.isRenewalMonth && !item.isPaid ? "1" : "0"}">
                ${icon("check", 15)}
                <span>${
                  item.isPaid
                    ? "Paid ✓ (Click to Undo)"
                    : item.isRenewalMonth
                    ? `Record ${usd(item.renewalCashDue)} Renewal`
                    : "Mark Paid / Log Transaction"
                }</span>
              </button>`
        }
      </div>
    </article>
  `;
}

/* ========================= TRANSACTIONS LEDGER VIEW (ER-3 & UX-3) ========================= */

function renderTransactionsView(snapshot) {
  const container = document.getElementById("view-transactions");
  const allTx = snapshot.data.transactions || [];
  const pncCards = snapshot.data.profile?.pncCards || [];
  const bankAccounts = snapshot.data.profile?.bankAccounts || [];
  const qLower = ledgerSearchQuery.trim().toLowerCase();

  // Only show configured household PNC cards (Jesse 5182 & Laurie 8167)
  const knownCardSet = new Set(pncCards.map((c) => normalizeCardLast4(c.last4)).filter(Boolean));
  const sortedCards = Array.from(knownCardSet).sort();

  const filtered = allTx
    .filter((tx) => {
      if (ledgerScopeMode === "MONTH" && !String(tx.date || "").startsWith(snapshot.selectedMonth)) return false;
      if (ledgerCategoryFilter !== "ALL" && tx.category !== ledgerCategoryFilter) return false;
      if (ledgerMemberFilter !== "ALL" && tx.loggedBy !== ledgerMemberFilter) return false;
      if (ledgerAccountFilter !== "ALL" && normalizeAccountId(tx.accountId) !== ledgerAccountFilter) return false;
      if (ledgerCardFilter !== "ALL") {
        const txCard = normalizeCardLast4(tx.cardLast4);
        if (ledgerCardFilter === "UNASSIGNED" && txCard) return false;
        if (ledgerCardFilter !== "UNASSIGNED" && txCard !== ledgerCardFilter) return false;
      }
      if (qLower) {
        const cardLabel = getCardDisplayLabel(tx.cardLast4, pncCards);
        const acctLabel = getBankAccountLabel(tx.accountId, bankAccounts);
        const hay = `${tx.merchant || ""} ${tx.description || ""} ${tx.notes || ""} ${tx.category || ""} ${cardLabel} ${acctLabel}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (ledgerSortMode === "DATE_ASC") {
        return String(a.date || "").localeCompare(String(b.date || ""));
      }
      if (ledgerSortMode === "AMOUNT_DESC") {
        return (Number(b.amount) || 0) - (Number(a.amount) || 0) || String(b.date || "").localeCompare(String(a.date || ""));
      }
      if (ledgerSortMode === "CARD") {
        const ca = normalizeCardLast4(a.cardLast4) || "ZZZZ";
        const cb = normalizeCardLast4(b.cardLast4) || "ZZZZ";
        const la = ca === "ZZZZ" ? "ZZZ Unassigned" : getCardDisplayLabel(ca, pncCards);
        const lb = cb === "ZZZZ" ? "ZZZ Unassigned" : getCardDisplayLabel(cb, pncCards);
        return la.localeCompare(lb) || String(b.date || "").localeCompare(String(a.date || ""));
      }
      return String(b.date || "").localeCompare(String(a.date || ""));
    });

  const filteredSum = filtered.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const scopeTx = allTx.filter((tx) => ledgerScopeMode !== "MONTH" || String(tx.date || "").startsWith(snapshot.selectedMonth));
  const pendingHolds = Array.isArray(snapshot.data.profile?.pendingTransactions)
    ? snapshot.data.profile.pendingTransactions
    : [];
  const pendingTotal = pendingHolds.reduce((s, p) => s + (p.isCredit ? 0 : Number(p.amount) || 0), 0);
  const pendingHtml =
    pendingHolds.length > 0
      ? `
    <div class="card" style="margin-bottom:16px;border-color:color-mix(in srgb, var(--accent-warn) 42%, var(--border-subtle))">
      <div class="card-header" style="margin-bottom:10px">
        <div>
          <h2 class="card-title">⏳ Pending Bank Holds (${pendingHolds.length})</h2>
          <p class="card-subtitle">From latest SimpleFIN sync (${usd(pendingTotal)} pending outflows) • Already reflected in Checking Available Balance, not double-counted below</p>
        </div>
        <span class="pill pill-warn">Pending</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${pendingHolds
          .map(
            (p) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;background:var(--bg-elevated);padding:10px 12px;border-radius:12px">
            <div style="min-width:0">
              <div style="font-weight:700;font-size:0.9rem">${escapeHtml(p.merchant || p.description)}</div>
              <div style="font-size:0.76rem;color:var(--text-secondary)">
                ${escapeHtml(p.date || "")} • ${escapeHtml(getBankAccountLabel(p.accountId, bankAccounts))}${
                  p.cardLast4 ? ` • ${escapeHtml(getCardDisplayLabel(p.cardLast4, pncCards))}` : ""
                }
              </div>
            </div>
            <span class="mono-num" style="font-weight:800;color:${p.isCredit ? "var(--accent-ok)" : "var(--accent-warn)"}">
              ${p.isCredit ? "+" : "-"}${usd(p.amount)}
            </span>
          </div>
        `
          )
          .join("")}
      </div>
    </div>
  `
      : "";

  container.innerHTML = `
    ${pendingHtml}
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">${icon("receipt", 19)} Unified Household Expense Ledger</h2>
          <p class="card-subtitle">Showing <strong>${filtered.length}</strong> items (${usd(filteredSum)}) • ${
            ledgerScopeMode === "MONTH" ? snapshot.summary.monthLabel : "All Months"
          }</p>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          <button type="button" class="btn btn-sm tap-target" id="btn-ledger-dedupe" title="Remove duplicate transactions created by overlapping SimpleFIN syncs and CSV imports (±1 day)">
            ${icon("check", 15)} <span>Remove Duplicates</span>
          </button>
          <button type="button" class="btn btn-sm tap-target" id="btn-ledger-scope">
            ${ledgerScopeMode === "MONTH" ? `Scope: ${snapshot.summary.monthLabel} (Show All)` : "Scope: All Months (Filter Month)"}
          </button>
          <input type="text" id="input-ledger-search" class="form-input" style="width:180px" placeholder="Search merchant..." value="${escapeHtml(ledgerSearchQuery)}" aria-label="Search Ledger" />
          <select id="filter-ledger-member" class="form-select" style="width:auto" aria-label="Filter Member">
            <option value="ALL" ${ledgerMemberFilter === "ALL" ? "selected" : ""}>Jesse &amp; Laurie</option>
            <option value="Jesse" ${ledgerMemberFilter === "Jesse" ? "selected" : ""}>Jesse</option>
            <option value="Laurie" ${ledgerMemberFilter === "Laurie" ? "selected" : ""}>Laurie</option>
          </select>
          <select id="filter-ledger-account" class="form-select" style="width:auto" aria-label="Filter Account">
            <option value="ALL" ${ledgerAccountFilter === "ALL" ? "selected" : ""}>All Accounts</option>
            <option value="acct-checking" ${ledgerAccountFilter === "acct-checking" ? "selected" : ""}>Checking (Main)</option>
            <option value="acct-savings" ${ledgerAccountFilter === "acct-savings" ? "selected" : ""}>Savings</option>
            <option value="acct-growth" ${ledgerAccountFilter === "acct-growth" ? "selected" : ""}>Growth</option>
          </select>
          <select id="filter-ledger-card" class="form-select" style="width:auto" aria-label="Filter PNC Card">
            <option value="ALL" ${ledgerCardFilter === "ALL" ? "selected" : ""}>All PNC Cards</option>
            ${sortedCards
              .map(
                (last4) =>
                  `<option value="${escapeHtml(last4)}" ${ledgerCardFilter === last4 ? "selected" : ""}>${escapeHtml(
                    getCardDisplayLabel(last4, pncCards)
                  )}</option>`
              )
              .join("")}
            <option value="UNASSIGNED" ${ledgerCardFilter === "UNASSIGNED" ? "selected" : ""}>Unassigned / ACH</option>
          </select>
          <select id="filter-ledger-category" class="form-select" style="width:auto" aria-label="Filter Category">
            <option value="ALL">All Categories</option>
            ${BUDGET_CATEGORIES.map(
              (c) => `<option value="${escapeHtml(c)}" ${ledgerCategoryFilter === c ? "selected" : ""}>${escapeHtml(c)}</option>`
            ).join("")}
          </select>
          <select id="sort-ledger" class="form-select" style="width:auto" aria-label="Sort Ledger">
            <option value="DATE_DESC" ${ledgerSortMode === "DATE_DESC" ? "selected" : ""}>Sort: Newest</option>
            <option value="DATE_ASC" ${ledgerSortMode === "DATE_ASC" ? "selected" : ""}>Sort: Oldest</option>
            <option value="AMOUNT_DESC" ${ledgerSortMode === "AMOUNT_DESC" ? "selected" : ""}>Sort: Highest $</option>
            <option value="CARD" ${ledgerSortMode === "CARD" ? "selected" : ""}>Sort: By Card</option>
          </select>
          <button type="button" class="btn btn-primary tap-target" id="ledger-btn-add">+ Add Expense</button>
        </div>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px">
        <button type="button" class="pill ${ledgerCardFilter === "ALL" ? "pill-ok" : "pill-neutral"} pill-interactive" data-ledger-card-pill="ALL">
          All Cards (${scopeTx.length})
        </button>
        ${sortedCards
          .map((last4) => {
            const count = scopeTx.filter((t) => normalizeCardLast4(t.cardLast4) === last4).length;
            return `<button type="button" class="pill ${ledgerCardFilter === last4 ? "pill-ok" : "pill-neutral"} pill-interactive" data-ledger-card-pill="${escapeHtml(last4)}">
              ${escapeHtml(getCardDisplayLabel(last4, pncCards))} (${count})
            </button>`;
          })
          .join("")}
        <button type="button" class="pill ${ledgerCardFilter === "UNASSIGNED" ? "pill-ok" : "pill-neutral"} pill-interactive" data-ledger-card-pill="UNASSIGNED">
          Unassigned / ACH (${scopeTx.filter((t) => !normalizeCardLast4(t.cardLast4)).length})
        </button>
      </div>

      <div class="data-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Merchant / Description</th>
              <th>Category</th>
              <th>PNC Card</th>
              <th>Logged By</th>
              <th>Amount</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${
              filtered.length === 0
                ? `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-secondary)">No transactions in ${
                    ledgerScopeMode === "MONTH" ? snapshot.summary.monthLabel : "this filter"
                  }. Use Quick-Add, CSV Importer, or click 'Show All'!</td></tr>`
                : filtered
                    .map(
                      (tx) => {
                        const txCard = normalizeCardLast4(tx.cardLast4);
                        const acctId = normalizeAccountId(tx.accountId);
                        const acctLabel = getBankAccountLabel(acctId, bankAccounts);
                        return `
                  <tr>
                    <td class="mono-num">${escapeHtml(tx.date)}</td>
                    <td>
                      <strong>${escapeHtml(tx.merchant)}</strong>
                      <div style="font-size:0.74rem;color:var(--text-secondary)">
                        <span class="pill pill-neutral" style="font-size:0.68rem;padding:1px 6px">${escapeHtml(acctLabel)}</span>
                        ${tx.notes ? ` • ${escapeHtml(tx.notes)}` : ""}
                      </div>
                    </td>
                    <td><span class="pill pill-neutral">${escapeHtml(tx.category)}</span></td>
                    <td>${
                      txCard
                        ? `<span class="pill pill-neutral mono-num">${escapeHtml(getCardDisplayLabel(txCard, pncCards))}</span>`
                        : `<span style="color:var(--text-secondary);font-size:0.78rem">—</span>`
                    }</td>
                    <td>${escapeHtml(tx.loggedBy || "Jesse")}</td>
                    <td class="mono-num" style="font-weight:700">${usd(tx.amount)}</td>
                    <td style="white-space:nowrap">
                      <button type="button" class="btn btn-sm tap-target" data-edit-tx="${tx.id}" title="Edit Transaction" aria-label="Edit Transaction">
                        ${icon("edit", 14)}
                      </button>
                      <button type="button" class="btn btn-sm tap-target" data-del-tx="${tx.id}" title="Delete Transaction" aria-label="Delete Transaction">
                        ${icon("trash", 14)}
                      </button>
                    </td>
                  </tr>
                `;
                      }
                    )
                    .join("")
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector("#btn-ledger-dedupe")?.addEventListener("click", async () => {
    const res = await store.removeDuplicateTransactions();
    if (res.removedCount > 0) {
      showToast(`Removed ${res.removedCount} duplicate transaction${res.removedCount === 1 ? "" : "s"}!`);
    } else {
      showToast("No duplicate transactions found!");
    }
  });
  container.querySelector("#btn-ledger-scope")?.addEventListener("click", () => {
    ledgerScopeMode = ledgerScopeMode === "MONTH" ? "ALL" : "MONTH";
    renderTransactionsView(store.getSnapshot());
  });
  container.querySelector("#input-ledger-search")?.addEventListener("input", (e) => {
    const pos = e.target.selectionStart ?? e.target.value.length;
    ledgerSearchQuery = e.target.value;
    renderTransactionsView(store.getSnapshot());
    const nextInput = container.querySelector("#input-ledger-search");
    if (nextInput) {
      nextInput.focus();
      try { nextInput.setSelectionRange(pos, pos); } catch { /* ignore */ }
    }
  });
  container.querySelector("#filter-ledger-member")?.addEventListener("change", (e) => {
    ledgerMemberFilter = e.target.value;
    renderTransactionsView(store.getSnapshot());
  });
  container.querySelector("#filter-ledger-account")?.addEventListener("change", (e) => {
    ledgerAccountFilter = e.target.value;
    renderTransactionsView(store.getSnapshot());
  });
  container.querySelector("#filter-ledger-card")?.addEventListener("change", (e) => {
    ledgerCardFilter = e.target.value;
    renderTransactionsView(store.getSnapshot());
  });
  container.querySelector("#filter-ledger-category")?.addEventListener("change", (e) => {
    ledgerCategoryFilter = e.target.value;
    renderTransactionsView(store.getSnapshot());
  });
  container.querySelector("#sort-ledger")?.addEventListener("change", (e) => {
    ledgerSortMode = e.target.value;
    renderTransactionsView(store.getSnapshot());
  });
  container.querySelectorAll("[data-ledger-card-pill]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ledgerCardFilter = btn.getAttribute("data-ledger-card-pill") || "ALL";
      renderTransactionsView(store.getSnapshot());
    });
  });
  container.querySelector("#ledger-btn-add")?.addEventListener("click", (e) => openQuickAddModal(e.currentTarget));
  container.querySelectorAll("[data-edit-tx]").forEach((btn) => {
    btn.addEventListener("click", (e) => openEditTransactionModal(btn.getAttribute("data-edit-tx"), e.currentTarget));
  });
  container.querySelectorAll("[data-del-tx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const deleted = await store.deleteTransaction(btn.getAttribute("data-del-tx"));
      if (deleted) {
        showToast(`Deleted ${deleted.merchant} (${usd(deleted.amount)})`, "Undo", async () => {
          await store.undoLastDelete();
          showToast("Restored transaction!");
        });
      }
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
          <p class="card-subtitle">Auto-detects columns &amp; Running Balance • Reconciles paid bills • Guards against business accounts</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary tap-target" id="btn-importer-simplefin">
            ${icon("refreshCw", 16)} <span>Live Bank Sync (SimpleFIN)</span>
          </button>
          <button type="button" class="btn tap-target" id="btn-importer-bank-balance">
            ${icon("wallet", 16)} <span>Set / Upload Bank Balance</span>
          </button>
          <button type="button" class="btn btn-sage tap-target" id="btn-load-sample-csv">
            ${icon("sparkles", 16)} <span>Load Greenfield Sample CSV</span>
          </button>
          <a href="./sample-data/hicks-sample-statement.csv" download class="btn btn-sm tap-target" style="text-decoration:none">
            ${icon("download", 15)} <span>Download Sample</span>
          </a>
        </div>
      </div>

      <div class="csv-dropzone" id="csv-dropzone">
        <div style="margin-bottom:8px;color:var(--accent-primary)">${icon("upload", 32)}</div>
        <div style="font-weight:700;font-size:1rem;margin-bottom:4px">Drag &amp; drop one or more Bank / Credit Card CSV files here</div>
        <div style="font-size:0.8rem;color:var(--text-secondary);margin-bottom:14px">
          Upload Checking (Main), Savings, and Growth CSVs together — accounts &amp; closing balances are deciphered automatically
        </div>
        <label class="btn btn-primary tap-target file-upload-label" style="cursor:pointer">
          <input type="file" accept=".csv,text/csv" id="csv-file-input" multiple class="sr-only" />
          <span>Choose CSV Statement File(s)</span>
        </label>
      </div>

      ${csvBatchQueue.length > 1 ? renderCsvBatchQueueHtml(csvBatchQueue, csvBatchActiveIdx, snapshot.data.profile?.bankAccounts || []) : ""}
      ${csvPreviewState ? renderCsvPreviewTableHtml(csvPreviewState, snapshot.data.profile?.pncCards || [], snapshot.data.profile?.bankAccounts || []) : ""}
    </div>
  `;

  const dropzone = container.querySelector("#csv-dropzone");
  const fileInput = container.querySelector("#csv-file-input");

  const parseCsvFileEntry = (csvText, fileName = "") => {
    const parsed = analyzeCsvStatement(csvText, snapshot.data.transactions, null, snapshot.data.obligations);
    parsed.rawText = csvText;
    parsed.fileName = fileName;
    parsed.targetAccountId = decipherCsvAccount(fileName, csvText);
    parsed.loggedBy = store.getDefaultMember();
    parsed.defaultCardLast4 = "";
    parsed.applyDetectedBalance = Boolean(parsed.detectedBalance);
    return parsed;
  };

  const handleBatchCsvFiles = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => f && (f.name.toLowerCase().endsWith(".csv") || f.type.includes("csv") || f.type === "text/plain" || !f.type));
    if (!files.length) return;

    const texts = await Promise.all(files.map((f) => f.text()));
    const parsedBatch = files.map((f, i) => parseCsvFileEntry(texts[i], f.name));
    csvBatchQueue = parsedBatch;
    csvBatchActiveIdx = 0;
    csvPreviewState = csvBatchQueue[0] || null;
    renderCsvImporterView(store.getSnapshot());

    if (parsedBatch.length === 1) {
      const p = parsedBatch[0];
      const acctLabel = getBankAccountLabel(p.targetAccountId, snapshot.data.profile?.bankAccounts || []);
      showToast(`Parsed ${p.stats.total} rows for ${acctLabel} (${p.stats.ready} ready)`);
    } else {
      const totalReady = parsedBatch.reduce((s, p) => s + p.stats.ready, 0);
      showToast(`Loaded ${parsedBatch.length} CSV files (${totalReady} total transactions ready)`);
    }
  };

  container.querySelector("#btn-importer-simplefin")?.addEventListener("click", (e) => openSimplefinModal(e.currentTarget));
  container.querySelector("#btn-importer-bank-balance")?.addEventListener("click", (e) => openBankBalanceModal(e.currentTarget));

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    if (e.dataTransfer?.files?.length) handleBatchCsvFiles(e.dataTransfer.files);
  });

  fileInput.addEventListener("change", (e) => {
    if (e.target.files?.length) handleBatchCsvFiles(e.target.files);
  });

  container.querySelector("#btn-load-sample-csv")?.addEventListener("click", async () => {
    try {
      const res = await fetch("./sample-data/hicks-sample-statement.csv");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const parsed = parseCsvFileEntry(text, "hicks-sample-statement.csv");
      csvBatchQueue = [parsed];
      csvBatchActiveIdx = 0;
      csvPreviewState = parsed;
      renderCsvImporterView(store.getSnapshot());
      showToast(`Parsed ${parsed.stats.total} rows (${parsed.stats.ready} ready to import)`);
    } catch (err) {
      showToast(`Could not load sample CSV: ${err.message}`);
    }
  });

  // Batch Queue Bar Listeners
  container.querySelectorAll("[data-batch-select]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-batch-select"));
      if (idx >= 0 && idx < csvBatchQueue.length) {
        csvBatchActiveIdx = idx;
        csvPreviewState = csvBatchQueue[idx];
        renderCsvImporterView(store.getSnapshot());
      }
    });
  });

  container.querySelectorAll("[data-batch-acct]").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      const idx = Number(sel.getAttribute("data-batch-acct"));
      if (csvBatchQueue[idx]) {
        csvBatchQueue[idx].targetAccountId = normalizeAccountId(e.target.value);
        if (idx === csvBatchActiveIdx) csvPreviewState = csvBatchQueue[idx];
        renderCsvImporterView(store.getSnapshot());
      }
    });
  });

  container.querySelectorAll("[data-batch-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-batch-remove"));
      csvBatchQueue.splice(idx, 1);
      if (csvBatchActiveIdx >= csvBatchQueue.length) csvBatchActiveIdx = Math.max(0, csvBatchQueue.length - 1);
      csvPreviewState = csvBatchQueue[csvBatchActiveIdx] || null;
      renderCsvImporterView(store.getSnapshot());
    });
  });

  container.querySelector("#btn-commit-csv-batch")?.addEventListener("click", async () => {
    let totalTxImported = 0;
    let balancesUpdated = 0;
    for (const item of csvBatchQueue) {
      const targetAcctId = normalizeAccountId(item.targetAccountId);
      if (item.applyDetectedBalance && item.detectedBalance) {
        await store.setBankAccountBalance(
          targetAcctId,
          item.detectedBalance.amount,
          item.detectedBalance.isoDate
        );
        balancesUpdated++;
      }
      const selectedRows = item.rows.filter((r) => r.selected);
      if (selectedRows.length > 0) {
        const count = await store.batchImportTransactions(
          selectedRows,
          item.loggedBy || store.getDefaultMember(),
          item.defaultCardLast4 || null,
          targetAcctId
        );
        totalTxImported += count;
      }
    }
    const fileCount = csvBatchQueue.length;
    csvBatchQueue = [];
    csvBatchActiveIdx = 0;
    csvPreviewState = null;
    showToast(
      `Processed ${fileCount} CSVs: updated ${balancesUpdated} account balance${balancesUpdated === 1 ? "" : "s"} & imported ${totalTxImported} transaction${totalTxImported === 1 ? "" : "s"}!`
    );
    store.setActiveTab("dashboard");
  });

  if (csvPreviewState) {
    const triggerRemap = () => {
      const modeVal = container.querySelector('[data-col-map="mode"]').value;
      const nextOverrides = {
        mode: modeVal,
        accountSignMode: container.querySelector('[data-col-map="accountSignMode"]').value,
        dateCol: Number(container.querySelector('[data-col-map="dateCol"]').value),
        descCol: Number(container.querySelector('[data-col-map="descCol"]').value),
        balanceCol: Number(container.querySelector('[data-col-map="balanceCol"]').value),
        cardCol: Number(container.querySelector('[data-col-map="cardCol"]')?.value ?? -1),
        ...(modeVal === "split"
          ? {
              debitCol: Number(container.querySelector('[data-col-map="debitCol"]').value),
              creditCol: Number(container.querySelector('[data-col-map="creditCol"]').value)
            }
          : {
              amountCol: Number(container.querySelector('[data-col-map="amountCol"]').value)
            })
      };
      const prevLoggedBy = csvPreviewState.loggedBy;
      const prevDefaultCard = csvPreviewState.defaultCardLast4;
      const prevTargetAcct = csvPreviewState.targetAccountId;
      const prevFileName = csvPreviewState.fileName;
      const prevApplyBal = csvPreviewState.applyDetectedBalance;
      const raw = csvPreviewState.rawText;
      csvPreviewState = analyzeCsvStatement(raw, snapshot.data.transactions, nextOverrides, snapshot.data.obligations);
      csvPreviewState.rawText = raw;
      csvPreviewState.fileName = prevFileName;
      csvPreviewState.targetAccountId = prevTargetAcct || "acct-checking";
      csvPreviewState.loggedBy = prevLoggedBy;
      csvPreviewState.defaultCardLast4 = prevDefaultCard;
      csvPreviewState.applyDetectedBalance = prevApplyBal && Boolean(csvPreviewState.detectedBalance);
      if (csvBatchQueue[csvBatchActiveIdx]) {
        csvBatchQueue[csvBatchActiveIdx] = csvPreviewState;
      }
      renderCsvImporterView(store.getSnapshot());
    };

    container.querySelectorAll("[data-col-map]").forEach((sel) => {
      sel.addEventListener("change", triggerRemap);
    });

    // In-place checkbox updates without losing table scroll position (UX-2 fix!)
    container.querySelectorAll("[data-csv-check]").forEach((chk) => {
      chk.addEventListener("change", (e) => {
        const idx = Number(chk.getAttribute("data-csv-check"));
        const row = csvPreviewState.rows[idx];
        if (row.isExcludedBusiness && e.target.checked) {
          const ok = window.confirm(
            `"${row.rawDescription}" matched an excluded side-hustle account (GEMINI.md). Are you sure it belongs in the unified household budget?`
          );
          if (!ok) {
            e.target.checked = false;
            return;
          }
          if (row.category === "Excluded Business Scope") {
            row.category = "Shopping & Misc.";
          }
        }
        row.selected = e.target.checked;
        csvPreviewState.stats.ready = csvPreviewState.rows.filter((r) => r.selected).length;
        const readyPill = container.querySelector("#csv-ready-pill");
        const commitBtn = container.querySelector("#btn-commit-csv-import");
        if (readyPill) readyPill.textContent = `${csvPreviewState.stats.ready} Ready to Import`;
        if (commitBtn) {
          const canCommit =
            csvPreviewState.stats.ready > 0 ||
            Boolean(csvPreviewState.applyDetectedBalance && csvPreviewState.detectedBalance);
          commitBtn.disabled = !canCommit;
          commitBtn.querySelector("span").textContent =
            csvPreviewState.stats.ready > 0
              ? `Batch Import ${csvPreviewState.stats.ready} Transactions`
              : "Update Account Balance";
        }
      });
    });

    container.querySelector("#btn-csv-toggle-all")?.addEventListener("click", () => {
      const anyUncheckedClean = csvPreviewState.rows.some((r) => !r.isExcludedBusiness && !r.isDepositOrCredit && !r.isDuplicate && !r.selected);
      csvPreviewState.rows.forEach((r) => {
        if (!r.isExcludedBusiness && !r.isDepositOrCredit && !r.isDuplicate) {
          r.selected = anyUncheckedClean;
        }
      });
      csvPreviewState.stats.ready = csvPreviewState.rows.filter((r) => r.selected).length;
      renderCsvImporterView(store.getSnapshot());
    });

    container.querySelectorAll("[data-csv-cat]").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const idx = Number(sel.getAttribute("data-csv-cat"));
        csvPreviewState.rows[idx].category = e.target.value;
      });
    });

    container.querySelectorAll("[data-csv-card]").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        const idx = Number(inp.getAttribute("data-csv-card"));
        const norm = normalizeCardLast4(e.target.value);
        csvPreviewState.rows[idx].cardLast4 = norm;
        e.target.value = norm || "";
      });
    });

    container.querySelector("#csv-target-account")?.addEventListener("change", (e) => {
      csvPreviewState.targetAccountId = normalizeAccountId(e.target.value);
      renderCsvImporterView(store.getSnapshot());
    });

    container.querySelector("#csv-import-member")?.addEventListener("change", (e) => {
      csvPreviewState.loggedBy = e.target.value;
    });

    container.querySelector("#csv-import-card")?.addEventListener("input", (e) => {
      csvPreviewState.defaultCardLast4 = normalizeCardLast4(e.target.value) || "";
    });

    container.querySelector("#csv-apply-detected-balance")?.addEventListener("change", (e) => {
      csvPreviewState.applyDetectedBalance = e.target.checked;
      const commitBtn = container.querySelector("#btn-commit-csv-import");
      if (commitBtn) {
        const canCommit =
          csvPreviewState.stats.ready > 0 ||
          Boolean(csvPreviewState.applyDetectedBalance && csvPreviewState.detectedBalance);
        commitBtn.disabled = !canCommit;
      }
    });

    // Safe Income modal open instead of wiping Laurie's stream (FA-1 fix!)
    container.querySelector("#btn-apply-csv-deposits")?.addEventListener("click", (e) => {
      openIncomeModal(e.currentTarget);
    });

    container.querySelector("#btn-commit-csv-import")?.addEventListener("click", async () => {
      const selectedRows = csvPreviewState.rows.filter((r) => r.selected);
      const targetAcctId = normalizeAccountId(csvPreviewState.targetAccountId);
      const acctLabel = getBankAccountLabel(targetAcctId, store.data.profile?.bankAccounts || []);
      let updatedBal = false;
      if (csvPreviewState.applyDetectedBalance && csvPreviewState.detectedBalance) {
        await store.setBankAccountBalance(
          targetAcctId,
          csvPreviewState.detectedBalance.amount,
          csvPreviewState.detectedBalance.isoDate
        );
        updatedBal = true;
      }
      const count = await store.batchImportTransactions(
        selectedRows,
        csvPreviewState.loggedBy || store.getDefaultMember(),
        csvPreviewState.defaultCardLast4 || null,
        targetAcctId
      );
      if (csvBatchQueue.length > 1) {
        csvBatchQueue.splice(csvBatchActiveIdx, 1);
        csvBatchActiveIdx = Math.max(0, Math.min(csvBatchActiveIdx, csvBatchQueue.length - 1));
        csvPreviewState = csvBatchQueue[csvBatchActiveIdx] || null;
        renderCsvImporterView(store.getSnapshot());
        showToast(
          `Applied ${acctLabel}${count > 0 ? ` (${count} tx)` : ""}! ${csvBatchQueue.length} file(s) remaining in batch.`
        );
        return;
      }
      csvBatchQueue = [];
      csvBatchActiveIdx = 0;
      csvPreviewState = null;
      if (count > 0) {
        showToast(
          `Imported ${count} ${acctLabel} transaction${count === 1 ? "" : "s"}${updatedBal ? " & updated balance" : ""}!`
        );
      } else if (updatedBal) {
        showToast(`Updated ${acctLabel} balance!`);
      }
      store.setActiveTab("dashboard");
    });
  }
}

function renderCsvBatchQueueHtml(queue, activeIdx, bankAccounts = []) {
  const totalTx = queue.reduce((s, item) => s + item.stats.ready, 0);
  const totalBals = queue.filter((item) => item.applyDetectedBalance && item.detectedBalance).length;
  return `
    <div style="margin-top:16px;background:var(--bg-elevated);border:1px solid var(--border-strong);border-radius:14px;padding:12px 14px">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px">
        <div>
          <strong style="font-size:0.94rem">${icon("layers", 16)} Batch CSV Queue (${queue.length} files deciphered)</strong>
          <div style="font-size:0.76rem;color:var(--text-secondary)">
            Review or adjust the matched account for each file, or apply all at once.
          </div>
        </div>
        <button type="button" class="btn btn-primary tap-target" id="btn-commit-csv-batch">
          ${icon("check", 17)} <span>Apply All ${queue.length} Files (${totalBals} Balances, ${totalTx} Tx)</span>
        </button>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        ${queue
          .map((item, idx) => {
            const acctId = normalizeAccountId(item.targetAccountId);
            const isAct = idx === activeIdx;
            const balTxt = item.detectedBalance ? usd(item.detectedBalance.amount) : "No balance col";
            return `
              <div style="display:flex;align-items:center;gap:6px;background:var(--bg-surface);border:2px solid ${isAct ? "var(--accent-primary)" : "var(--border-subtle)"};border-radius:12px;padding:6px 10px">
                <button type="button" class="btn btn-sm" data-batch-select="${idx}" style="border:none;background:transparent;padding:2px 4px;font-weight:700;text-align:left">
                  <div>${escapeHtml(item.fileName || `CSV #${idx + 1}`)}</div>
                  <div style="font-size:0.72rem;color:var(--text-secondary);font-weight:500">${balTxt} • ${item.stats.ready} tx</div>
                </button>
                <select class="form-select" data-batch-acct="${idx}" style="width:auto;padding:4px 8px;font-size:0.78rem" aria-label="Account for ${escapeHtml(item.fileName || `CSV ${idx + 1}`)}">
                  <option value="acct-checking" ${acctId === "acct-checking" ? "selected" : ""}>Checking (Main)</option>
                  <option value="acct-savings" ${acctId === "acct-savings" ? "selected" : ""}>Savings</option>
                  <option value="acct-growth" ${acctId === "acct-growth" ? "selected" : ""}>Growth</option>
                </select>
                <button type="button" class="btn btn-sm" data-batch-remove="${idx}" title="Remove from batch" aria-label="Remove file">${icon("x", 13)}</button>
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function renderCsvPreviewTableHtml(preview, pncCards = [], bankAccounts = []) {
  const { headers, mapping, rows, stats, detectedBalance } = preview;
  const targetAcctId = normalizeAccountId(preview.targetAccountId);
  const targetAcctLabel = getBankAccountLabel(targetAcctId, bankAccounts);
  const canCommit = stats.ready > 0 || Boolean(preview.applyDetectedBalance && detectedBalance);
  const headerOptions = (selectedIdx, includeNone = false) =>
    (includeNone ? `<option value="-1" ${selectedIdx === -1 ? "selected" : ""}>(None)</option>` : "") +
    headers.map((h, i) => `<option value="${i}" ${i === selectedIdx ? "selected" : ""}>${escapeHtml(h || `Column ${i + 1}`)}</option>`).join("");
  const datalistOptions = pncCards
    .map((c) => `<option value="${escapeHtml(c.last4)}">${escapeHtml(c.label)}</option>`)
    .join("");

  return `
    <div style="margin-top:20px">
      <datalist id="pnc-cards-datalist">${datalistOptions}</datalist>
      ${
        detectedBalance
          ? `
          <div style="background:color-mix(in srgb, var(--accent-ok) 15%, var(--bg-elevated));border:1px solid var(--accent-ok);padding:12px 14px;border-radius:12px;margin-bottom:12px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px">
            <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:0.86rem">
              <input type="checkbox" id="csv-apply-detected-balance" ${preview.applyDetectedBalance ? "checked" : ""} style="width:20px;height:20px" />
              <span><strong>Detected Closing Balance:</strong> Update <strong>${escapeHtml(targetAcctLabel)}</strong> Balance to <strong class="mono-num">${usd(detectedBalance.amount)}</strong> (as of ${escapeHtml(detectedBalance.isoDate)})</span>
            </label>
          </div>
        `
          : ""
      }

      ${
        stats.detectedDepositsTotal > 0
          ? `
          <div style="background:var(--bg-elevated);border:1px solid var(--border-strong);padding:11px 14px;border-radius:12px;margin-bottom:12px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;font-size:0.84rem">
            <span>💡 Detected <strong class="mono-num">${usd(stats.detectedDepositsTotal)}</strong> in Payroll / Child Support deposits in this CSV (excluded from expenses).</span>
            <button type="button" class="btn btn-sm btn-sage tap-target" id="btn-apply-csv-deposits">Review Paycheck Schedule</button>
          </div>
        `
          : ""
      }

      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px">
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
          <button type="button" class="btn btn-sm tap-target" id="btn-csv-toggle-all">Select / Deselect Clean</button>
          <span class="pill pill-neutral">${stats.total} Parsed</span>
          <span class="pill pill-ok" id="csv-ready-pill">${stats.ready} Ready to Import</span>
          <span class="pill pill-warn">${stats.duplicates} Duplicates Skipped</span>
          <span class="pill pill-alert">${stats.excluded} Business/Credits Excluded</span>
          ${
            stats.detectedCards?.length
              ? `<span class="pill pill-neutral mono-num">Cards: ${stats.detectedCards.map((c) => `•••• ${escapeHtml(c)}`).join(", ")}</span>`
              : ""
          }
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
          <select id="csv-target-account" class="form-select" style="width:auto" aria-label="Target Bank Account">
            <option value="acct-checking" ${targetAcctId === "acct-checking" ? "selected" : ""}>Account: Checking (Main)</option>
            <option value="acct-savings" ${targetAcctId === "acct-savings" ? "selected" : ""}>Account: Savings</option>
            <option value="acct-growth" ${targetAcctId === "acct-growth" ? "selected" : ""}>Account: Growth</option>
          </select>
          <input
            type="text"
            id="csv-import-card"
            list="pnc-cards-datalist"
            maxlength="4"
            class="form-input mono-num"
            style="width:145px"
            placeholder="Default Card Last 4"
            value="${escapeHtml(preview.defaultCardLast4 || "")}"
            aria-label="Default PNC Card Last 4 Digits"
            title="Fallback 4-digit PNC card if not detected per row"
          />
          <select id="csv-import-member" class="form-select" style="width:auto" aria-label="Tag Imported Transactions By Member">
            <option value="Jesse" ${preview.loggedBy === "Jesse" ? "selected" : ""}>Tag: Jesse</option>
            <option value="Laurie" ${preview.loggedBy === "Laurie" ? "selected" : ""}>Tag: Laurie</option>
          </select>
          <button type="button" class="btn btn-primary tap-target" id="btn-commit-csv-import" ${!canCommit ? "disabled" : ""}>
            ${icon("check", 17)} <span>${stats.ready > 0 ? `Batch Import ${stats.ready} Transactions` : "Update Account Balance"}</span>
          </button>
        </div>
      </div>

      <!-- Column & Account Sign Mapping Bar (CS-1 & CS-2) -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:10px;background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:14px">
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Statement Type</label>
          <select class="form-select" data-col-map="accountSignMode">
            <option value="auto" ${(mapping.accountSignMode || "auto") === "auto" ? "selected" : ""}>Auto-Detect Signs</option>
            <option value="checking" ${mapping.accountSignMode === "checking" ? "selected" : ""}>Bank Checking (-Debit)</option>
            <option value="credit_card" ${mapping.accountSignMode === "credit_card" ? "selected" : ""}>Credit Card (+Charge)</option>
          </select>
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Amount Columns</label>
          <select class="form-select" data-col-map="mode">
            <option value="single" ${mapping.mode !== "split" ? "selected" : ""}>Single Amount Column</option>
            <option value="split" ${mapping.mode === "split" ? "selected" : ""}>Split Debit / Credit</option>
          </select>
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Date Column</label>
          <select class="form-select" data-col-map="dateCol">${headerOptions(mapping.dateCol)}</select>
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Description Column</label>
          <select class="form-select" data-col-map="descCol">${headerOptions(mapping.descCol)}</select>
        </div>
        ${
          mapping.mode === "split"
            ? `
              <div>
                <label style="font-size:0.74rem;color:var(--text-secondary)">Debit / Outflow Col</label>
                <select class="form-select" data-col-map="debitCol">${headerOptions(mapping.debitCol, true)}</select>
              </div>
              <div>
                <label style="font-size:0.74rem;color:var(--text-secondary)">Credit / Inflow Col</label>
                <select class="form-select" data-col-map="creditCol">${headerOptions(mapping.creditCol, true)}</select>
              </div>
            `
            : `
              <div>
                <label style="font-size:0.74rem;color:var(--text-secondary)">Amount Column</label>
                <select class="form-select" data-col-map="amountCol">${headerOptions(mapping.amountCol)}</select>
              </div>
            `
        }
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Balance Col (Optional)</label>
          <select class="form-select" data-col-map="balanceCol">${headerOptions(mapping.balanceCol ?? -1, true)}</select>
        </div>
        <div>
          <label style="font-size:0.74rem;color:var(--text-secondary)">Card Col (Auto Desc/Memo)</label>
          <select class="form-select" data-col-map="cardCol">${headerOptions(mapping.cardCol ?? -1, true)}</select>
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
              <th>PNC Card</th>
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
                  <label class="checkbox-hit-box">
                    <input type="checkbox" ${r.selected ? "checked" : ""} data-csv-check="${idx}" aria-label="Select Row ${idx + 1}" />
                  </label>
                </td>
                <td class="mono-num">${escapeHtml(r.isoDate)}</td>
                <td>
                  <strong>${escapeHtml(r.cleanMerchant)}</strong>
                  <div style="font-size:0.73rem;color:var(--text-secondary)">${escapeHtml(r.rawDescription)}</div>
                </td>
                <td>
                  <select class="form-select" data-csv-cat="${idx}" style="min-width:210px">
                    ${
                      r.isExcludedBusiness
                        ? `<option value="Excluded Business Scope" selected>Excluded Business Scope</option>`
                        : ""
                    }
                    ${BUDGET_CATEGORIES.map(
                      (c) => `<option value="${escapeHtml(c)}" ${r.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`
                    ).join("")}
                  </select>
                </td>
                <td>
                  <input
                    type="text"
                    list="pnc-cards-datalist"
                    maxlength="4"
                    class="form-input mono-num"
                    style="width:82px"
                    data-csv-card="${idx}"
                    value="${escapeHtml(r.cardLast4 || "")}"
                    placeholder="${escapeHtml(preview.defaultCardLast4 || "Auto")}"
                    aria-label="PNC Card Last 4 for Row ${idx + 1}"
                  />
                </td>
                <td class="mono-num" style="font-weight:700">${usd(r.amount)}</td>
                <td>
                  ${
                    r.isExcludedBusiness
                      ? `<span class="pill pill-alert">Excluded Business Scope</span>`
                      : r.isDuplicate
                      ? `<span class="pill pill-warn">Duplicate Skipped</span>`
                      : r.isDepositOrCredit
                      ? `<span class="pill pill-neutral">${
                          r.creditKind === "refund" ? "Refund/Return" : r.creditKind === "transfer" ? "Transfer/Payment" : "Payroll/Deposit"
                        }</span>`
                      : r.matchedBillId
                      ? `<span class="pill pill-ok">Ready (Marks Bill Paid)</span>`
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

/* ========================= ACCESSIBLE MODALS & DRAWERS ========================= */

function closeModal() {
  const root = document.getElementById("modal-root");
  root.classList.add("hidden");
  root.innerHTML = "";
  if (lastModalTriggerEl && typeof lastModalTriggerEl.focus === "function") {
    lastModalTriggerEl.focus();
    lastModalTriggerEl = null;
  }
}

function showModalHtml(innerHtml, triggerEl = null) {
  if (triggerEl) lastModalTriggerEl = triggerEl;
  const root = document.getElementById("modal-root");
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop-close">
      <div class="modal-panel" id="modal-dialog-panel">
        ${innerHtml}
      </div>
    </div>
  `;
  root.classList.remove("hidden");
  root.querySelector("#modal-dialog-panel")?.addEventListener("click", (e) => e.stopPropagation());
  root.querySelector("#modal-backdrop-close")?.addEventListener("click", closeModal);
  root.querySelectorAll("[data-close-modal]").forEach((b) => b.addEventListener("click", closeModal));
  const isCoarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)")?.matches;
  if (!isCoarse) {
    const firstInput = root.querySelector("input:not(.sr-only), select, textarea, button.btn-primary");
    firstInput?.focus();
  }
}

/* 1. Quick-Add Mobile Drawer / Modal */
function openQuickAddModal(triggerEl = null) {
  let amountStr = "";
  let selectedMember = store.getDefaultMember();
  const signedInUser = store.syncStatus?.authUser;
  const pncCards = store.data.profile?.pncCards || [];
  const cardDatalist = pncCards
    .map((c) => `<option value="${escapeHtml(c.last4)}">${escapeHtml(c.label)}</option>`)
    .join("");

  showModalHtml(
    `
    <datalist id="qa-pnc-cards-list">${cardDatalist}</datalist>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.1rem">${icon("plus", 18)} Quick-Add Household Expense</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <div style="font-size:0.76rem;font-weight:700;color:var(--text-secondary);margin-bottom:6px">1-TAP GREENFIELD MERCHANT PRESETS</div>
    <div class="preset-grid" id="qa-preset-grid">
      ${QUICK_ADD_MERCHANT_PRESETS.map(
        (p, idx) => `
        <button type="button" class="preset-chip tap-target" data-preset-idx="${idx}" title="${escapeHtml(p.hint)}">
          ${escapeHtml(p.label)}
        </button>
      `
      ).join("")}
    </div>

    <div class="form-field">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <label for="qa-amount">Amount (USD)</label>
        <button type="button" class="pill pill-neutral pill-interactive" id="qa-toggle-keypad">Toggle On-Screen Keypad</button>
      </div>
      <input type="text" inputmode="decimal" id="qa-amount" class="form-input mono-num" placeholder="0.00" style="font-size:1.5rem;font-weight:800;text-align:right" />
    </div>

    <div class="keypad-grid touch-collapsed" id="qa-keypad">
      ${["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"]
        .map((k) => `<button type="button" class="keypad-key" data-key="${k}">${k}</button>`)
        .join("")}
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="qa-merchant">Merchant</label>
        <input type="text" id="qa-merchant" class="form-input" placeholder="e.g. Kroger Greenfield" />
      </div>
      <div class="form-field">
        <label for="qa-date">Date</label>
        <input type="date" id="qa-date" class="form-input mono-num" value="${store.todayIso}" />
      </div>
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="qa-category">Budget Category</label>
        <select id="qa-category" class="form-select">
          ${BUDGET_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}
        </select>
      </div>
      <div class="form-field">
        <label for="qa-account">Account</label>
        <select id="qa-account" class="form-select">
          <option value="acct-checking" selected>Checking (Main)</option>
          <option value="acct-savings">Savings</option>
          <option value="acct-growth">Growth</option>
        </select>
      </div>
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="qa-card">PNC Card (Last 4, Optional)</label>
        <input type="text" id="qa-card" list="qa-pnc-cards-list" maxlength="4" class="form-input mono-num" placeholder="e.g. 1234" />
      </div>
      <div class="form-field">
        <label for="qa-notes">Receipt Notes (Optional)</label>
        <input type="text" id="qa-notes" class="form-input" placeholder="e.g. Family groceries / Rogue tank fill" />
      </div>
    </div>

    <div class="form-field">
      <label>Logged By ${signedInUser ? `(Auto-matched from ${escapeHtml(signedInUser.email)})` : ""}</label>
      <div class="segmented-toggle" id="qa-member-toggle">
        <button type="button" class="${selectedMember === "Jesse" ? "active" : ""}" data-member="Jesse">Jesse (TheSloth)</button>
        <button type="button" class="${selectedMember === "Laurie" ? "active" : ""}" data-member="Laurie">Laurie</button>
      </div>
    </div>

    <div class="modal-sticky-footer">
      <button type="button" class="btn btn-primary tap-target" id="qa-submit" style="width:100%">
        ${icon("check", 18)} <span>Save Expense to Household Pool</span>
      </button>
    </div>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  const amtInput = root.querySelector("#qa-amount");
  const merchInput = root.querySelector("#qa-merchant");
  const catSelect = root.querySelector("#qa-category");
  const keypadEl = root.querySelector("#qa-keypad");

  root.querySelector("#qa-toggle-keypad")?.addEventListener("click", () => {
    keypadEl.classList.toggle("touch-collapsed");
  });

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
      if (k === "⌫") amountStr = amountStr.slice(0, -1);
      else if (k === "." && amountStr.includes(".")) return;
      else amountStr += k;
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
    if (!Number.isFinite(val) || val <= 0) {
      showToast("Please enter an amount greater than $0.00");
      return;
    }
    const result = await store.addTransaction({
      amount: val,
      merchant: merchInput.value || catSelect.value,
      category: catSelect.value,
      accountId: root.querySelector("#qa-account").value,
      cardLast4: root.querySelector("#qa-card").value,
      date: root.querySelector("#qa-date").value || store.todayIso,
      loggedBy: selectedMember,
      notes: root.querySelector("#qa-notes").value
    });
    if (result?.error) {
      showToast(result.error);
      return;
    }
    closeModal();
    if (result?.awardedXp > 0) {
      launchCelebrationConfetti();
      showToast(`Logged ${usd(val)} (${selectedMember}) • +${result.awardedXp} XP${result.leveledUp ? ` • LEVEL ${result.newLevel}!` : ""}`);
    } else {
      showToast(`Logged ${usd(val)} (${selectedMember})`);
    }
  });
}

/* 1b. Edit Transaction Modal (UX-3) */
function openEditTransactionModal(txId, triggerEl = null) {
  const tx = store.data.transactions.find((t) => t.id === txId);
  if (!tx) return;
  const pncCards = store.data.profile?.pncCards || [];
  const cardDatalist = pncCards
    .map((c) => `<option value="${escapeHtml(c.last4)}">${escapeHtml(c.label)}</option>`)
    .join("");

  showModalHtml(
    `
    <datalist id="etx-pnc-cards-list">${cardDatalist}</datalist>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.06rem">${icon("edit", 18)} Edit Household Transaction</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="etx-merchant">Merchant</label>
        <input type="text" id="etx-merchant" class="form-input" value="${escapeHtml(tx.merchant)}" />
      </div>
      <div class="form-field">
        <label for="etx-amount">Amount (USD)</label>
        <input type="number" step="0.01" id="etx-amount" class="form-input mono-num" value="${tx.amount}" />
      </div>
      <div class="form-field">
        <label for="etx-date">Date</label>
        <input type="date" id="etx-date" class="form-input mono-num" value="${escapeHtml(tx.date)}" />
      </div>
      <div class="form-field">
        <label for="etx-member">Logged By</label>
        <select id="etx-member" class="form-select">
          <option value="Jesse" ${tx.loggedBy === "Jesse" ? "selected" : ""}>Jesse</option>
          <option value="Laurie" ${tx.loggedBy === "Laurie" ? "selected" : ""}>Laurie</option>
        </select>
      </div>
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="etx-category">Category</label>
        <select id="etx-category" class="form-select">
          ${BUDGET_CATEGORIES.map(
            (c) => `<option value="${escapeHtml(c)}" ${tx.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`
          ).join("")}
        </select>
      </div>
      <div class="form-field">
        <label for="etx-account">Account</label>
        <select id="etx-account" class="form-select">
          <option value="acct-checking" ${normalizeAccountId(tx.accountId) === "acct-checking" ? "selected" : ""}>Checking (Main)</option>
          <option value="acct-savings" ${normalizeAccountId(tx.accountId) === "acct-savings" ? "selected" : ""}>Savings</option>
          <option value="acct-growth" ${normalizeAccountId(tx.accountId) === "acct-growth" ? "selected" : ""}>Growth</option>
        </select>
      </div>
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="etx-card">PNC Card (Last 4)</label>
        <input type="text" id="etx-card" list="etx-pnc-cards-list" maxlength="4" class="form-input mono-num" placeholder="e.g. 1234" value="${escapeHtml(tx.cardLast4 || "")}" />
      </div>
      <div class="form-field">
        <label for="etx-notes">Notes</label>
        <input type="text" id="etx-notes" class="form-input" value="${escapeHtml(tx.notes || "")}" />
      </div>
    </div>

    <label style="display:flex;align-items:center;gap:8px;font-size:0.82rem;color:var(--text-secondary);margin:8px 0 12px;cursor:pointer">
      <input type="checkbox" id="etx-save-rule" style="width:18px;height:18px;accent-color:var(--accent-primary)" />
      <span>Always apply this category &amp; card rule to future <strong>${escapeHtml((tx.merchant || "").slice(0, 28))}</strong> transactions</span>
    </label>

    <button type="button" class="btn btn-primary tap-target" id="etx-save" style="width:100%">
      ${icon("check", 18)} <span>Save Transaction Changes</span>
    </button>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  root.querySelector("#etx-save").addEventListener("click", async () => {
    const val = parseFloat(root.querySelector("#etx-amount").value);
    if (!Number.isFinite(val) || val <= 0) {
      showToast("Please enter a valid positive amount");
      return;
    }
    const saveRule = Boolean(root.querySelector("#etx-save-rule")?.checked);
    const updated = await store.updateTransaction(txId, {
      merchant: root.querySelector("#etx-merchant").value,
      amount: val,
      date: root.querySelector("#etx-date").value,
      loggedBy: root.querySelector("#etx-member").value,
      category: root.querySelector("#etx-category").value,
      accountId: root.querySelector("#etx-account").value,
      cardLast4: root.querySelector("#etx-card").value,
      notes: root.querySelector("#etx-notes").value
    });
    if (saveRule) {
      await store.addMerchantRule({
        pattern: root.querySelector("#etx-merchant").value.trim() || tx.merchant || tx.description,
        category: root.querySelector("#etx-category").value,
        cleanMerchant: root.querySelector("#etx-merchant").value.trim(),
        cardLast4: root.querySelector("#etx-card").value
      });
    }
    closeModal();
    if (updated?._awardedXp > 0) {
      launchCelebrationConfetti();
      showToast(`Transaction updated! Inbox Zero +${updated._awardedXp} XP!`);
    } else {
      showToast("Transaction updated!");
    }
  });
}

/* 1c. Manage PNC Cards & Friendly Labels Modal */
function openPncCardsModal(triggerEl = null) {
  let draftCards = (store.data.profile?.pncCards || []).map((c) => ({ ...c }));

  const renderBody = () => {
    const rowsHtml =
      draftCards.length === 0
        ? `<div style="padding:14px;text-align:center;color:var(--text-secondary);font-size:0.84rem;background:var(--bg-elevated);border-radius:10px;margin-bottom:12px">
            No PNC cards saved yet. Add a card below (or import a PNC CSV and it will appear here automatically!).
          </div>`
        : `<div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
            ${draftCards
              .map(
                (c, i) => `
              <div style="display:grid;grid-template-columns:76px 1fr 100px 90px auto;gap:6px;align-items:center;background:var(--bg-elevated);padding:8px;border-radius:10px">
                <input type="text" maxlength="4" class="form-input mono-num" data-card-idx="${i}" data-card-field="last4" value="${escapeHtml(c.last4)}" placeholder="1234" aria-label="Card Last 4" />
                <input type="text" class="form-input" data-card-idx="${i}" data-card-field="label" value="${escapeHtml(c.label)}" placeholder="e.g. Jesse Debit •1234" aria-label="Friendly Label" />
                <select class="form-select" data-card-idx="${i}" data-card-field="owner" aria-label="Card Owner">
                  <option value="Jesse" ${c.owner === "Jesse" ? "selected" : ""}>Jesse</option>
                  <option value="Laurie" ${c.owner === "Laurie" ? "selected" : ""}>Laurie</option>
                  <option value="Shared" ${c.owner === "Shared" ? "selected" : ""}>Shared</option>
                </select>
                <select class="form-select" data-card-idx="${i}" data-card-field="cardType" aria-label="Card Type">
                  <option value="debit" ${c.cardType === "debit" ? "selected" : ""}>Debit</option>
                  <option value="credit" ${c.cardType === "credit" ? "selected" : ""}>Credit</option>
                </select>
                <button type="button" class="btn btn-sm tap-target" data-remove-card="${i}" title="Remove Card" aria-label="Remove Card">
                  ${icon("trash", 14)}
                </button>
              </div>
            `
              )
              .join("")}
          </div>`;

    showModalHtml(
      `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <h3 style="margin:0;font-size:1.06rem">${icon("creditCard", 18)} Manage PNC Cards &amp; Labels</h3>
        <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
      </div>
      <p style="margin:0 0 12px;font-size:0.82rem;color:var(--text-secondary)">
        Give each 4-digit PNC card number a friendly label (e.g., <strong>Jesse Debit •1234</strong> or <strong>Laurie •5678</strong>). All matching transactions update automatically.
      </p>

      ${rowsHtml}

      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn tap-target" id="btn-add-pnc-card">${icon("plus", 15)} Add PNC Card</button>
        <button type="button" class="btn btn-primary tap-target" id="btn-save-pnc-cards" style="flex:1">${icon("check", 16)} Save Card Labels</button>
      </div>
    `,
      triggerEl
    );

    const root = document.getElementById("modal-root");
    root.querySelectorAll("[data-card-idx]").forEach((el) => {
      el.addEventListener("input", (e) => {
        const idx = Number(el.getAttribute("data-card-idx"));
        const field = el.getAttribute("data-card-field");
        draftCards[idx][field] = e.target.value;
      });
    });
    root.querySelectorAll("[data-remove-card]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-remove-card"));
        draftCards.splice(idx, 1);
        renderBody();
      });
    });
    root.querySelector("#btn-add-pnc-card")?.addEventListener("click", () => {
      draftCards.push({ id: `card-${Date.now()}`, last4: "", label: "", owner: "Jesse", cardType: "debit" });
      renderBody();
    });
    root.querySelector("#btn-save-pnc-cards")?.addEventListener("click", async () => {
      const invalid = draftCards.find((c) => !normalizeCardLast4(c.last4));
      if (invalid) {
        showToast("Each PNC card needs a valid 4-digit number.");
        return;
      }
      await store.updatePncCards(draftCards);
      closeModal();
      showToast("Saved PNC card labels!");
    });
  };

  renderBody();
}

/* 2. CenterPoint Energy Email Statement Quick-Update Modal */
function openCenterPointModal(triggerEl = null) {
  const snap = store.getSnapshot();
  const cp = snap.summary.fixedBills.find((b) => b.id === "bill-centerpoint-gas");

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("flame", 18)} Update CenterPoint Natural Gas Bill</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <p style="font-size:0.83rem;color:var(--text-secondary);margin-top:0">
      Paste the text from your CenterPoint Energy email notification to auto-extract the winter heating statement amount for <strong>${snap.summary.monthLabel}</strong>, or enter the exact figure directly.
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
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  const pasteArea = root.querySelector("#cp-email-paste");
  const amtInput = root.querySelector("#cp-amount-input");

  pasteArea.addEventListener("input", () => {
    const parsed = parseCenterPointEmailStatement(pasteArea.value);
    if (parsed.amount !== null) amtInput.value = parsed.amount.toFixed(2);
  });

  root.querySelector("#cp-save-btn").addEventListener("click", async () => {
    const val = parseFloat(amtInput.value);
    if (!Number.isFinite(val) || val < 0) {
      showToast("Please enter a valid dollar amount");
      return;
    }
    await store.updateCenterPointBill(snap.selectedMonth, val, root.querySelector("#cp-update-default").checked);
    closeModal();
    showToast(`CenterPoint Energy updated to ${usd(val)} for ${snap.summary.monthLabel}`);
  });
}

/* 2b. Edit Paid Date Modal */
function openEditPaidDateModal(billId, monthKey, triggerEl = null) {
  const ob = store.data.obligations.find((o) => o.id === billId);
  const st = store.data.billStatuses[`${monthKey}_${billId}`];
  if (!ob || !st) return;

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.06rem">${icon("calendar", 18)} Edit Paid Date</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <p style="font-size:0.83rem;color:var(--text-secondary);margin-top:0">
      Update the actual date <strong>${escapeHtml(ob.name)}</strong> was paid for <strong>${monthKey}</strong>. This updates both the bill badge and the linked ledger transaction.
    </p>

    <div class="form-field">
      <label for="epd-date">Actual Paid Date</label>
      <input type="date" id="epd-date" class="form-input mono-num" value="${escapeHtml(st.paidAt || `${monthKey}-01`)}" />
    </div>

    <button type="button" class="btn btn-primary tap-target" id="epd-save-btn" style="width:100%">
      ${icon("check", 18)} <span>Save Paid Date</span>
    </button>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  root.querySelector("#epd-save-btn").addEventListener("click", async () => {
    const newDate = root.querySelector("#epd-date").value;
    if (!newDate) return;
    await store.updateBillPaidDate(billId, monthKey, newDate);
    closeModal();
    showToast(`Updated paid date for ${ob.name} to ${formatUsDate(newDate)}`);
  });
}

/* 3. Edit / Verify Obligation Modal (FA-2 aware!) */
function openEditObligationModal(billId, triggerEl = null) {
  const ob = store.data.obligations.find((o) => o.id === billId);
  if (!ob) return;
  const settings = store.data.profile.settings || {};

  const currentEditableAmount = ob.isBubbaWetFood
    ? settings.bubbaFoodMode === "per_shipment"
      ? ob.perShipmentAmount ?? 45
      : ob.runRateAmount ?? 112.5
    : ob.amount;

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.06rem">${icon("edit", 18)} Verify / Edit Obligation</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <div class="form-field">
      <label for="ed-ob-name">Name</label>
      <input type="text" id="ed-ob-name" class="form-input" value="${escapeHtml(ob.name)}" />
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="ed-ob-amount">${
          ob.isBubbaWetFood
            ? settings.bubbaFoodMode === "per_shipment"
              ? "Per-Shipment Pack Price (USD)"
              : "Monthly 30-Day Run-Rate (USD)"
            : "Monthly Amount / Cap (USD)"
        }</label>
        <input type="number" step="0.01" id="ed-ob-amount" class="form-input mono-num" value="${currentEditableAmount}" />
      </div>
      <div class="form-field">
        <label for="ed-ob-due">Due Day of Month (1–31)</label>
        <input type="number" min="1" max="31" id="ed-ob-due" class="form-input mono-num" value="${ob.dueDay || ""}" placeholder="Optional" />
      </div>
    </div>

    ${
      ob.isPrimeToggleable
        ? `
        <div class="form-field">
          <label for="ed-ob-annual">Annual Prime Rate (USD / yr)</label>
          <input type="number" step="0.01" id="ed-ob-annual" class="form-input mono-num" value="${ob.annualAmount ?? 139}" />
        </div>
      `
        : ob.renewalAmount !== undefined
        ? `
        <div class="form-field">
          <label for="ed-ob-renewal">Renewal / Goal Target Amount (USD)</label>
          <input type="number" step="0.01" id="ed-ob-renewal" class="form-input mono-num" value="${ob.renewalAmount}" />
        </div>
      `
        : ""
    }

    <div class="form-field">
      <label for="ed-ob-notes">Notes</label>
      <input type="text" id="ed-ob-notes" class="form-input" value="${escapeHtml(ob.notes || "")}" />
    </div>

    <label style="display:flex;align-items:center;gap:10px;font-size:0.85rem;margin-bottom:16px;cursor:pointer">
      <input type="checkbox" id="ed-ob-autopay" ${ob.autoPay ? "checked" : ""} style="width:18px;height:18px" />
      <span>Auto-Pay / Auto-Draft Enabled</span>
    </label>

    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" class="btn btn-primary tap-target" id="ed-ob-save" style="flex:1;min-width:180px">
        ${icon("check", 18)} <span>Save &amp; Mark Amount Verified</span>
      </button>
      <button type="button" class="btn tap-target" id="ed-ob-delete" style="color:var(--accent-alert);border-color:var(--accent-alert)">
        ${icon("trash", 16)} <span>Delete</span>
      </button>
    </div>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  root.querySelector("#ed-ob-save").addEventListener("click", async () => {
    const parsedAmt = parseFloat(root.querySelector("#ed-ob-amount").value);
    if (!Number.isFinite(parsedAmt) || parsedAmt < 0) {
      showToast("Please enter a valid non-negative amount");
      return;
    }
    const dueVal = parseInt(root.querySelector("#ed-ob-due").value, 10);
    const annualInput = root.querySelector("#ed-ob-annual");
    const renewalInput = root.querySelector("#ed-ob-renewal");

    await store.updateObligation(billId, {
      name: root.querySelector("#ed-ob-name").value.trim() || ob.name,
      amount: parsedAmt,
      ...(ob.kind === "sinking_fund" ? { sinkingMonthly: parsedAmt } : {}),
      ...(annualInput && Number.isFinite(parseFloat(annualInput.value)) ? { annualAmount: parseFloat(annualInput.value) } : {}),
      ...(renewalInput && Number.isFinite(parseFloat(renewalInput.value)) ? { renewalAmount: parseFloat(renewalInput.value) } : {}),
      dueDay: Number.isNaN(dueVal) ? null : Math.min(31, Math.max(1, dueVal)),
      notes: root.querySelector("#ed-ob-notes").value.trim(),
      autoPay: root.querySelector("#ed-ob-autopay").checked,
      needsVerify: false
    });
    closeModal();
    showToast(`Verified ${ob.name} (${usd(parsedAmt)})`);
  });

  root.querySelector("#ed-ob-delete").addEventListener("click", async () => {
    const ok = window.confirm(`Delete "${ob.name}" from household bills?`);
    if (!ok) return;
    const deleted = await store.deleteObligation(billId);
    closeModal();
    if (deleted) {
      showToast(`Deleted ${deleted.name}`, "Undo", async () => {
        await store.undoLastObligationDelete();
        showToast(`Restored ${deleted.name}!`);
      });
    }
  });
}

/* 3b. Add New Recurring Bill / Sinking Fund / Spending Cap Modal */
function openAddObligationModal(triggerEl = null) {
  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.06rem">${icon("plus", 18)} Add Household Bill / Obligation</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <div class="form-field">
      <label for="add-ob-name">Bill / Obligation Name</label>
      <input type="text" id="add-ob-name" class="form-input" placeholder="e.g. Trash Pickup, Netflix, Orthodontist" />
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="add-ob-amount">Monthly Amount (USD)</label>
        <input type="number" step="0.01" id="add-ob-amount" class="form-input mono-num" placeholder="0.00" />
      </div>
      <div class="form-field">
        <label for="add-ob-due">Due Day of Month (1–31)</label>
        <input type="number" min="1" max="31" id="add-ob-due" class="form-input mono-num" placeholder="Optional" />
      </div>
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="add-ob-kind">Type</label>
        <select id="add-ob-kind" class="form-select">
          <option value="fixed_bill">Fixed Monthly Bill</option>
          <option value="sinking_fund">Sinking Fund / Reserve</option>
          <option value="budget_cap">Monthly Spending Cap</option>
        </select>
      </div>
      <div class="form-field">
        <label for="add-ob-group">Section Group</label>
        <select id="add-ob-group" class="form-select">
          <option value="housing">Housing &amp; Utilities</option>
          <option value="insurance">Insurance &amp; Health</option>
          <option value="pets">Pets</option>
          <option value="subscriptions">Subscriptions</option>
          <option value="sinking">Sinking Funds &amp; Debt</option>
          <option value="caps">Monthly Spending Caps</option>
        </select>
      </div>
    </div>

    <div class="form-field">
      <label for="add-ob-category">Budget Category</label>
      <select id="add-ob-category" class="form-select">
        ${BUDGET_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}
      </select>
    </div>

    <div class="form-field">
      <label for="add-ob-notes">Notes (Optional)</label>
      <input type="text" id="add-ob-notes" class="form-input" placeholder="e.g. Auto-draft from Checking (Main)" />
    </div>

    <label style="display:flex;align-items:center;gap:10px;font-size:0.85rem;margin-bottom:16px;cursor:pointer">
      <input type="checkbox" id="add-ob-autopay" style="width:18px;height:18px" />
      <span>Auto-Pay / Auto-Draft Enabled</span>
    </label>

    <button type="button" class="btn btn-primary tap-target" id="add-ob-save" style="width:100%">
      ${icon("check", 18)} <span>Add Household Bill</span>
    </button>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  const kindSel = root.querySelector("#add-ob-kind");
  const groupSel = root.querySelector("#add-ob-group");

  kindSel.addEventListener("change", () => {
    if (kindSel.value === "sinking_fund") groupSel.value = "sinking";
    else if (kindSel.value === "budget_cap") groupSel.value = "caps";
    else if (groupSel.value === "sinking" || groupSel.value === "caps") groupSel.value = "housing";
  });

  root.querySelector("#add-ob-save").addEventListener("click", async () => {
    const parsedAmt = parseFloat(root.querySelector("#add-ob-amount").value);
    if (!Number.isFinite(parsedAmt) || parsedAmt < 0) {
      showToast("Please enter a valid non-negative amount");
      return;
    }
    const res = await store.addObligation({
      name: root.querySelector("#add-ob-name").value,
      amount: parsedAmt,
      dueDay: root.querySelector("#add-ob-due").value,
      kind: kindSel.value,
      group: groupSel.value,
      category: root.querySelector("#add-ob-category").value,
      notes: root.querySelector("#add-ob-notes").value,
      autoPay: root.querySelector("#add-ob-autopay").checked
    });
    if (res?.error) {
      showToast(res.error);
      return;
    }
    closeModal();
    showToast(`Added ${res.obligation.name} (${usd(res.obligation.amount)})`);
  });
}

/* 4. Household Bank Account Balances Modal (Checking (Main), Savings, and Growth) */
function openBankBalanceModal(triggerEl = null) {
  const snap = store.getSnapshot();
  const accounts = snap.data.profile.bankAccounts || [];
  const checking = accounts.find((a) => a.id === "acct-checking" || a.type === "checking") || {
    id: "acct-checking",
    name: "Checking (Main)",
    type: "checking",
    balance: 0,
    updatedDate: snap.todayIso
  };
  const savings = accounts.find((a) => a.id === "acct-savings" || a.type === "savings") || {
    id: "acct-savings",
    name: "Savings",
    type: "savings",
    balance: 0,
    updatedDate: snap.todayIso
  };
  const growth = accounts.find((a) => a.id === "acct-growth" || a.type === "growth") || {
    id: "acct-growth",
    name: "Growth",
    type: "growth",
    balance: 0,
    updatedDate: snap.todayIso
  };

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;gap:8px;flex-wrap:wrap">
      <h3 style="margin:0;font-size:1.08rem">${icon("wallet", 18)} Household Bank Account Balances</h3>
      <div style="display:flex;gap:6px;align-items:center">
        <button type="button" class="btn btn-sm btn-sage tap-target" id="btn-bank-simplefin">
          ${icon("refreshCw", 14)} <span>Live Sync</span>
        </button>
        <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
      </div>
    </div>

    <p style="font-size:0.82rem;color:var(--text-secondary);margin-top:0">
      <strong>Checking (Main)</strong> powers your Spendable Checking EOM math, while <strong>Savings</strong> and <strong>Growth</strong> stay protected from Checking overdraft math. Upload a CSV for any account to auto-fill its closing balance.
    </p>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
        <strong>Checking (Main)</strong>
        <label class="pill pill-ok pill-interactive file-upload-label" style="cursor:pointer">
          <input type="file" accept=".csv,text/csv" id="bank-bal-csv-checking" class="sr-only" />
          <span>📄 Auto-Read from CSV</span>
        </label>
      </div>
      <div class="form-grid-2">
        <div>
          <label for="bank-checking-amt" style="font-size:0.74rem;color:var(--text-secondary)">Available Checking Balance (USD)</label>
          <input type="number" step="0.01" id="bank-checking-amt" class="form-input mono-num" value="${checking.balance}" style="font-weight:700;font-size:1.08rem" />
        </div>
        <div>
          <label for="bank-checking-date" style="font-size:0.74rem;color:var(--text-secondary)">Snapshot As-Of Date</label>
          <input type="date" id="bank-checking-date" class="form-input mono-num" value="${checking.updatedDate || snap.todayIso}" />
        </div>
      </div>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
        <strong>Savings</strong>
        <label class="pill pill-neutral pill-interactive file-upload-label" style="cursor:pointer">
          <input type="file" accept=".csv,text/csv" id="bank-bal-csv-savings" class="sr-only" />
          <span>📄 Auto-Read from CSV</span>
        </label>
      </div>
      <div class="form-grid-2">
        <div>
          <label for="bank-savings-amt" style="font-size:0.74rem;color:var(--text-secondary)">Current Savings Balance (USD)</label>
          <input type="number" step="0.01" id="bank-savings-amt" class="form-input mono-num" value="${savings.balance}" />
        </div>
        <div>
          <label for="bank-savings-date" style="font-size:0.74rem;color:var(--text-secondary)">Snapshot As-Of Date</label>
          <input type="date" id="bank-savings-date" class="form-input mono-num" value="${savings.updatedDate || snap.todayIso}" />
        </div>
      </div>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
        <strong>Growth</strong>
        <label class="pill pill-neutral pill-interactive file-upload-label" style="cursor:pointer">
          <input type="file" accept=".csv,text/csv" id="bank-bal-csv-growth" class="sr-only" />
          <span>📄 Auto-Read from CSV</span>
        </label>
      </div>
      <div class="form-grid-2">
        <div>
          <label for="bank-growth-amt" style="font-size:0.74rem;color:var(--text-secondary)">Current Growth Balance (USD)</label>
          <input type="number" step="0.01" id="bank-growth-amt" class="form-input mono-num" value="${growth.balance}" />
        </div>
        <div>
          <label for="bank-growth-date" style="font-size:0.74rem;color:var(--text-secondary)">Snapshot As-Of Date</label>
          <input type="date" id="bank-growth-date" class="form-input mono-num" value="${growth.updatedDate || snap.todayIso}" />
        </div>
      </div>
    </div>

    <div id="bank-eom-preview" style="background:var(--bg-input);border:1px solid var(--border-strong);padding:12px;border-radius:12px;margin-bottom:16px;font-size:0.82rem"></div>

    <button type="button" class="btn btn-primary tap-target" id="bank-save-btn" style="width:100%">
      ${icon("check", 18)} <span>Save Household Bank Balances</span>
    </button>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  const chkInput = root.querySelector("#bank-checking-amt");
  const chkDateInput = root.querySelector("#bank-checking-date");
  const savInput = root.querySelector("#bank-savings-amt");
  const savDateInput = root.querySelector("#bank-savings-date");
  const groInput = root.querySelector("#bank-growth-amt");
  const groDateInput = root.querySelector("#bank-growth-date");
  const previewBox = root.querySelector("#bank-eom-preview");

  const updatePreview = () => {
    const chk = parseFloat(chkInput.value) || 0;
    const sav = parseFloat(savInput.value) || 0;
    const gro = parseFloat(groInput.value) || 0;
    const asOf = chkDateInput.value || snap.todayIso;
    const remPays = (snap.summary.paydayEvents || [])
      .filter((p) => p.isoDate > asOf)
      .reduce((s, p) => s + p.amount, 0);
    const unpaidOutflows =
      snap.summary.unpaidFixedBillsRemaining +
      snap.summary.unpaidCashSinkingOutflows +
      snap.summary.renewalUncoveredCashDue;
    const chkEom = chk + remPays - unpaidOutflows;
    const totalProtected = sav + gro;

    previewBox.innerHTML = `
      <div style="display:flex;justify-content:space-between;margin-bottom:4px">
        <span>Checking (Main) (${escapeHtml(asOf)}):</span>
        <strong class="mono-num">${usd(chk)}</strong>
      </div>
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;color:var(--accent-ok)">
        <span>+ Remaining ${snap.summary.monthLabel} Deposits After ${escapeHtml(asOf.slice(5))}:</span>
        <span class="mono-num">+${usd(remPays)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;color:var(--text-secondary)">
        <span>− Unpaid Bills &amp; Debt Transfers Left:</span>
        <span class="mono-num">-${usd(unpaidOutflows)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;padding-top:6px;border-top:1px solid var(--border-subtle)">
        <strong>Projected Checking (Main) EOM:</strong>
        <strong class="mono-num" style="color:${chkEom >= 0 ? "var(--accent-ok)" : "var(--accent-alert)"}">${usd(chkEom)}</strong>
      </div>
      ${
        totalProtected > 0
          ? `<div style="display:flex;justify-content:space-between;margin-top:4px;color:var(--text-secondary)">
              <span>+ Savings (${usd(sav)}) &amp; Growth (${usd(gro)}):</span>
              <span class="mono-num">${usd(totalProtected)} (Total Cash EOM: ${usd(chkEom + totalProtected)})</span>
            </div>`
          : ""
      }
    `;
  };

  chkInput.addEventListener("input", updatePreview);
  savInput.addEventListener("input", updatePreview);
  groInput.addEventListener("input", updatePreview);
  chkDateInput.addEventListener("change", updatePreview);
  updatePreview();

  const wireCsvReader = (selector, amtEl, dateEl, label) => {
    root.querySelector(selector)?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const parsed = analyzeCsvStatement(text, snap.data.transactions, null, snap.data.obligations);
      if (parsed.detectedBalance) {
        amtEl.value = parsed.detectedBalance.amount.toFixed(2);
        dateEl.value = parsed.detectedBalance.isoDate;
        updatePreview();
        showToast(`Auto-filled ${label}: ${usd(parsed.detectedBalance.amount)} from CSV!`);
      } else {
        showToast(`No 'Balance' column found in that ${label} CSV — please type the balance directly.`);
      }
    });
  };

  wireCsvReader("#bank-bal-csv-checking", chkInput, chkDateInput, "Checking (Main)");
  wireCsvReader("#bank-bal-csv-savings", savInput, savDateInput, "Savings");
  wireCsvReader("#bank-bal-csv-growth", groInput, groDateInput, "Growth");

  root.querySelector("#btn-bank-simplefin")?.addEventListener("click", () => {
    openSimplefinModal(triggerEl);
  });

  root.querySelector("#bank-save-btn").addEventListener("click", async () => {
    await store.updateBankAccounts([
      {
        id: "acct-checking",
        name: "Checking (Main)",
        type: "checking",
        balance: Number.isFinite(parseFloat(chkInput.value)) ? parseFloat(chkInput.value) : 0,
        updatedDate: chkDateInput.value || snap.todayIso
      },
      {
        id: "acct-savings",
        name: "Savings",
        type: "savings",
        balance: Number.isFinite(parseFloat(savInput.value)) ? parseFloat(savInput.value) : 0,
        updatedDate: savDateInput.value || snap.todayIso
      },
      {
        id: "acct-growth",
        name: "Growth",
        type: "growth",
        balance: Number.isFinite(parseFloat(groInput.value)) ? parseFloat(groInput.value) : 0,
        updatedDate: groDateInput.value || snap.todayIso
      }
    ]);
    closeModal();
    showToast("Household bank balances updated!");
  });
}

/* 4b. SimpleFIN Bridge Live Bank Sync Modal */
function openSimplefinModal(triggerEl = null) {
  const snap = store.getSnapshot();
  const savedUrl =
    snap.data.profile?.simplefinProxyUrl ||
    "https://hicks-simplefin-relay.jesseh-a39.workers.dev";
  let sfRawPayload = null;
  let sfMapped = null;
  let accountIdOverrides = {};

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("refreshCw", 18)} Live Bank Sync (SimpleFIN Bridge)</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <p style="font-size:0.82rem;color:var(--text-secondary);margin-top:0">
      Connects to your SimpleFIN Cloudflare Worker relay to pull live <strong>Checking (Main)</strong>, <strong>Savings</strong>, and <strong>Growth</strong> balances and recent posted transactions.
    </p>

    <div class="form-grid-2" style="margin-bottom:12px">
      <div class="form-field">
        <label for="sf-proxy-url">SimpleFIN Worker URL</label>
        <input type="url" id="sf-proxy-url" class="form-input" placeholder="https://simplefin-relay.<your-subdomain>.workers.dev" value="${escapeHtml(savedUrl)}" />
      </div>
      <div class="form-field">
        <label for="sf-days-back">Lookback Window</label>
        <select id="sf-days-back" class="form-select">
          <option value="7">Last 7 days</option>
          <option value="14" selected>Last 14 days</option>
          <option value="30">Last 30 days</option>
          <option value="60">Last 60 days (Bill Audit)</option>
        </select>
      </div>
    </div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      <button type="button" class="btn btn-primary tap-target" id="sf-fetch-btn" style="flex:1;min-width:200px">
        ${icon("refreshCw", 16)} <span>Fetch Live Balances &amp; Transactions</span>
      </button>
    </div>

    <div id="sf-results-area" style="font-size:0.84rem;color:var(--text-secondary)">
      ${
        savedUrl
          ? "Click <strong>Fetch Live Balances &amp; Transactions</strong> to pull the latest numbers from SimpleFIN."
          : "Paste your Cloudflare Worker URL above (saved to your household profile across devices)."
      }
    </div>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  const urlInput = root.querySelector("#sf-proxy-url");
  const daysSelect = root.querySelector("#sf-days-back");
  const fetchBtn = root.querySelector("#sf-fetch-btn");
  const resultsEl = root.querySelector("#sf-results-area");

  const renderPreview = () => {
    if (!sfRawPayload) return;
    const latestSnap = store.getSnapshot();
    sfMapped = mapSimplefinPayloadToHousehold(
      sfRawPayload,
      latestSnap.data.transactions,
      latestSnap.data.obligations,
      accountIdOverrides,
      latestSnap.data.profile?.merchantRules || []
    );

    const errBanner = sfMapped.errors.length
      ? `<div style="background:color-mix(in srgb, var(--accent-warn) 15%, var(--bg-elevated));border:1px solid var(--accent-warn);padding:10px;border-radius:10px;margin-bottom:10px;color:var(--text-primary)">
          SimpleFIN notices: ${sfMapped.errors.map((e) => escapeHtml(String(e))).join("; ")}
        </div>`
      : "";

    const acctsHtml = sfMapped.matchedAccounts
      .map((a) => {
        const pendingNote =
          a.pendingCount > 0
            ? ` • ${a.pendingCount} pending (${usd(a.pendingDelta)})`
            : " • 0 pending from bank";
        const diffNote =
          a.ledgerBalance !== undefined && Math.abs(a.availableBalance - a.ledgerBalance) >= 0.01
            ? ` • Posted: ${usd(a.ledgerBalance)}`
            : "";
        return `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:10px;padding:10px 12px;margin-bottom:8px">
          <div>
            <div style="font-weight:700;color:var(--text-primary)">${escapeHtml(a.sfName)}</div>
            <div style="font-size:0.74rem;color:var(--text-secondary)">${escapeHtml(a.orgName)} • As of ${escapeHtml(a.balanceIsoDate)} • ${a.txCount} raw tx${escapeHtml(pendingNote)}${escapeHtml(diffNote)}</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <strong class="mono-num" style="font-size:1rem;color:var(--accent-ok)">${usd(a.availableBalance)}</strong>
            <select class="form-select" data-sf-map="${escapeHtml(a.sfId)}" style="width:auto;padding:4px 8px;font-size:0.78rem">
              <option value="">(Ignore)</option>
              <option value="acct-checking" ${a.targetAccountId === "acct-checking" ? "selected" : ""}>Checking (Main)</option>
              <option value="acct-savings" ${a.targetAccountId === "acct-savings" ? "selected" : ""}>Savings</option>
              <option value="acct-growth" ${a.targetAccountId === "acct-growth" ? "selected" : ""}>Growth</option>
            </select>
          </div>
        </div>
      `;
      })
      .join("");

    const recurringCandidates = sfMapped.parsedTransactions
      .map((tx, idx) => ({ tx, idx }))
      .filter((entry) => entry.tx.isRecurringCandidate);

    const recurringHtml = recurringCandidates.length
      ? `
        <div style="margin:10px 0 12px;background:color-mix(in srgb, var(--accent-primary) 10%, var(--bg-elevated));border:1px solid var(--accent-primary);border-radius:10px;padding:10px 12px">
          <div style="font-weight:700;color:var(--text-primary);margin-bottom:6px">
            Possible Recurring Debits Found (${recurringCandidates.length})
          </div>
          <div style="display:flex;flex-direction:column;gap:6px">
            ${recurringCandidates
              .slice(0, 8)
              .map(
                ({ tx, idx }) => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:0.8rem">
                <div>
                  <strong style="color:var(--text-primary)">${escapeHtml(tx.cleanMerchant)}</strong>
                  <span style="color:var(--text-secondary)"> • ${usd(tx.amount)} • ${escapeHtml(tx.recurringReason || "Recurring")}</span>
                </div>
                <button type="button" class="btn btn-sm btn-sage tap-target" data-sf-track-bill="${idx}">+ Track as Bill</button>
              </div>
            `
              )
              .join("")}
          </div>
        </div>
      `
      : "";

    const pendingPreviewHtml =
      (sfMapped.pendingTransactions || []).length > 0
        ? `
        <div style="background:var(--bg-elevated);border:1px solid color-mix(in srgb, var(--accent-warn) 42%, var(--border-subtle));border-radius:12px;padding:10px 12px;margin-bottom:12px">
          <div style="font-weight:700;color:var(--accent-warn);margin-bottom:6px">
            ⏳ Pending Bank Holds (${sfMapped.pendingTransactions.length})
          </div>
          ${sfMapped.pendingTransactions
            .map(
              (p) => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 0;font-size:0.8rem">
              <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(p.date)} • ${escapeHtml(p.merchant || p.description)}</span>
              <strong class="mono-num" style="color:${p.isCredit ? "var(--accent-ok)" : "var(--accent-warn)"}">${p.isCredit ? "+" : "-"}${usd(p.amount)}</strong>
            </div>`
            )
            .join("")}
        </div>
      `
        : "";

    resultsEl.innerHTML = `
      ${errBanner}
      <div style="margin-bottom:8px;font-weight:700;color:var(--text-primary)">Matched Bank Accounts (${sfMapped.matchedAccounts.length})</div>
      ${acctsHtml || `<div style="padding:10px">No accounts returned by SimpleFIN.</div>`}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 12px">
        <span class="pill pill-ok">${sfMapped.parsedTransactions.length} New Expense Tx</span>
        <span class="pill pill-warn">${(sfMapped.pendingTransactions || []).length} Pending Holds</span>
        <span class="pill pill-warn">${sfMapped.duplicateCount} Duplicates Skipped</span>
        ${(sfMapped.dateUpdates || []).length > 0 ? `<span class="pill pill-ok">${sfMapped.dateUpdates.length} Date Fixes</span>` : ""}
        <span class="pill pill-neutral">${sfMapped.excludedCount} Transfers/Credits/Business Excluded</span>
      </div>
      ${pendingPreviewHtml}
      ${recurringHtml}
      <button type="button" class="btn btn-primary tap-target" id="sf-apply-btn" style="width:100%">
        ${icon("check", 18)} <span>Apply Live Balances &amp; Import ${sfMapped.parsedTransactions.length} Transactions</span>
      </button>
    `;

    resultsEl.querySelectorAll("[data-sf-map]").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const sfId = sel.getAttribute("data-sf-map");
        accountIdOverrides[sfId] = e.target.value || null;
        renderPreview();
      });
    });

    resultsEl.querySelectorAll("[data-sf-track-bill]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.getAttribute("data-sf-track-bill"));
        const tx = sfMapped.parsedTransactions[idx];
        if (!tx) return;
        const dueDay = Number(String(tx.isoDate || "").slice(8, 10)) || null;
        const res = await store.addObligation({
          name: tx.cleanMerchant,
          amount: tx.amount,
          dueDay,
          kind: "fixed_bill",
          group: tx.category === "Subscriptions & Streaming" ? "subscriptions" : "housing",
          category: tx.category,
          autoPay: true,
          notes: `Added from SimpleFIN recurring debit (${tx.rawDescription.slice(0, 40)})`
        });
        if (res?.error) {
          showToast(res.error);
          return;
        }
        showToast(`Added "${res.obligation.name}" to Recurring Bills!`);
        renderPreview();
      });
    });

    resultsEl.querySelector("#sf-apply-btn")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      const spanEl = btn.querySelector("span");
      const origLabel = spanEl ? spanEl.textContent : "";
      btn.disabled = true;
      if (spanEl) spanEl.textContent = "Applying Live Balances & Transactions...";
      try {
        const res = await store.applySimplefinSyncResult(sfMapped);
        closeModal();
        if (res.checkinRes?.awardedXp > 0) {
          launchCelebrationConfetti();
          showToast(
            `Synced ${res.updatedAccts} balance${res.updatedAccts === 1 ? "" : "s"} & ${res.imported} tx • +${res.checkinRes.awardedXp} XP (🔥 ${res.checkinRes.gamification.streak}d streak)!`
          );
        } else {
          showToast(
            `Synced ${res.updatedAccts} account balance${res.updatedAccts === 1 ? "" : "s"} & imported ${res.imported} transaction${res.imported === 1 ? "" : "s"}!`
          );
        }
      } catch (err) {
        btn.disabled = false;
        if (spanEl) spanEl.textContent = origLabel;
        showToast(`Could not apply SimpleFIN sync: ${err?.message || "Please try again."}`);
      }
    });
  };

  fetchBtn.addEventListener("click", async () => {
    const cleanUrl = urlInput.value.trim().replace(/\/+$/, "");
    if (!cleanUrl) {
      showToast("Please paste your SimpleFIN Cloudflare Worker URL.");
      return;
    }
    fetchBtn.disabled = true;
    fetchBtn.querySelector("span").textContent = "Syncing with PNC via SimpleFIN...";
    resultsEl.textContent = "Connecting to SimpleFIN relay...";
    try {
      if (cleanUrl !== savedUrl) {
        await store.updateSimplefinProxyUrl(cleanUrl);
      }
      sfRawPayload = await store.fetchSimplefinRaw(cleanUrl, Number(daysSelect.value || 14));
      renderPreview();
    } catch (err) {
      const msg = err?.message || "SimpleFIN sync failed.";
      resultsEl.innerHTML = `<div style="color:var(--accent-alert)">${escapeHtml(msg)}</div>`;
      showToast(msg);
    } finally {
      fetchBtn.disabled = false;
      fetchBtn.querySelector("span").textContent = "Fetch Live Balances & Transactions";
    }
  });
}

/* 5. Household Income / Bi-Weekly Paycheck Schedule Editor */
function openIncomeModal(triggerEl = null) {
  const streams = store.data.profile.incomeStreams || [];
  const jesse = streams.find((s) => s.member === "Jesse") || {
    id: "inc-jesse",
    member: "Jesse",
    label: "Jesse Bi-Weekly Net Paycheck",
    amount: 2250,
    cadence: "biweekly",
    anchorDate: "2026-11-25"
  };
  const laurie = streams.find((s) => s.member === "Laurie") || {
    id: "inc-laurie",
    member: "Laurie",
    label: "Laurie Child Support (Bi-Weekly)",
    amount: 758,
    cadence: "biweekly",
    anchorDate: "2026-11-24"
  };

  const cadenceOpts = (cur) =>
    [
      ["biweekly", "Every 2 Weeks (Exact Paydates)"],
      ["weekly", "Every Week (Exact Paydates)"],
      ["semimonthly", "Semi-Monthly (1st & 15th)"],
      ["monthly", "Monthly Fixed"]
    ]
      .map(([v, lbl]) => `<option value="${v}" ${cur === v ? "selected" : ""}>${lbl}</option>`)
      .join("");

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("wallet", 18)} Household Payday &amp; Child Support Schedule</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>
    <p style="font-size:0.81rem;color:var(--text-secondary);margin-top:0">
      Exact anchor dates compute every payday on the calendar—automatically capturing standard 2-deposit months (<strong>$6,016.00</strong>) and 3-deposit bonus months like <strong>March &amp; September 2027 ($9,024.00)</strong>!
    </p>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:12px">
      <strong>Jesse (TheSloth) — Net Paycheck</strong>
      <div class="form-grid-2" style="margin-top:8px">
        <div>
          <label for="inc-jesse-amt" style="font-size:0.74rem;color:var(--text-secondary)">Per-Paycheck Net (USD)</label>
          <input type="number" step="0.01" id="inc-jesse-amt" class="form-input mono-num" value="${jesse.amount}" />
        </div>
        <div>
          <label for="inc-jesse-cad" style="font-size:0.74rem;color:var(--text-secondary)">Cadence</label>
          <select id="inc-jesse-cad" class="form-select">${cadenceOpts(jesse.cadence)}</select>
        </div>
      </div>
      <div style="margin-top:8px">
        <label for="inc-jesse-anchor" style="font-size:0.74rem;color:var(--text-secondary)">Last Known Paydate (Anchor Date)</label>
        <input type="date" id="inc-jesse-anchor" class="form-input mono-num" value="${jesse.anchorDate || "2026-11-25"}" />
      </div>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:16px">
      <strong>Laurie — Bi-Weekly Child Support (Sole Income)</strong>
      <div class="form-grid-2" style="margin-top:8px">
        <div>
          <label for="inc-laurie-amt" style="font-size:0.74rem;color:var(--text-secondary)">Per-Deposit Amount (USD)</label>
          <input type="number" step="0.01" id="inc-laurie-amt" class="form-input mono-num" value="${laurie.amount}" />
        </div>
        <div>
          <label for="inc-laurie-cad" style="font-size:0.74rem;color:var(--text-secondary)">Cadence</label>
          <select id="inc-laurie-cad" class="form-select">${cadenceOpts(laurie.cadence)}</select>
        </div>
      </div>
      <div style="margin-top:8px">
        <label for="inc-laurie-anchor" style="font-size:0.74rem;color:var(--text-secondary)">Last Received Date (Anchor Date)</label>
        <input type="date" id="inc-laurie-anchor" class="form-input mono-num" value="${laurie.anchorDate || "2026-11-24"}" />
      </div>
    </div>

    <button type="button" class="btn btn-primary tap-target" id="inc-save-btn" style="width:100%">
      ${icon("check", 18)} <span>Save Household Income Schedule</span>
    </button>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  root.querySelector("#inc-save-btn").addEventListener("click", async () => {
    const jAmt = parseFloat(root.querySelector("#inc-jesse-amt").value);
    const lAmt = parseFloat(root.querySelector("#inc-laurie-amt").value);
    await store.updateIncomeStreams([
      {
        id: "inc-jesse",
        member: "Jesse",
        label: "Jesse Bi-Weekly Net Paycheck",
        amount: Number.isFinite(jAmt) ? jAmt : 0,
        cadence: root.querySelector("#inc-jesse-cad").value,
        anchorDate: root.querySelector("#inc-jesse-anchor").value || "2026-11-25"
      },
      {
        id: "inc-laurie",
        member: "Laurie",
        label: "Laurie Child Support (Bi-Weekly)",
        amount: Number.isFinite(lAmt) ? lAmt : 0,
        cadence: root.querySelector("#inc-laurie-cad").value,
        anchorDate: root.querySelector("#inc-laurie-anchor").value || "2026-11-24"
      }
    ]);
    closeModal();
    showToast("Household bi-weekly payday schedule saved!");
  });
}

/* 6. Rate Mortgage Details Modal (SB-3 Fixed!) */
function openMortgageModal(triggerEl = null) {
  const m = store.data.profile.mortgage;
  const last = m.lastStatementPayment || {};

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("home", 18)} ${escapeHtml(m.lender || "Rate")} Mortgage &amp; Escrow</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:14px;font-size:0.81rem">
      <div style="font-weight:700;margin-bottom:4px">Last Statement Applied (${formatUsDate(last.effectiveDate || "2026-11-02")} — ${escapeHtml(m.paymentMethod || "Draft ACH")})</div>
      <div class="mono-num">Principal: <strong>${usd(last.principal ?? 175.71)}</strong> • Interest: <strong>${usd(last.interest ?? 1111.53)}</strong> • Escrow: <strong>${usd(last.escrow ?? 441.08)}</strong> = <strong>${usd(last.total ?? 1728.32)}</strong></div>
    </div>

    <div class="form-grid-2">
      <div class="form-field">
        <label for="mg-prin">Current Principal Balance</label>
        <input type="number" step="0.01" id="mg-prin" class="form-input mono-num" value="${m.principalBalance}" />
      </div>
      <div class="form-field">
        <label for="mg-rate">Note Interest Rate (APR %)</label>
        <input type="number" step="0.001" id="mg-rate" class="form-input mono-num" value="${m.interestRate}" />
      </div>
      <div class="form-field">
        <label for="mg-pi">Monthly P&amp;I Portion</label>
        <input type="number" step="0.01" id="mg-pi" class="form-input mono-num" value="${m.piPayment}" />
      </div>
      <div class="form-field">
        <label for="mg-escrow">Monthly Escrow Portion</label>
        <input type="number" step="0.01" id="mg-escrow" class="form-input mono-num" value="${m.escrowMonthly}" />
      </div>
      <div class="form-field">
        <label for="mg-escrow-bal">Current Escrow Balance</label>
        <input type="number" step="0.01" id="mg-escrow-bal" class="form-input mono-num" value="${m.escrowBalance}" />
      </div>
      <div class="form-field">
        <label for="mg-extra">Extra Principal / Mo</label>
        <input type="number" step="10" id="mg-extra" class="form-input mono-num" value="${m.extraPrincipal ?? 0}" />
      </div>
    </div>

    <button type="button" class="btn btn-primary tap-target" id="mg-save" style="width:100%">
      ${icon("check", 18)} <span>Save Mortgage &amp; Sync Monthly Bill</span>
    </button>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  root.querySelector("#mg-save").addEventListener("click", async () => {
    const numOr = (id, fb) => {
      const v = parseFloat(root.querySelector(id).value);
      return Number.isFinite(v) ? v : fb;
    };
    const pi = numOr("#mg-pi", 1287.24);
    const esc = numOr("#mg-escrow", 441.08);
    const total = Math.round((pi + esc) * 100) / 100;

    await store.updateMortgage(
      {
        principalBalance: numOr("#mg-prin", 199649.55),
        interestRate: numOr("#mg-rate", 6.675),
        piPayment: pi,
        escrowMonthly: esc,
        monthlyPayment: total,
        escrowBalance: numOr("#mg-escrow-bal", 2205.4),
        extraPrincipal: Math.max(0, numOr("#mg-extra", 0))
      },
      true
    );
    closeModal();
    showToast("Mortgage & escrow settings saved!");
  });
}

/* 7. Firebase Google Sign-In Allowlist, Cloud Sync & JSON Backup Modal */
function openSyncModal(triggerEl = null) {
  const { syncStatus } = store.getSnapshot();
  const authUser = syncStatus.authUser;

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">${icon("cloud", 18)} Household Google Sign-In &amp; Data Backup</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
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
          : syncStatus.mode === "offline_cached" && authUser
          ? `<span class="pill pill-warn">Offline IndexedDB Cache (${escapeHtml(authUser.member)})</span>`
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
      <div style="margin-top:6px;font-size:0.78rem;color:var(--text-secondary)">
        Build: <code>v43</code> • Local Cache: <code>${syncStatus.localStorageBytes ? `${Math.round(syncStatus.localStorageBytes / 1024)} KB` : "—"}</code>${syncStatus.originStorageInfo ? ` • Origin: <code>${syncStatus.originStorageInfo.totalKb} KB (${syncStatus.originStorageInfo.keyCount} keys)</code>` : ""}
        ${syncStatus.lastCloudWriteAt ? ` • Last Saved: <code>${escapeHtml(syncStatus.lastCloudWriteAt.slice(11, 19))} UTC</code>` : ""}
        ${syncStatus.lastCloudReadAt ? ` • Last Verified Read: <code>${escapeHtml(syncStatus.lastCloudReadAt.slice(11, 19))} UTC</code>` : ""}
      </div>
      ${
        syncStatus.lastCloudReadBalances
          ? `<div style="margin-top:6px;font-size:0.78rem;color:var(--text-secondary)">
              Server Balances: <code class="mono-num">Chk ${usd(syncStatus.lastCloudReadBalances.checking)} • Sav ${usd(syncStatus.lastCloudReadBalances.savings)} • Grw ${usd(syncStatus.lastCloudReadBalances.growth)}</code>
            </div>`
          : ""
      }
      ${
        syncStatus.localStorageError
          ? `<div style="margin-top:8px;font-size:0.78rem;color:var(--accent-warn)">${escapeHtml(syncStatus.localStorageError)}</div>`
          : ""
      }
      ${
        syncStatus.lastError && syncStatus.mode !== "unauthorized"
          ? `<div style="margin-top:8px;color:var(--accent-alert)">${escapeHtml(syncStatus.lastError)}</div>`
          : ""
      }
      ${
        syncStatus.pendingWriteWarning
          ? `<div style="margin-top:8px;color:var(--accent-warn)">${escapeHtml(syncStatus.pendingWriteWarning)}</div>`
          : ""
      }
    </div>

    <div style="display:flex;flex-direction:column;gap:10px">
      ${
        authUser
          ? `
            <button type="button" class="btn btn-primary tap-target" id="btn-migrate-cloud">
              ${icon("upload", 17)} <span>Reconcile &amp; Sync Local State to Firestore</span>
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
              <span>Fallback Redirect Sign-In (If Browser Blocks Popups)</span>
            </button>
          `
      }

      <div class="form-grid-2" style="margin-top:4px">
        <button type="button" class="btn btn-sm tap-target" id="btn-export-json">
          ${icon("download", 15)} <span>Download JSON Backup</span>
        </button>
        <label class="btn btn-sm tap-target file-upload-label" style="cursor:pointer">
          <input type="file" accept=".json,application/json" id="input-import-json" class="sr-only" />
          ${icon("upload", 15)} <span>Restore JSON Backup</span>
        </label>
      </div>

      <button type="button" class="btn btn-sm tap-target" id="btn-clear-local-cache">
        ${icon("refresh", 15)} <span>Clear Device Cache &amp; Reload from Cloud</span>
      </button>

      <button type="button" class="btn btn-sm tap-target" id="btn-reset-demo">
        ${icon("refresh", 15)} <span>Reset Data to Baseline Hicks Seed</span>
      </button>
    </div>
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");

  root.querySelector("#btn-google-popup")?.addEventListener("click", async () => {
    await store.adapter.signInWithGoogle(false);
    const snap = store.getSnapshot();
    if (snap.syncStatus.authUser) {
      closeModal();
      showToast(`Signed in as ${snap.syncStatus.authUser.member} (${snap.syncStatus.authUser.email})`);
    } else {
      openSyncModal(lastModalTriggerEl);
    }
  });

  root.querySelector("#btn-google-redirect")?.addEventListener("click", async () => {
    await store.adapter.signInWithGoogle(true);
  });

  root.querySelector("#btn-migrate-cloud")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await store.migrateLocalToCloud();
      closeModal();
      showToast("Household data reconciled with Firebase Firestore!");
    } catch (err) {
      btn.disabled = false;
      showToast(`Cloud sync error: ${err?.message || err}`);
    }
  });

  root.querySelector("#btn-google-signout")?.addEventListener("click", async () => {
    await store.adapter.signOutHousehold();
    closeModal();
    showToast("Signed out of Google Cloud Sync");
  });

  root.querySelector("#btn-export-json")?.addEventListener("click", () => {
    const blob = new Blob([store.exportBackupJson()], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `hicks-budget-backup-${store.todayIso}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("Downloaded household JSON backup!");
  });

  root.querySelector("#input-import-json")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await store.importBackupJson(text);
      closeModal();
      showToast("Restored household backup successfully!");
    } catch (err) {
      showToast(`Restore error: ${err.message}`);
    }
  });

  root.querySelector("#btn-clear-local-cache")?.addEventListener("click", () => {
    store.adapter.clearAppLocalCacheOnly();
    showToast("Cleared local browser cache — reloading fresh from Firestore...");
    setTimeout(() => window.location.reload(), 250);
  });

  // Protected Reset with explicit confirmation (UX-3 fix!)
  root.querySelector("#btn-reset-demo")?.addEventListener("click", async () => {
    const ok = window.confirm(
      "Reset all transactions, bank balances, and custom overrides back to the initial Hicks baseline seed? (Tip: Download a JSON Backup first if needed.)"
    );
    if (!ok) return;
    await store.resetDemoData();
    closeModal();
    showToast("Reset household data to baseline Hicks seed");
  });
}

/* 8. Household Rewards & Perks Modal */
function openRewardsModal(triggerEl = null) {
  const g = normalizeGamificationState(store.data.profile?.gamification);
  const perks = getUnlockedPerks(g);
  const lvl = perks.levelInfo;
  const member = store.getDefaultMember();
  const activeBadgeId = g.selectedBadgeByMember?.[member] || "sloth";

  showModalHtml(
    `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0;font-size:1.08rem">🏆 Household Rewards &amp; Perks</h3>
      <button type="button" class="btn btn-sm tap-target" data-close-modal="1" aria-label="Close Dialog">${icon("x", 16)}</button>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
        <strong style="font-size:0.95rem">Level ${lvl.level} • <span class="mono-num">${g.xpTotal} XP</span></strong>
        <span class="pill pill-ok">🔥 ${g.streak}d Streak (Best: ${g.bestStreak}d)</span>
      </div>
      <div class="progress-track" style="height:10px;margin-bottom:6px">
        <div class="progress-fill ok" style="width:${lvl.pct}%"></div>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:0.76rem;color:var(--text-secondary)">
        <span>Jesse: <strong class="mono-num">${g.xpByMember.Jesse || 0} XP</strong> • Laurie: <strong class="mono-num">${g.xpByMember.Laurie || 0} XP</strong></span>
        <span>${lvl.xpToNext} XP to Level ${lvl.level + 1}</span>
      </div>
      <div style="font-size:0.75rem;color:var(--text-muted);margin-top:6px">
        +15 XP Daily Check-In / Bank Sync (1-Day Weekend Grace) • +10 XP Inbox Zero Tag / Quick-Add • +25 XP Bill Paid On Time
      </div>
    </div>

    <div style="margin-bottom:14px">
      <strong style="display:block;font-size:0.86rem;margin-bottom:8px">Custom Profile Pictures (Syncs Across Devices)</strong>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px">
        ${["Jesse", "Laurie"]
          .map(
            (who) => `
          <div style="background:var(--bg-elevated);padding:10px;border-radius:12px;display:flex;align-items:center;justify-content:space-between;gap:8px">
            <div style="display:flex;align-items:center;gap:8px;min-width:0">
              ${renderMemberAvatar(who, g, 34)}
              <div style="min-width:0">
                <div style="font-weight:700;font-size:0.84rem">${who}</div>
                <div style="font-size:0.7rem;color:var(--text-secondary)">${g.avatarByMember?.[who] ? "Custom PFP" : "Emoji Badge"}</div>
              </div>
            </div>
            <div style="display:flex;gap:4px">
              <label class="btn btn-sm tap-target file-upload-label" style="cursor:pointer;padding:0 10px">
                <input type="file" accept="image/*" class="sr-only" data-upload-pfp="${who}" />
                <span>Upload</span>
              </label>
              ${
                g.avatarByMember?.[who]
                  ? `<button type="button" class="btn btn-sm tap-target" data-clear-pfp="${who}" title="Remove Custom PFP" aria-label="Remove ${who} PFP">${icon("x", 14)}</button>`
                  : ""
              }
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    </div>

    <div style="margin-bottom:14px">
      <strong style="display:block;font-size:0.86rem;margin-bottom:8px">Unlockable Avatar Badges (${escapeHtml(member)})</strong>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:8px">
        ${perks.badges
          .map(
            (b) => `
          <button type="button" class="btn ${activeBadgeId === b.id ? "btn-primary" : "btn-sm"} tap-target" data-pick-badge="${escapeHtml(b.id)}" ${!b.unlocked ? "disabled" : ""} style="justify-content:flex-start;gap:8px;text-align:left">
            <span style="font-size:1.15rem">${b.emoji}</span>
            <span style="display:flex;flex-direction:column;line-height:1.2">
              <strong style="font-size:0.78rem">${escapeHtml(b.label)}</strong>
              <span style="font-size:0.68rem;opacity:0.8">${b.unlocked ? (activeBadgeId === b.id ? "Equipped" : "Unlocked") : escapeHtml(b.unlockText)}</span>
            </span>
          </button>
        `
          )
          .join("")}
      </div>
    </div>

    <div style="background:var(--bg-elevated);padding:12px;border-radius:12px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div>
        <div style="font-weight:700;font-size:0.86rem">✨ Secret Theme: 24K Gold Vault</div>
        <div style="font-size:0.76rem;color:var(--text-secondary)">
          ${perks.secretThemeUnlocked ? "Unlocked! Activate anytime or cycle in the top navbar." : `Unlocks at Level 5 or 7-Day Streak (currently Lv ${lvl.level}, Best ${g.bestStreak}d)`}
        </div>
      </div>
      <button type="button" class="btn ${perks.secretThemeUnlocked ? "btn-primary" : "btn-sm"} tap-target" id="btn-activate-gold-theme" ${!perks.secretThemeUnlocked ? "disabled" : ""}>
        ${perks.secretThemeUnlocked ? "Activate 24K Gold" : "Locked"}
      </button>
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:0.84rem">
      <span>🎉 Celebratory Confetti Animations</span>
      <button type="button" class="btn btn-sm tap-target" id="btn-toggle-confetti">
        ${g.celebrationsEnabled ? "On (Click to Mute)" : "Off (Click to Enable)"}
      </button>
    </div>

    ${
      (g.recentEvents || []).length > 0
        ? `<div>
            <strong style="display:block;font-size:0.82rem;margin-bottom:6px;color:var(--text-secondary)">Recent XP Activity</strong>
            <div style="display:flex;flex-direction:column;gap:4px;max-height:130px;overflow-y:auto">
              ${g.recentEvents
                .slice(0, 8)
                .map(
                  (e) => `<div style="display:flex;justify-content:space-between;font-size:0.76rem;background:var(--bg-elevated);padding:6px 10px;border-radius:8px">
                    <span><strong>${escapeHtml(e.member)}</strong> • ${escapeHtml(e.label)}</span>
                    <strong class="mono-num" style="color:var(--accent-ok)">+${e.xp} XP</strong>
                  </div>`
                )
                .join("")}
            </div>
          </div>`
        : ""
    }
  `,
    triggerEl
  );

  const root = document.getElementById("modal-root");
  root.querySelectorAll("[data-upload-pfp]").forEach((input) => {
    input.addEventListener("change", async (e) => {
      const who = input.getAttribute("data-upload-pfp");
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await compressImageToAvatarDataUrl(file, 128);
        await store.setMemberAvatar(who, dataUrl);
        openRewardsModal(lastModalTriggerEl);
        showToast(`Updated ${who}'s profile picture!`);
      } catch (err) {
        showToast(`Could not load image: ${err.message || "Unsupported format"}`);
      }
    });
  });
  root.querySelectorAll("[data-clear-pfp]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const who = btn.getAttribute("data-clear-pfp");
      await store.setMemberAvatar(who, null);
      openRewardsModal(lastModalTriggerEl);
      showToast(`Removed ${who}'s custom profile picture`);
    });
  });
  root.querySelectorAll("[data-pick-badge]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const bId = btn.getAttribute("data-pick-badge");
      await store.setMemberBadge(member, bId);
      openRewardsModal(lastModalTriggerEl);
      showToast("Updated your avatar badge!");
    });
  });
  root.querySelector("#btn-activate-gold-theme")?.addEventListener("click", () => {
    applyTheme("gold-luxe");
    launchCelebrationConfetti();
    showToast("Activated secret theme: 24K Gold Vault!");
  });
  root.querySelector("#btn-toggle-confetti")?.addEventListener("click", async () => {
    await store.toggleCelebrations(!g.celebrationsEnabled);
    openRewardsModal(lastModalTriggerEl);
  });
}

/* ========================= BOOTSTRAP & PWA REGISTRATION ========================= */

async function bootstrap() {
  initStaticChrome();

  const savedTheme = localStorage.getItem("hicks_active_theme") || "lofi-cozy";
  applyTheme(savedTheme);

  store.subscribe((snapshot) => {
    renderApp(snapshot);
  });

  await store.init();

  // Wait for initial cloud auth/snapshot sync BEFORE running automatic daily check-in,
  // so boot-time XP never sets LOCAL_DIRTY_FLAG and overwrites newer Firestore data.
  store.adapter.waitForInitialCloudSync(6000).then(async () => {
    const bootCheckin = await store.checkInToday("Daily App Open");
    if (bootCheckin?.awardedXp > 0) {
      setTimeout(() => {
        launchCelebrationConfetti();
        showToast(
          bootCheckin.graceUsed
            ? `Welcome back! Weekend Grace saved your streak (+${bootCheckin.awardedXp} XP • 🔥 ${bootCheckin.gamification.streak}d)`
            : `Daily Check-In +${bootCheckin.awardedXp} XP! Streak: 🔥 ${bootCheckin.gamification.streak}d`
        );
      }, 650);
    }
  }).catch(() => {});

  const params = new URLSearchParams(window.location.search);
  if (params.get("tab") && ["dashboard", "bills", "transactions", "importer"].includes(params.get("tab"))) {
    store.setActiveTab(params.get("tab"));
  }
  if (params.get("action") === "quick-add") {
    openQuickAddModal();
  }

  // Hardened Service Worker registration with updateViaCache: "none" (PW-2 fix)
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }
}

bootstrap();
