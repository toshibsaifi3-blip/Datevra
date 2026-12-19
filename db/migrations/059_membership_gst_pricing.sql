-- Add 18% GST to new membership checkout totals without changing historical orders.
-- Existing pending orders without a GST metadata marker retain their original amount.
CREATE OR REPLACE FUNCTION public.service_create_youpi_payment_order(
  p_user_id uuid,
  p_plan_id text,
  p_datevra_order_id text,
  p_expected_amount_inr integer
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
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
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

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
    'youpi_pg',
    v_clean_order,
    v_clean_order,
    'INITIATED',
    'unreconciled',
    'youpi_upi',
    jsonb_build_object('gateway', 'youpi_pg', 'paymentMethod', 'UPI', 'planId', p_plan_id, 'upgrade_from_plan_id', CASE WHEN v_active.id IS NULL THEN NULL ELSE v_active.plan_id END, 'full_plan_price_inr', v_plan_price, 'upgrade_credit_inr', v_current_price, 'price_ex_gst_paise', v_amount_due::bigint * 100, 'gst_rate_bps', v_gst_rate_bps, 'gst_amount_paise', v_gst_amount_paise, 'total_amount_paise', v_total_amount_paise),
    v_now,
    v_now
  )
  RETURNING * INTO v_payment;

  INSERT INTO public.youpi_payment_events (
    payment_id, datevra_order_id, event_type, gateway_status, reconciliation_status,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_clean_order, 'ORDER_CREATED', 'INITIATED', 'unreconciled',
    'member', p_user_id, 'Created Datevra membership UPI order.', v_now
  );

  RETURN v_payment;
END;
$$;


CREATE OR REPLACE FUNCTION datevra_internal.activate_youpi_membership_locked(
  p_payment_id uuid,
  p_actor_type text,
  p_actor_id uuid,
  p_utr text,
  p_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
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
  PERFORM set_config('datevra.youpi_trusted_rpc', '1', true);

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
    'payment.youpi_reconciled',
    'Verified YOUPI UPI payment ' || v_payment.id::text ||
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
$$;


