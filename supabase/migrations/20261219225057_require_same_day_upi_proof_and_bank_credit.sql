CREATE OR REPLACE FUNCTION public.guard_trusted_bank_transaction_match()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE v_valid boolean := false;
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
    SELECT 1 FROM public.payments p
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
      AND (NEW.order_ref IS NULL OR btrim(NEW.order_ref) = ''
           OR upper(btrim(NEW.order_ref)) = upper(btrim(COALESCE(p.datevra_order_id, ''))))
  ) INTO v_valid;

  IF NOT v_valid THEN
    RAISE EXCEPTION 'BANK_MATCH_REQUIRES_CLEAN_PROOF_AND_SAME_DAY_TRANSACTION';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.auto_activate_upi_proof_from_trusted_bank_tx()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_proof public.upi_payment_proofs%ROWTYPE;
  v_activation jsonb;
BEGIN
  IF NEW.source NOT IN ('trusted_webhook', 'bank_csv_import')
     OR NEW.currency <> 'INR'
     OR NEW.amount_paise IS NULL OR NEW.amount_paise <= 0
     OR NEW.transaction_at IS NULL
     OR NEW.beneficiary_upi_id <> '9971480701-1@nyes'
     OR NEW.bank_name <> 'Indian Overseas Bank'
     OR NEW.matched_payment_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT p.* INTO v_payment
  FROM public.payments p
  JOIN public.upi_payment_proofs proof ON proof.payment_id = p.id
  WHERE p.gateway = 'youpi_pg'
    AND p.kind = 'membership'
    AND p.status IN ('pending', 'failed')
    AND upper(btrim(proof.utr)) = upper(btrim(NEW.utr))
    AND COALESCE(p.amount_paise, p.amount::bigint * 100) = NEW.amount_paise
    AND proof.verification_status = 'pending_review'
    AND proof.duplicate_utr_detected IS FALSE
    AND proof.duplicate_screenshot_detected IS FALSE
    AND COALESCE(proof.fraud_risk_score, 100) = 0
    AND proof.paid_at_claimed IS NOT NULL
    AND (proof.paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date =
        (NEW.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
    AND (proof.submitted_at AT TIME ZONE 'Asia/Kolkata')::date =
        (NEW.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
    AND (NEW.order_ref IS NULL OR btrim(NEW.order_ref) = ''
         OR upper(btrim(NEW.order_ref)) = upper(btrim(COALESCE(p.datevra_order_id, ''))))
  ORDER BY p.created_at DESC, proof.submitted_at DESC
  LIMIT 1 FOR UPDATE OF p;

  IF v_payment.id IS NULL THEN RETURN NEW; END IF;

  SELECT * INTO v_proof
  FROM public.upi_payment_proofs
  WHERE payment_id = v_payment.id
    AND upper(btrim(utr)) = upper(btrim(NEW.utr))
    AND verification_status = 'pending_review'
    AND duplicate_utr_detected IS FALSE
    AND duplicate_screenshot_detected IS FALSE
    AND COALESCE(fraud_risk_score, 100) = 0
    AND paid_at_claimed IS NOT NULL
    AND (paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date =
        (NEW.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
    AND (submitted_at AT TIME ZONE 'Asia/Kolkata')::date =
        (NEW.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
  ORDER BY submitted_at DESC
  LIMIT 1 FOR UPDATE;

  IF v_proof.id IS NULL THEN RETURN NEW; END IF;

  UPDATE public.bank_transactions
  SET matched_payment_id = v_payment.id, reconciled_at = now()
  WHERE id = NEW.id AND matched_payment_id IS NULL;

  UPDATE public.payments
  SET bank_transaction_id = NEW.id, status = 'pending',
      utr = upper(btrim(NEW.utr)), updated_at = now()
  WHERE id = v_payment.id;

  UPDATE public.upi_payment_proofs
  SET verification_status = 'verified',
      review_note = 'Automatically reconciled against trusted bank transaction; exact UTR, INR amount, payee, bank, order reference and same-day India transaction date matched.',
      reviewed_at = now(), updated_at = now()
  WHERE id = v_proof.id;

  v_activation := datevra_internal.activate_youpi_membership_locked(
    v_payment.id, 'system', v_payment.user_id, upper(btrim(NEW.utr)),
    'Automatic trusted bank transaction reconciliation (' || NEW.source || ').'
  );

  INSERT INTO public.youpi_payment_events (
    payment_id, datevra_order_id, gateway_payment_id, event_type,
    gateway_status, reconciliation_status, settlement_state, utr,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id,
    'BANK_RECONCILED', 'RECONCILED', 'reconciled', 'RECONCILED',
    upper(btrim(NEW.utr)), 'system', v_payment.user_id,
    'Automatically matched trusted bank credit and activated membership.', now()
  );

  RETURN NEW;
END;
$$;
