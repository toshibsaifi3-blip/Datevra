-- Retire the removed gateway's callable database surface while preserving historical rows/functions.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public','datevra_internal')
      AND (
        p.proname ILIKE '%youpi%'
        OR p.proname IN (
          'service_submit_upi_payment_proof',
          'admin_reconcile_bank_transaction',
          'admin_review_upi_proof',
          'auto_activate_upi_proof_from_trusted_bank_tx',
          'guard_trusted_bank_transaction_match'
        )
      )
  LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role',
      r.signature
    );
  END LOOP;
END $$;

REVOKE ALL ON TABLE public.youpi_payment_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON TABLE public.youpi_webhook_deliveries FROM PUBLIC,anon,authenticated,service_role;
