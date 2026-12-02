# Datevra — Supabase Edge Functions (Razorpay)

Server-side payment endpoints. `create-order`, `verify-payment`, and `razorpay-webhook` are deployed to the production Supabase project. The frontend now invokes the authenticated checkout and verification endpoints. They fail closed until the required Razorpay secrets are configured.

## Functions

| Function | Route | Purpose |
|---|---|---|
| `create-order` | `POST /functions/v1/create-order` | Authenticated member → creates a Razorpay order for a plan and records a `pending` payment. Amount is read from `membership_plans`, never from the client. |
| `verify-payment` | `POST /functions/v1/verify-payment` | Verifies the Razorpay checkout signature server-side, marks the payment `verified`, and activates the membership. Idempotent. |
| `razorpay-webhook` | `POST /functions/v1/razorpay-webhook` | Handles `payment.captured` / `payment.failed` webhook events (HMAC-verified). Safety net if the client never calls `verify-payment`. |
| `expire-stale-date-offers` | `POST /functions/v1/expire-stale-date-offers` | Scheduled expiry endpoint protected by `x-expire-secret` (`EXPIRE_STALE_DATE_OFFERS_SECRET`). Calls `public.expire_stale_date_offers()` via `service_role`. See `expire-stale-date-offers/README.md`. |

Shared code lives in `_shared/`:
- `crypto.ts` — HMAC-SHA256 signature verification (WebCrypto only, no npm deps; unit-testable in Node).
- `supabase.ts` — member-JWT identification + service-role client + `activateMembership()`.

## Required secrets (must be configured before a real checkout)

```bash
supabase secrets set RAZORPAY_KEY_ID=rzp_test_... \
                    RAZORPAY_KEY_SECRET=... \
                    RAZORPAY_WEBHOOK_SECRET=... \
                    EXPIRE_STALE_DATE_OFFERS_SECRET=...
```

Use **test-mode** keys until the full flow is verified end-to-end. The service-role
key (`SUPABASE_SERVICE_ROLE_KEY`) and `SUPABASE_URL` / `SUPABASE_ANON_KEY` are
provided automatically by the Functions environment — never put them in the
browser bundle.

## Deployment status

The three Razorpay payment functions are deployed. `expire-stale-date-offers` is handled by the active database cron job, so the optional HTTP endpoint is not required for the current schedule.

```bash
supabase functions deploy create-order
supabase functions deploy verify-payment
supabase functions deploy razorpay-webhook
supabase functions deploy expire-stale-date-offers --no-verify-jwt
```

Then register the webhook URL in the Razorpay dashboard:
`https://<project-ref>.supabase.co/functions/v1/razorpay-webhook`

For `expire-stale-date-offers` secret generation and 5-minute external scheduler setup (not configured or active yet), see `supabase/functions/expire-stale-date-offers/README.md`.

## Client wiring

`src/lib/supabase/db.ts` now invokes `create-order`; the Membership page opens Razorpay Checkout and calls `verify-payment` with the signed checkout response. The UI only activates a membership after the server confirms the payment. Configure the required secrets and complete a test-mode end-to-end payment before enabling live credentials.
