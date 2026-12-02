-- ============================================================================
-- DATEVRA Migration 033: Razorpay Payments verified_at Reconciliation,
-- Idempotent Webhook Tracking & Service-Role Atomic Activation/Refund RPCs
--
-- Phase 10 safeguards:
--   1. Adds missing public.payments.verified_at column expected by
--      supabase/functions/verify-payment and razorpay-webhook WITHOUT altering
--      any existing or historical placeholder payment rows.
--   2. Adds UNIQUE partial index on public.subscriptions(payment_id) WHERE
--      payment_id IS NOT NULL so a single verified payment can never activate
--      duplicate subscriptions even under concurrent verify + webhook races.
--   3. Adds public.payment_webhook_events for idempotent Razorpay webhook
--      deduplication (service_role only, zero client access).
--   4. Provides atomic service_role RPCs:
--      - public.service_activate_verified_payment()
--      - public.service_reconcile_refunded_payment()
--      so Razorpay verification & webhooks properly link subscriptions.payment_id,
--      issue datevra_internal.plan_update_intents for protect_profile_fields(),
--      set payments.verified_at, and emit /membership notifications cleanly.
--   5. Updates public.admin_verify_payment() to populate verified_at = now().
-- ============================================================================

-- 1. Reconcile payments.verified_at (additive only; historical rows untouched)
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

COMMENT ON COLUMN public.payments.verified_at IS
  'Timestamp when payment verification succeeded via Razorpay signature/webhook or admin verification.';

-- 2. Prevent duplicate subscriptions for the same verified payment
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_unique_payment_id
  ON public.subscriptions (payment_id)
  WHERE payment_id IS NOT NULL;

-- 3. Idempotent Razorpay Webhook Event Ledger (service_role only)
CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  event_id            text PRIMARY KEY,
  event_type          text NOT NULL,
  razorpay_order_id   text,
  razorpay_payment_id text,
  status              text NOT NULL DEFAULT 'processed'
                      CHECK (status IN ('processed', 'ignored', 'failed')),
  detail              text,
  processed_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_order
  ON public.payment_webhook_events (razorpay_order_id, processed_at DESC);

ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_webhook_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.payment_webhook_events TO postgres, service_role;

-- 4. Atomic Service-Role Payment Activation RPC (used by verify-payment & razorpay-webhook)
CREATE OR REPLACE FUNCTION public.service_activate_verified_payment(
  p_payment_id uuid,
  p_razorpay_payment_id text,
  p_method text DEFAULT 'razorpay'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_admin_id uuid;
  v_previous_claim text;
  v_payment public.payments%ROWTYPE;
  v_sub public.subscriptions%ROWTYPE;
BEGIN
  IF p_razorpay_payment_id IS NULL OR left(btrim(p_razorpay_payment_id),4) <> 'pay_' THEN
    RAISE EXCEPTION 'INVALID_RAZORPAY_PAYMENT_ID';
  END IF;

  SELECT * INTO v_payment FROM public.payments WHERE id=p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;

  IF v_payment.status='verified' THEN
    IF v_payment.razorpay_payment_id IS DISTINCT FROM btrim(p_razorpay_payment_id) THEN
      RAISE EXCEPTION 'VERIFIED_PAYMENT_ID_MISMATCH';
    END IF;
    SELECT * INTO v_sub FROM public.subscriptions WHERE payment_id=p_payment_id LIMIT 1;
    IF NOT FOUND THEN
      SELECT * INTO v_sub FROM public.subscriptions
      WHERE user_id=v_payment.user_id AND status='active'
      ORDER BY started_at DESC,created_at DESC LIMIT 1;
    END IF;
    RETURN jsonb_build_object(
      'already_verified',true,'payment_id',v_payment.id,'subscription_id',v_sub.id,
      'plan_id',v_payment.plan_id,'verified_at',v_payment.verified_at,
      'expires_at',v_sub.expires_at,'queued',COALESCE(v_sub.status='scheduled',false)
    );
  END IF;
  IF v_payment.status<>'pending' THEN RAISE EXCEPTION 'INVALID_PAYMENT_STATUS'; END IF;

  -- Stage the gateway ID before invoking the same strict, queue-aware admin
  -- verifier used by the dashboard. Any error rolls this update back atomically.
  UPDATE public.payments
  SET razorpay_payment_id=btrim(p_razorpay_payment_id),
      method=COALESCE(NULLIF(btrim(p_method),''),'razorpay'),
      updated_at=now()
  WHERE id=p_payment_id;

  SELECT id INTO v_admin_id FROM public.profiles WHERE is_admin IS TRUE ORDER BY created_at LIMIT 1;
  IF v_admin_id IS NULL THEN RAISE EXCEPTION 'NO_ADMIN_CONFIGURED'; END IF;

  v_previous_claim := current_setting('request.jwt.claim.sub', true);
  BEGIN
    PERFORM set_config('request.jwt.claim.sub',v_admin_id::text,true);
    SELECT * INTO v_payment FROM public.admin_verify_payment(p_payment_id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claim.sub',COALESCE(v_previous_claim,''),true);
    RAISE;
  END;
  PERFORM set_config('request.jwt.claim.sub',COALESCE(v_previous_claim,''),true);

  SELECT * INTO v_sub FROM public.subscriptions WHERE payment_id=p_payment_id LIMIT 1;
  IF NOT FOUND THEN
    SELECT * INTO v_sub FROM public.subscriptions
    WHERE user_id=v_payment.user_id AND status='active'
    ORDER BY started_at DESC,created_at DESC LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'already_verified',false,'payment_id',v_payment.id,'subscription_id',v_sub.id,
    'plan_id',v_payment.plan_id,'verified_at',v_payment.verified_at,
    'expires_at',v_sub.expires_at,'queued',COALESCE(v_sub.status='scheduled',false)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_activate_verified_payment(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_activate_verified_payment(uuid,text,text) TO service_role;

-- 5. Atomic Service-Role Refund Reconciliation RPC (used by razorpay-webhook refund events)
CREATE OR REPLACE FUNCTION public.service_reconcile_refunded_payment(
  p_razorpay_payment_id text,
  p_reason text DEFAULT 'Razorpay refund processed'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_sub public.subscriptions%ROWTYPE;
  v_next public.subscriptions%ROWTYPE;
  v_shift interval;
  v_duration integer;
  v_manual_review boolean := false;
BEGIN
  SELECT * INTO v_payment
  FROM public.payments
  WHERE razorpay_payment_id=btrim(COALESCE(p_razorpay_payment_id,''))
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('reconciled',false,'reason','payment_not_found');
  END IF;
  IF v_payment.status='refunded' THEN
    RETURN jsonb_build_object('reconciled',true,'already_refunded',true,'payment_id',v_payment.id);
  END IF;

  UPDATE public.payments SET status='refunded',updated_at=now() WHERE id=v_payment.id;

  SELECT * INTO v_sub FROM public.subscriptions
  WHERE payment_id=v_payment.id LIMIT 1 FOR UPDATE;

  IF FOUND AND v_payment.user_id IS NOT NULL THEN
    IF v_sub.status='active' THEN
      UPDATE public.subscriptions SET status='cancelled',updated_at=now() WHERE id=v_sub.id;
      SELECT * INTO v_next FROM public.subscriptions
      WHERE user_id=v_payment.user_id AND status='scheduled'
      ORDER BY started_at,created_at,id LIMIT 1 FOR UPDATE;

      IF FOUND THEN
        v_shift := now()-v_next.started_at;
        UPDATE public.subscriptions
        SET started_at=started_at+v_shift,expires_at=expires_at+v_shift,updated_at=now()
        WHERE user_id=v_payment.user_id AND status='scheduled';
        PERFORM public.activate_due_scheduled_subscriptions(v_payment.user_id);
      ELSE
        INSERT INTO datevra_internal.plan_update_intents(user_id,plan_id,expires_at,created_at)
        VALUES(v_payment.user_id,v_sub.plan_id,now(),now())
        ON CONFLICT(user_id) DO UPDATE
          SET plan_id=EXCLUDED.plan_id,expires_at=EXCLUDED.expires_at,created_at=now();
        UPDATE public.profiles SET plan_id=v_sub.plan_id,plan_expires_at=now()
        WHERE id=v_payment.user_id;
      END IF;
    ELSIF v_sub.status='scheduled' THEN
      UPDATE public.subscriptions SET status='cancelled',updated_at=now() WHERE id=v_sub.id;
      v_duration := COALESCE(v_sub.duration_days,
        GREATEST(1,CEIL(EXTRACT(EPOCH FROM (v_sub.expires_at-v_sub.started_at))/86400)::integer));
      IF v_sub.expires_at IS NOT NULL THEN
        v_shift := make_interval(days => -v_duration);
        UPDATE public.subscriptions
        SET started_at=started_at+v_shift,expires_at=expires_at+v_shift,updated_at=now()
        WHERE user_id=v_payment.user_id AND status='scheduled' AND started_at>=v_sub.expires_at;
      END IF;
      PERFORM public.activate_due_scheduled_subscriptions(v_payment.user_id);
    END IF;
  ELSE
    v_manual_review := (v_payment.kind='membership');
  END IF;

  IF v_payment.user_id IS NOT NULL THEN
    INSERT INTO public.notifications(user_id,kind,title,body,link)
    VALUES(v_payment.user_id,'payment','Payment refunded',
      'Your Razorpay payment was refunded. Your membership entitlement has been reconciled where it could be linked automatically.',
      '/membership');
  END IF;

  INSERT INTO public.activity_logs(actor_role,action,detail)
  VALUES('system','payment.refunded_webhook',
    'Reconciled Razorpay refund '||p_razorpay_payment_id||': '||COALESCE(p_reason,'refund'));

  RETURN jsonb_build_object('reconciled',true,'already_refunded',false,
    'payment_id',v_payment.id,'manual_review_required',v_manual_review);
END;
$$;

REVOKE ALL ON FUNCTION public.service_reconcile_refunded_payment(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_reconcile_refunded_payment(text,text) TO service_role;

-- 6. Keep admin_verify_payment aligned with payments.verified_at

CREATE OR REPLACE FUNCTION public.admin_verify_payment(p_payment_id uuid)
 RETURNS payments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_admin_id uuid := auth.uid();
  v_payment public.payments%ROWTYPE;
  v_active public.subscriptions%ROWTYPE;
  v_last public.subscriptions%ROWTYPE;
  v_plan_price integer;
  v_plan_priority integer;
  v_active_priority integer := 0;
  v_last_priority integer := 0;
  v_start timestamptz := now();
  v_end timestamptz;
  v_shift interval := interval '30 days';
  v_queued boolean := false;
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required.';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND: Payment % not found.', p_payment_id;
  END IF;

  IF v_payment.status <> 'pending' THEN
    IF v_payment.status = 'verified' THEN
      RETURN v_payment;
    END IF;

    RAISE EXCEPTION 'INVALID_PAYMENT_STATUS: Payment % is in status %, cannot verify.',
      p_payment_id, v_payment.status;
  END IF;

  IF v_payment.kind <> 'cash' THEN
    IF v_payment.razorpay_order_id IS NULL
       OR pg_catalog.btrim(v_payment.razorpay_order_id) = ''
       OR v_payment.razorpay_order_id LIKE 'order_pending_%' THEN
      RAISE EXCEPTION 'GATEWAY_VERIFICATION_REQUIRED: Missing or placeholder Razorpay order ID.';
    END IF;

    IF v_payment.razorpay_payment_id IS NULL
       OR pg_catalog.btrim(v_payment.razorpay_payment_id) = ''
       OR v_payment.razorpay_payment_id NOT LIKE 'pay_%' THEN
      RAISE EXCEPTION 'GATEWAY_VERIFICATION_REQUIRED: Missing valid Razorpay payment ID.';
    END IF;
  END IF;

  IF v_payment.kind = 'membership'
     AND v_payment.plan_id IS NOT NULL THEN

    SELECT price INTO v_plan_price
    FROM public.membership_plans
    WHERE id = v_payment.plan_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVALID_PLAN: Membership plan % not found.',
        v_payment.plan_id;
    END IF;

    IF v_payment.amount <> v_plan_price THEN
      RAISE EXCEPTION 'AMOUNT_MISMATCH: Payment amount does not match membership plan price.';
    END IF;

    IF v_payment.user_id IS NULL THEN
      RAISE EXCEPTION 'INVALID_MEMBERSHIP_PAYMENT: Membership payment has no user.';
    END IF;

    IF v_payment.plan_id NOT IN ('connect', 'plus', 'elite') THEN
      RAISE EXCEPTION 'INVALID_PLAN: Unsupported membership plan %.',
        v_payment.plan_id;
    END IF;

    PERFORM 1
    FROM public.profiles
    WHERE id = v_payment.user_id
    FOR UPDATE;

    -- Reconcile any scheduled membership that has already become due.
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

    v_plan_priority := CASE v_payment.plan_id
      WHEN 'elite' THEN 3
      WHEN 'plus' THEN 2
      ELSE 1
    END;

    IF FOUND THEN
      v_last_priority := CASE v_last.plan_id
        WHEN 'elite' THEN 3
        WHEN 'plus' THEN 2
        ELSE 1
      END;
    END IF;

    IF v_active.id IS NOT NULL THEN
      IF v_active.expires_at IS NULL THEN
        RAISE EXCEPTION 'LIFETIME_ACTIVE: Cannot replace a lifetime membership.';
      END IF;

      v_active_priority := CASE v_active.plan_id
        WHEN 'elite' THEN 3
        WHEN 'plus' THEN 2
        ELSE 1
      END;

      IF v_plan_priority < v_active_priority THEN
        RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED: A lower-tier membership cannot replace an active higher-tier membership.';
      END IF;
    END IF;

    IF v_last.id IS NOT NULL
       AND v_plan_priority < v_last_priority
       AND NOT (v_active.id IS NOT NULL AND v_payment.plan_id = v_active.plan_id) THEN
      RAISE EXCEPTION 'DOWNGRADE_NOT_PERMITTED: A higher-tier membership is already scheduled.';
    END IF;
  END IF;

  -- Mark payment verified only after all validation succeeds.
  UPDATE public.payments
  SET status = 'verified',
      verified_at = now(),
      updated_at = now()
  WHERE id = p_payment_id
  RETURNING * INTO v_payment;

  IF v_payment.kind = 'membership'
     AND v_payment.plan_id IS NOT NULL
     AND v_payment.user_id IS NOT NULL THEN

    IF v_active.id IS NOT NULL
       AND v_active.plan_id = v_payment.plan_id THEN

      -- Same tier: extend existing entitlement; preserve its payment record.
      v_end := v_active.expires_at + v_shift;

      UPDATE public.subscriptions
      SET expires_at = v_end,
          updated_at = now()
      WHERE id = v_active.id;

      -- Move queued memberships forward by the same extension.
      UPDATE public.subscriptions
      SET started_at = started_at + v_shift,
          expires_at = expires_at + v_shift,
          updated_at = now()
      WHERE user_id = v_payment.user_id
        AND status = 'scheduled';

      INSERT INTO datevra_internal.plan_update_intents
        (user_id, plan_id, expires_at, created_at)
      VALUES
        (v_payment.user_id, v_active.plan_id, v_end, now())
      ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = now();

      UPDATE public.profiles
      SET plan_id = v_active.plan_id,
          plan_expires_at = v_end
      WHERE id = v_payment.user_id;

    ELSIF v_active.id IS NULL AND v_last.id IS NULL THEN

      -- No active or queued membership: activate immediately.
      v_end := v_start + v_shift;

      INSERT INTO public.subscriptions (
        user_id, plan_id, payment_id, duration_days,
        status, started_at, activated_at, expires_at, auto_renew
      )
      VALUES (
        v_payment.user_id, v_payment.plan_id, p_payment_id, 30,
        'active', v_start, now(), v_end, false
      );

      INSERT INTO datevra_internal.plan_update_intents
        (user_id, plan_id, expires_at, created_at)
      VALUES
        (v_payment.user_id, v_payment.plan_id, v_end, now())
      ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = now();

      UPDATE public.profiles
      SET plan_id = v_payment.plan_id,
          plan_expires_at = v_end
      WHERE id = v_payment.user_id;

    ELSE

      -- Higher tier or a membership following an existing queued period.
      v_queued := true;

      IF v_last.id IS NOT NULL THEN
        v_start := v_last.expires_at;
      ELSE
        v_start := v_active.expires_at;
      END IF;

      IF v_start IS NULL THEN
        RAISE EXCEPTION 'INVALID_QUEUE_START: Cannot schedule after a lifetime membership.';
      END IF;

      v_end := v_start + v_shift;

      INSERT INTO public.subscriptions (
        user_id, plan_id, payment_id, duration_days,
        status, started_at, activated_at, expires_at, auto_renew
      )
      VALUES (
        v_payment.user_id, v_payment.plan_id, p_payment_id, 30,
        'scheduled', v_start, NULL, v_end, false
      );

    END IF;

    INSERT INTO public.notifications (user_id, kind, title, body, link)
    VALUES (
      v_payment.user_id,
      'membership',
      CASE WHEN v_queued THEN 'Membership scheduled'
           ELSE 'Membership activated or extended' END,
      CASE WHEN v_queued THEN
        'Your ' || v_payment.plan_id ||
        ' membership is scheduled to start on ' ||
        to_char(v_start AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.'
      ELSE
        'Your ' || v_payment.plan_id ||
        ' membership is active until ' ||
        to_char(v_end AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.'
      END,
      '/membership'
    );
  END IF;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id,
    'admin',
    'payment.verify',
    'Verified payment ' || p_payment_id ||
    ' (₹' || v_payment.amount ||
    ', gateway_ref=' || COALESCE(v_payment.razorpay_payment_id, 'cash') || ')'
  );

  RETURN v_payment;
END;
$function$
