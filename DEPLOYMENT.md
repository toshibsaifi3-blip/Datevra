# Datevra — Deployment Guide

One complete guide: Supabase setup → environment → deploy → domain → live test.
Sections marked **[YOU]** need your action. Sections marked **[DONE]** are already finished in this project.

---

## Part 1 — Supabase database [YOU, ~10 min]

### 1a. For a FRESH database (nothing set up yet)
1. Open [supabase.com](https://supabase.com) → your project → **SQL Editor** (left sidebar) → **New query**.
2. Open the file `db/000_full_setup_LATEST_2026-10-04_v2.sql` from this project, copy **everything**, paste into the query box.
3. Click **Run**. Expect "Success. No rows returned".
4. This creates all tables, RLS policies, triggers, functions (including the daily-limits system), and realtime setup in one go.

### 1b. For an EXISTING database (v2 setup already run, before 009)
1. SQL Editor → New query.
2. Copy/paste **only** `db/migrations/009_daily_limits.sql` → Run.
3. Verify:
   ```sql
   SELECT tgname FROM pg_trigger WHERE tgname = 'trg_enforce_like_limit';
   ```
   → must return one row.

### 1c. Create the first admin [YOU]
After signing up with your owner email in the app:
```sql
SELECT public.bootstrap_first_admin('your-email@example.com');
```
(Replace with your real owner email. Run once — it permanently disables itself afterwards.)

---

## Part 2 — Environment variables [YOU, ~5 min]

1. Copy `.env.example` to `.env` in the project root.
2. Fill in only:
   - `VITE_SUPABASE_URL` — Supabase → Project Settings → API → Project URL
   - `VITE_SUPABASE_ANON_KEY` — same page → `anon` / `publishable` key (**never** the `service_role` key)
3. Razorpay is intentionally postponed until the Datevra merchant account is created. Leave all Razorpay variables blank for now.
4. Never commit `.env` to git.

---

## Part 3 — Deploy the website [YOU, ~15 min]

**Option A — Vercel (recommended):**
1. Push this project to a GitHub repo.
2. [vercel.com](https://vercel.com) → New Project → import the repo.
3. Add the same environment variables from `.env` in Vercel → Settings → Environment Variables.
4. Deploy. You'll get a `*.vercel.app` URL.

**Option B — Netlify:** same flow (New site from Git), build command `npm run build`, publish directory `dist`.

### Connect your domain [YOU]
- In Vercel/Netlify → Domains → add your domain → copy the DNS records shown.
- At your domain registrar, add those DNS records. Wait up to 24h for propagation.

---

## Part 4 — Payments (Razorpay) [YOU]

**Current state:** The three Edge Functions (`create-order`, `verify-payment`, `razorpay-webhook`) are deployed and active, but no Razorpay account or credentials exist yet. Payment processing is therefore **not configured and must not be treated as live or testable**.

When Datevra is ready for payment integration:
1. Create the Datevra merchant account and complete the required activation/KYC.
2. Generate **Test API keys** first.
3. Add `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` to Supabase Edge Function Secrets.
4. Set `VITE_RAZORPAY_KEY_ID` in the website deployment environment and keep `VITE_RAZORPAY_TEST_MODE=true`.
5. Test successful, failed, duplicate, and webhook payment flows before enabling checkout.
6. Only after approval, configure Live API keys and webhook secret, set `VITE_RAZORPAY_TEST_MODE=false`, redeploy, and complete a real payment/refund test.

**Do not create a Razorpay account or enter payment credentials as part of the current Datevra work.**

---

## Part 5 — Test the live site [YOU]

1. Register a new account → verify you receive the auth email.
2. Discover → like someone → check the counter shows "1/20 likes used".
3. Open a full profile → "1/20 interests used".
4. Buy a test membership (test mode) → counters disappear (paid = unlimited).
5. Admin login → check dashboard, cafés, memberships.
6. On mobile (your iPhone): bottom nav (Home, Discover, Chat, Cafés, Profile), chat send, no horizontal scrolling.

---

## What you must supply yourself (nothing is pre-filled)

- Supabase project URL + anon key
- Razorpay test/live key id + key secret
- Your domain + DNS access
- Owner email for the admin bootstrap step

**[DONE] in this project:** all source code, migrations 002–009, RLS policies, triggers, Edge Function code, daily-limit enforcement (20 likes / 20 interests, IST reset, paid exemption incl. lifetime memberships), performance optimizations, and the full test suite results (see FINAL_REPORT.md).
