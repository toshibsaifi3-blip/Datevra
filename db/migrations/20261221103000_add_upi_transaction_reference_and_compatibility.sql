-- Add a unique UPI transaction reference and keep app-specific intent launch support in the frontend.
-- This updates both membership and café order generation without changing amounts or beneficiary details.

CREATE OR REPLACE FUNCTION public.service_create_direct_upi_order(
  p_user_id uuid,
  p_plan_id text,
  p_datevra_order_id text,
  p_expected_amount_inr integer
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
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
  SELECT * INTO v_payment FROM public.payments
   WHERE user_id = p_user_id AND plan_id = p_plan_id AND status = 'pending' AND gateway = 'direct_upi'
   ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    v_payment := public.service_create_direct_upi_payment_order_base(p_user_id,p_plan_id,p_datevra_order_id,p_expected_amount_inr);
  END IF;
  v_plan_note := CASE p_plan_id WHEN 'connect' THEN 'Datevra Select' WHEN 'plus' THEN 'Datevra Signature' ELSE 'Datevra Prive' END;
  v_is_upgrade := COALESCE((v_payment.metadata->>'upgrade_credit_inr')::integer, 0) > 0;
  v_note := left(CASE WHEN v_is_upgrade THEN v_plan_note || ' Upgrade ' ELSE v_plan_note || ' ' END || v_payment.datevra_order_id,80);
  v_encoded_note := replace(replace(replace(v_note,' ','%20'),'&','%26'),'=','%3D');
  v_amount_str := to_char(v_payment.amount_paise::numeric / 100.0,'FM9999999990.00');
  v_intent_uri := 'upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&tr='
    || v_payment.datevra_order_id || '&am=' || v_amount_str || '&cu=INR&tn=' || v_encoded_note;
  UPDATE public.payments SET gateway_status='ACTIVE',method='direct_upi',upi_intent_uri=v_intent_uri,
    metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('upi_id','9971480701-1@nyes',
      'payee_name','NEW RUBBER TYRES','bank_name','Indian Overseas Bank','upi_intent_uri',v_intent_uri,'checkout_mode','direct_upi'),
    updated_at=v_now WHERE id=v_payment.id RETURNING * INTO v_payment;
  RETURN v_payment;
END;
$function$;

CREATE OR REPLACE FUNCTION public.service_create_cafe_upi_order(
  p_user_id uuid,p_cafe_id text,p_order_id text,p_reservation_date date,p_preferred_time text,
  p_guest_count integer,p_contact_name text,p_contact_email text,p_note text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE
  v_cafe public.cafes%ROWTYPE; v_payment public.payments%ROWTYPE; v_amount integer;
  v_amount_paise bigint; v_uri text; v_metadata jsonb;
BEGIN
  IF p_user_id IS NULL OR p_cafe_id IS NULL OR btrim(p_order_id)='' THEN RAISE EXCEPTION 'INVALID_RESERVATION_ORDER'; END IF;
  IF p_reservation_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN RAISE EXCEPTION 'RESERVATION_DATE_IN_PAST'; END IF;
  IF p_guest_count IS NULL OR p_guest_count NOT BETWEEN 1 AND 12 THEN RAISE EXCEPTION 'INVALID_GUEST_COUNT'; END IF;
  IF length(btrim(COALESCE(p_preferred_time,''))) NOT BETWEEN 3 AND 40 THEN RAISE EXCEPTION 'INVALID_RESERVATION_TIME'; END IF;
  SELECT * INTO v_cafe FROM public.cafes WHERE id=p_cafe_id AND COALESCE(is_demo,false)=false;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAFE_NOT_AVAILABLE'; END IF;
  v_amount:=GREATEST(0,COALESCE(v_cafe.reservation_fee,499));
  IF v_amount<=0 THEN RAISE EXCEPTION 'INVALID_RESERVATION_FEE'; END IF;
  v_amount_paise:=v_amount::bigint*100;
  v_metadata:=jsonb_build_object('payment_flow','cafe_table_reservation','cafe_id',v_cafe.id,'cafe_name',v_cafe.name,
    'cafe_city',v_cafe.city,'cafe_address',v_cafe.address,'reservation_date',p_reservation_date::text,
    'preferred_time',btrim(p_preferred_time),'guest_count',p_guest_count,'contact_name',NULLIF(btrim(p_contact_name),''),
    'contact_email',NULLIF(lower(btrim(p_contact_email)),''),'note',NULLIF(btrim(p_note),''));
  v_uri:='upi://pay?pa=9971480701-1@nyes&pn=NEW%20RUBBER%20TYRES&tr='||p_order_id
    ||'&am='||to_char(v_amount,'FM999999990')||'.00&cu=INR&tn='||replace('Datevra Cafe '||p_order_id,' ','%20');
  INSERT INTO public.payments(user_id,kind,amount,status,method,gateway,datevra_order_id,amount_paise,currency,
    gateway_status,reconciliation_status,upi_intent_uri,metadata)
  VALUES(p_user_id,'table_reservation',v_amount,'pending','upi','direct_upi',p_order_id,v_amount_paise,'INR',
    'ACTIVE','unreconciled',v_uri,v_metadata) RETURNING * INTO v_payment;
  RETURN jsonb_build_object('payment_id',v_payment.id,'datevra_order_id',p_order_id,'amount',v_amount,
    'amount_paise',v_amount_paise,'upi_intent_uri',v_uri,'metadata',v_metadata);
END;
$function$;
