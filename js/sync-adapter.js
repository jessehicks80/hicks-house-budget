/**
 * Unified Local-First + Firebase Google Sign-In Allowlist Sync Adapter
 * - Pre-warms Firebase v11 SDK + enables IndexedDB `persistentLocalCache` across tabs
 * - Strict Google Sign-In allowlist (`jessehicks80@gmail.com` -> "Jesse", `lauriejennifer2@gmail.com` -> "Laurie")
 * - Protects unsynced offline local edits (`LOCAL_DIRTY_FLAG`) on sign-in
 * - Uses dot-notation field updates (`profile.*`) & atomic `writeBatch` operations
 */

import {
  FIREBASE_CONFIG,
  HOUSEHOLD_SETTINGS,
  isFirebaseConfigured,
  resolveHouseholdMemberByEmail
} from "../firebase-config.js";
import { createInitialHouseholdSeed } from "./seed-data.js";

const LOCAL_STORAGE_KEY = "hicks_household_budget_v1";
const LOCAL_DIRTY_FLAG = "hicks_household_has_local_edits_v1";

/**
 * Recursively strips `undefined` values and coerces non-finite numbers (`NaN`/`Infinity`)
 * to `0` so Firestore never throws `invalid-argument` or internal assertion errors.
 */
function sanitizeForFirestore(val) {
  if (val === undefined) return null;
  if (val === null) return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map((item) => (item === undefined ? null : sanitizeForFirestore(item)));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v === undefined) continue;
    out[k] = sanitizeForFirestore(v);
  }
  return out;
}

async function commitChunkedOps(fsMod, db, opBuilders, chunkSize = 350) {
  for (let i = 0; i < opBuilders.length; i += chunkSize) {
    const batch = fsMod.writeBatch(db);
    const slice = opBuilders.slice(i, i + chunkSize);
    slice.forEach((fn) => fn(batch));
    await batch.commit();
  }
}

export class HouseholdSyncAdapter {
  constructor(onRemoteStateChange, onStatusChange) {
    this.onRemoteStateChange = onRemoteStateChange;
    this.onStatusChange = onStatusChange;
    // 'local' | 'signed_out' | 'connecting' | 'firebase' | 'offline_cached' | 'unauthorized' | 'error'
    this.mode = "local";
    this.authUser = null;
    this.unauthorizedEmail = null;
    this.lastError = null;
    this.pendingWriteWarning = null;
    this.localStorageError = null;
    this.lastCloudReadAt = null;
    this.lastCloudWriteAt = null;
    this.lastCloudReadBalances = null;
    this.lastCloudWriteBalances = null;
    this.localStorageBytes = 0;
    this._writeQueue = Promise.resolve();
    this._writeSeq = 0;
    this._latestCompletedWriteSeq = 0;
    this._hasFailedWrite = false;
    this._initialCloudSyncDone = false;
    this._cloudReadyWaiters = [];
    this._memoryState = null;
    this._hasUnsyncedMemoryEdits = false;
    this.originStorageInfo = null;
    this.fb = null;
    this._sdkPromise = null;
    this.authUnsubscribe = null;
    this.unsubscribers = [];
    this.channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("hicks_budget_sync") : null;

    if (this.channel) {
      this.channel.onmessage = (ev) => {
        if (ev.data?.type === "STATE_UPDATED" && this.mode !== "firebase") {
          const loaded = this.loadLocalState();
          if (loaded) this.onRemoteStateChange(loaded, "broadcast");
        }
      };
    }

    if (typeof window !== "undefined") {
      window.addEventListener("online", async () => {
        if (this.authUser && (this.mode === "offline_cached" || this.mode === "error")) {
          this.lastError = null;
          this.mode = "firebase";
          if (this.hasUnsyncedLocalEdits()) {
            try {
              const localSnap = this.loadLocalState();
              await this.migrateStateToFirebase(localSnap, false);
            } catch { /* keep dirty flag for next retry */ }
          }
          this._subscribeRealtime();
          this._emitStatus();
        }
      });
      window.addEventListener("offline", () => {
        if (this.mode === "firebase") {
          this.mode = "offline_cached";
          this._emitStatus();
        }
      });
    }
  }

  _scanLocalStorageUsage() {
    try {
      if (typeof localStorage === "undefined") return null;
      let totalChars = 0;
      let topKey = "";
      let topChars = 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const v = localStorage.getItem(k) || "";
        const sz = k.length + v.length;
        totalChars += sz;
        if (sz > topChars) {
          topChars = sz;
          topKey = k;
        }
      }
      return {
        totalKb: Math.round((totalChars * 2) / 1024),
        topKey,
        topKb: Math.round((topChars * 2) / 1024),
        keyCount: localStorage.length
      };
    } catch {
      return null;
    }
  }

  _cloneLiveState(state) {
    if (!state) return null;
    return {
      ...state,
      profile: state.profile ? { ...state.profile } : {},
      obligations: Array.isArray(state.obligations) ? [...state.obligations] : [],
      billStatuses: state.billStatuses ? { ...state.billStatuses } : {},
      transactions: Array.isArray(state.transactions) ? [...state.transactions] : []
    };
  }

  loadLocalState(forceFromStorage = false) {
    if (!forceFromStorage && this._memoryState) {
      return this._cloneLiveState(this._memoryState);
    }
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (!raw) {
        const seed = createInitialHouseholdSeed();
        this._memoryState = seed;
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(seed));
        } catch { /* ignore */ }
        return this._cloneLiveState(seed);
      }
      const parsed = JSON.parse(raw);
      this._memoryState = parsed;
      return this._cloneLiveState(parsed);
    } catch {
      const seed = createInitialHouseholdSeed();
      this._memoryState = seed;
      return this._cloneLiveState(seed);
    }
  }

  _summarizeBalances(profile) {
    const accounts = Array.isArray(profile?.bankAccounts) ? profile.bankAccounts : [];
    const pick = (id, type) => {
      const a = accounts.find((x) => x.id === id || x.type === type);
      return a ? Number(a.balance || 0) : 0;
    };
    return {
      checking: pick("acct-checking", "checking"),
      savings: pick("acct-savings", "savings"),
      growth: pick("acct-growth", "growth"),
      updatedAt: profile?.updatedAt || null
    };
  }

  _markInitialCloudSyncDone() {
    if (this._initialCloudSyncDone) return;
    this._initialCloudSyncDone = true;
    const waiters = this._cloudReadyWaiters.splice(0);
    waiters.forEach((fn) => {
      try { fn(); } catch { /* noop */ }
    });
  }

  waitForInitialCloudSync(timeoutMs = 6000) {
    if (this._initialCloudSyncDone || !isFirebaseConfigured()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      this._cloudReadyWaiters.push(done);
      setTimeout(done, timeoutMs);
    });
  }

  saveLocalState(state, markDirty = true) {
    // ALWAYS update in-memory canonical state FIRST so onSnapshot merges NEVER revert
    // to stale localStorage data if browser storage is full or disabled!
    this._memoryState = state;
    if (markDirty) {
      this._hasUnsyncedMemoryEdits = true;
      try { localStorage.setItem(LOCAL_DIRTY_FLAG, "1"); } catch { /* ignore */ }
    }
    try {
      const serialized = JSON.stringify(state);
      this.localStorageBytes = serialized.length;
      localStorage.setItem(LOCAL_STORAGE_KEY, serialized);
      this.localStorageError = null;
      this.originStorageInfo = this._scanLocalStorageUsage();
      if (this.channel) this.channel.postMessage({ type: "STATE_UPDATED" });
    } catch (err) {
      this.originStorageInfo = this._scanLocalStorageUsage();
      // Fallback: try saving a compact local cache without large base64 avatar images
      let compactSaved = false;
      try {
        const compactState = {
          ...state,
          profile: {
            ...(state.profile || {}),
            gamification: state.profile?.gamification
              ? { ...state.profile.gamification, avatarByMember: { Jesse: null, Laurie: null } }
              : undefined
          }
        };
        const compactJson = JSON.stringify(compactState);
        localStorage.setItem(LOCAL_STORAGE_KEY, compactJson);
        this.localStorageBytes = compactJson.length;
        compactSaved = true;
      } catch { /* ignore */ }

      const topNote = this.originStorageInfo?.topKey
        ? ` (largest key: ${this.originStorageInfo.topKey} ~${this.originStorageInfo.topKb} KB; origin total ~${this.originStorageInfo.totalKb} KB)`
        : "";
      this.localStorageError = compactSaved
        ? `Local cache tight — saved compact offline copy (cloud sync is unaffected)${topNote}.`
        : `Local browser storage is full (${err?.name || "QuotaExceededError"})${topNote}. Live cloud sync still works in memory.`;
      console.warn("Local storage write warning:", err);
    }
  }

  hasUnsyncedLocalEdits() {
    if (this._hasUnsyncedMemoryEdits) return true;
    try {
      return localStorage.getItem(LOCAL_DIRTY_FLAG) === "1";
    } catch {
      return false;
    }
  }

  clearDirtyFlag() {
    this._hasUnsyncedMemoryEdits = false;
    try { localStorage.removeItem(LOCAL_DIRTY_FLAG); } catch { /* ignore */ }
  }

  clearAppLocalCacheOnly() {
    this._hasUnsyncedMemoryEdits = false;
    this.localStorageError = null;
    try {
      localStorage.removeItem(LOCAL_STORAGE_KEY);
      localStorage.removeItem(LOCAL_DIRTY_FLAG);
    } catch { /* ignore */ }
    this.originStorageInfo = this._scanLocalStorageUsage();
    this._emitStatus();
  }

  hasLocalDataToMigrate() {
    if (this._memoryState) return true;
    try {
      return Boolean(localStorage.getItem(LOCAL_STORAGE_KEY));
    } catch {
      return false;
    }
  }

  resetLocalToSeed() {
    const seed = createInitialHouseholdSeed();
    this.saveLocalState(seed, false);
    this.clearDirtyFlag();
    return seed;
  }

  _emitStatus(extra = {}) {
    if (this.onStatusChange) {
      this.onStatusChange({
        mode: this.mode,
        configured: isFirebaseConfigured(),
        householdId: HOUSEHOLD_SETTINGS.householdId,
        hasLocalData: this.hasLocalDataToMigrate(),
        hasUnsyncedEdits: this.hasUnsyncedLocalEdits(),
        authUser: this.authUser,
        unauthorizedEmail: this.unauthorizedEmail,
        lastError: this.lastError,
        pendingWriteWarning: this.pendingWriteWarning,
        localStorageError: this.localStorageError,
        localStorageBytes: this.localStorageBytes,
        originStorageInfo: this.originStorageInfo,
        lastCloudReadAt: this.lastCloudReadAt,
        lastCloudWriteAt: this.lastCloudWriteAt,
        lastCloudReadBalances: this.lastCloudReadBalances,
        lastCloudWriteBalances: this.lastCloudWriteBalances,
        ...extra
      });
    }
  }

  async _ensureFirebaseSdk() {
    if (this.fb) return this.fb;
    if (this._sdkPromise) return this._sdkPromise;

    this._sdkPromise = (async () => {
      const base = HOUSEHOLD_SETTINGS.firebaseSdkBaseUrl;
      const [appMod, authMod, fsMod, aiMod, appCheckMod] = await Promise.all([
        import(`${base}/firebase-app.js`),
        import(`${base}/firebase-auth.js`),
        import(`${base}/firebase-firestore.js`),
        import(`${base}/firebase-ai.js`).catch(() => null),
        import(`${base}/firebase-app-check.js`).catch(() => null)
      ]);

      const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);

      if (appCheckMod && HOUSEHOLD_SETTINGS.appCheckRecaptchaSiteKey) {
        try {
          appCheckMod.initializeAppCheck(app, {
            provider: new appCheckMod.ReCaptchaEnterpriseProvider(HOUSEHOLD_SETTINGS.appCheckRecaptchaSiteKey),
            isTokenAutoRefreshEnabled: true
          });
        } catch (err) {
          console.warn("App Check initialization warning:", err);
        }
      }

      const auth = authMod.getAuth(app);

      // One-time cleanup of any corrupted Firestore IndexedDB cache created by
      // persistentMultipleTabManager (prevents FIRESTORE 13.4.0 INTERNAL ASSERTION FAILED).
      try {
        if (
          typeof indexedDB !== "undefined" &&
          typeof localStorage !== "undefined" &&
          localStorage.getItem("hicks_cleared_fs_idb_v34") !== "1"
        ) {
          localStorage.setItem("hicks_cleared_fs_idb_v34", "1");
          if (typeof indexedDB.databases === "function") {
            const dbs = await indexedDB.databases();
            for (const info of dbs) {
              if (info?.name && info.name.startsWith("firestore/")) {
                indexedDB.deleteDatabase(info.name);
              }
            }
          }
        }
      } catch { /* ignore */ }

      // Use memoryLocalCache + ignoreUndefinedProperties — localStorage handles instant offline boot
      // without Firestore 13.4.0 persistentMultipleTabManager state-assertion crashes.
      let db;
      try {
        if (fsMod.initializeFirestore && fsMod.memoryLocalCache) {
          db = fsMod.initializeFirestore(app, {
            ignoreUndefinedProperties: true,
            localCache: fsMod.memoryLocalCache()
          });
        } else {
          db = fsMod.getFirestore(app);
        }
      } catch {
        db = fsMod.getFirestore(app);
      }

      const householdRef = fsMod.doc(db, "households", HOUSEHOLD_SETTINGS.householdId);
      const googleProvider = new authMod.GoogleAuthProvider();
      googleProvider.setCustomParameters({ prompt: "select_account" });

      this.fb = { appMod, authMod, fsMod, aiMod, app, auth, db, householdRef, googleProvider };
      return this.fb;
    })();

    try {
      return await this._sdkPromise;
    } catch (err) {
      this._sdkPromise = null;
      throw err;
    }
  }

  async init() {
    const initialLocal = this.loadLocalState();
    this.onRemoteStateChange(initialLocal, "local_boot");

    if (!isFirebaseConfigured()) {
      this.mode = "local";
      this._emitStatus();
      return;
    }

    this.mode = "connecting";
    this._emitStatus();

    try {
      const { authMod, auth } = await this._ensureFirebaseSdk();

      try {
        await authMod.getRedirectResult(auth);
      } catch (redirErr) {
        this._recordAuthError(redirErr);
      }

      if (this.authUnsubscribe) this.authUnsubscribe();
      this.authUnsubscribe = authMod.onAuthStateChanged(auth, async (user) => {
        await this._handleAuthUserChange(user);
      });
    } catch (err) {
      this.mode = typeof navigator !== "undefined" && !navigator.onLine ? "offline_cached" : "error";
      this._recordAuthError(err);
      this._emitStatus();
    }
  }

  async _handleAuthUserChange(user) {
    const { authMod, fsMod, auth, householdRef } = this.fb;

    if (!user) {
      this.disposeListeners();
      this.authUser = null;
      if (this.mode !== "unauthorized") {
        this.mode = "signed_out";
      }
      this._markInitialCloudSyncDone();
      this._emitStatus();
      return;
    }

    const email = String(user.email || "").trim().toLowerCase();
    const mappedMember = resolveHouseholdMemberByEmail(email);

    if (!mappedMember) {
      this.disposeListeners();
      this.authUser = null;
      this.unauthorizedEmail = user.email || "Unknown Google Account";
      this.mode = "unauthorized";
      this.lastError = `Unauthorized Household Account (${this.unauthorizedEmail}). Access is restricted strictly to jessehicks80@gmail.com and lauriejennifer2@gmail.com.`;
      try {
        await authMod.signOut(auth);
      } catch { /* ignore */ }
      this._emitStatus();
      return;
    }

    this.unauthorizedEmail = null;
    this.lastError = null;
    this.authUser = {
      uid: user.uid,
      email,
      displayName: user.displayName || mappedMember,
      photoURL: user.photoURL || "",
      member: mappedMember
    };

    // Always bind real-time listeners first (served immediately from IndexedDB persistentLocalCache even offline!)
    // If local edits are unsynced from a prior session, flush them to Firestore FIRST before letting remote snapshots overwrite!
    const wasDirtyOffline = this.hasUnsyncedLocalEdits();
    this.mode = typeof navigator !== "undefined" && !navigator.onLine ? "offline_cached" : "firebase";
    if (!wasDirtyOffline) {
      this._subscribeRealtime();
    }
    this._emitStatus();

    try {
      const localSnapshot = this.loadLocalState();
      const rootSnap = fsMod.getDocFromServer
        ? await fsMod.getDocFromServer(householdRef).catch(() => fsMod.getDoc(householdRef))
        : await fsMod.getDoc(householdRef);

      if (!rootSnap.exists()) {
        await this.migrateStateToFirebase(localSnapshot, false);
      } else {
        const remoteData = rootSnap.data() || {};
        this.lastCloudReadAt = new Date().toISOString();
        this.lastCloudReadBalances = this._summarizeBalances(remoteData.profile);

        if (wasDirtyOffline) {
          const localUpdatedAt = String(localSnapshot?.profile?.updatedAt || "");
          const remoteUpdatedAt = String(remoteData?.profile?.updatedAt || "");
          const remoteIsStrictlyNewer =
            remoteUpdatedAt && localUpdatedAt && remoteUpdatedAt > localUpdatedAt;

          if (remoteIsStrictlyNewer) {
            // Protect newer cloud state from being clobbered by a stale local dirty flag
            console.warn("Skipping stale offline flush because Firestore is newer:", {
              localUpdatedAt,
              remoteUpdatedAt
            });
            this.clearDirtyFlag();
            const merged = { ...localSnapshot, profile: { ...localSnapshot.profile, ...(remoteData.profile || {}) } };
            this.saveLocalState(merged, false);
            this.onRemoteStateChange(merged, "firestore_profile");
          } else {
            await this.migrateStateToFirebase(localSnapshot, false);
          }
        }
      }
      if (wasDirtyOffline) {
        this._subscribeRealtime();
      }
    } catch (err) {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        this.mode = "offline_cached";
      } else {
        this._recordAuthError(err);
      }
      this._subscribeRealtime();
      this._emitStatus();
    } finally {
      this._markInitialCloudSyncDone();
    }
  }

  async signInWithGoogle(preferRedirect = false) {
    this.lastError = null;
    this.unauthorizedEmail = null;
    this.mode = "connecting";
    this._emitStatus();

    try {
      const { authMod, auth, googleProvider } = await this._ensureFirebaseSdk();

      if (preferRedirect) {
        await authMod.signInWithRedirect(auth, googleProvider);
        return;
      }

      await authMod.signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = String(err?.code || "");
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        this.mode = this.authUser ? "firebase" : "signed_out";
        this._emitStatus();
        return;
      }
      if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
        this.lastError = "Popup was blocked by the browser. Allow popups for this site or tap 'Fallback Redirect Sign-In' below.";
        this.mode = "signed_out";
        this._emitStatus();
        return;
      }
      this.mode = "error";
      this._recordAuthError(err);
      this._emitStatus();
    }
  }

  async signOutHousehold() {
    if (!this.fb) return;
    this.disposeListeners();
    this.authUser = null;
    this.unauthorizedEmail = null;
    this.lastError = null;
    this.mode = "signed_out";
    await this.fb.authMod.signOut(this.fb.auth);
    this._emitStatus();
  }

  _recordAuthError(err) {
    const code = String(err?.code || err?.message || "");
    if (code.includes("unauthorized-domain")) {
      const host = typeof location !== "undefined" ? location.hostname : "this domain";
      this.lastError = `Domain '${host}' is not yet in Firebase Authorized Domains. Add '${host}' in Firebase Console -> Authentication -> Settings -> Authorized domains.`;
    } else if (code.includes("operation-not-allowed") || code.includes("configuration-not-found")) {
      this.lastError = "Enable 'Google' provider in Firebase Console -> Build -> Authentication -> Sign-in method.";
    } else if (code.includes("permission-denied")) {
      this.lastError = "Firestore Security Rules rejected access. Verify you signed in as jessehicks80@gmail.com or lauriejennifer2@gmail.com and published firestore.rules.";
    } else {
      this.lastError = err?.message || "Sync notice — edits remain safely cached on this device.";
    }
  }

  _subscribeRealtime() {
    this.disposeListeners();
    if (!this.fb) return;
    const { fsMod, db, householdRef } = this.fb;
    const hId = HOUSEHOLD_SETTINGS.householdId;

    const onSnapErr = (err) => {
      console.warn("Firestore listener warning:", err?.message || err);
      this._recordAuthError(err);
      this._emitStatus();
    };

    this.unsubscribers.push(
      fsMod.onSnapshot(
        householdRef,
        (snap) => {
          if (this.hasUnsyncedLocalEdits()) return;
          if (snap.exists()) {
            const live = this.loadLocalState();
            const data = snap.data();
            this.lastCloudReadAt = new Date().toISOString();
            this.lastCloudReadBalances = this._summarizeBalances(data.profile);
            live.profile = { ...live.profile, ...(data.profile || {}) };
            this.saveLocalState(live, false);
            this.onRemoteStateChange({ ...live }, "firestore_profile");
            this._emitStatus();
          }
        },
        onSnapErr
      )
    );

    this.unsubscribers.push(
      fsMod.onSnapshot(
        fsMod.collection(db, "households", hId, "obligations"),
        (qSnap) => {
          if (this.hasUnsyncedLocalEdits()) return;
          const live = this.loadLocalState();
          if (qSnap.empty && (live.obligations || []).length > 0 && qSnap.metadata?.fromCache) {
            return;
          }
          live.obligations = qSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          this.saveLocalState(live, false);
          this.onRemoteStateChange({ ...live }, "firestore_obligations");
        },
        onSnapErr
      )
    );

    this.unsubscribers.push(
      fsMod.onSnapshot(
        fsMod.collection(db, "households", hId, "billStatuses"),
        (qSnap) => {
          if (this.hasUnsyncedLocalEdits()) return;
          const live = this.loadLocalState();
          const map = {};
          qSnap.docs.forEach((d) => {
            map[d.id] = d.data();
          });
          if (Object.keys(map).length === 0 && Object.keys(live.billStatuses || {}).length > 0 && qSnap.metadata?.fromCache) {
            return;
          }
          live.billStatuses = map;
          this.saveLocalState(live, false);
          this.onRemoteStateChange({ ...live }, "firestore_billStatuses");
        },
        onSnapErr
      )
    );

    this.unsubscribers.push(
      fsMod.onSnapshot(
        fsMod.collection(db, "households", hId, "transactions"),
        (qSnap) => {
          if (this.hasUnsyncedLocalEdits()) return;
          const live = this.loadLocalState();
          if (qSnap.empty && (live.transactions || []).length > 0 && qSnap.metadata?.fromCache) {
            return;
          }
          live.transactions = qSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          this.saveLocalState(live, false);
          this.onRemoteStateChange({ ...live }, "firestore_transactions");
        },
        onSnapErr
      )
    );
  }

  async persistStateChange(nextState, patch = null) {
    const isConnected = (this.mode === "firebase" || this.mode === "offline_cached") && this.fb && this.authUser;
    this.saveLocalState(nextState, true);
    if (!isConnected) return;

    const mySeq = ++this._writeSeq;
    const { fsMod, db, householdRef } = this.fb;
    const hId = HOUSEHOLD_SETTINGS.householdId;
    const shouldVerifyProfileReadback =
      !patch ||
      patch.type === "full" ||
      patch.type === "profile" ||
      (patch.type === "profileField" && patch.field === "bankAccounts") ||
      (patch.type === "atomicBatch" && Array.isArray(patch.ops) && patch.ops.some((op) => op.kind === "profileFields"));

    const runWrite = async () => {
      try {
        if (!patch || patch.type === "full") {
          await this.migrateStateToFirebase(nextState, true);
          this._latestCompletedWriteSeq = Math.max(this._latestCompletedWriteSeq, mySeq);
          return;
        }

        if (patch.type === "profileField" && patch.field) {
          const cleanVal = sanitizeForFirestore(patch.value);
          const nowIso = new Date().toISOString();
          try {
            await fsMod.updateDoc(householdRef, {
              [`profile.${patch.field}`]: cleanVal,
              "profile.updatedAt": nowIso,
              updatedAt: nowIso,
              updatedByEmail: this.authUser.email
            });
          } catch {
            await fsMod.setDoc(
              householdRef,
              sanitizeForFirestore({
                profile: nextState.profile,
                updatedAt: nowIso,
                updatedByEmail: this.authUser.email
              }),
              { merge: true }
            );
          }
        } else if (patch.type === "profile") {
          await fsMod.setDoc(
            householdRef,
            sanitizeForFirestore({
              profile: nextState.profile,
              updatedAt: new Date().toISOString(),
              updatedByEmail: this.authUser.email
            }),
            { merge: true }
          );
        } else if (patch.type === "obligation" && patch.item) {
          await fsMod.setDoc(fsMod.doc(db, "households", hId, "obligations", patch.item.id), sanitizeForFirestore(patch.item));
        } else if (patch.type === "deleteObligation" && patch.id) {
          await fsMod.deleteDoc(fsMod.doc(db, "households", hId, "obligations", patch.id));
        } else if (patch.type === "billStatus" && patch.key) {
          const ref = fsMod.doc(db, "households", hId, "billStatuses", patch.key);
          if (patch.item) await fsMod.setDoc(ref, sanitizeForFirestore(patch.item));
          else await fsMod.deleteDoc(ref);
        } else if (patch.type === "transaction" && patch.item) {
          await fsMod.setDoc(fsMod.doc(db, "households", hId, "transactions", patch.item.id), sanitizeForFirestore(patch.item));
        } else if (patch.type === "deleteTransaction" && patch.id) {
          await fsMod.deleteDoc(fsMod.doc(db, "households", hId, "transactions", patch.id));
        } else if (patch.type === "atomicBatch" && Array.isArray(patch.ops)) {
          const builders = [];
          patch.ops.forEach((op) => {
            if (op.kind === "profileFields") {
              const payload = sanitizeForFirestore({
                profile: nextState.profile,
                updatedAt: new Date().toISOString(),
                updatedByEmail: this.authUser.email
              });
              builders.push((b) => b.set(householdRef, payload, { merge: true }));
            } else if (op.kind === "setObligation") {
              const data = sanitizeForFirestore(op.item);
              builders.push((b) => b.set(fsMod.doc(db, "households", hId, "obligations", op.item.id), data));
            } else if (op.kind === "deleteObligation") {
              builders.push((b) => b.delete(fsMod.doc(db, "households", hId, "obligations", op.id)));
            } else if (op.kind === "setBillStatus") {
              const data = sanitizeForFirestore(op.item);
              builders.push((b) => b.set(fsMod.doc(db, "households", hId, "billStatuses", op.key), data));
            } else if (op.kind === "deleteBillStatus") {
              builders.push((b) => b.delete(fsMod.doc(db, "households", hId, "billStatuses", op.key)));
            } else if (op.kind === "setTransaction") {
              const data = sanitizeForFirestore(op.item);
              builders.push((b) => b.set(fsMod.doc(db, "households", hId, "transactions", op.item.id), data));
            } else if (op.kind === "deleteTransaction") {
              builders.push((b) => b.delete(fsMod.doc(db, "households", hId, "transactions", op.id)));
            }
          });
          await commitChunkedOps(fsMod, db, builders);
        }

        if (shouldVerifyProfileReadback) {
          this.lastCloudWriteAt = new Date().toISOString();
          this.lastCloudWriteBalances = this._summarizeBalances(nextState.profile);
          if (fsMod.getDocFromServer) {
            try {
              const serverSnap = await fsMod.getDocFromServer(householdRef);
              if (serverSnap.exists()) {
                this.lastCloudReadAt = new Date().toISOString();
                this.lastCloudReadBalances = this._summarizeBalances(serverSnap.data()?.profile);
              }
            } catch { /* ignore readback network hiccup */ }
          }
        }

        this.pendingWriteWarning = null;
        this._latestCompletedWriteSeq = Math.max(this._latestCompletedWriteSeq, mySeq);
        if (!this._hasFailedWrite && this._latestCompletedWriteSeq >= this._writeSeq) {
          this.clearDirtyFlag();
        }
        this._emitStatus();
      } catch (err) {
        this._hasFailedWrite = true;
        this.saveLocalState(nextState, true);
        const code = String(err?.code || err?.message || "sync-error");
        this.pendingWriteWarning = `Cloud save failed (${code.slice(0, 72)}) — saved locally on this device.`;
        this._emitStatus();
        console.warn("Firestore sync write queued locally:", err);
      }
    };

    const nextInQueue = this._writeQueue.then(runWrite, runWrite);
    this._writeQueue = nextInQueue;
    await nextInQueue;
  }

  async migrateStateToFirebase(stateToUpload, reconcileDeletions = false) {
    if (!this.fb || !this.authUser) {
      throw new Error("Sign in with Google (Jesse or Laurie) before migrating data to Firestore.");
    }
    const { fsMod, db, householdRef } = this.fb;
    const hId = HOUSEHOLD_SETTINGS.householdId;
    const builders = [];
    const rootPayload = sanitizeForFirestore({
      profile: stateToUpload.profile,
      updatedAt: new Date().toISOString(),
      updatedByEmail: this.authUser.email
    });
    builders.push((b) => b.set(householdRef, rootPayload, { merge: true }));

    const localObIds = new Set((stateToUpload.obligations || []).map((o) => o.id));
    for (const ob of stateToUpload.obligations || []) {
      const data = sanitizeForFirestore(ob);
      builders.push((b) => b.set(fsMod.doc(db, "households", hId, "obligations", ob.id), data));
    }

    const localStatusKeys = new Set(Object.keys(stateToUpload.billStatuses || {}));
    for (const [k, status] of Object.entries(stateToUpload.billStatuses || {})) {
      const data = sanitizeForFirestore(status);
      builders.push((b) => b.set(fsMod.doc(db, "households", hId, "billStatuses", k), data));
    }

    const localTxIds = new Set((stateToUpload.transactions || []).map((t) => t.id));
    for (const tx of stateToUpload.transactions || []) {
      const data = sanitizeForFirestore(tx);
      builders.push((b) => b.set(fsMod.doc(db, "households", hId, "transactions", tx.id), data));
    }

    if (reconcileDeletions) {
      const [cloudObs, cloudStatuses, cloudTxs] = await Promise.all([
        fsMod.getDocs(fsMod.collection(db, "households", hId, "obligations")),
        fsMod.getDocs(fsMod.collection(db, "households", hId, "billStatuses")),
        fsMod.getDocs(fsMod.collection(db, "households", hId, "transactions"))
      ]);
      cloudObs.docs.forEach((d) => { if (!localObIds.has(d.id)) builders.push((b) => b.delete(d.ref)); });
      cloudStatuses.docs.forEach((d) => { if (!localStatusKeys.has(d.id)) builders.push((b) => b.delete(d.ref)); });
      cloudTxs.docs.forEach((d) => { if (!localTxIds.has(d.id)) builders.push((b) => b.delete(d.ref)); });
    }

    await commitChunkedOps(fsMod, db, builders);
    this.lastCloudWriteAt = new Date().toISOString();
    this.lastCloudWriteBalances = this._summarizeBalances(stateToUpload.profile);
    if (fsMod.getDocFromServer) {
      try {
        const serverSnap = await fsMod.getDocFromServer(householdRef);
        if (serverSnap.exists()) {
          this.lastCloudReadAt = new Date().toISOString();
          this.lastCloudReadBalances = this._summarizeBalances(serverSnap.data()?.profile);
        }
      } catch { /* ignore readback network hiccup */ }
    }
    this.pendingWriteWarning = null;
    this._hasFailedWrite = false;
    this.clearDirtyFlag();
    this._emitStatus();
    return true;
  }

  async askGemini(prompt, systemInstruction = "") {
    if (!isFirebaseConfigured()) {
      throw new Error("Firebase is not configured.");
    }
    if (!this.authUser) {
      throw new Error("Sign in with Google (Jesse or Laurie) to use Gemini AI.");
    }
    const fb = await this._ensureFirebaseSdk();
    if (!fb?.aiMod) {
      throw new Error("Firebase AI Logic SDK failed to load. Check your connection and refresh.");
    }
    const { getAI, getGenerativeModel, GoogleAIBackend } = fb.aiMod;
    const ai = getAI(fb.app, { backend: new GoogleAIBackend() });
    const model = getGenerativeModel(ai, {
      model: HOUSEHOLD_SETTINGS.geminiModel || "gemini-3.5-flash-lite",
      ...(systemInstruction ? { systemInstruction } : {})
    });
    const result = await model.generateContent(prompt);
    return result.response.text();
  }

  async fetchSimplefinAccounts(proxyUrl, days = 14) {
    const cleanUrl = String(proxyUrl || "").trim().replace(/\/+$/, "");
    if (!cleanUrl) {
      throw new Error("Enter your SimpleFIN Cloudflare Worker URL first.");
    }
    if (!this.authUser || !this.fb?.auth?.currentUser) {
      throw new Error("Sign in with Google (Jesse or Laurie) to sync live bank balances.");
    }
    const idToken = await this.fb.auth.currentUser.getIdToken();
    const res = await fetch(`${cleanUrl}?days=${encodeURIComponent(String(days))}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${idToken}`
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `SimpleFIN relay returned HTTP ${res.status}`);
    }
    return data;
  }

  disposeListeners() {
    this.unsubscribers.forEach((u) => {
      try { u(); } catch { /* noop */ }
    });
    this.unsubscribers = [];
  }
}
