# DATEVRA

Datevra is a premium dating and curated date-experience platform: preference-based matchmaking, private chat, manually-curated date experiences, café partnerships, and a full admin console — wrapped in a midnight-black / deep-burgundy / rose-gold brand.

## Tech stack

| Layer      | Technology |
|------------|------------|
| Frontend   | React 19 + TypeScript + Vite |
| Styling    | Tailwind CSS v4, custom cinematic theme |
| Animation  | Framer Motion (+ CSS ambient effects, reduced-motion aware) |
| Routing    | react-router-dom **HashRouter** (no server rewrites needed) |
| Backend    | Supabase (Postgres + Auth + Realtime + Storage) |
| Payments   | YOUPI-PG hosted UPI checkout with trusted settlement reconciliation |
| Demo mode  | `src/lib/mockDb.ts` — localStorage adapter with the same call shapes as the Supabase queries |

## Quick start

```bash
npm install
npm run dev      # local dev server
npm run build    # production build (outputs to dist/)
```

## Demo sign-in (localStorage demo mode)

Demo mode runs entirely offline in the browser — no real users, no real data. Sign in with either seeded demo profile using **any** password; the demo credential is created locally on first sign-in (no passwords are hardcoded anywhere in the app or its bundle).

| Role  | Email              |
|-------|--------------------|
| User  | `demo@datevra.in`  |
| Admin | `admin@datevra.in` |

Demo mode works with zero configuration — open the app and log in with either account. Reset demo data from Settings → "Reset demo data".

## Supabase production setup

The production Supabase project is already provisioned and contains live Datevra data. Its database has the YOUPI-PG payment migration (`053`) and membership-upgrade migrations (`056`–`058`) applied. Do not paste `db/schema.sql` into production or reapply an already recorded migration. Inspect `supabase migration list` and the production schema before any future migration.

The app uses `src/lib/supabase/` through the unified backend in `src/lib/data.ts`. With `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` configured it uses Supabase; without them it uses the local demo backend. Keep service-role and payment-provider credentials in Supabase Edge Function secrets only.

## YOUPI-PG UPI membership payments

The Datevra checkout, database lifecycle and four Supabase Edge Functions are implemented and deployed. The functions deployed in production match the checked-in code. The production gateway service is online in Railway, but checkout is not ready for customer payments yet: Railway reports that `api.datevra.com` DNS is not configured or verified, and the Supabase project has no YOUPI merchant configuration secrets. Do not describe this as a live payment service until those dependencies are in place.

The remaining production setup is documented in [`deploy/youpi-pg/README.md`](deploy/youpi-pg/README.md). It requires the Railway CNAME and ownership TXT records for `api.datevra.com`, plus the merchant ID, API key and webhook secret issued during provider onboarding. Never add these credentials to the frontend or commit them.

Order creation uses server-side plan prices, account ownership and database checks. A customer return URL, screenshot, SMS, observed alert or typed UTR cannot activate a membership. `OBSERVED_SUCCESS` remains pending. Activation requires a signed YOUPI-PG `RECONCILED` event with `settlementState: "RECONCILED"`, `method: "UPI"`, matching INR amount and a unique UTR, or an authenticated Datevra admin confirming the bank statement during manual reconciliation. YOUPI-PG has no direct bank API; automatic bank verification is unavailable unless a trusted bank feed or statement reconciliation is configured.

The integration checks can be run with `npx --yes tsx --test test_youpi_upi_integration.ts`; `npm run build` checks the full frontend and TypeScript build.

### Storage

The schema creates three public buckets via SQL: `profile-photos` (members write only their own `<user-id>/…` folder), `cafe-media` and `experience-media` (admins only).

### Realtime

Chat uses Postgres changes on `messages` plus broadcast channels for typing indicators. Coarse screen invalidation subscribes to table changes per area (likes, matches, notifications, …). Realtime behavior is separate from the YOUPI-PG payment verification described above.

## Legacy payment endpoints

Membership checkout now uses YOUPI-PG. The legacy Razorpay Edge Function routes remain deployed as fail-closed `503` responses for compatibility; they do not create or verify payments. The app never marks a payment verified from browser data alone.

## Membership plans

The only plans — legacy names were permanently removed from code, seeds, pricing, checkout and dashboards:

| Plan | Database ID | Price / 30 days | Highlights |
|------|-------------|-----------------|------------|
| Select | `connect` | ₹499 | Premium badge, priority matchmaking, enhanced visibility |
| Signature | `plus` | ₹799 | Everything in Select + higher priority, discovery filters, priority support |
| Privé | `elite` | ₹1,199 | Everything in Signature + highest priority, exclusive discovery, eligibility for selected exclusive experiences |

Membership enhances visibility and priority. It never guarantees a match, a relationship, commitment, a date, or any particular romantic outcome.

## Deployment

The app is a static Vite build using **HashRouter**, so it deploys anywhere static files are served with **no rewrite rules needed**:

- **Netlify:** build command `npm run build`, publish directory `dist`
- **Vercel:** framework preset "Vite", output `dist`
- Any static host / CDN works the same way

Direct internal routes and browser refresh work because routing lives in the URL hash (`#/matches`), not the server path.

## Project structure

```
datevra/
├── db/
│   └── schema.sql          # Complete production Postgres schema (Supabase)
├── src/
│   ├── components/         # UI primitives, layout, animated building blocks
│   ├── pages/              # Public, user, and admin pages
│   ├── context/            # App/session state
│   ├── data/seed.ts        # Demo catalogue (plans, profiles, cafés, experiences, FAQs)
│   ├── lib/
│   │   ├── mockDb.ts       # Demo-mode localStorage adapter (same call shapes as Supabase)
│   │   ├── data.ts         # Unified async Backend: demo vs Supabase switch + useBackend/useAsync
│   │   ├── supabase.ts     # Supabase client bootstrap + env detection
│   │   ├── supabase/       # Real backend: mappers.ts, auth.ts, db.ts (RLS-enforced, realtime)
│   │   ├── compat.ts       # Transparent compatibility scoring (real factors only)
│   │   └── types.ts        # Shared TypeScript types
│   └── main.tsx            # Entry (HashRouter)
├── db/
│   ├── schema.sql              # Complete production Postgres schema (Supabase)
│   └── migrations/
│       └── 002_client_parity.sql  # Client-needed policies + notification triggers
├── .env.example            # Required env vars (never commit real keys)
└── README.md
```

## What's demo vs production

**Working today (demo mode, localStorage):** registration/login, discovery with like/pass/save/report/block, preference-based matching with transparent compatibility scores, mutual-match flow, private chat with typing indicators and delivery states, curated-experience applications, café discovery + saved cafés, membership purchase flow (simulated), notifications centre, full admin console (users, applications, bookings, cafés, payments, investors, CMS, settings, activity logs). Verified by 21 automated runtime smoke tests + `tsc` + production build.

**Supabase production mode:** the production database, security policies, Edge Functions and membership lifecycle are deployed. The website host uses only the public Supabase URL and anon key; service-role and payment-provider credentials remain server-side. YOUPI-PG checkout remains blocked until its DNS, merchant credentials, receiving account and trusted statement-reconciliation path are configured.

**Pending external dependencies:** YOUPI-PG merchant onboarding and credentials, Railway DNS verification for `api.datevra.com`, a verified UPI receiving account, and trusted bank-statement reconciliation. No direct bank API is configured. Email delivery and real café photography remain separate dependencies.

## Quality checklist

- [x] No Marigold / Sunflower / Rose plan references anywhere (codebase grep verified; `rose` appears only as a UI color tone)
- [x] Connect ₹499 / Plus ₹799 / Elite ₹1,199 everywhere (UI, seeds, SQL)
- [x] Homepage cinematic animations, page transitions, couple visuals, floating petals
- [x] Discovery, like/pass, mutual-match creation (trigger in SQL mirrors mock logic)
- [x] Private chat (participants-only RLS), notifications centre
- [x] Date application workflow with all 8 statuses; manual admin selection
- [x] Café management, commission tracking, investor ledger, activity audit log
- [x] 18+ age enforcement (DB check constraint + signup validation)
- [x] RLS on every table; discovery returns only safe columns (email never exposed) via SECURITY DEFINER functions (migration 003); blocks enforced at RLS level for likes/messages; plan/verification fields protected from self-escalation (migration 004)
- [x] Mobile navigation, responsive layouts, reduced-motion support
- [x] HashRouter: internal routes load directly, refresh never breaks
- [x] `npm run build` succeeds with no critical errors
- [x] Supabase adapter implemented (`src/lib/supabase/` + unified `src/lib/data.ts`); all 49 pages on the async backend; demo mode verified by 21 runtime smoke tests
- [x] YOUPI-PG order, status, signed webhook, admin-review Edge Functions and production database migrations are deployed
- [ ] Configure the YOUPI-PG merchant credentials and verify the Railway domain and receiving account before accepting payment

## Security notes

- Supabase service-role keys and YOUPI-PG merchant credentials are server-side only — never in frontend code or any `VITE_*` variable.
- Historical financial records are append-only; changes are logged in `activity_logs`. On account deletion, payment/subscription rows are retained with `user_id` anonymized to NULL (migration 008) — the audit trail survives, the person is forgotten.
- Profile photos use a **public** bucket deliberately: photos are shared with other members in discovery/matching/chat by design, object paths are unguessable UUIDs, and writes/deletes are restricted to the owner's `<user-id>/` folder by RLS. A private bucket would add signed-URL complexity with no real privacy gain.
- Booking details are visible only to participants and admins.
- Reports/blocks are enforced at the database layer, not just the UI.
