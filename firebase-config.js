/**
 * Hicks Household Financial Command Center — Firebase & Google Auth Allowlist Configuration
 */
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBNROaQ3YcoQ_2rHWCuKhx0v-tW9ClTpFw",
  authDomain: "hicks-house-budget.firebaseapp.com",
  projectId: "hicks-house-budget",
  storageBucket: "hicks-house-budget.firebasestorage.app",
  messagingSenderId: "516188282426",
  appId: "1:516188282426:web:373f32c0f315cd681e5f03"
};

/**
 * Strict Household Google Account Allowlist -> Member Mapping
 * Only these two Gmail accounts may read/write household data; any other account is immediately signed out.
 */
export const ALLOWED_HOUSEHOLD_EMAILS = Object.freeze({
  "jessehicks80@gmail.com": "Jesse",
  "lauriejennifer2@gmail.com": "Laurie"
});

export const HOUSEHOLD_SETTINGS = {
  householdId: "hicks-household-greenfield",
  firebaseSdkBaseUrl: "https://www.gstatic.com/firebasejs/13.4.0",
  geminiModel: "gemini-3.5-flash-lite",
  appCheckRecaptchaSiteKey: "6Le2XT8uAAAAAATaqJdVO9yRjkGNJ4Bw82triHga",
  simplefinProxyUrl: "https://hicks-simplefin-relay.jesseh-a39.workers.dev",
  appVersion: "1.2.0"
};

export function isFirebaseConfigured() {
  return Boolean(
    FIREBASE_CONFIG &&
    typeof FIREBASE_CONFIG.apiKey === "string" &&
    FIREBASE_CONFIG.apiKey.trim().length > 10 &&
    typeof FIREBASE_CONFIG.projectId === "string" &&
    FIREBASE_CONFIG.projectId.trim().length > 2
  );
}

export function resolveHouseholdMemberByEmail(email) {
  const normalized = String(email || "").trim().toLowerCase();
  return ALLOWED_HOUSEHOLD_EMAILS[normalized] || null;
}

export function isAuthorizedHouseholdEmail(email) {
  return resolveHouseholdMemberByEmail(email) !== null;
}
