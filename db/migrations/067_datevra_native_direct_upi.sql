-- Datevra-native direct UPI. This replaces the old gateway-coupled direct UPI path.
CREATE TABLE IF NOT EXISTS public.direct_upi_payment_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 payment_id uuid NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
 datevra_order_id text,
 gateway_payment_id text,
 event_type text NOT NULL,
 gateway_status text,
 reconciliation_status text,
 settlement_state text,
 utr text,
 delivery_id text,
 actor_type text NOT NULL DEFAULT 'system',
 actor_id uuid,
 note text,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_direct_upi_payment_events_payment
 ON public.direct_upi_payment_events(payment_id,created_at DESC);
ALTER TABLE public.direct_upi_payment_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS direct_upi_payment_events_admin_select ON public.direct_upi_payment_events;
CREATE POLICY direct_upi_payment_events_admin_select ON public.direct_upi_payment_events
 FOR SELECT TO authenticated USING (public.is_admin());
REVOKE ALL ON TABLE public.direct_upi_payment_events FROM PUBLIC,anon,authenticated;
GRANT SELECT ON TABLE public.direct_upi_payment_events TO authenticated;
GRANT ALL ON TABLE public.direct_upi_payment_events TO service_role;

-- Preserve previous direct-UPI order history while removing its old gateway label.
INSERT INTO public.direct_upi_payment_events
 (payment_id,datevra_order_id,gateway_payment_id,event_type,gateway_status,reconciliation_status,
  settlement_state,utr,delivery_id,actor_type,actor_id,note,metadata,created_at)
SELECT e.payment_id,e.datevra_order_id,e.gateway_payment_id,e.event_type,e.gateway_status,
 e.reconciliation_status,e.settlement_state,e.utr,e.delivery_id,e.actor_type,e.actor_id,e.note,e.metadata,e.created_at
FROM public.youpi_payment_events e
JOIN public.payments p ON p.id=e.payment_id
WHERE p.method='direct_upi' AND p.gateway='youpi_pg'
ON CONFLICT DO NOTHING;

UPDATE public.payments
 SET gateway='direct_upi',
     metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('gateway','direct_upi','checkout_mode','direct_upi'),
     updated_at=now()
 WHERE gateway='youpi_pg' AND method='direct_upi' AND status IN ('pending','failed');

CREATE OR REPLACE FUNCTION public.service_create_direct_upi_payment_order_base(p_user_id uuid, p_plan_id text, p_datevra_order_id text, p_expected_amount_inr integer)
 RETURNS payments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_plan_price      integer;
  v_plan_priority   integer;
  v_current_price   integer := 0;
  v_amount_due      integer;
  v_gst_rate_bps    integer := 1800;
  v_gst_amount_paise bigint;
  v_total_amount_paise bigint;
  v_active          public.subscriptions%ROWTYPE;
  v_last            public.subscriptions%ROWTYPE;
  v_active_priority integer := 0;
  v_last_priority   integer := 0;
  v_clean_order     text := btrim(COALESCE(p_datevra_order_id, ''));
  v_payment         public.payments%ROWTYPE;
  v_now             timestamptz := now();
BEGIN
  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  IF p_user_id IS NULL OR v_clean_order = '' THEN
    RAISE EXCEPTION 'INVALID_ORDER_PARAMETERS';
  END IF;

  IF p_plan_id NOT IN ('connect', 'plus', 'elite') THEN
    RAISE EXCEPTION 'INVALID_PLAN';
  END IF;

  SELECT price INTO v_plan_price
  FROM public.membership_plans
  WHERE id = p_plan_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_PLAN';
  END IF;

  IF p_expected_amount_inr IS NOT NULL AND p_expected_amount_inr <> v_plan_price THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH';
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND';
  END IF;

  PERFORM public.activate_due_scheduled_subscriptions(p_user_id);

  SELECT * INTO v_active
  FROM public.subscriptions
  WHERE user_id = p_user_id
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  ORDER BY started_at DESC, created_at DESC
  LIMIT 1;

  SELECT * INTO v_last
  FROM public.subscriptions
  WHERE user_id = p_user_id
    AND status = 'scheduled'
  ORDER BY started_at DESC, created_at DESC, id DESC
  LIMIT 1;

  v_plan_priority := CASE p_plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
  IF v_active.id IS NOT NULL THEN
    v_active_priority := CASE v_active.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
    IF v_plan_priority > v_active_priority THEN SELECT price INTO v_current_price FROM public.membership_plans WHERE id = v_active.plan_id; END IF;
  END IF;
  v_amount_due := v_plan_price - v_current_price;
  IF v_amount_due <= 0 THEN RAISE EXCEPTION 'NOT_AN_UPGRADE'; END IF;
  IF v_active.id IS NOT NULL THEN
    IF v_active.expires_at IS NULL THEN
      RAISE EXCEPTION 'LIFETIME_ACTIVE';
    END IF;
    v_active_priority := CASE v_active.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
    IF v_plan_priority < v_active_priority THEN
      RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED';
    END IF;
  END IF;

  IF v_last.id IS NOT NULL THEN
    v_last_priority := CASE v_last.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
    IF v_plan_priority < v_last_priority AND NOT (v_active.id IS NOT NULL AND p_plan_id = v_active.plan_id) THEN
      RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED';
    END IF;
  END IF;

  v_gst_amount_paise := round(v_amount_due::numeric * 100 * v_gst_rate_bps / 10000)::bigint;
  v_total_amount_paise := v_amount_due::bigint * 100 + v_gst_amount_paise;

  INSERT INTO public.payments (
    user_id,
    kind,
    amount,
    amount_paise,
    currency,
    plan_id,
    status,
    gateway,
    datevra_order_id,
    razorpay_order_id,
    gateway_status,
    reconciliation_status,
    method,
    metadata,
    created_at,
    updated_at
  ) VALUES (
    p_user_id,
    'membership',
    v_amount_due,
    v_total_amount_paise,
    'INR',
    p_plan_id,
    'pending',
    'direct_upi',
    v_clean_order,
    v_clean_order,
    'INITIATED',
    'unreconciled',
    'direct_upi',
    jsonb_build_object('gateway', 'direct_upi', 'paymentMethod', 'UPI', 'planId', p_plan_id, 'upgrade_from_plan_id', CASE WHEN v_active.id IS NULL THEN NULL ELSE v_active.plan_id END, 'full_plan_price_inr', v_plan_price, 'upgrade_credit_inr', v_current_price, 'price_ex_gst_paise', v_amount_due::bigint * 100, 'gst_rate_bps', v_gst_rate_bps, 'gst_amount_paise', v_gst_amount_paise, 'total_amount_paise', v_total_amount_paise),
    v_now,
    v_now
  )
  RETURNING * INTO v_payment;

  INSERT INTO public.direct_upi_payment_events (
    payment_id, datevra_order_id, event_type, gateway_status, reconciliation_status,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_clean_order, 'ORDER_CREATED', 'INITIATED', 'unreconciled',
    'member', p_user_id, 'Created Datevra membership UPI order.', v_now
  );

  RETURN v_payment;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.service_create_direct_upi_order(p_user_id uuid, p_plan_id text, p_datevra_order_id text, p_expected_amount_inr integer)
 RETURNS payments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_payment      public.payments%ROWTYPE;
  v_plan_note    text;
  v_is_upgrade   boolean;
  v_note         text;
  v_encoded_note text;
  v_amount_str   text;
  v_intent_uri   text;
  v_now          timestamptz := now();
BEGIN
  IF p_user_id IS NULL OR p_plan_id NOT IN ('connect', 'plus', 'elite') THEN
    RAISE EXCEPTION 'INVALID_ORDER_PARAMETERS';
  END IF;

  -- Serialize attempts for the same member/tier before checking the partial unique index.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_plan_id, 0));
  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  -- Reuse the existing pending Datevra direct UPI/direct-UPI order. Never create a duplicate row.
  SELECT *
    INTO v_payment
    FROM public.payments
   WHERE user_id = p_user_id
     AND plan_id = p_plan_id
     AND status = 'pending'
   ORDER BY created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    IF v_payment.gateway <> 'direct_upi' THEN
      RAISE EXCEPTION 'PENDING_PAYMENT_EXISTS';
    END IF;
  ELSE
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
$function$
;

CREATE OR REPLACE FUNCTION datevra_internal.activate_direct_upi_membership_locked(p_payment_id uuid, p_actor_type text, p_actor_id uuid, p_utr text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_payment         public.payments%ROWTYPE;
  v_active          public.subscriptions%ROWTYPE;
  v_last            public.subscriptions%ROWTYPE;
  v_sub             public.subscriptions%ROWTYPE;
  v_plan_price      integer;
  v_expected_amount integer;
  v_plan_priority   integer;
  v_active_priority integer := 0;
  v_last_priority   integer := 0;
  v_now             timestamptz := now();
  v_start           timestamptz := v_now;
  v_end             timestamptz;
  v_shift           interval := interval '30 days';
  v_queued          boolean := false;
  v_clean_utr       text := NULLIF(upper(btrim(COALESCE(p_utr, ''))), '');
  v_utr_conflict    uuid;
  v_gst_rate_bps    integer := 0;
  v_gst_amount_paise bigint;
  v_expected_total_amount_paise bigint;
BEGIN
  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  IF v_payment.kind <> 'membership' OR v_payment.user_id IS NULL OR v_payment.plan_id NOT IN ('connect', 'plus', 'elite') THEN
    RAISE EXCEPTION 'INVALID_MEMBERSHIP_PAYMENT';
  END IF;

  SELECT price INTO v_plan_price
  FROM public.membership_plans
  WHERE id = v_payment.plan_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_PLAN';
  END IF;

  SELECT * INTO v_active FROM public.subscriptions WHERE user_id = v_payment.user_id AND status = 'active' AND (expires_at IS NULL OR expires_at > now()) ORDER BY started_at DESC, created_at DESC LIMIT 1;
  v_plan_priority := CASE v_payment.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
  v_expected_amount := v_plan_price;
  IF v_active.id IS NOT NULL THEN
    v_active_priority := CASE v_active.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
    IF v_plan_priority > v_active_priority THEN SELECT GREATEST(v_plan_price - price, 0) INTO v_expected_amount FROM public.membership_plans WHERE id = v_active.plan_id; END IF;
  END IF;
  -- Existing pre-GST orders have no rate marker and retain their original amount.
  -- New orders are charged exactly 18%; no customer-submitted field controls this rate.
  IF v_payment.metadata->>'gst_rate_bps' = '1800' THEN
    v_gst_rate_bps := 1800;
  END IF;
  v_gst_amount_paise := round(v_expected_amount::numeric * 100 * v_gst_rate_bps / 10000)::bigint;
  v_expected_total_amount_paise := v_expected_amount::bigint * 100 + v_gst_amount_paise;

  IF v_expected_amount <= 0 OR v_payment.amount <> v_expected_amount OR COALESCE(v_payment.amount_paise, v_expected_amount * 100) <> v_expected_total_amount_paise THEN RAISE EXCEPTION 'AMOUNT_MISMATCH'; END IF;

  IF v_payment.status = 'verified' THEN
    SELECT * INTO v_sub FROM public.subscriptions WHERE payment_id = v_payment.id LIMIT 1;
    IF NOT FOUND THEN
      SELECT * INTO v_sub
      FROM public.subscriptions
      WHERE user_id = v_payment.user_id AND status = 'active'
      ORDER BY started_at DESC, created_at DESC
      LIMIT 1;
    END IF;
    RETURN jsonb_build_object(
      'already_verified', true,
      'payment_id', v_payment.id,
      'subscription_id', v_sub.id,
      'plan_id', v_payment.plan_id,
      'verified_at', v_payment.verified_at,
      'expires_at', v_sub.expires_at,
      'queued', COALESCE(v_sub.status = 'scheduled', false)
    );
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_STATUS';
  END IF;

  IF v_clean_utr IS NOT NULL THEN
    SELECT id INTO v_utr_conflict
    FROM public.payments
    WHERE id <> v_payment.id
      AND status = 'verified'
      AND utr IS NOT NULL
      AND upper(btrim(utr)) = v_clean_utr
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'UTR_ALREADY_USED';
    END IF;
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = v_payment.user_id FOR UPDATE;
  PERFORM public.activate_due_scheduled_subscriptions(v_payment.user_id);

  SELECT * INTO v_active
  FROM public.subscriptions
  WHERE user_id = v_payment.user_id
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  ORDER BY started_at DESC, created_at DESC
  LIMIT 1
  FOR UPDATE;

  SELECT * INTO v_last
  FROM public.subscriptions
  WHERE user_id = v_payment.user_id
    AND status = 'scheduled'
  ORDER BY started_at DESC, created_at DESC, id DESC
  LIMIT 1
  FOR UPDATE;

  v_plan_priority := CASE v_payment.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
  IF v_last.id IS NOT NULL THEN
    v_last_priority := CASE v_last.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
  END IF;

  IF v_active.id IS NOT NULL THEN
    IF v_active.expires_at IS NULL THEN
      RAISE EXCEPTION 'LIFETIME_ACTIVE';
    END IF;
    v_active_priority := CASE v_active.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
    IF v_plan_priority < v_active_priority THEN
      RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED';
    END IF;
  END IF;

  IF v_last.id IS NOT NULL
     AND v_plan_priority < v_last_priority
     AND NOT (v_active.id IS NOT NULL AND v_payment.plan_id = v_active.plan_id) THEN
    RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED';
  END IF;

  UPDATE public.payments
     SET status = 'verified',
         gateway_status = 'RECONCILED',
         reconciliation_status = 'reconciled',
         utr = COALESCE(v_clean_utr, utr),
         razorpay_payment_id = COALESCE(v_clean_utr, gateway_payment_id, razorpay_payment_id),
         verified_at = v_now,
         reconciled_at = COALESCE(reconciled_at, v_now),
         reviewed_by = CASE WHEN p_actor_type = 'admin' THEN p_actor_id ELSE reviewed_by END,
         reviewed_at = CASE WHEN p_actor_type = 'admin' THEN v_now ELSE reviewed_at END,
         manual_review_reason = NULL,
         updated_at = v_now
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  IF v_active.id IS NOT NULL AND v_active.plan_id <> v_payment.plan_id THEN
    UPDATE public.subscriptions SET plan_id = v_payment.plan_id, payment_id = v_payment.id, updated_at = v_now WHERE id = v_active.id RETURNING * INTO v_sub;
    v_end := v_active.expires_at;
    UPDATE public.profiles SET plan_id = v_payment.plan_id, plan_expires_at = v_end WHERE id = v_payment.user_id;
    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at, created_at) VALUES (v_payment.user_id, v_payment.plan_id, v_end, v_now) ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, expires_at = EXCLUDED.expires_at, created_at = v_now;
  ELSIF v_active.id IS NOT NULL AND v_active.plan_id = v_payment.plan_id THEN
    v_end := v_active.expires_at + v_shift;

    UPDATE public.subscriptions
       SET expires_at = v_end,
           updated_at = v_now
     WHERE id = v_active.id
    RETURNING * INTO v_sub;

    UPDATE public.subscriptions
       SET started_at = started_at + v_shift,
           expires_at = expires_at + v_shift,
           updated_at = v_now
     WHERE user_id = v_payment.user_id
       AND status = 'scheduled';

    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at, created_at)
    VALUES (v_payment.user_id, v_active.plan_id, v_end, v_now)
    ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now;

    UPDATE public.profiles
       SET plan_id = v_active.plan_id,
           plan_expires_at = v_end
     WHERE id = v_payment.user_id;
  ELSIF v_active.id IS NULL AND v_last.id IS NULL THEN
    v_end := v_start + v_shift;

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, duration_days,
      status, started_at, activated_at, expires_at, auto_renew
    ) VALUES (
      v_payment.user_id, v_payment.plan_id, v_payment.id, 30,
      'active', v_start, v_now, v_end, false
    )
    ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_sub;

    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at, created_at)
    VALUES (v_payment.user_id, v_payment.plan_id, v_end, v_now)
    ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now;

    UPDATE public.profiles
       SET plan_id = v_payment.plan_id,
           plan_expires_at = v_end
     WHERE id = v_payment.user_id;
  ELSE
    v_queued := true;
    v_start := COALESCE(v_last.expires_at, v_active.expires_at);
    IF v_start IS NULL THEN
      RAISE EXCEPTION 'INVALID_QUEUE_START';
    END IF;
    v_end := v_start + v_shift;

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, duration_days,
      status, started_at, activated_at, expires_at, auto_renew
    ) VALUES (
      v_payment.user_id, v_payment.plan_id, v_payment.id, 30,
      'scheduled', v_start, NULL, v_end, false
    )
    ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING
    RETURNING * INTO v_sub;
  END IF;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    v_payment.user_id,
    'membership',
    CASE WHEN v_queued THEN 'Membership scheduled' ELSE 'Membership activated' END,
    CASE WHEN v_queued THEN
      'Your UPI payment has been reconciled. ' || v_payment.plan_id || ' starts on ' || to_char(v_start AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.'
    ELSE
      'Your UPI payment has been verified and reconciled. Membership active until ' || to_char(v_end AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.'
    END,
    '/membership'
  );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    CASE WHEN p_actor_type = 'admin' THEN p_actor_id ELSE v_payment.user_id END,
    CASE WHEN p_actor_type = 'admin' THEN 'admin' ELSE 'system' END,
    'payment.direct_upi_reconciled',
    'Verified Datevra direct UPI UPI payment ' || v_payment.id::text ||
    ' (order=' || COALESCE(v_payment.datevra_order_id, '-') ||
    ', utr=' || COALESCE(v_payment.utr, '-') ||
    ', ₹' || to_char(COALESCE(v_payment.amount_paise, v_payment.amount::bigint * 100)::numeric / 100, 'FM9999999990.00') || ')' ||
    CASE WHEN NULLIF(btrim(COALESCE(p_note, '')), '') IS NOT NULL THEN ': ' || btrim(p_note) ELSE '' END
  );

  RETURN jsonb_build_object(
    'already_verified', false,
    'payment_id', v_payment.id,
    'subscription_id', v_sub.id,
    'plan_id', v_payment.plan_id,
    'verified_at', v_now,
    'reconciled_at', v_payment.reconciled_at,
    'expires_at', v_end,
    'queued', v_queued
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.service_submit_direct_upi_payment_proof(p_payment_id uuid, p_user_id uuid, p_datevra_order_id text, p_utr text, p_screenshot_storage_path text, p_screenshot_sha256 text, p_screenshot_mime_type text, p_screenshot_file_size integer, p_paid_at_claimed timestamp with time zone DEFAULT NULL::timestamp with time zone, p_user_confirmed_paid boolean DEFAULT false)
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
      'message', 'Customer UTR and screenshot require independent bank-statement confirmation.'
    )
  );
  v_risk                integer := 0;
  v_status              text := 'pending_review';
  v_proof               public.upi_payment_proofs%ROWTYPE;
  v_bank_tx             public.bank_transactions%ROWTYPE;
  v_now                 timestamptz := now();
  v_expected_paise      bigint;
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

  -- Strict duplicate UTR check across verified payments and active proof submissions
  SELECT EXISTS (
    SELECT 1 FROM public.payments
    WHERE id <> v_payment.id
      AND status = 'verified'
      AND utr IS NOT NULL
      AND upper(btrim(utr)) = v_clean_utr
  ) INTO v_dup_utr_payment;

  SELECT EXISTS (
    SELECT 1 FROM public.upi_payment_proofs
    WHERE upper(btrim(utr)) = v_clean_utr
      AND verification_status <> 'rejected'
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

  v_risk := least(100, v_risk);
  IF v_risk >= 30 THEN
    v_status := 'flagged';
  END IF;

  INSERT INTO public.upi_payment_proofs (
    payment_id, user_id, datevra_order_id, utr,
    screenshot_storage_path, screenshot_sha256, screenshot_mime_type, screenshot_file_size,
    paid_at_claimed, user_confirmed_paid, verification_status,
    duplicate_utr_detected, duplicate_screenshot_detected,
    fraud_flags, fraud_risk_score, submitted_at, updated_at
  ) VALUES (
    v_payment.id, p_user_id, COALESCE(v_payment.datevra_order_id, v_clean_order), v_clean_utr,
    p_screenshot_storage_path, v_clean_sha, p_screenshot_mime_type, p_screenshot_file_size,
    p_paid_at_claimed, true, v_status,
    false, v_dup_screenshot,
    v_flags, v_risk, v_now, v_now
  )
  RETURNING * INTO v_proof;

  UPDATE public.payments
     SET utr = v_clean_utr,
         status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
         gateway_status = 'MANUAL_REVIEW',
         reconciliation_status = 'manual_review_required',
         proof_submitted_at = v_now,
         manual_review_reason = CASE
           WHEN v_dup_screenshot THEN 'Duplicate screenshot hash flagged; awaiting bank-statement reconciliation.'
           ELSE 'UTR and screenshot submitted; awaiting independent bank-statement reconciliation.'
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
    'Submitted UTR and screenshot proof (risk_score=' || v_risk::text || '). Not verified until bank credit matches.',
    v_now
  );

  -- Auto-reconcile ONLY if a trusted bank transaction with matching UTR & exact amount ALREADY exists!
  v_expected_paise := COALESCE(v_payment.amount_paise, v_payment.amount::bigint * 100);
  SELECT * INTO v_bank_tx
  FROM public.bank_transactions
  WHERE upper(btrim(utr)) = v_clean_utr
    AND matched_payment_id IS NULL
  FOR UPDATE;

  IF FOUND
     AND v_bank_tx.amount_paise = v_expected_paise
     AND (v_bank_tx.order_ref IS NULL OR btrim(v_bank_tx.order_ref) = '' OR upper(btrim(v_bank_tx.order_ref)) = upper(btrim(COALESCE(v_payment.datevra_order_id, ''))))
     AND NOT v_dup_screenshot THEN
    UPDATE public.bank_transactions
       SET matched_payment_id = v_payment.id,
           reconciled_at = v_now
     WHERE id = v_bank_tx.id;

    UPDATE public.upi_payment_proofs
       SET verification_status = 'verified',
           review_note = 'Auto-reconciled against pre-imported trusted bank transaction.',
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = v_proof.id
    RETURNING * INTO v_proof;

    UPDATE public.payments
       SET bank_transaction_id = v_bank_tx.id
     WHERE id = v_payment.id;

    PERFORM datevra_internal.activate_direct_upi_membership_locked(
      v_payment.id,
      'system',
      p_user_id,
      v_clean_utr,
      'Auto-matched against trusted bank transaction ' || v_bank_tx.id::text
    );

    RETURN jsonb_build_object(
      'proof', to_jsonb(v_proof),
      'auto_reconciled', true,
      'bank_transaction_id', v_bank_tx.id
    );
  END IF;

  RETURN jsonb_build_object(
    'proof', to_jsonb(v_proof),
    'auto_reconciled', false
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_reconcile_direct_upi_bank_transaction(p_utr text, p_amount_paise bigint, p_order_ref text DEFAULT NULL::text, p_transaction_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_narration text DEFAULT ''::text, p_source text DEFAULT 'admin_manual'::text, p_source_batch_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_admin_id       uuid := auth.uid();
  v_clean_utr      text := upper(regexp_replace(COALESCE(p_utr, ''), '\s+', '', 'g'));
  v_clean_order    text := NULLIF(upper(btrim(COALESCE(p_order_ref, ''))), '');
  v_clean_source   text := CASE WHEN p_source IN ('admin_manual', 'bank_csv_import', 'trusted_webhook') THEN p_source ELSE 'admin_manual' END;
  v_bank_tx        public.bank_transactions%ROWTYPE;
  v_payment        public.payments%ROWTYPE;
  v_expected_paise bigint;
  v_activation     jsonb;
  v_now            timestamptz := now();
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_clean_utr !~ '^[A-Z0-9]{6,40}$' THEN
    RAISE EXCEPTION 'INVALID_UTR_FORMAT';
  END IF;
  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;

  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  -- Record bank transaction idempotently (unique on UTR)
  INSERT INTO public.bank_transactions (
    utr, amount_paise, currency, order_ref, transaction_at,
    narration, source, source_batch_id, recorded_by, created_at
  ) VALUES (
    v_clean_utr, p_amount_paise, 'INR', v_clean_order, p_transaction_at,
    left(COALESCE(p_narration, ''), 500), v_clean_source, NULLIF(btrim(COALESCE(p_source_batch_id, '')), ''),
    v_admin_id, v_now
  )
  ON CONFLICT ((upper(btrim(utr)))) DO NOTHING;

  SELECT * INTO v_bank_tx
  FROM public.bank_transactions
  WHERE upper(btrim(utr)) = v_clean_utr
  FOR UPDATE;

  IF v_bank_tx.matched_payment_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'already_reconciled', true,
      'matched', true,
      'bank_transaction_id', v_bank_tx.id,
      'payment_id', v_bank_tx.matched_payment_id,
      'utr', v_clean_utr
    );
  END IF;

  IF v_bank_tx.amount_paise <> p_amount_paise THEN
    RAISE EXCEPTION 'BANK_TRANSACTION_AMOUNT_CONFLICT';
  END IF;

  -- Locate matching payment by order reference first (strongest match), then UTR
  IF v_clean_order IS NOT NULL THEN
    SELECT * INTO v_payment
    FROM public.payments
    WHERE gateway = 'direct_upi'
      AND upper(btrim(COALESCE(datevra_order_id, ''))) = v_clean_order
    FOR UPDATE;
  END IF;

  IF v_payment.id IS NULL THEN
    SELECT * INTO v_payment
    FROM public.payments
    WHERE gateway = 'direct_upi'
      AND (
        (utr IS NOT NULL AND upper(btrim(utr)) = v_clean_utr)
        OR id IN (
          SELECT payment_id FROM public.upi_payment_proofs
          WHERE upper(btrim(utr)) = v_clean_utr AND verification_status <> 'rejected'
        )
      )
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF v_payment.id IS NULL THEN
    RETURN jsonb_build_object(
      'already_reconciled', false,
      'matched', false,
      'bank_transaction_id', v_bank_tx.id,
      'utr', v_clean_utr,
      'message', 'Bank transaction saved securely. No matching pending order found yet.'
    );
  END IF;

  IF v_payment.status = 'verified' THEN
    UPDATE public.bank_transactions
       SET matched_payment_id = v_payment.id,
           reconciled_at = COALESCE(reconciled_at, v_now)
     WHERE id = v_bank_tx.id;
    RETURN jsonb_build_object(
      'already_reconciled', true,
      'matched', true,
      'bank_transaction_id', v_bank_tx.id,
      'payment_id', v_payment.id,
      'utr', v_clean_utr
    );
  END IF;

  v_expected_paise := COALESCE(v_payment.amount_paise, v_payment.amount::bigint * 100);
  IF v_expected_paise <> p_amount_paise THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH: Expected % paise, bank credit is % paise.', v_expected_paise, p_amount_paise;
  END IF;

  UPDATE public.bank_transactions
     SET matched_payment_id = v_payment.id,
         reconciled_at = v_now
   WHERE id = v_bank_tx.id;

  UPDATE public.payments
     SET status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
         bank_transaction_id = v_bank_tx.id,
         utr = v_clean_utr,
         updated_at = v_now
   WHERE id = v_payment.id;

  UPDATE public.upi_payment_proofs
     SET verification_status = CASE WHEN upper(btrim(utr)) = v_clean_utr THEN 'verified' ELSE verification_status END,
         review_note = COALESCE(NULLIF(btrim(COALESCE(p_narration, '')), ''), 'Verified against bank transaction ' || v_clean_utr),
         reviewed_by = v_admin_id,
         reviewed_at = v_now,
         updated_at = v_now
   WHERE payment_id = v_payment.id
     AND verification_status <> 'rejected';

  v_activation := datevra_internal.activate_direct_upi_membership_locked(
    v_payment.id,
    'admin',
    v_admin_id,
    v_clean_utr,
    'Bank transaction reconciled (' || v_clean_source || '): ' || COALESCE(NULLIF(btrim(COALESCE(p_narration, '')), ''), v_clean_utr)
  );

  INSERT INTO public.direct_upi_payment_events (
    payment_id, datevra_order_id, gateway_payment_id, event_type,
    gateway_status, reconciliation_status, settlement_state, utr,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'BANK_RECONCILED',
    'RECONCILED', 'reconciled', 'RECONCILED', v_clean_utr,
    'admin', v_admin_id,
    'Matched trusted bank transaction ' || v_bank_tx.id::text || ' (' || v_clean_source || ').',
    v_now
  );

  RETURN jsonb_build_object(
    'already_reconciled', false,
    'matched', true,
    'bank_transaction_id', v_bank_tx.id,
    'payment_id', v_payment.id,
    'utr', v_clean_utr,
    'activation', v_activation
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_review_direct_upi_proof(p_proof_id uuid, p_decision text, p_reason text)
 RETURNS upi_payment_proofs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_admin_id   uuid := auth.uid();
  v_decision   text := lower(btrim(COALESCE(p_decision, '')));
  v_clean_note text := btrim(COALESCE(p_reason, ''));
  v_proof      public.upi_payment_proofs%ROWTYPE;
  v_now        timestamptz := now();
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_decision NOT IN ('flag', 'reject') THEN
    RAISE EXCEPTION 'INVALID_DECISION';
  END IF;
  IF v_clean_note = '' THEN
    RAISE EXCEPTION 'REVIEW_REASON_REQUIRED';
  END IF;

  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  SELECT * INTO v_proof FROM public.upi_payment_proofs WHERE id = p_proof_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROOF_NOT_FOUND';
  END IF;
  IF v_proof.verification_status = 'verified' THEN
    RAISE EXCEPTION 'CANNOT_MODIFY_VERIFIED_PROOF';
  END IF;

  UPDATE public.upi_payment_proofs
     SET verification_status = CASE WHEN v_decision = 'flag' THEN 'flagged' ELSE 'rejected' END,
         review_note = v_clean_note,
         reviewed_by = v_admin_id,
         reviewed_at = v_now,
         updated_at = v_now
   WHERE id = p_proof_id
  RETURNING * INTO v_proof;

  IF v_decision = 'reject' THEN
    UPDATE public.payments
       SET status = CASE WHEN status = 'verified' THEN status ELSE 'failed' END,
           gateway_status = CASE WHEN status = 'verified' THEN gateway_status ELSE 'FAILED' END,
           reconciliation_status = CASE WHEN status = 'verified' THEN reconciliation_status ELSE 'rejected' END,
           manual_review_reason = CASE WHEN status = 'verified' THEN manual_review_reason ELSE v_clean_note END,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = v_proof.payment_id;
  ELSE
    UPDATE public.payments
       SET gateway_status = CASE WHEN status = 'verified' THEN gateway_status ELSE 'MANUAL_REVIEW' END,
           reconciliation_status = CASE WHEN status = 'verified' THEN reconciliation_status ELSE 'manual_review_required' END,
           manual_review_reason = CASE WHEN status = 'verified' THEN manual_review_reason ELSE v_clean_note END,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = v_proof.payment_id;
  END IF;

  INSERT INTO public.direct_upi_payment_events (
    payment_id, datevra_order_id, event_type, gateway_status, reconciliation_status,
    settlement_state, utr, actor_type, actor_id, note, created_at
  ) VALUES (
    v_proof.payment_id, v_proof.datevra_order_id,
    CASE WHEN v_decision = 'flag' THEN 'PROOF_FLAGGED_SUSPICIOUS' ELSE 'PROOF_REJECTED' END,
    CASE WHEN v_decision = 'flag' THEN 'MANUAL_REVIEW' ELSE 'FAILED' END,
    CASE WHEN v_decision = 'flag' THEN 'manual_review_required' ELSE 'rejected' END,
    CASE WHEN v_decision = 'flag' THEN 'SUSPICIOUS' ELSE 'REJECTED' END,
    v_proof.utr, 'admin', v_admin_id, v_clean_note, v_now
  );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id, 'admin',
    CASE WHEN v_decision = 'flag' THEN 'payment.proof_flagged' ELSE 'payment.proof_rejected' END,
    'Proof ' || v_proof.id::text || ' (utr=' || v_proof.utr || '): ' || v_clean_note
  );

  RETURN v_proof;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.auto_activate_direct_upi_proof_from_trusted_bank_tx()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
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
  WHERE p.gateway = 'direct_upi'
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

  v_activation := datevra_internal.activate_direct_upi_membership_locked(
    v_payment.id, 'system', v_payment.user_id, upper(btrim(NEW.utr)),
    'Automatic trusted bank transaction reconciliation (' || NEW.source || ').'
  );

  INSERT INTO public.direct_upi_payment_events (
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
$function$
;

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

CREATE OR REPLACE FUNCTION public.protect_payment_gateway_writes()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
BEGIN
  IF (
      (NEW.gateway = 'direct_upi' AND current_setting('datevra.direct_upi_trusted_rpc', true) IS DISTINCT FROM '1')
      OR
      (NEW.gateway = 'youpi_pg' AND current_setting('datevra.youpi_trusted_rpc', true) IS DISTINCT FROM '1')
     )
     AND COALESCE(auth.role(), '') <> 'service_role'
     AND session_user NOT IN ('postgres','supabase_admin') THEN
    RAISE EXCEPTION 'PAYMENT_SERVER_ONLY: payment records may only be written through trusted server functions.';
  END IF;
  RETURN NEW;
END;
$function$
  END IF;
  RETURN NEW;
END;
$function$
;


-- Rebind server-only payment write guard to the Datevra-native gateway.
DROP TRIGGER IF EXISTS trg_protect_youpi_payment_writes ON public.payments;
DROP TRIGGER IF EXISTS trg_protect_payment_gateway_writes ON public.payments;
CREATE TRIGGER trg_protect_payment_gateway_writes
 BEFORE INSERT OR UPDATE ON public.payments
 FOR EACH ROW EXECUTE FUNCTION public.protect_payment_gateway_writes();

-- Rebind bank transaction triggers to Datevra-native activation and matching functions.
DROP TRIGGER IF EXISTS trg_auto_activate_upi_proof_from_trusted_bank_tx ON public.bank_transactions;
DROP TRIGGER IF EXISTS trg_auto_activate_direct_upi_proof_from_trusted_bank_tx ON public.bank_transactions;
CREATE TRIGGER trg_auto_activate_direct_upi_proof_from_trusted_bank_tx
 AFTER INSERT ON public.bank_transactions
 FOR EACH ROW EXECUTE FUNCTION public.auto_activate_direct_upi_proof_from_trusted_bank_tx();

DROP TRIGGER IF EXISTS trg_guard_trusted_bank_transaction_match ON public.bank_transactions;
DROP TRIGGER IF EXISTS trg_guard_direct_upi_bank_transaction_match ON public.bank_transactions;
CREATE TRIGGER trg_guard_direct_upi_bank_transaction_match
 BEFORE UPDATE OF matched_payment_id ON public.bank_transactions
 FOR EACH ROW EXECUTE FUNCTION public.guard_direct_upi_bank_transaction_match();

REVOKE ALL ON FUNCTION public.service_create_direct_upi_payment_order_base(uuid,text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.service_create_direct_upi_payment_order_base(uuid,text,text,integer) TO service_role;
REVOKE ALL ON FUNCTION public.service_create_direct_upi_order(uuid,text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.service_create_direct_upi_order(uuid,text,text,integer) TO service_role;
REVOKE ALL ON FUNCTION public.service_submit_direct_upi_payment_proof(uuid,uuid,text,text,text,text,text,integer,timestamptz,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.service_submit_direct_upi_payment_proof(uuid,uuid,text,text,text,text,text,integer,timestamptz,boolean) TO service_role;
REVOKE ALL ON FUNCTION datevra_internal.activate_direct_upi_membership_locked(uuid,text,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION datevra_internal.activate_direct_upi_membership_locked(uuid,text,uuid,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.admin_reconcile_direct_upi_bank_transaction(text,bigint,text,timestamptz,text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_reconcile_direct_upi_bank_transaction(text,bigint,text,timestamptz,text,text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.admin_review_direct_upi_proof(uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_review_direct_upi_proof(uuid,text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.auto_activate_direct_upi_proof_from_trusted_bank_tx() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.guard_direct_upi_bank_transaction_match() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.protect_payment_gateway_writes() FROM PUBLIC,anon,authenticated;
