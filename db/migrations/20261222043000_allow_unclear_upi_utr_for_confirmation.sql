CREATE OR REPLACE FUNCTION public.service_submit_direct_upi_payment_proof(p_payment_id uuid, p_user_id uuid, p_datevra_order_id text, p_utr text, p_screenshot_storage_path text, p_screenshot_sha256 text, p_screenshot_mime_type text, p_screenshot_file_size integer, p_paid_at_claimed timestamp with time zone, p_user_confirmed_paid boolean, p_ocr_extracted_utr text, p_ocr_payment_date date, p_ocr_amount_paise bigint, p_ocr_confidence numeric, p_ai_generated_probability numeric, p_edited_or_composited_probability numeric, p_image_analysis jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_payment             public.payments%ROWTYPE;
  v_clean_utr           text := upper(regexp_replace(COALESCE(p_utr, ''), '\s+', '', 'g'));
  v_clean_order         text := btrim(COALESCE(p_datevra_order_id, ''));
  v_clean_sha           text := lower(btrim(COALESCE(p_screenshot_sha256, '')));
  v_dup_utr_payment     boolean := false;
  v_dup_utr_proof       boolean := false;
  v_dup_screenshot      boolean := false;
  v_prior_same_payment  integer := 0;
  v_recent_same_user    integer := 0;
  v_flags               jsonb := jsonb_build_array(
    jsonb_build_object(
      'code', 'UNVERIFIED_EVIDENCE',
      'severity', 'low',
      'message', 'UTR and screenshot are checked by Datevra before a one-time membership pass is issued.'
    )
  );
  v_risk                integer := 0;
  v_status              text := 'pending_review';
  v_proof               public.upi_payment_proofs%ROWTYPE;
  v_bank_tx             public.bank_transactions%ROWTYPE;
  v_now                 timestamptz := now();
  v_expected_paise      bigint;
  v_activation          jsonb;
BEGIN
  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);
  IF p_paid_at_claimed IS NULL THEN RAISE EXCEPTION 'PAYMENT_DATE_REQUIRED'; END IF;
  IF (p_paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date <>
     (v_now AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'PAYMENT_NOT_SAME_DAY';
  END IF;

  IF NOT COALESCE(p_user_confirmed_paid, false) THEN
    RAISE EXCEPTION 'CONFIRMATION_REQUIRED';
  END IF;
  IF v_clean_utr !~ '^[A-Z0-9]{6,40}$' THEN
    RAISE EXCEPTION 'INVALID_UTR_FORMAT';
  END IF;
  IF v_clean_sha !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_SCREENSHOT_HASH';
  END IF;
  IF p_screenshot_mime_type NOT IN ('image/png', 'image/jpeg', 'image/webp') THEN
    RAISE EXCEPTION 'INVALID_SCREENSHOT_MIME';
  END IF;
  IF p_screenshot_file_size IS NULL OR p_screenshot_file_size <= 0 OR p_screenshot_file_size > 5242880 THEN
    RAISE EXCEPTION 'INVALID_SCREENSHOT_SIZE';
  END IF;

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND gateway = 'direct_upi'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;
  IF v_payment.user_id <> p_user_id THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_payment.status = 'verified' THEN
    RAISE EXCEPTION 'PAYMENT_ALREADY_VERIFIED';
  END IF;
  IF v_payment.status = 'refunded' THEN
    RAISE EXCEPTION 'PAYMENT_ALREADY_REFUNDED';
  END IF;
  IF v_clean_order <> '' AND COALESCE(v_payment.datevra_order_id, '') <> v_clean_order THEN
    RAISE EXCEPTION 'ORDER_REFERENCE_MISMATCH';
  END IF;
  IF p_ocr_extracted_utr IS NULL THEN
    IF p_image_analysis IS NULL OR p_image_analysis->>'ocr_utr_match' <> 'false' THEN
      RAISE EXCEPTION 'OCR_UTR_ANALYSIS_INVALID';
    END IF;
  ELSIF upper(regexp_replace(COALESCE(p_ocr_extracted_utr, ''), '\s+', '', 'g')) <> v_clean_utr THEN
    RAISE EXCEPTION 'OCR_UTR_MISMATCH';
  END IF;
  IF p_ocr_payment_date IS NULL
     OR p_ocr_payment_date <> (v_now AT TIME ZONE 'Asia/Kolkata')::date
     OR p_ocr_payment_date <> (p_paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'OCR_DATE_MISMATCH';
  END IF;
  IF p_ocr_confidence IS NULL OR p_ocr_confidence < 0.80 OR p_ocr_confidence > 1 THEN
    RAISE EXCEPTION 'OCR_CONFIDENCE_TOO_LOW';
  END IF;
  IF p_ai_generated_probability IS NULL OR p_ai_generated_probability < 0 OR p_ai_generated_probability >= 0.65
     OR p_edited_or_composited_probability IS NULL OR p_edited_or_composited_probability < 0
     OR p_edited_or_composited_probability >= 0.65 THEN
    RAISE EXCEPTION 'SCREENSHOT_SUSPICIOUS';
  END IF;
  IF p_image_analysis IS NULL OR p_image_analysis->>'receipt_visible' <> 'true'
     OR upper(regexp_replace(COALESCE(p_image_analysis->>'utr', ''), '\s+', '', 'g')) <> v_clean_utr
     OR (p_ocr_extracted_utr IS NOT NULL AND p_image_analysis->>'ocr_utr_match' <> 'true')
     OR (p_ocr_extracted_utr IS NULL AND p_image_analysis->>'ocr_utr_match' <> 'false')
     OR p_image_analysis->>'payment_date' <> p_ocr_payment_date::text
     OR NULLIF(p_image_analysis->>'amount_inr', '') IS NULL
     OR round((p_image_analysis->>'amount_inr')::numeric * 100)::bigint <> p_ocr_amount_paise
     OR NULLIF(p_image_analysis->>'model', '') IS NULL
     OR NULLIF(p_image_analysis->>'confidence', '') IS NULL
     OR NULLIF(p_image_analysis->>'ai_generated_probability', '') IS NULL
     OR NULLIF(p_image_analysis->>'edited_or_composited_probability', '') IS NULL
     OR abs((p_image_analysis->>'confidence')::numeric - p_ocr_confidence) > 0.0001
     OR abs((p_image_analysis->>'ai_generated_probability')::numeric - p_ai_generated_probability) > 0.0001
     OR abs((p_image_analysis->>'edited_or_composited_probability')::numeric - p_edited_or_composited_probability) > 0.0001 THEN
    RAISE EXCEPTION 'SCREENSHOT_ANALYSIS_INVALID';
  END IF;
  IF p_ocr_amount_paise IS NULL OR p_ocr_amount_paise <> COALESCE(v_payment.amount_paise, round(v_payment.amount * 100)::bigint) THEN
    RAISE EXCEPTION 'OCR_AMOUNT_MISMATCH';
  END IF;

  -- Strict duplicate UTR check across verified payments and active proof submissions
  SELECT EXISTS (
    SELECT 1 FROM public.payments
    WHERE id <> v_payment.id
      AND utr IS NOT NULL
      AND upper(btrim(utr)) = v_clean_utr
  ) INTO v_dup_utr_payment;

  SELECT EXISTS (
    SELECT 1 FROM public.upi_payment_proofs
    WHERE upper(btrim(utr)) = v_clean_utr
  ) INTO v_dup_utr_proof;

  IF v_dup_utr_payment OR v_dup_utr_proof THEN
    INSERT INTO public.direct_upi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'DUPLICATE_UTR_REJECTED',
      v_payment.gateway_status, 'manual_review_required', 'DUPLICATE_UTR', v_clean_utr,
      'member', p_user_id, 'Rejected duplicate UTR submission before activation.', v_now
    );
    RAISE EXCEPTION 'DUPLICATE_UTR';
  END IF;

  -- Duplicate screenshot SHA-256 detection (flag for forensic review, do not lose evidence)
  SELECT EXISTS (
    SELECT 1 FROM public.upi_payment_proofs
    WHERE screenshot_sha256 = v_clean_sha
  ) INTO v_dup_screenshot;

  IF v_dup_screenshot THEN
    v_risk := v_risk + 80;
    v_flags := v_flags || jsonb_build_array(jsonb_build_object(
      'code', 'DUPLICATE_SCREENSHOT_HASH',
      'severity', 'critical',
      'message', 'Identical screenshot file (SHA-256 match) was previously uploaded.'
    ));
  END IF;

  SELECT count(*)::integer INTO v_prior_same_payment
  FROM public.upi_payment_proofs WHERE payment_id = v_payment.id;

  SELECT count(*)::integer INTO v_recent_same_user
  FROM public.upi_payment_proofs
  WHERE user_id = p_user_id AND submitted_at > v_now - interval '24 hours';

  IF v_prior_same_payment >= 1 OR v_recent_same_user >= 3 THEN
    v_risk := v_risk + 30;
    v_flags := v_flags || jsonb_build_array(jsonb_build_object(
      'code', 'REPEATED_SUBMISSION',
      'severity', 'medium',
      'message', 'Repeated proof submissions detected for this order or member within 24 hours.'
    ));
  END IF;

  IF p_paid_at_claimed IS NOT NULL THEN
    IF p_paid_at_claimed < v_payment.created_at - interval '1 minute' THEN
      v_risk := v_risk + 50;
      v_flags := v_flags || jsonb_build_array(jsonb_build_object(
        'code', 'TIMESTAMP_BEFORE_ORDER',
        'severity', 'high',
        'message', 'Claimed payment time is earlier than order creation time.'
      ));
    ELSIF p_paid_at_claimed > v_now + interval '5 minutes' THEN
      v_risk := v_risk + 40;
      v_flags := v_flags || jsonb_build_array(jsonb_build_object(
        'code', 'TIMESTAMP_IN_FUTURE',
        'severity', 'medium',
        'message', 'Claimed payment time is in the future.'
      ));
    END IF;
  END IF;

  IF p_screenshot_file_size < 2048 THEN
    v_risk := v_risk + 35;
    v_flags := v_flags || jsonb_build_array(jsonb_build_object(
      'code', 'SUSPICIOUS_FILE_METADATA',
      'severity', 'medium',
      'message', 'Screenshot file size is unusually small (< 2 KB).'
    ));
  END IF;

  -- OCR uncertainty is not a payment rejection. Retain the proof for payment
  -- confirmation, but do not issue a pass until the entered UTR is confirmed.
  IF p_ocr_extracted_utr IS NULL THEN
    v_risk := v_risk + 1;
    v_flags := v_flags || jsonb_build_array(jsonb_build_object(
      'code', 'OCR_UTR_UNCLEAR',
      'severity', 'low',
      'message', 'Receipt amount and date passed; UTR needs confirmation from the payment record.'
    ));
  END IF;

  v_risk := least(100, v_risk);
  IF v_risk >= 30 THEN
    v_status := 'flagged';
  END IF;

  INSERT INTO public.upi_payment_proofs (
    payment_id, user_id, datevra_order_id, utr,
    screenshot_storage_path, screenshot_sha256, screenshot_mime_type, screenshot_file_size,
    paid_at_claimed, user_confirmed_paid, verification_status,
    duplicate_utr_detected, duplicate_screenshot_detected,
    fraud_flags, fraud_risk_score, submitted_at, updated_at,
    ocr_extracted_utr, ocr_payment_date, ocr_amount_paise, ocr_confidence,
    ai_generated_suspected, ai_detection_confidence, ai_edit_risk, image_analysis
  ) VALUES (
    v_payment.id, p_user_id, COALESCE(v_payment.datevra_order_id, v_clean_order), v_clean_utr,
    p_screenshot_storage_path, v_clean_sha, p_screenshot_mime_type, p_screenshot_file_size,
    p_paid_at_claimed, true, v_status,
    false, v_dup_screenshot,
    v_flags, v_risk, v_now, v_now,
    p_ocr_extracted_utr, p_ocr_payment_date, p_ocr_amount_paise, p_ocr_confidence,
    (p_ai_generated_probability >= 0.65), p_ai_generated_probability,
    p_edited_or_composited_probability, p_image_analysis
  )
  RETURNING * INTO v_proof;

  UPDATE public.payments
     SET utr = v_clean_utr,
         status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
         gateway_status = 'MANUAL_REVIEW',
         reconciliation_status = 'manual_review_required',
         proof_submitted_at = v_now,
         manual_review_reason = CASE
           WHEN v_dup_screenshot THEN 'Duplicate screenshot hash flagged for manual review.'
           ELSE 'UPI proof submitted; automated screenshot and UTR checks are complete or under review.'
         END,
         updated_at = v_now
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  INSERT INTO public.direct_upi_payment_events (
    payment_id, datevra_order_id, gateway_payment_id, event_type,
    gateway_status, reconciliation_status, settlement_state, utr,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id,
    CASE WHEN v_dup_screenshot THEN 'PROOF_SUBMITTED_FLAGGED' ELSE 'PROOF_SUBMITTED' END,
    'MANUAL_REVIEW', 'manual_review_required', 'AWAITING_BANK_RECONCILIATION', v_clean_utr,
    'member', p_user_id,
    'Submitted UTR and screenshot proof (risk_score=' || v_risk::text || '). Pass issuance depends on all automated checks passing.',
    v_now
  );

  
  -- Issue a one-time, no-expiry membership pass after all screenshot/UTR checks pass.
  -- The user redeems the pass to start the membership clock.
  IF v_status = 'pending_review' AND v_risk = 0 AND NOT v_dup_screenshot THEN
    v_activation := datevra_internal.activate_direct_upi_membership_locked(
      v_payment.id,
      'system',
      p_user_id,
      v_clean_utr,
      'Datevra UPI screenshot and UTR verification passed; membership pass issued.'
    );

    SELECT * INTO v_proof FROM public.upi_payment_proofs WHERE id = v_proof.id;

    RETURN jsonb_build_object(
      'proof', to_jsonb(v_proof),
      'auto_reconciled', false,
      'membership_activated', false,
      'pass_issued', true,
      'membership_pass', v_activation,
      'pass_code', v_activation->>'pass_code'
    );
  END IF;

  RETURN jsonb_build_object(
    'proof', to_jsonb(v_proof),
    'auto_reconciled', false,
    'membership_activated', false
  );

END;
$function$
;
