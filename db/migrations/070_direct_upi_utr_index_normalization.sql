DROP INDEX IF EXISTS public.ux_payments_utr_global;
CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_utr_global
 ON public.payments (upper(btrim(utr)))
 WHERE utr IS NOT NULL AND btrim(utr) <> '';

DROP INDEX IF EXISTS public.ux_upi_payment_proofs_utr_global;
