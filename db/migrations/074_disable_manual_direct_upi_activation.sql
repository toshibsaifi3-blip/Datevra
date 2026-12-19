-- Only a signed trusted bank webhook may introduce an activating bank credit.
CREATE OR REPLACE FUNCTION public.guard_direct_upi_bank_transaction_match()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE v_valid boolean := false;
BEGIN
  IF NEW.matched_payment_id IS NULL
     OR NEW.matched_payment_id IS NOT DISTINCT FROM OLD.matched_payment_id
     OR NEW.source <> 'trusted_webhook' THEN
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
      AND p.gateway = 'direct_upi'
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
$function$
;

-- Admins may hold/reject suspicious proofs, but may not approve or activate membership.
CREATE OR REPLACE FUNCTION public.admin_review_direct_upi_payment(p_payment_id uuid, p_decision text, p_utr text DEFAULT NULL::text, p_reason text DEFAULT ''::text)
 RETURNS payments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_admin_id   uuid := auth.uid();
  v_payment    public.payments%ROWTYPE;
  v_decision   text := lower(btrim(COALESCE(p_decision, '')));
  v_clean_utr  text := NULLIF(upper(btrim(COALESCE(p_utr, ''))), '');
  v_clean_note text := btrim(COALESCE(p_reason, ''));
  v_now        timestamptz := now();
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_decision NOT IN ('reject', 'hold') THEN
    RAISE EXCEPTION 'INVALID_DECISION';
  END IF;
  IF v_clean_note = '' THEN
    RAISE EXCEPTION 'REVIEW_REASON_REQUIRED';
  END IF;

  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND gateway = 'direct_upi'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  IF v_payment.status = 'refunded' THEN
    RAISE EXCEPTION 'ALREADY_REFUNDED';
  END IF;

  IF v_decision = 'approve' THEN
    IF v_clean_utr IS NULL AND NULLIF(upper(btrim(COALESCE(v_payment.utr, ''))), '') IS NULL THEN
      RAISE EXCEPTION 'UTR_REQUIRED_FOR_APPROVAL';
    END IF;

    PERFORM datevra_internal.activate_direct_upi_membership_locked(
      v_payment.id,
      'admin',
      v_admin_id,
      COALESCE(v_clean_utr, v_payment.utr),
      v_clean_note
    );

    SELECT * INTO v_payment FROM public.payments WHERE id = p_payment_id;
    INSERT INTO public.direct_upi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_RECONCILED',
      'RECONCILED', 'reconciled', 'RECONCILED', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );
    RETURN v_payment;
  ELSIF v_decision = 'reject' THEN
    IF v_payment.status = 'verified' THEN
      RAISE EXCEPTION 'CANNOT_REJECT_VERIFIED_PAYMENT';
    END IF;
    UPDATE public.payments
       SET status = 'failed',
           gateway_status = 'FAILED',
           reconciliation_status = 'rejected',
           utr = COALESCE(v_clean_utr, utr),
           manual_review_reason = v_clean_note,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;

    INSERT INTO public.direct_upi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_REJECTED',
      'FAILED', 'rejected', 'NOT_RECONCILED', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );

    INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
    VALUES (v_admin_id, 'admin', 'payment.direct_upi_rejected',
      'Rejected Direct UPI payment ' || v_payment.id::text || ': ' || v_clean_note);

    RETURN v_payment;
  ELSE
    -- 'hold' -> flag for investigation without activating or expiring
    UPDATE public.payments
       SET status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
           gateway_status = 'MANUAL_REVIEW',
           reconciliation_status = 'manual_review_required',
           utr = COALESCE(v_clean_utr, utr),
           manual_review_reason = v_clean_note,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;

    INSERT INTO public.direct_upi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_HELD_FOR_REVIEW',
      'MANUAL_REVIEW', 'manual_review_required', 'MANUAL_REVIEW', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );

    RETURN v_payment;
  END IF;
END;
$function$
;

REVOKE ALL ON FUNCTION public.admin_reconcile_direct_upi_bank_transaction(text,bigint,text,timestamptz,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_review_direct_upi_payment(uuid,text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_review_direct_upi_payment(uuid,text,text,text) TO authenticated;
