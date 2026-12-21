# Datevra native direct UPI bank feed

The Datevra-owned receiver is deployed at:

`POST https://buendstsgzdcmzaodurp.supabase.co/functions/v1/direct-upi-bank-webhook`

It accepts only signed transaction events. It does not trust a UTR or screenshot by itself.

## Supabase Edge Function secrets

Set these in Supabase Dashboard → Edge Functions → Secrets:

- `GEMINI_API_KEY` — Google AI Studio API key used by `upi-submit-proof` for screenshot OCR and synthetic/edit-risk screening.
- `DATEVRA_DIRECT_UPI_BANK_WEBHOOK_SECRET` — long random secret shared only with the bank or approved transaction-feed relay.
- `DATEVRA_PAYMENT_VISION_MODEL` — optional; defaults to `gemini-3.5-flash-lite`.

Never put these values in frontend code or GitHub.

## Signed event contract

Headers:

- `Content-Type: application/json`
- `x-datevra-bank-timestamp: <Unix timestamp in seconds>`
- `x-datevra-bank-signature: sha256=<lowercase HMAC-SHA256 hex>`

Signature input is the exact raw request body prefixed with the timestamp and a dot:

`HMAC_SHA256(secret, timestamp + "." + rawBody)`

The timestamp must be within five minutes of server time.

JSON body:

```json
{
  "eventId": "unique-bank-event-id",
  "utr": "UPI_REFERENCE_NUMBER",
  "amountPaise": 129900,
  "currency": "INR",
  "bankName": "Indian Overseas Bank",
  "beneficiaryUpiId": "9971480701-1@nyes",
  "transactionAt": "2026-12-20T10:15:00+05:30",
  "orderRef": "DVR_MEM_ORDER_REFERENCE",
  "narration": "Optional bank narration"
}
```

The endpoint rejects stale or invalid signatures, repeated event IDs with changed payloads, invalid UTRs, wrong bank/payee, non-INR currency, and invalid amounts. Duplicate UTRs are idempotent only when the existing bank record matches the same transaction details.

## Activation sequence

1. The member's screenshot is checked server-side for OCR UTR, transaction date, amount, and synthetic/edit-risk signals.
2. The typed UTR must match OCR exactly; screenshot date and entered date must both be today in India; amount must match the Datevra order.
3. The database blocks UTR reuse globally.
4. Membership activates only when the signed bank feed confirms the exact UTR, amount, beneficiary, and transaction date against the pending proof/order.

## Important integration dependency

This receiver is Datevra's side of the bank-feed contract. It does not make Indian Overseas Bank send events automatically. IOB or an approved bank-feed provider must supply a transaction notification/API integration and be configured to sign/send this contract. Obtain the provider's official payload/signature specification before connecting it.

AI-image screening is a probabilistic risk signal, not a forensic guarantee. It is used to reject clearly suspicious submissions; the trusted bank credit remains the final payment authority.
