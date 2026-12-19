# Datevra × YOUPI-PG Self-Hosted UPI Deployment Guide

## 1. Architecture & Compatibility Assessment (Vercel + Supabase + YOUPI-PG)

| Component | Recommended Runtime | Reason |
|---|---|---|
| **Datevra Web App** (`src/`, `vite`) | **Vercel** (`https://www.datevra.com`) | Static SPA served via existing `/vercel.json`. |
| **Datevra Payment Bridge** (`youpi-create-order`, `youpi-webhook`, `youpi-payment-status`, `youpi-admin-review`) | **Supabase Edge Functions** (`buendstsgzdcmzaodurp`) | Keeps `YOUPI_MERCHANT_API_KEY`, `YOUPI_WEBHOOK_SECRET`, and `SUPABASE_SERVICE_ROLE_KEY` strictly server-side; executes atomic locked PostgreSQL RPCs (`053_youpi_pg_upi_payments.sql`). |
| **YOUPI-PG Gateway** (`payment-api`, `checkout-portal`, `merchant-admin`, observers) | **Persistent Node.js 24 host** (Railway, Fly.io, Render Persistent Disk, or Linux VPS at `https://pay.datevra.com`) — **or** Vercel Services *only after* replacing SQLite with PostgreSQL + external workers | Audited upstream `youpi-pg/packages/db/src/database.js` uses `node:sqlite` (`./data/youpi_pg.sqlite`) and `apps/payment-api/src/index.js` runs persistent background intervals (`queueSyncDaemon`, `webhookRetryDaemon`, `ObserverPollerService`) + in-memory SSE streams. Per upstream `youpi-pg/docs/DEPLOYMENT.md`, Vercel Services is beta and ephemeral serverless disks are unsafe for SQLite/background pollers without migrating to PostgreSQL first. |

An adapted Vercel Services routing reference is provided in `deploy/youpi-pg/vercel.services.reference.json` for evaluation if/when YOUPI-PG is backed by external PostgreSQL + worker processes.

---

## 2. Database Migration (`buendstsgzdcmzaodurp`)

1. Run the read-only inspection script first:
   - `db/migrations/053_youpi_pg_read_only_preflight.sql`
2. Take a restorable database backup / snapshot in Supabase before applying schema changes.
3. Apply:
   - `db/migrations/053_youpi_pg_upi_payments.sql`

---

## 3. Supabase Edge Function Secrets (`supabase secrets set`)

Never expose any of these in Vercel client variables or `VITE_*`:

```bash
supabase secrets set \
  YOUPI_API_URL="https://pay.datevra.com" \
  YOUPI_MERCHANT_ID="<merchant_id_from_youpi>" \
  YOUPI_MERCHANT_API_KEY="<merchant_api_key_from_youpi>" \
  YOUPI_WEBHOOK_SECRET="<merchant_webhook_secret_from_youpi>" \
  DATEVRA_PUBLIC_SITE_URL="https://www.datevra.com"
```

Deploy all four Edge Functions (`youpi-create-order`, `youpi-webhook`, `youpi-payment-status`, `youpi-admin-review`). Note that `youpi-webhook` receives gateway HMAC-signed webhooks directly and verifies `X-Gateway-Signature` on the raw request body (`verify_jwt = false` on `youpi-webhook` when deploying via Supabase CLI so gateway webhooks can reach it, while `youpi-create-order`, `youpi-payment-status`, and `youpi-admin-review` enforce Datevra member/admin JWT authentication).

---

## 4. Gateway Hosting & Domain Setup (`pay.datevra.com`)

1. Deploy `https://github.com/youpi-pg/YouPI-PG` on a persistent Node.js 24 service (with persistent volume for `/app/data` or after migrating `packages/db` to PostgreSQL).
2. Set gateway environment variables:
   - `BASE_PAYMENT_API_URL=https://pay.datevra.com`
   - `BASE_CHECKOUT_URL=https://pay.datevra.com`
   - `YOUPI_ALLOWED_ORIGINS=https://www.datevra.com`
   - `YOUPI_ALLOWED_RETURN_ORIGINS=https://www.datevra.com`
   - Strong generated 64-hex `ENCRYPTION_MASTER_KEY`, `JWT_SECRET`, `ADMIN_API_TOKEN`, `INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_PASSWORD`.
3. Configure DNS: point `pay.datevra.com` (`CNAME` / `A`) to your gateway reverse proxy with TLS enabled.
4. Register the `Datevra` merchant profile & webhook (`https://buendstsgzdcmzaodurp.supabase.co/functions/v1/youpi-webhook`):
   ```bash
   YOUPI_API_URL=https://pay.datevra.com YOUPI_ADMIN_TOKEN=<token> node deploy/youpi-pg/merchant-bootstrap.mjs
   ```
5. Sign in to **YOUPI Merchant Admin** (`https://pay.datevra.com/admin`):
   - Add your live **UPI Receiving Account** (UPI ID / VPA + Payee Name). Datevra **never** hardcodes any VPA or static QR in frontend code; `youpi-pg` dynamically generates each QR session from Merchant Admin.
   - Configure bank-statement reconciliation (CSV/PDF statement import in Merchant Admin / Statement Reconciliation) and/or Android SMS / Gmail observers so settled credits emit **`RECONCILED`** (`settlementState: "RECONCILED"`) webhooks.

---

## 5. Honest Operational Reminders

- Direct bank API auto-verification is **not** available from YOUPI-PG on its own; automatic activation requires either a bank-statement import matching the UTR/amount in YOUPI-PG or an authenticated Datevra Admin confirming the UTR against the bank statement inside **Admin → Payments & Ledger → Details**.
- Observed payment alerts (`OBSERVED_SUCCESS`) and customer return redirects (`?youpi_order=...`) intentionally **do not** activate memberships.
