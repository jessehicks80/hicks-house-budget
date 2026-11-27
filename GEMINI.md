# Project Rules: Hicks Household Financial Command Center

## 1. Core Architecture & Stack
- **Frontend:** Responsive Single-Page Application (HTML5, Tailwind CSS, Vanilla ES6+ JS or Vite + React/TypeScript, Chart.js / Lucide Icons) deployable as static files to **GitHub Pages** and installable as a **PWA** (Progressive Web App) on Samsung Galaxy S25 Ultra and Laurie's phone.
- **Backend & Real-Time Sync:** **Firebase Firestore** + **Firebase Authentication** (or shared Household Passcode + Firebase Security Rules) so Jesse and Laurie can log and view expenses in real time across devices.
- **Scope Boundary:** Unified household budget pool ONLY. Strictly exclude side-hustle/business accounts (Layzy Lounge, The Layzy Gamer, L.H. Sauce Co., Artisan Outdoor Craftsman).

## 2. Household Baseline & Exact Math Rules
- **Household Members:** Jesse (TheSloth), Laurie, Annabelle (16), Natalya (13).
- **Pets:** Bubba (130-lb Black Lab), Lylee (cat), Dash (cat).
- **Active Vehicles:** 2019 Nissan Rogue ONLY (2011 Honda Pilot was sold; never include it).
- **Pet Consumption Math (Auto-Calculate Monthly Run-Rate):**
  - Bubba Wet Food (Amazon Subscribe & Save): ~$45.00 per 12-pack @ 1 can/day = **$112.50/mo** (30-day average) + **Chewy Vitamins: $50.91/mo**.
  - Lylee & Dash Wet Food: $25.00 per 24-pack (3oz cans) @ 1 can/day = **$31.25/mo** (30-day average).
  - Total Baseline Pet Food & Supplements = **$194.66/mo** (plus configurable Vet/Preventatives buffer).

## 3. UI/UX & Theme Engine Rules
- **Default Theme ("Lo-Fi Cozy"):** Warm earth tones, deep espresso/charcoal twilight surfaces, muted amber/terracotta/sage accents, subtle grain/vinyl-sleeve card framing, rounded corners, high-contrast legible typography (zero stark white/sterile grey glare).
- **Theme Switcher:** Include a 1-click theme cycler in the top navbar supporting:
  1. `Lo-Fi Cozy` (Default — warm twilight cafe, amber & sage)
  2. `Sage & Sand Daylight` (High-contrast warm cream/sage for bright daytime reading)
  3. `80s CRT Retro` (Warm phosphor amber/teal nostalgic terminal vibe)
  4. `Midnight Slate` (Clean dark mode)
- **Mobile-First ergonomics:** Large tap targets (`min-h-[48px]`) for quick receipt entry on mobile, paired with wide multi-column analytics on desktop.

## 4. Verification Standards
- Every build must pass automated browser verification confirming: (a) Firebase config template & offline/local fallback mode work seamlessly, (b) recurring bill calendar renders all due dates accurately, (c) CSV bank importer parses sample rows without errors, and (d) all 4 themes switch cleanly without contrast loss.