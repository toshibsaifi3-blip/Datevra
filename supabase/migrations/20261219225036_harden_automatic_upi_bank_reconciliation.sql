CREATE OR REPLACE FUNCTION public.guard_trusted_bank_transaction_match()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_valid boolean := false;
BEGIN
  IF NEW.matched_payment_id IS NULL
     OR NEW.matched_payment_id IS NOT DISTINCT FROM OLD.matched_payment_id
     OR NEW.source NOT IN ('trusted_webhook', 'bank_csv_import') THEN
    RETURN NEW;
  END IF;

  IF NEW.currency <> 'INR'
     OR NEW.amount_paise IS NULL OR NEW.amount_paise <= 0
     OR NEW.transaction_at IS NULL
     OR NEW.beneficiary_upi_id <> '9971480701-1@nyes'
     OR NEW.bank_name <> 'Indian Overseas Bank' THEN
    RAISE EXCEPTION 'BANK_TRANSACTION_NOT_TRUSTED';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.payments p
    JOIN public.upi_payment_proofs proof ON proof.payment_id = p.id
    WHERE p.id = NEW.matched_payment_id
      AND p.gateway = 'youpi_pg'
      AND p.kind = 'membership'
      AND p.status IN ('pending', 'failed')
      AND COALESCE(p.amount_paise, p.amount::bigint * 100) = NEW.amount_paise
      AND upper(btrim(proof.utr)) = upper(btrim(NEW.utr))
      AND proof.verification_status IN ('pending_review', 'verified')
      AND proof.duplicate_utr_detected IS FALSE
      AND proof.duplicate_screenshot_detected IS FALSE
      AND COALESCE(proof.fraud_risk_score, 100) = 0
      AND proof.paid_at_claimed IS NOT NULL
      AND (proof.paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date =
          (NEW.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
      AND (proof.submitted_at AT TIME ZONE 'Asia/Kolkata')::date =
          (NEW.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
      AND (
        NEW.order_ref IS NULL OR btrim(NEW.order_ref) = ''
        OR upper(btrim(NEW.order_ref)) = upper(btrim(COALESCE(p.datevra_order_id, '')))
      )
  ) INTO v_valid;

  IF NOT v_valid THEN
    RAISE EXCEPTION 'BANK_MATCH_REQUIRES_CLEAN_PROOF_AND_SAME_DAY_TRANSACTION';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_trusted_bank_transaction_match ON public.bank_transactions;
CREATE TRIGGER trg_guard_trusted_bank_transaction_match
BEFORE UPDATE OF matched_payment_id ON public.bank_transactions
FOR EACH ROW
EXECUTE FUNCTION public.guard_trusted_bank_transaction_match();

REVOKE ALL ON FUNCTION public.guard_trusted_bank_transaction_match() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auto_activate_upi_proof_from_trusted_bank_tx() FROM PUBLIC, anon, authenticated;
