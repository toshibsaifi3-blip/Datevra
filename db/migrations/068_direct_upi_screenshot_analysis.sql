-- Direct UPI proof-analysis audit fields and native admin fallback.
ALTER TABLE public.upi_payment_proofs
 ADD COLUMN IF NOT EXISTS ocr_extracted_utr text,
 ADD COLUMN IF NOT EXISTS ocr_payment_date date,
 ADD COLUMN IF NOT EXISTS ocr_amount_paise bigint,
 ADD COLUMN IF NOT EXISTS ocr_confidence numeric(5,4),
 ADD COLUMN IF NOT EXISTS ai_generated_suspected boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS ai_detection_confidence numeric(5,4),
 ADD COLUMN IF NOT EXISTS image_analysis jsonb NOT NULL DEFAULT '{}'::jsonb;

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
  IF v_decision NOT IN ('approve', 'reject', 'hold') THEN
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

REVOKE ALL ON FUNCTION public.admin_review_direct_upi_payment(uuid,text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_review_direct_upi_payment(uuid,text,text,text) TO authenticated;
