# Datevra Production Deployment

## Website

The web app is a static Vite build using `HashRouter`.

- Build: `npm run build`
- Output: `dist/`
- Vercel configuration: `vercel.json`
- Browser environment: `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` only

Never put service-role keys, merchant credentials, webhook secrets, or bank account details in frontend variables.

## YOUPI-PG membership payments

The membership flow uses Supabase Edge Functions for order creation, authenticated payment status, signed gateway webhooks, and authenticated admin review. YOUPI-PG runs separately on Railway with a persistent SQLite volume. See [`deploy/youpi-pg/README.md`](deploy/youpi-pg/README.md) for the component setup and payment lifecycle.

### Production state checked on 2026-12-19

- Supabase project `buendstsgzdcmzaodurp` is active. The YOUPI schema migration (`053`) and membership price-difference migrations (`056`–`058`) are already applied. Inspect migration history and the live schema before any future DDL; never rerun an applied migration or the fresh-database schema over production.
- `youpi-create-order`, `youpi-webhook`, `youpi-payment-status`, and `youpi-admin-review` are active and their deployed entrypoints match this repository. The webhook intentionally allows gateway requests without a Supabase JWT and verifies its HMAC; member and admin functions require authenticated JWTs.
- Railway service `youpi-pg` is online, has a persistent `/app/data` volume, and routes port `6100` to `api.datevra.com`.
- The payment service is **not ready for customer checkout**. Railway currently reports the custom domain DNS record missing and ownership unverified. The Supabase project also has no YOUPI merchant ID, merchant API key, or webhook secret configured.
- No trusted bank API/feed is configured. YOUPI-PG supports reconciliation from a matching bank statement; observed alerts alone are not settlement confirmation.

### Required before enabling real checkout

1. Configure the CNAME and ownership TXT records shown by Railway for `api.datevra.com`, then wait for Railway to verify the domain and certificate.
2. Complete the payment provider's merchant onboarding and any required KYC/compliance steps. Register Datevra's merchant and its webhook at `https://buendstsgzdcmzaodurp.supabase.co/functions/v1/youpi-webhook`.
3. Add `YOUPI_API_URL`, `YOUPI_MERCHANT_ID`, `YOUPI_MERCHANT_API_KEY`, `YOUPI_WEBHOOK_SECRET`, and `DATEVRA_PUBLIC_SITE_URL` as Supabase Edge Function secrets. Use `https://api.datevra.com` and `https://www.datevra.com` for the public URLs. Keep all merchant credentials server-side and never print secret values.
4. Configure and verify the live UPI receiving account inside YOUPI Merchant Admin.
5. Set up a trusted bank-statement reconciliation process in YOUPI-PG and send a controlled end-to-end transaction only after the preceding steps are verified.

### Settlement and activation rules

- `OBSERVED_SUCCESS`, customer redirects, screenshots, SMS, and customer-submitted UTRs never activate membership.
- A signed `RECONCILED` webhook activates only when `settlementState` is `RECONCILED`, method is `UPI`, amount and currency match the Datevra order, and the UTR is unique.
- Manual review may confirm settlement only after an authenticated Datevra administrator checks the matching bank statement. Entering a UTR without bank-side confirmation is not sufficient.
- A confirmed upgrade charges only the tier price difference and preserves the active membership's expiry. Same-tier purchases remain renewals.
- Direct bank API verification is unavailable unless a trusted bank feed is separately configured. Do not describe observer alerts as automatic bank verification.

## Verification

Run the focused integration suite and production frontend build from the repository root:

```bash
npx --yes tsx --test test_youpi_upi_integration.ts
npm run build
```

These checks cover signed webhook verification, non-activating observations and redirects, order/status behavior, duplicate UTR handling, membership pricing, and migration guards. They do not substitute for a real statement-reconciled transaction after merchant onboarding.
