/**
 * Unified Local-First + Firebase Google Sign-In Allowlist Sync Adapter
 * - Authenticates strictly via GoogleAuthProvider (`signInWithPopup` on desktop with
 *   automatic `signInWithRedirect` + `getRedirectResult` fallback on mobile).
 * - Enforces household email allowlist (`jessehicks80@gmail.com` -> "Jesse",
 *   `lauriejennifer2@gmail.com` -> "Laurie").
 * - Immediately calls `signOut(auth)` if any other Google account signs in and surfaces
 *   an "Unauthorized Household Account" alert.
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

function isMobileBrowser() {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
}

export class HouseholdSyncAdapter {
  constructor(onRemoteStateChange, onStatusChange) {
    this.onRemoteStateChange = onRemoteStateChange;
    this.onStatusChange = onStatusChange;
    // 'local' | 'signed_out' | 'connecting' | 'firebase' | 'unauthorized' | 'error'
    this.mode = "local";
    this.authUser = null; // { uid, email, displayName, photoURL, member: 'Jesse' | 'Laurie' }
    this.unauthorizedEmail = null;
    this.lastError = null;
    this.fb = null;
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
  }

  loadLocalState() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (!raw) {
        const seed = createInitialHouseholdSeed();
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(seed));
        return seed;
      }
      return JSON.parse(raw);
    } catch {
      return createInitialHouseholdSeed();
    }
  }

  saveLocalState(state, markDirty = true) {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state));
      if (markDirty) localStorage.setItem(LOCAL_DIRTY_FLAG, "1");
      if (this.channel) this.channel.postMessage({ type: "STATE_UPDATED" });
    } catch (err) {
      console.warn("Local storage write warning:", err);
    }
  }

  hasLocalDataToMigrate() {
    return Boolean(localStorage.getItem(LOCAL_STORAGE_KEY));
  }

  resetLocalToSeed() {
    const seed = createInitialHouseholdSeed();
    this.saveLocalState(seed, false);
    localStorage.removeItem(LOCAL_DIRTY_FLAG);
    return seed;
  }

  _emitStatus(extra = {}) {
    if (this.onStatusChange) {
      this.onStatusChange({
        mode: this.mode,
        configured: isFirebaseConfigured(),
        householdId: HOUSEHOLD_SETTINGS.householdId,
        hasLocalData: this.hasLocalDataToMigrate(),
        authUser: this.authUser,
        unauthorizedEmail: this.unauthorizedEmail,
        lastError: this.lastError,
        ...extra
      });
    }
  }

  async _ensureFirebaseSdk() {
    if (this.fb) return this.fb;
    const base = HOUSEHOLD_SETTINGS.firebaseSdkBaseUrl;
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`${base}/firebase-app.js`),
      import(`${base}/firebase-auth.js`),
      import(`${base}/firebase-firestore.js`)
    ]);

    const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);
    const auth = authMod.getAuth(app);
    const db = fsMod.getFirestore(app);
    const householdRef = fsMod.doc(db, "households", HOUSEHOLD_SETTINGS.householdId);
    const googleProvider = new authMod.GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: "select_account" });

    this.fb = { appMod, authMod, fsMod, app, auth, db, householdRef, googleProvider };
    return this.fb;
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

      // Complete any pending mobile signInWithRedirect flow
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
      this.mode = "error";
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
      this._emitStatus();
      return;
    }

    const email = String(user.email || "").trim().toLowerCase();
    const mappedMember = resolveHouseholdMemberByEmail(email);

    // STRICT ALLOWLIST ENFORCEMENT: Immediately sign out any non-household Google account!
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

    // Authorized as Jesse or Laurie!
    this.unauthorizedEmail = null;
    this.lastError = null;
    this.authUser = {
      uid: user.uid,
      email,
      displayName: user.displayName || mappedMember,
      photoURL: user.photoURL || "",
      member: mappedMember
    };

    try {
      const rootSnap = await fsMod.getDoc(householdRef);
      if (!rootSnap.exists()) {
        const seedOrLocal = this.loadLocalState();
        await this.migrateStateToFirebase(seedOrLocal);
      }
      this._subscribeRealtime();
      this.mode = "firebase";
      this._emitStatus();
    } catch (err) {
      this.mode = "error";
      this._recordAuthError(err);
      this._emitStatus();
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

      try {
        await authMod.signInWithPopup(auth, googleProvider);
      } catch (popupErr) {
        const code = String(popupErr?.code || "");
        // Automatic fallback to signInWithRedirect on mobile browsers or if popups are blocked
        if (
          code === "auth/popup-blocked" ||
          code === "auth/operation-not-supported-in-this-environment" ||
          (isMobileBrowser() && code === "auth/cancelled-popup-request")
        ) {
          await authMod.signInWithRedirect(auth, googleProvider);
          return;
        }
        throw popupErr;
      }
    } catch (err) {
      const code = String(err?.code || "");
      if (code === "auth/popup-closed-by-user") {
        this.mode = this.authUser ? "firebase" : "signed_out";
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
      this.lastError = `Domain '${host}' is not yet in Firebase Authorized Domains. Open http://localhost:8788 locally (or add '${host}' in Firebase Console -> Authentication -> Settings -> Authorized domains).`;
    } else if (code.includes("operation-not-allowed") || code.includes("configuration-not-found")) {
      this.lastError = "Enable 'Google' provider in Firebase Console -> Build -> Authentication -> Sign-in method.";
    } else if (code.includes("permission-denied")) {
      this.lastError = "Firestore Security Rules rejected access. Verify you signed in as jessehicks80@gmail.com or lauriejennifer2@gmail.com and published firestore.rules.";
    } else {
      this.lastError = err?.message || "Google Sign-In error — running safely in Local-First Mode.";
    }
  }

  _subscribeRealtime() {
    this.disposeListeners();
    const { fsMod, db, householdRef } = this.fb;
    const hId = HOUSEHOLD_SETTINGS.householdId;
    const live = this.loadLocalState();

    this.unsubscribers.push(
      fsMod.onSnapshot(householdRef, (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          live.profile = data.profile || live.profile;
          this.saveLocalState(live, false);
          this.onRemoteStateChange({ ...live }, "firestore_profile");
        }
      })
    );

    this.unsubscribers.push(
      fsMod.onSnapshot(fsMod.collection(db, "households", hId, "obligations"), (qSnap) => {
        if (!qSnap.empty) {
          live.obligations = qSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          this.saveLocalState(live, false);
          this.onRemoteStateChange({ ...live }, "firestore_obligations");
        }
      })
    );

    this.unsubscribers.push(
      fsMod.onSnapshot(fsMod.collection(db, "households", hId, "billStatuses"), (qSnap) => {
        const map = {};
        qSnap.docs.forEach((d) => {
          map[d.id] = d.data();
        });
        live.billStatuses = map;
        this.saveLocalState(live, false);
        this.onRemoteStateChange({ ...live }, "firestore_billStatuses");
      })
    );

    this.unsubscribers.push(
      fsMod.onSnapshot(fsMod.collection(db, "households", hId, "transactions"), (qSnap) => {
        live.transactions = qSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        this.saveLocalState(live, false);
        this.onRemoteStateChange({ ...live }, "firestore_transactions");
      })
    );
  }

  async persistStateChange(nextState, patch = null) {
    this.saveLocalState(nextState, this.mode !== "firebase");
    if (this.mode !== "firebase" || !this.fb || !this.authUser) return;

    const { fsMod, db, householdRef } = this.fb;
    const hId = HOUSEHOLD_SETTINGS.householdId;

    try {
      if (!patch || patch.type === "full") {
        await this.migrateStateToFirebase(nextState);
        return;
      }

      if (patch.type === "profile") {
        await fsMod.setDoc(
          householdRef,
          {
            profile: nextState.profile,
            updatedAt: new Date().toISOString(),
            updatedByEmail: this.authUser.email
          },
          { merge: true }
        );
      } else if (patch.type === "obligation" && patch.item) {
        await fsMod.setDoc(fsMod.doc(db, "households", hId, "obligations", patch.item.id), patch.item);
      } else if (patch.type === "billStatus" && patch.key) {
        const ref = fsMod.doc(db, "households", hId, "billStatuses", patch.key);
        if (patch.item) await fsMod.setDoc(ref, patch.item);
        else await fsMod.deleteDoc(ref);
      } else if (patch.type === "transaction" && patch.item) {
        await fsMod.setDoc(fsMod.doc(db, "households", hId, "transactions", patch.item.id), patch.item);
      } else if (patch.type === "deleteTransaction" && patch.id) {
        await fsMod.deleteDoc(fsMod.doc(db, "households", hId, "transactions", patch.id));
      } else if (patch.type === "batchTransactions" && Array.isArray(patch.items)) {
        const batch = fsMod.writeBatch(db);
        patch.items.forEach((tx) => {
          batch.set(fsMod.doc(db, "households", hId, "transactions", tx.id), tx);
        });
        await batch.commit();
      }
    } catch (err) {
      console.error("Firestore sync write error (cached locally):", err);
    }
  }

  async migrateStateToFirebase(stateToUpload) {
    if (!this.fb || !this.authUser) {
      throw new Error("Sign in with Google (Jesse or Laurie) before migrating data to Firestore.");
    }
    const { fsMod, db, householdRef } = this.fb;
    const hId = HOUSEHOLD_SETTINGS.householdId;
    const batch = fsMod.writeBatch(db);

    batch.set(
      householdRef,
      {
        profile: stateToUpload.profile,
        updatedAt: new Date().toISOString(),
        updatedByEmail: this.authUser.email
      },
      { merge: true }
    );

    for (const ob of stateToUpload.obligations || []) {
      batch.set(fsMod.doc(db, "households", hId, "obligations", ob.id), ob);
    }
    for (const [k, status] of Object.entries(stateToUpload.billStatuses || {})) {
      batch.set(fsMod.doc(db, "households", hId, "billStatuses", k), status);
    }
    for (const tx of stateToUpload.transactions || []) {
      batch.set(fsMod.doc(db, "households", hId, "transactions", tx.id), tx);
    }

    await batch.commit();
    localStorage.removeItem(LOCAL_DIRTY_FLAG);
    return true;
  }

  disposeListeners() {
    this.unsubscribers.forEach((u) => {
      try { u(); } catch { /* noop */ }
    });
    this.unsubscribers = [];
  }
}
