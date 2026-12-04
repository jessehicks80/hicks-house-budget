/**
 * Hicks Household Interactive Rewards, Daily Streak (with 1-Day Weekend Grace),
 * Unlockable Perks, and No-Spend Day Punch Card Engine.
 */

import { findMatchingObligationForTransaction, roundCents } from "./scheduler.js";

export const REWARD_XP = {
  DAILY_CHECKIN: 15,
  INBOX_TAG: 10,
  BILL_ON_TIME: 25
};

export const AVATAR_BADGES = [
  { id: "sloth", label: "Cozy Sloth", emoji: "🦥", unlockText: "Default", isUnlocked: () => true },
  { id: "spark", label: "Budget Spark", emoji: "✨", unlockText: "Default", isUnlocked: () => true },
  {
    id: "shield",
    label: "Streak Keeper",
    emoji: "🛡️",
    unlockText: "7-Day Streak or Level 5",
    isUnlocked: (g, lvl) => (g?.bestStreak || 0) >= 7 || lvl.level >= 5
  },
  {
    id: "crown",
    label: "Vault Legend",
    emoji: "👑",
    unlockText: "Level 10",
    isUnlocked: (_g, lvl) => lvl.level >= 10
  },
  {
    id: "diamond",
    label: "24K Master",
    emoji: "💎",
    unlockText: "Level 20",
    isUnlocked: (_g, lvl) => lvl.level >= 20
  }
];

export function createDefaultGamificationState() {
  return {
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
    avatarByMember: { Jesse: null, Laurie: null },
    celebrationsEnabled: true,
    recentEvents: []
  };
}

export function normalizeGamificationState(raw) {
  const def = createDefaultGamificationState();
  if (!raw || typeof raw !== "object") return def;
  return {
    ...def,
    ...raw,
    xpTotal: Math.max(0, Number(raw.xpTotal) || 0),
    xpByMember: {
      Jesse: Math.max(0, Number(raw.xpByMember?.Jesse) || 0),
      Laurie: Math.max(0, Number(raw.xpByMember?.Laurie) || 0)
    },
    streak: Math.max(0, Number(raw.streak) || 0),
    bestStreak: Math.max(0, Number(raw.bestStreak) || 0),
    checkinHistory: Array.isArray(raw.checkinHistory) ? raw.checkinHistory.slice(-60) : [],
    taggedTxIds: Array.isArray(raw.taggedTxIds) ? raw.taggedTxIds.slice(-250) : [],
    onTimeBillKeys: Array.isArray(raw.onTimeBillKeys) ? raw.onTimeBillKeys.slice(-250) : [],
    selectedBadgeByMember: {
      Jesse: raw.selectedBadgeByMember?.Jesse || "sloth",
      Laurie: raw.selectedBadgeByMember?.Laurie || "spark"
    },
    avatarByMember: {
      Jesse: typeof raw.avatarByMember?.Jesse === "string" && raw.avatarByMember.Jesse.startsWith("data:image/") ? raw.avatarByMember.Jesse : null,
      Laurie: typeof raw.avatarByMember?.Laurie === "string" && raw.avatarByMember.Laurie.startsWith("data:image/") ? raw.avatarByMember.Laurie : null
    },
    celebrationsEnabled: raw.celebrationsEnabled !== false,
    recentEvents: Array.isArray(raw.recentEvents) ? raw.recentEvents.slice(0, 15) : []
  };
}

export function xpThresholdForLevel(level) {
  if (level <= 1) return 0;
  const n = level - 1;
  return 25 * n + Math.round((25 * n * (n - 1)) / 2);
}

export function getLevelInfo(xpTotal = 0) {
  const xp = Math.max(0, Number(xpTotal) || 0);
  let level = 1;
  while (level < 50 && xp >= xpThresholdForLevel(level + 1)) {
    level++;
  }
  const currentFloor = xpThresholdForLevel(level);
  const nextCeiling = xpThresholdForLevel(level + 1);
  const span = Math.max(1, nextCeiling - currentFloor);
  const intoLevel = xp - currentFloor;
  const pct = Math.min(100, Math.round((intoLevel / span) * 100));
  return {
    level,
    xp,
    currentFloor,
    nextCeiling,
    intoLevel,
    xpToNext: Math.max(0, nextCeiling - xp),
    pct
  };
}

export function getUnlockedPerks(gamification) {
  const g = normalizeGamificationState(gamification);
  const lvl = getLevelInfo(g.xpTotal);
  const secretThemeUnlocked = lvl.level >= 5 || g.bestStreak >= 7;
  const badges = AVATAR_BADGES.map((b) => ({
    ...b,
    unlocked: b.isUnlocked(g, lvl)
  }));
  return {
    levelInfo: lvl,
    secretThemeUnlocked,
    goldVaultThemeId: "gold-luxe",
    badges,
    celebrationsUnlocked: true,
    milestone10: lvl.level >= 10,
    milestone20: lvl.level >= 20
  };
}

function parseIsoUtcDay(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function shiftIsoDate(iso, deltaDays) {
  const ms = parseIsoUtcDay(iso);
  if (ms === null) return iso;
  return new Date(ms + deltaDays * 86400000).toISOString().slice(0, 10);
}

function getIsoWeekKey(iso) {
  const ms = parseIsoUtcDay(iso);
  if (ms === null) return "";
  const d = new Date(ms);
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const weekNo = Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function appendEvent(gamification, member, label, xp, dateIso) {
  const evt = {
    id: `xp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    date: dateIso,
    member: member === "Laurie" ? "Laurie" : "Jesse",
    label,
    xp
  };
  return [evt, ...(gamification.recentEvents || [])].slice(0, 15);
}

/**
 * Applies Daily Check-In (+15 XP) with 1-Day Weekend Grace:
 * Missing 1 Saturday or Sunday in a week does not break an active streak.
 */
export function applyDailyCheckin(rawGamification, todayIso, member = "Jesse", reason = "Daily Check-In") {
  const g = normalizeGamificationState(rawGamification);
  if (!todayIso) return { gamification: g, awardedXp: 0, alreadyCheckedIn: false, graceUsed: false };
  if (g.lastCheckinDate === todayIso) {
    return { gamification: g, awardedXp: 0, alreadyCheckedIn: true, graceUsed: false };
  }

  let nextStreak = 1;
  let nextGraceWeek = g.weekendGraceWeek;
  let graceUsed = false;

  if (g.lastCheckinDate) {
    const prevMs = parseIsoUtcDay(g.lastCheckinDate);
    const todayMs = parseIsoUtcDay(todayIso);
    const diffDays = prevMs !== null && todayMs !== null ? Math.round((todayMs - prevMs) / 86400000) : 999;

    if (diffDays === 1) {
      nextStreak = (g.streak || 0) + 1;
    } else if (diffDays === 2) {
      const missedIso = shiftIsoDate(todayIso, -1);
      const missedMs = parseIsoUtcDay(missedIso);
      const missedDow = missedMs !== null ? new Date(missedMs).getUTCDay() : -1; // 0=Sun, 6=Sat
      const missedWeek = getIsoWeekKey(missedIso);
      const isWeekendDay = missedDow === 0 || missedDow === 6;
      if (isWeekendDay && missedWeek && g.weekendGraceWeek !== missedWeek) {
        nextStreak = (g.streak || 0) + 1;
        nextGraceWeek = missedWeek;
        graceUsed = true;
      }
    }
  }

  const who = member === "Laurie" ? "Laurie" : "Jesse";
  const xp = REWARD_XP.DAILY_CHECKIN;
  const label = graceUsed ? `${reason} (Weekend Grace Saved Streak!)` : reason;

  const updated = {
    ...g,
    xpTotal: g.xpTotal + xp,
    xpByMember: {
      ...g.xpByMember,
      [who]: (g.xpByMember[who] || 0) + xp
    },
    streak: nextStreak,
    bestStreak: Math.max(g.bestStreak || 0, nextStreak),
    lastCheckinDate: todayIso,
    weekendGraceWeek: nextGraceWeek,
    checkinHistory: Array.from(new Set([...(g.checkinHistory || []), todayIso])).sort().slice(-60),
    recentEvents: appendEvent(g, who, label, xp, todayIso)
  };

  return { gamification: updated, awardedXp: xp, alreadyCheckedIn: false, graceUsed };
}

/**
 * Awards +10 XP for Inbox Zero / Receipt Tagging (once per transaction ID).
 */
export function applyInboxTagReward(rawGamification, txId, member = "Jesse", label = "Tagged Receipt / Card", todayIso = "") {
  const g = normalizeGamificationState(rawGamification);
  if (!txId || g.taggedTxIds.includes(txId)) {
    return { gamification: g, awardedXp: 0 };
  }
  const who = member === "Laurie" ? "Laurie" : "Jesse";
  const xp = REWARD_XP.INBOX_TAG;
  const updated = {
    ...g,
    xpTotal: g.xpTotal + xp,
    xpByMember: {
      ...g.xpByMember,
      [who]: (g.xpByMember[who] || 0) + xp
    },
    taggedTxIds: [...g.taggedTxIds, txId].slice(-250),
    recentEvents: appendEvent(g, who, label, xp, todayIso || new Date().toISOString().slice(0, 10))
  };
  return { gamification: updated, awardedXp: xp };
}

/**
 * Awards +25 XP for clearing a recurring bill on or before its due date (once per monthKey_billId).
 */
export function applyBillOnTimeReward(rawGamification, bill, monthKey, todayIso, member = "Jesse") {
  const g = normalizeGamificationState(rawGamification);
  if (!bill || !bill.id || !monthKey || !todayIso) return { gamification: g, awardedXp: 0, onTime: false };
  const key = `${monthKey}_${bill.id}`;
  if (g.onTimeBillKeys.includes(key)) {
    return { gamification: g, awardedXp: 0, onTime: false };
  }

  const todayMonth = todayIso.slice(0, 7);
  const dueDay = Number(bill.dueDay) || 28;
  const todayDay = Number(todayIso.slice(8, 10)) || 1;
  const isOnTime = todayMonth < monthKey || (todayMonth === monthKey && todayDay <= dueDay);
  if (!isOnTime) {
    return { gamification: g, awardedXp: 0, onTime: false };
  }

  const who = member === "Laurie" ? "Laurie" : "Jesse";
  const xp = REWARD_XP.BILL_ON_TIME;
  const updated = {
    ...g,
    xpTotal: g.xpTotal + xp,
    xpByMember: {
      ...g.xpByMember,
      [who]: (g.xpByMember[who] || 0) + xp
    },
    onTimeBillKeys: [...g.onTimeBillKeys, key].slice(-250),
    recentEvents: appendEvent(g, who, `Paid On Time: ${bill.name}`, xp, todayIso)
  };
  return { gamification: updated, awardedXp: xp, onTime: true };
}

/**
 * Computes the visual "No-Spend Day" Punch Card for the trailing `days` ending on `todayIso`.
 * Excludes scheduled recurring bills (`linkedBillId`, `bill_pay`, or obligation-matched outflows).
 */
export function computeNoSpendPunchCard(transactions = [], obligations = [], todayIso = "2026-12-04", days = 14) {
  const spendByDay = new Map();
  (transactions || []).forEach((tx) => {
    const iso = String(tx.date || "").slice(0, 10);
    if (!iso) return;
    if (tx.linkedBillId || tx.source === "bill_pay") return;
    if (findMatchingObligationForTransaction(tx, obligations)) return;
    const amt = Math.abs(Number(tx.amount) || 0);
    if (amt <= 0) return;
    spendByDay.set(iso, roundCents((spendByDay.get(iso) || 0) + amt));
  });

  const cells = [];
  for (let i = days - 1; i >= 0; i--) {
    const iso = shiftIsoDate(todayIso, -i);
    const discretionarySpend = spendByDay.get(iso) || 0;
    const ms = parseIsoUtcDay(iso);
    const d = ms !== null ? new Date(ms) : new Date();
    const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
    cells.push({
      iso,
      dayNum: Number(iso.slice(8, 10)),
      weekday,
      isToday: iso === todayIso,
      discretionarySpend,
      isNoSpend: discretionarySpend === 0
    });
  }

  let currentNoSpendStreak = 0;
  for (let i = cells.length - 1; i >= 0; i--) {
    if (cells[i].isNoSpend) currentNoSpendStreak++;
    else break;
  }

  return {
    cells,
    noSpendCount: cells.filter((c) => c.isNoSpend).length,
    totalDays: cells.length,
    currentNoSpendStreak
  };
}
