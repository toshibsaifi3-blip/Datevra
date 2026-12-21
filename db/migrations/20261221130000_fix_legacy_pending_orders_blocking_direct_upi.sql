-- Prevent retired legacy payment rows from blocking the current direct-UPI checkout.
-- Only pending direct-UPI orders are reusable by the native Datevra UPI flow.
-- Historical legacy rows are intentionally left unchanged for audit history.

CREATE OR REPLACE FUNCTION public.service_create_direct_upi_order(
  p_user_id uuid,
  p_plan_id text,
  p_datevra_order_id text,
  p_expected_amount_inr integer
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $function$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_plan_note text;
  v_is_upgrade boolean;
  v_note text;
  v_encoded_note text;
  v_amount_str text;
  v_intent_uri text;
  v_now timestamptz := now();
BEGIN
  IF p_user_id IS NULL OR p_plan_id NOT IN ('connect', 'plus', 'elite') THEN
    RAISE EXCEPTION 'INVALID_ORDER_PARAMETERS';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_plan_id, 0));
  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  -- Reuse only a pending order from the currently active direct-UPI gateway.
  -- A legacy pending row is historical data, not a live checkout session.
  SELECT *
    INTO v_payment
    FROM public.payments
   WHERE user_id = p_user_id
     AND plan_id = p_plan_id
     AND status = 'pending'
     AND gateway = 'direct_upi'
   ORDER BY created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    v_payment := public.service_create_direct_upi_payment_order_base(
      p_user_id,
      p_plan_id,
      p_datevra_order_id,
      p_expected_amount_inr
    );
  END IF;

  v_plan_note := CASE p_plan_id
    WHEN 'connect' THEN 'Datevra Select'
    WHEN 'plus' THEN 'Datevra Signature'
    ELSE 'Datevra Prive'
  END;
  v_is_upgrade := COALESCE((v_payment.metadata->>'upgrade_credit_inr')::integer, 0) > 0;
  v_note := left(
    CASE WHEN v_is_upgrade THEN v_plan_note || ' Upgrade ' ELSE v_plan_note || ' ' END || v_payment.datevra_order_id,
    80
  );
  v_encoded_note := replace(replace(replace(v_note, ' ', '%20'), '&', '%26'), '=', '%3D');
  v_amount_str := to_char(v_payment.amount_paise::numeric / 100.0, 'FM9999999990.00');
  v_intent_uri := 'upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&am='
    || v_amount_str || '&cu=INR&tn=' || v_encoded_note;

  UPDATE public.payments
     SET gateway_status = 'ACTIVE',
         method = 'direct_upi',
         upi_intent_uri = v_intent_uri,
         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'upi_id', '9971480701-1@nyes',
           'payee_name', 'NEW RUBBER TYRES',
           'bank_name', 'Indian Overseas Bank',
           'upi_intent_uri', v_intent_uri,
           'checkout_mode', 'direct_upi'
         ),
         updated_at = v_now
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  RETURN v_payment;
END;
$function$;
