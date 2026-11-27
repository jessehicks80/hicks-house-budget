# Hicks Household Financial Command Center

A responsive, real-time synced Progressive Web App (PWA) built for **Jesse & Laurie Hicks** (Greenfield, IN) to manage unified household cash flow, recurring bills, sinking funds, mortgage amortization, pet consumption run-rates, and bank CSV imports across desktop, Jesse's **Samsung Galaxy S25 Ultra**, and Laurie's phone.

---

## ✨ Key Capabilities

- **Pre-Seeded Hicks Household Obligations:**
  - **Rate / Newrez Mortgage (`$1,728.32/mo` Draft ACH, Due 1st):** Tracks `$199,649.55` remaining principal at `6.675% APR` (`$1,287.24` P&I + `$441.08` Escrow; `$2,205.40` Escrow Balance) with an interactive extra-principal payoff simulator.
  - **Greenfield Utilities:** NineStar Connect Electric (`$333.00`, 5th), NineStar Fiber Internet (`$109.50`, 17th), Waste Management Trash (`$28.48` Auto-Pay, 22nd), and **CenterPoint Energy Natural Gas** (`$100.00` Est., 30th) featuring a **`⚠️ Est. — Update from Email Bill`** paste-and-extract modal.
  - **Date-Effective & Sinking Insurance Logic:** Child's Insurance (`$70.00`, 1st), **Laurie's Insurance** (`$353.89`, automatically scheduled as *Upcoming* in Nov/Dec 2026 and activating **Jan 1, 2027**), and **2019 Nissan Rogue Auto Insurance (Conner Insurance)** (`$596.00 / 6 mo` — *Paid Through 02/01/2027*, automatically accruing `$99.33/mo`).
  - **Exact Pet Run-Rate Math (`$194.66/mo` Baseline):** Bubba Amazon Wet Food (`$112.50/mo` run-rate or `$45.00` per-shipment toggle) + Bubba Chewy Vitamins (`$50.91/mo`) + Lylee & Dash Wet Food (`$31.25/mo`) + configurable Vet/Preventatives buffer.
- **Dual Expense Ingestion:**
  - **Mobile Quick-Add Drawer:** 9 Greenfield merchant presets, touch numeric keypad, `Jesse` / `Laurie` toggle, and `min-h-[48px]` tap ergonomics.
  - **Smart CSV Bank Statement Importer:** Auto-detects `Date`, `Description`, and `Amount`, categorizes local merchants, skips duplicates, and automatically flags/unchecks excluded side-hustle accounts (*Layzy Lounge*, *The Layzy Gamer*, *L.H. Sauce Co.*, *Artisan Outdoor Craftsman*).
- **1-Click 4-Palette Theme Engine:** `Lo-Fi Cozy` (default), `Sage & Sand Daylight`, `80s CRT Retro`, and `Midnight Slate`.

---

## 🚀 Firebase Google Sign-In & Firestore Setup

The app is pre-configured with the `hicks-house-budget` Firebase project and enforces a strict two-member **Google Sign-In Allowlist** on both the client and Firestore Security Rules:
- `jessehicks80@gmail.com` → Auto-sets `loggedBy: "Jesse"`
- `lauriejennifer2@gmail.com` → Auto-sets `loggedBy: "Laurie"`
- Any other Google account is immediately signed out via `signOut(auth)` with an **Unauthorized Household Account** alert.

### Firebase Console Checklist
1. **Enable Google Sign-In:**
   - Go to **Build → Authentication → Sign-in method** → Enable **Google** (choose project support email) → **Save**.
2. **Add Your GitHub Pages Domain to Authorized Domains:**
   - Go to **Build → Authentication → Settings → Authorized domains** (`localhost` is already included by default for local testing at `http://localhost:8788`).
   - Click **Add domain** and add `<your-github-username>.github.io` once deployed to GitHub Pages!
3. **Firestore Security Rules ([`firestore.rules`](./firestore.rules)):**
   - Paste [`firestore.rules`](./firestore.rules) into **Build → Firestore Database → Rules → Publish** so only verified `jessehicks80@gmail.com` and `lauriejennifer2@gmail.com` tokens can read or write household data.
4. **Sign In & Sync:**
   - Click **Sign in with Google** in the top navbar on desktop or mobile (`signInWithPopup` with automatic mobile `signInWithRedirect` fallback).

---

## 🌐 Deploying to GitHub Pages (Zero Build Step Needed)

Because the app is built with clean static ES6 modules and vendored offline assets, **no `npm run build` or GitHub Actions bundler workflow is needed**:

1. Push all files in this folder to the `main` branch of your GitHub repository (e.g., `hicks-house-budget`).
2. In your GitHub repo, go to **Settings → Pages**.
3. Under **Build and deployment → Source**, select **Deploy from a branch** → Branch: **`main`** / **`/ (root)`** → **Save**.
4. Within ~60 seconds your app will be live at `https://<your-username>.github.io/<repo-name>/`.

---

## 📱 Installing as a PWA on Samsung Galaxy S25 Ultra & Laurie's Phone

1. Open your GitHub Pages URL in **Chrome** (or Samsung Internet / Safari).
2. Tap the browser menu (**⋮**) → **Add to Home screen** / **Install app**.
3. Long-press the **Hicks Budget** home-screen icon anytime for 1-tap shortcuts to **Quick-Add Receipt** or **Recurring Bills Calendar**!

---

## 🧪 Running Local Automated Tests

```powershell
node --test tests/budget-engine.test.mjs
```
