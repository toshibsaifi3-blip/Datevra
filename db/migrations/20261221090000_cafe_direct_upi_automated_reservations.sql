-- Automated direct-UPI café table reservations.
-- Screenshot OCR/forensic checks are heuristic and do not independently prove bank settlement.
CREATE OR REPLACE FUNCTION public.service_create_cafe_upi_order(
  p_user_id uuid,
  p_cafe_id text,
  p_order_id text,
  p_reservation_date date,
  p_preferred_time text,
  p_guest_count integer,
  p_contact_name text,
  p_contact_email text,
  p_note text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cafe public.cafes%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_amount integer;
  v_amount_paise bigint;
  v_uri text;
  v_metadata jsonb;
BEGIN
  IF p_user_id IS NULL OR p_cafe_id IS NULL OR btrim(p_order_id) = '' THEN
    RAISE EXCEPTION 'INVALID_RESERVATION_ORDER';
  END IF;
  IF p_reservation_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'RESERVATION_DATE_IN_PAST';
  END IF;
  IF p_guest_count IS NULL OR p_guest_count NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'INVALID_GUEST_COUNT';
  END IF;
  IF length(btrim(COALESCE(p_preferred_time,''))) NOT BETWEEN 3 AND 40 THEN
    RAISE EXCEPTION 'INVALID_RESERVATION_TIME';
  END IF;
  SELECT * INTO v_cafe FROM public.cafes WHERE id = p_cafe_id AND COALESCE(is_demo,false)=false;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAFE_NOT_AVAILABLE'; END IF;
  v_amount := GREATEST(0, COALESCE(v_cafe.reservation_fee,499));
  IF v_amount <= 0 THEN RAISE EXCEPTION 'INVALID_RESERVATION_FEE'; END IF;
  v_amount_paise := v_amount::bigint * 100;
  v_metadata := jsonb_build_object(
    'payment_flow','cafe_table_reservation',
    'cafe_id',v_cafe.id,
    'cafe_name',v_cafe.name,
    'cafe_city',v_cafe.city,
    'cafe_address',v_cafe.address,
    'reservation_date',p_reservation_date::text,
    'preferred_time',btrim(p_preferred_time),
    'guest_count',p_guest_count,
    'contact_name',NULLIF(btrim(p_contact_name),''),
    'contact_email',NULLIF(lower(btrim(p_contact_email)),''),
    'note',NULLIF(btrim(p_note),'')
  );
  v_uri := 'upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am=' ||
    to_char(v_amount,'FM999999990') || '.00&cu=INR&tn=' ||
    replace('Datevra Cafe ' || p_order_id,' ','%20');
  INSERT INTO public.payments(
    user_id,kind,amount,status,method,gateway,datevra_order_id,amount_paise,currency,
    gateway_status,reconciliation_status,upi_intent_uri,metadata
  ) VALUES (
    p_user_id,'table_reservation',v_amount,'pending','upi','direct_upi',p_order_id,
    v_amount_paise,'INR','ACTIVE','unreconciled',v_uri,v_metadata
  ) RETURNING * INTO v_payment;
  RETURN jsonb_build_object(
    'payment_id',v_payment.id,
    'datevra_order_id',p_order_id,
    'amount',v_amount,
    'amount_paise',v_amount_paise,
    'upi_intent_uri',v_uri,
    'metadata',v_metadata
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_create_cafe_upi_order(uuid,text,text,date,text,integer,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_create_cafe_upi_order(uuid,text,text,date,text,integer,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.service_submit_direct_upi_cafe_payment_proof(
  p_payment_id uuid,
  p_user_id uuid,
  p_datevra_order_id text,
  p_utr text,
  p_screenshot_storage_path text,
  p_screenshot_sha256 text,
  p_screenshot_mime_type text,
  p_screenshot_file_size integer,
  p_paid_at_claimed timestamptz,
  p_ocr_extracted_utr text,
  p_ocr_payment_date date,
  p_ocr_amount_paise bigint,
  p_ocr_confidence numeric,
  p_ai_generated_probability numeric,
  p_edited_or_composited_probability numeric,
  p_image_analysis jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_proof public.upi_payment_proofs%ROWTYPE;
  v_meta jsonb;
  v_utr text := upper(regexp_replace(COALESCE(p_utr,''),'\\s+','','g'));
  v_now timestamptz := now();
  v_booking_id uuid;
  v_cafe_name text;
  v_cafe_id text;
  v_date text;
  v_time text;
  v_guests integer;
BEGIN
  PERFORM set_config('datevra.direct_upi_trusted_rpc','1',true);
  IF p_paid_at_claimed IS NULL OR (p_paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date <> (v_now AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'PAYMENT_NOT_SAME_DAY';
  END IF;
  IF v_utr !~ '^[A-Z0-9]{6,40}$' OR p_screenshot_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_PROOF';
  END IF;
  IF p_screenshot_mime_type NOT IN ('image/png','image/jpeg','image/webp') OR p_screenshot_file_size NOT BETWEEN 1 AND 5242880 THEN
    RAISE EXCEPTION 'INVALID_SCREENSHOT';
  END IF;
  SELECT * INTO v_payment FROM public.payments
    WHERE id=p_payment_id AND gateway='direct_upi' AND kind='table_reservation'
    FOR UPDATE;
  IF NOT FOUND OR v_payment.user_id <> p_user_id THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND_OR_FORBIDDEN'; END IF;
  IF v_payment.status='verified' THEN RAISE EXCEPTION 'PAYMENT_ALREADY_VERIFIED'; END IF;
  IF v_payment.datevra_order_id IS DISTINCT FROM p_datevra_order_id THEN RAISE EXCEPTION 'ORDER_REFERENCE_MISMATCH'; END IF;
  v_meta := v_payment.metadata;
  IF v_meta->>'payment_flow' <> 'cafe_table_reservation' THEN RAISE EXCEPTION 'INVALID_PAYMENT_PURPOSE'; END IF;
  IF upper(regexp_replace(COALESCE(p_ocr_extracted_utr,''),'\\s+','','g')) <> v_utr THEN RAISE EXCEPTION 'OCR_UTR_MISMATCH'; END IF;
  IF p_ocr_payment_date IS NULL OR p_ocr_payment_date <> (v_now AT TIME ZONE 'Asia/Kolkata')::date
     OR p_ocr_payment_date <> (p_paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date THEN RAISE EXCEPTION 'OCR_DATE_MISMATCH'; END IF;
  IF p_ocr_confidence IS NULL OR p_ocr_confidence < 0.80 OR p_ocr_confidence > 1 THEN RAISE EXCEPTION 'OCR_CONFIDENCE_TOO_LOW'; END IF;
  IF p_ai_generated_probability IS NULL OR p_ai_generated_probability >= 0.65
     OR p_edited_or_composited_probability IS NULL OR p_edited_or_composited_probability >= 0.65 THEN RAISE EXCEPTION 'SCREENSHOT_SUSPICIOUS'; END IF;
  IF p_ocr_amount_paise IS DISTINCT FROM COALESCE(v_payment.amount_paise,v_payment.amount::bigint*100) THEN RAISE EXCEPTION 'OCR_AMOUNT_MISMATCH'; END IF;
  IF p_image_analysis->>'receipt_visible' <> 'true'
     OR p_image_analysis->>'utr' <> v_utr
     OR p_image_analysis->>'payment_date' <> p_ocr_payment_date::text
     OR round((p_image_analysis->>'amount_inr')::numeric*100)::bigint <> p_ocr_amount_paise THEN
    RAISE EXCEPTION 'SCREENSHOT_ANALYSIS_INVALID';
  END IF;
  IF EXISTS(SELECT 1 FROM public.payments WHERE id<>p_payment_id AND upper(btrim(COALESCE(utr,'')))=v_utr)
     OR EXISTS(SELECT 1 FROM public.upi_payment_proofs WHERE upper(btrim(utr))=v_utr) THEN
    RAISE EXCEPTION 'DUPLICATE_UTR';
  END IF;
  IF EXISTS(SELECT 1 FROM public.upi_payment_proofs WHERE screenshot_sha256=p_screenshot_sha256) THEN
    RAISE EXCEPTION 'DUPLICATE_SCREENSHOT';
  END IF;

  INSERT INTO public.upi_payment_proofs(
    payment_id,user_id,datevra_order_id,utr,screenshot_storage_path,screenshot_sha256,
    screenshot_mime_type,screenshot_file_size,paid_at_claimed,user_confirmed_paid,
    verification_status,duplicate_utr_detected,duplicate_screenshot_detected,fraud_flags,
    fraud_risk_score,submitted_at,updated_at,ocr_extracted_utr,ocr_payment_date,
    ocr_amount_paise,ocr_confidence,ai_generated_suspected,ai_detection_confidence,
    ai_edit_risk,image_analysis
  ) VALUES (
    p_payment_id,p_user_id,p_datevra_order_id,v_utr,p_screenshot_storage_path,p_screenshot_sha256,
    p_screenshot_mime_type,p_screenshot_file_size,p_paid_at_claimed,true,'verified',
    false,false,'[]'::jsonb,0,v_now,v_now,v_utr,p_ocr_payment_date,p_ocr_amount_paise,
    p_ocr_confidence,false,p_ai_generated_probability,p_edited_or_composited_probability,p_image_analysis
  ) RETURNING * INTO v_proof;

  v_cafe_id := v_meta->>'cafe_id';
  v_cafe_name := v_meta->>'cafe_name';
  v_date := v_meta->>'reservation_date';
  v_time := v_meta->>'preferred_time';
  v_guests := (v_meta->>'guest_count')::integer;

  INSERT INTO public.date_bookings(
    user_id,partner_id,experience_id,cafe_id,date,time,venue,status,amount,payment_status,
    guest_count,contact_name,contact_email,note,payment_id,paid_at,confirmed_at,booking_type
  ) VALUES (
    p_user_id,NULL,NULL,v_cafe_id,v_date,v_time,
    COALESCE(v_cafe_name,'Datevra Café'), 'confirmed',v_payment.amount,'verified',
    v_guests,v_meta->>'contact_name',v_meta->>'contact_email',v_meta->>'note',
    p_payment_id,v_now,v_now,'table_reservation'
  ) RETURNING id INTO v_booking_id;

  UPDATE public.payments SET
    status='verified',verified_at=v_now,utr=v_utr,method='upi',
    gateway_status='AUTO_VERIFIED_SCREENSHOT',reconciliation_status='reconciled',
    reconciled_at=v_now,proof_submitted_at=v_now,booking_id=v_booking_id,
    manual_review_reason=NULL,updated_at=v_now
  WHERE id=p_payment_id;

  UPDATE public.cafes SET total_bookings=COALESCE(total_bookings,0)+1,
    revenue=COALESCE(revenue,0)+v_payment.amount,updated_at=v_now WHERE id=v_cafe_id;

  RETURN jsonb_build_object(
    'proof_id',v_proof.id,'booking_id',v_booking_id,'payment_id',p_payment_id,
    'reservation_status','CONFIRMED','confirmation_message','Your table is booked.',
    'cafe_id',v_cafe_id,'cafe_name',v_cafe_name,'date',v_date,'time',v_time,
    'guest_count',v_guests,'confirmed_at',v_now,'payment_reference',v_utr
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_submit_direct_upi_cafe_payment_proof(uuid,uuid,text,text,text,text,text,integer,timestamptz,text,date,bigint,numeric,numeric,numeric,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_submit_direct_upi_cafe_payment_proof(uuid,uuid,text,text,text,text,text,integer,timestamptz,text,date,bigint,numeric,numeric,numeric,jsonb) TO service_role;
