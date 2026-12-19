CREATE TABLE IF NOT EXISTS public.direct_upi_bank_webhook_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 event_id text NOT NULL UNIQUE,
 payload_sha256 text NOT NULL,
 status text NOT NULL DEFAULT 'received',
 bank_transaction_id uuid REFERENCES public.bank_transactions(id) ON DELETE SET NULL,
 note text,
 processed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.direct_upi_bank_webhook_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.direct_upi_bank_webhook_deliveries FROM PUBLIC,anon,authenticated;
GRANT ALL ON TABLE public.direct_upi_bank_webhook_deliveries TO service_role;
