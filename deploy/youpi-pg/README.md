# Datevra × YOUPI-PG UPI Deployment

## Components

| Component | Production location | Role |
|---|---|---|
| Datevra web app | `https://www.datevra.com` | Branded membership checkout and authenticated status view |
| Datevra payment bridge | Supabase project `buendstsgzdcmzaodurp` | Authenticated order/status/admin functions, HMAC webhook verification, and atomic payment/membership RPCs |
| YOUPI-PG gateway | Railway project `Datevra YOUPI-PG`, service `youpi-pg` | Hosted UPI session, dynamic QR/intent, merchant admin, and statement reconciliation |

The gateway uses SQLite and background workers, so it runs on a persistent Railway service with `/app/data` mounted to its persistent volume. The production service listens on port `6100`. The custom domain is `api.datevra.com` and also serves the checkout portal.

## Production database and Edge Functions

The production schema already contains the YOUPI-PG payment migration (`053`) and membership upgrade migrations (`056`, `057`, `058`). These migrations are recorded as applied. Inspect the live migration history and schema before changing DDL; do not replay them or the fresh-database setup against production.

The following Edge Functions are already deployed and active:

- `youpi-create-order` — authenticates the member, reads the canonical plan and upgrade amount from the database, creates a pending payment, then requests a gateway checkout session.
- `youpi-webhook` — accepts requests without a user JWT, but verifies raw-body HMAC, timestamp, delivery, event, merchant, amount, currency and UPI method before processing.
- `youpi-payment-status` — owner/admin status lookup and non-activating observation sync.
- `youpi-admin-review` — authenticated admin review. Approval requires a reason and bank-statement confirmation.

The production function entrypoints currently match `supabase/functions/`. Keep the gateway webhook's Supabase `verify_jwt` setting disabled; the HMAC check is its authentication. Keep JWT verification enabled for the member and admin functions.

## Provider setup

Set these as Supabase Edge Function secrets only. Never place them in `VITE_*`, frontend code, a checked-in `.env`, or logs:

```text
YOUPI_API_URL=https://api.datevra.com
YOUPI_MERCHANT_ID=<issued during merchant onboarding>
YOUPI_MERCHANT_API_KEY=<issued during merchant onboarding>
YOUPI_WEBHOOK_SECRET=<issued during merchant onboarding>
DATEVRA_PUBLIC_SITE_URL=https://www.datevra.com
```

Configure the merchant in YOUPI Merchant Admin with the webhook URL:

```text
https://buendstsgzdcmzaodurp.supabase.co/functions/v1/youpi-webhook
```

Complete all required provider onboarding/KYC and add the verified UPI receiving account through Merchant Admin. Datevra does not contain a hard-coded VPA or static QR.

## Railway domain status

Railway currently reports the custom domain as unverified because the DNS records are absent. The required records shown for this service on 2026-12-19 are:

| Type | Host | Value |
|---|---|---|
| CNAME | `api` | `hvc8pqn8.up.railway.app` |
| TXT | `_railway-verify.api` | `railway-verify=781b3077c8c25ca8005bde4e6f0d57f68a3b7758a79833014f6cc2cd849955fb` |

Check Railway's domain status for the current values before changing DNS. Do not replace the `datevra.com` apex or `www` records; only configure the `api` subdomain entries. Enable customer checkout only after Railway verifies DNS and its TLS certificate.

## Settlement rules

- `OBSERVED_SUCCESS` means an alert was seen; it does not prove that funds settled.
- Only a signed `RECONCILED` event with `settlementState: "RECONCILED"`, `method: "UPI"`, matching INR amount and a unique UTR may activate membership automatically.
- A customer screenshot, SMS, typed UTR, checkout redirect or browser success event is never proof of settlement.
- An authenticated admin may manually reconcile only after checking the matching bank statement. A typed UTR without that bank-side check must remain pending.
- YOUPI-PG has no direct bank API. Automatic bank verification is not available unless a trusted bank feed/API is separately configured. Statement import can provide trusted reconciliation when the imported line matches account, amount and UTR.
- Membership upgrades charge the difference between the current and selected tier and preserve the current expiry. Same-tier renewal charges the full tier price.

## Verification

From the Datevra repository root, run:

```bash
npx --yes tsx --test test_youpi_upi_integration.ts
npm run build
```

These checks do not create live charges. Run a real end-to-end payment only after merchant onboarding, domain verification, receiving-account setup and statement reconciliation are configured. Confirm the resulting bank statement line, signed webhook, payment status and membership activation together.
