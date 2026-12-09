# Datevra — Supabase Edge Functions

Server-side Edge Functions for Datevra.

Online payment gateway integration has been removed while Datevra transitions to a new payment provider. Payment-related endpoints (`create-order`, `verify-payment`, `razorpay-webhook`) fail closed with HTTP `503` (`PAYMENT_GATEWAY_DISABLED`) and perform zero payment processing or activation.

## Functions

| Function | Route | Status / Purpose |
|---|---|---|
| `create-order` | `POST /functions/v1/create-order` | **Disabled (`503`)** — Online payment checkout is temporarily unavailable. |
| `verify-payment` | `POST /functions/v1/verify-payment` | **Disabled (`503`)** — Online payment verification is temporarily unavailable. |
| `razorpay-webhook` | `POST /functions/v1/razorpay-webhook` | **Disabled (`503`)** — Legacy webhook endpoint disabled. |
| `expire-stale-date-offers` | `POST /functions/v1/expire-stale-date-offers` | Active scheduled expiry endpoint protected by `x-expire-secret` (`EXPIRE_STALE_DATE_OFFERS_SECRET`). Calls `public.expire_stale_date_offers()` via `service_role`. See `expire-stale-date-offers/README.md`. |

Shared code lives in `_shared/`:
- `crypto.ts` — Generic WebCrypto HMAC-SHA256 & constant-time comparison helpers.
- `supabase.ts` — Member-JWT identification, service-role client, and DB activation/reconciliation RPC helpers.
- `email.ts` — Resend REST API confirmation email sender (`RESEND_API_KEY`, `RESERVATION_EMAIL_FROM`).

## Notes

- Membership Pass redemption (`MEM-XXXX-XXXX-XXXX`) and Complimentary Café Passes (`DVR-XXXXXX`) operate directly through authenticated PostgreSQL RPCs and are unaffected.
- `expire-stale-date-offers` is handled by the active database cron job; see `supabase/functions/expire-stale-date-offers/README.md` if configuring an external scheduler.
