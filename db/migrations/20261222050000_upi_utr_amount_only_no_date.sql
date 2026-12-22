-- Datevra UPI proof verification: only entered UTR + exact receipt amount are compared.
-- Payment timestamps and receipt dates are intentionally not verification criteria.
-- Relocated from 032_upi_utr_amount_only_no_date.sql to run strictly AFTER
-- 20261222043000_allow_unclear_upi_utr_for_confirmation.sql on clean sequential replays.
-- Safe to re-run: idempotent against both prior (077_) and current (20261222043000_) definitions.

DO $migration$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'service_submit_direct_upi_payment_proof'
    AND pg_get_function_identity_arguments(p.oid) =
      'p_payment_id uuid, p_user_id uuid, p_datevra_order_id text, p_utr text, p_screenshot_storage_path text, p_screenshot_sha256 text, p_screenshot_mime_type text, p_screenshot_file_size integer, p_paid_at_claimed timestamp with time zone, p_user_confirmed_paid boolean, p_ocr_extracted_utr text, p_ocr_payment_date date, p_ocr_amount_paise bigint, p_ocr_confidence numeric, p_ai_generated_probability numeric, p_edited_or_composited_probability numeric, p_image_analysis jsonb';

  IF v_def IS NULL THEN RAISE EXCEPTION 'Membership UPI proof RPC not found'; END IF;

  -- Remove payment date requirement (matches both 077_ and 20261222043000_ formatting)
  v_def := replace(v_def, $old$
  IF p_paid_at_claimed IS NULL THEN RAISE EXCEPTION 'PAYMENT_DATE_REQUIRED'; END IF;
  IF (p_paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date <>
     (v_now AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'PAYMENT_NOT_SAME_DAY';
  END IF;

$old$, '');
  v_def := regexp_replace(
    v_def,
    '[[:space:]]*IF[[:space:]]+p_paid_at_claimed[[:space:]]+IS[[:space:]]+NULL[[:space:]]+THEN[[:space:]]+RAISE[[:space:]]+EXCEPTION[[:space:]]+''PAYMENT_DATE_REQUIRED'';[[:space:]]*END[[:space:]]+IF;',
    '',
    'gi'
  );
  v_def := regexp_replace(
    v_def,
    '[[:space:]]*IF[[:space:]]+\(p_paid_at_claimed[[:space:]]+AT[[:space:]]+TIME[[:space:]]+ZONE[[:space:]]+''Asia/Kolkata''\)::date[[:space:]]*<>[[:space:]]*\(v_now[[:space:]]+AT[[:space:]]+TIME[[:space:]]+ZONE[[:space:]]+''Asia/Kolkata''\)::date[[:space:]]+THEN[[:space:]]*RAISE[[:space:]]+EXCEPTION[[:space:]]+''PAYMENT_NOT_SAME_DAY'';[[:space:]]*END[[:space:]]+IF;',
    '',
    'gi'
  );

  -- Remove OCR date mismatch check (matches both 077_ and 20261222043000_ variants)
  v_def := replace(v_def, $old$
  IF p_ocr_payment_date IS NULL
     OR p_ocr_payment_date <> (v_now AT TIME ZONE 'Asia/Kolkata')::date
     OR p_ocr_payment_date <> (p_paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'OCR_DATE_MISMATCH';
  END IF;
$old$, '');
  v_def := replace(v_def, $old$
  IF p_ocr_payment_date IS NULL
     OR p_ocr_payment_date <> (p_paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'OCR_DATE_MISMATCH';
  END IF;
$old$, '');

  -- Remove payment_date / payment_date_match JSON assertions while preserving amount_inr check
  v_def := replace(v_def, $old$
     OR p_image_analysis->>'payment_date' <> p_ocr_payment_date::text
     OR p_image_analysis->>'payment_date_match' <> 'true' THEN
$old$, $old$
     OR NULLIF(p_image_analysis->>'amount_inr', '') IS NULL
     OR round((p_image_analysis->>'amount_inr')::numeric * 100)::bigint <> p_ocr_amount_paise THEN
$old$);
  v_def := replace(v_def, E'\n     OR p_image_analysis->>''payment_date'' <> p_ocr_payment_date::text', '');

  -- Ensure exact amount check exists (only insert when not already present, e.g. 077_)
  IF position('OCR_AMOUNT_MISMATCH' in v_def) = 0 THEN
    v_def := replace(
      v_def,
      '  -- Strict duplicate UTR check across verified payments and active proof submissions',
$old$
  IF p_ocr_amount_paise IS NULL
     OR p_ocr_amount_paise <> COALESCE(v_payment.amount_paise, round(v_payment.amount * 100)::bigint) THEN
    RAISE EXCEPTION 'OCR_AMOUNT_MISMATCH';
  END IF;

  -- Strict duplicate UTR check across verified payments and active proof submissions
$old$
    );
  END IF;

  v_def := replace(v_def, 'AI_UTR_DATE_VERIFIED', 'AI_UTR_AMOUNT_VERIFIED');
  v_def := replace(v_def,
    'UTR and screenshot are checked by Datevra before a one-time membership pass is issued.',
    'UTR and screenshot amount are checked by Datevra before a one-time membership pass is issued.');
  v_def := replace(v_def,
    'Datevra UPI screenshot and UTR verification passed; membership pass issued.',
    'Datevra UPI screenshot UTR and amount verification passed; membership pass issued.');

  IF position('PAYMENT_DATE_REQUIRED' in v_def) > 0
     OR position('PAYMENT_NOT_SAME_DAY' in v_def) > 0
     OR position('OCR_DATE_MISMATCH' in v_def) > 0
     OR position('payment_date_match' in v_def) > 0
     OR position('p_image_analysis->>''payment_date''' in v_def) > 0
     OR position('OCR_AMOUNT_MISMATCH' in v_def) = 0
     OR position('p_image_analysis->>''amount_inr''' in v_def) = 0 THEN
    RAISE EXCEPTION 'Membership UPI proof RPC failed UTR/amount-only assertions';
  END IF;
  EXECUTE v_def;
END
$migration$;

DO $migration$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'service_submit_direct_upi_cafe_payment_proof';

  IF v_def IS NULL THEN RAISE EXCEPTION 'Cafe UPI proof RPC not found'; END IF;

  v_def := regexp_replace(v_def,
    '  IF p_paid_at_claimed IS NULL OR \(p_paid_at_claimed AT TIME ZONE ''Asia/Kolkata''\)::date <> \(v_now AT TIME ZONE ''Asia/Kolkata''\)::date THEN[[:space:]]*RAISE EXCEPTION ''PAYMENT_NOT_SAME_DAY'';[[:space:]]*END IF;',
    '', 'g');
  v_def := regexp_replace(v_def,
    '  IF p_ocr_payment_date IS NULL OR p_ocr_payment_date <> \(v_now AT TIME ZONE ''Asia/Kolkata''\)::date[[:space:]]*OR p_ocr_payment_date <> \(p_paid_at_claimed AT TIME ZONE ''Asia/Kolkata''\)::date THEN RAISE EXCEPTION ''OCR_DATE_MISMATCH''; END IF;',
    '', 'g');
  v_def := replace(v_def,
$old$     OR p_image_analysis->>'payment_date' <> p_ocr_payment_date::text
     OR round((p_image_analysis->>'amount_inr')::numeric*100)::bigint <> p_ocr_amount_paise THEN
$old$,
$old$     OR NULLIF(p_image_analysis->>'amount_inr','') IS NULL
     OR round((p_image_analysis->>'amount_inr')::numeric*100)::bigint <> p_ocr_amount_paise THEN
$old$);

  v_def := replace(v_def,
    '  IF p_ocr_amount_paise IS DISTINCT FROM COALESCE(v_payment.amount_paise,v_payment.amount::bigint*100) THEN RAISE EXCEPTION ''OCR_AMOUNT_MISMATCH''; END IF;',
    '  IF p_ocr_amount_paise IS NULL OR p_ocr_amount_paise IS DISTINCT FROM COALESCE(v_payment.amount_paise,round(v_payment.amount*100)::bigint) THEN RAISE EXCEPTION ''OCR_AMOUNT_MISMATCH''; END IF;');

  IF position('PAYMENT_NOT_SAME_DAY' in v_def) > 0
     OR position('OCR_DATE_MISMATCH' in v_def) > 0
     OR position('p_image_analysis->>''payment_date''' in v_def) > 0
     OR position('amount_inr' in v_def) = 0 THEN
    RAISE EXCEPTION 'Cafe UPI proof RPC failed UTR/amount-only assertions';
  END IF;
  EXECUTE v_def;
END
$migration$;
