# Datevra — Supabase Edge Functions

Server-side Edge Functions for Datevra.

Online membership payments run through **Datevra × YOUPI-PG (Self-Hosted UPI)** via `youpi-create-order`, `youpi-webhook`, `youpi-payment-status`, and `youpi-admin-review`. Legacy Razorpay endpoints (`create-order`, `verify-payment`, `razorpay-webhook`) remain intentionally disabled with HTTP `503` (`PAYMENT_GATEWAY_DISABLED`) so historical routes fail closed.

## Functions

| Function | Route | Status / Purpose |
|---|---|---|
| `youpi-create-order` | `POST /functions/v1/youpi-create-order` | **Active** — Authenticated member endpoint. Resolves the pre-GST plan amount (`Select ₹499`, `Signature ₹799`, `Privé ₹1,199`), adds 18% GST, inserts a pending order for the exact payable total (`₹588.82`, `₹942.82`, `₹1,414.82`), creates the YOUPI-PG UPI checkout session, and returns its dynamic `checkoutUrl`. |
| `youpi-webhook` | `POST /functions/v1/youpi-webhook` | **Active** — Raw-body HMAC-SHA256 verified YOUPI-PG webhook receiver. Activates memberships **only** on `RECONCILED` + `settlementState === 'RECONCILED'` + `method === 'UPI'` with unique UTR and exact `amountPaise`. |
| `youpi-payment-status` | `POST /functions/v1/youpi-payment-status` | **Active** — Authenticated owner/admin status lookup. Never activates memberships; syncs non-activating gateway observations (`OBSERVED_SUCCESS`, `FAILED`, `EXPIRED`, `CANCELLED`). |
| `youpi-admin-review` | `POST /functions/v1/youpi-admin-review` | **Active** — Authenticated admin manual review (`approve` with UTR, `hold`, `reject`). |
| `create-order` | `POST /functions/v1/create-order` | **Disabled (`503`)** — Legacy Razorpay endpoint disabled. |
| `verify-payment` | `POST /functions/v1/verify-payment` | **Disabled (`503`)** — Legacy Razorpay endpoint disabled. |
| `razorpay-webhook` | `POST /functions/v1/razorpay-webhook` | **Disabled (`503`)** — Legacy Razorpay webhook disabled. |
| `expire-stale-date-offers` | `POST /functions/v1/expire-stale-date-offers` | Active scheduled expiry endpoint protected by `x-expire-secret`. |

Shared code lives in `_shared/`:
- `crypto.ts` — Generic WebCrypto HMAC-SHA256 & constant-time comparison helpers.
- `youpi.ts` — YOUPI-PG webhook raw-body HMAC verification, timestamp/delivery binding, authoritative pre-GST plan pricing, and gateway HTTP helpers.
- `supabase.ts` — Member-JWT identification, service-role client, and DB activation/reconciliation RPC helpers.
- `email.ts` — Resend REST API confirmation email sender (`RESEND_API_KEY`, `RESERVATION_EMAIL_FROM`).

## Notes

- Membership Pass redemption (`MEM-XXXX-XXXX-XXXX`) and Complimentary Café Passes (`DVR-XXXXXX`) operate directly through authenticated PostgreSQL RPCs and are unaffected.
- Bank observation (`OBSERVED_SUCCESS`) and return URLs never activate memberships automatically; settlement reconciliation (`RECONCILED`) or authenticated admin approval is strictly required.
