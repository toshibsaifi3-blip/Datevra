-- Datevra Migration 039: Production membership lifecycle reconciliation
-- Captures the already-verified production schema and RPC definitions for source control.
-- The outside-Delhi voucher feature is intentionally excluded.
-- Apply only after migrations 030-038 and the production backup/preflight gates.

BEGIN;

-- Membership pass expiry is optional (permanent passes are allowed).
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE public.membership_passes
  ALTER COLUMN expires_at DROP NOT NULL,
  ALTER COLUMN expires_at DROP DEFAULT;
ALTER TABLE public.membership_passes
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Subscription lifecycle supports queued memberships and pass provenance.
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS source_pass_id uuid REFERENCES public.membership_passes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS duration_days integer,
  ADD COLUMN IF NOT EXISTS activated_at timestamptz;

ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_status_check,
  ADD CONSTRAINT subscriptions_status_check
    CHECK (status IN ('pending','active','scheduled','expired','cancelled'));

ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_duration_days_check,
  ADD CONSTRAINT subscriptions_duration_days_check
    CHECK (duration_days IS NULL OR duration_days > 0);

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_one_active_per_user
  ON public.subscriptions(user_id)
  WHERE status = 'active' AND user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_subscriptions_scheduled_due
  ON public.subscriptions(user_id, started_at)
  WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS idx_subscriptions_scheduled_global_due
  ON public.subscriptions(started_at)
  WHERE status = 'scheduled';

-- Live production function definitions (captured directly from pg_get_functiondef).

CREATE OR REPLACE FUNCTION public.activate_due_scheduled_subscriptions(p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := now();
  v_uid uuid;
  v_expired integer := 0;
  v_activated integer := 0;
  v_next public.subscriptions%ROWTYPE;
  v_end timestamptz;
BEGIN
  FOR v_uid IN
    SELECT DISTINCT s.user_id
    FROM public.subscriptions s
    WHERE s.user_id IS NOT NULL
      AND (p_user_id IS NULL OR s.user_id = p_user_id)
      AND (
        (s.status = 'active' AND s.expires_at IS NOT NULL AND s.expires_at <= v_now)
        OR (s.status = 'scheduled' AND s.started_at <= v_now)
      )
    ORDER BY s.user_id
  LOOP
    PERFORM 1 FROM public.profiles WHERE id = v_uid FOR UPDATE;

    LOOP
      UPDATE public.subscriptions
      SET status = 'expired', updated_at = v_now
      WHERE user_id = v_uid
        AND status = 'active'
        AND expires_at IS NOT NULL
        AND expires_at <= v_now;

      IF FOUND THEN
        v_expired := v_expired + 1;
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.subscriptions
        WHERE user_id = v_uid
          AND status = 'active'
          AND (expires_at IS NULL OR expires_at > v_now)
      ) THEN
        EXIT;
      END IF;

      SELECT * INTO v_next
      FROM public.subscriptions
      WHERE user_id = v_uid
        AND status = 'scheduled'
        AND started_at <= v_now
      ORDER BY started_at, created_at, id
      LIMIT 1
      FOR UPDATE;

      IF NOT FOUND THEN
        -- Leave the expired plan fields untouched.
        -- The profile protection trigger does not permit NULL plan intents.
        EXIT;
      END IF;

      v_end := COALESCE(
        v_next.expires_at,
        v_next.started_at +
          (COALESCE(v_next.duration_days, 30) || ' days')::interval
      );

      IF v_end <= v_now THEN
        UPDATE public.subscriptions
        SET status = 'expired',
            activated_at = COALESCE(activated_at, started_at),
            expires_at = v_end,
            updated_at = v_now
        WHERE id = v_next.id;

        v_expired := v_expired + 1;
        CONTINUE;
      END IF;

      UPDATE public.subscriptions
      SET status = 'active',
          activated_at = v_now,
          expires_at = v_end,
          updated_at = v_now
      WHERE id = v_next.id;

      INSERT INTO datevra_internal.plan_update_intents
        (user_id, plan_id, expires_at, created_at)
      VALUES (v_uid, v_next.plan_id, v_end, v_now)
      ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now;

      UPDATE public.profiles
      SET plan_id = v_next.plan_id,
          plan_expires_at = v_end
      WHERE id = v_uid;

      INSERT INTO public.notifications (user_id, kind, title, body, link)
      VALUES (
        v_uid,
        'membership',
        'Queued membership activated',
        'Your scheduled ' || v_next.plan_id ||
        ' membership is now active and valid until ' ||
        to_char(v_end AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.',
        '/membership'
      );

      INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
      VALUES (
        v_uid,
        'system',
        'subscription.scheduled_activate',
        'Activated scheduled subscription ' || v_next.id::text ||
        ' for plan ' || v_next.plan_id || ' until ' || v_end::text
      );

      v_activated := v_activated + 1;
      EXIT;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'expired_count', v_expired,
    'activated_count', v_activated,
    'processed_at', v_now
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_my_membership_state()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  RETURN public.activate_due_scheduled_subscriptions(v_uid);
END;
$function$;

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
$function$;

CREATE OR REPLACE FUNCTION public.create_membership_pass(p_plan_id text, p_duration_days integer DEFAULT 30, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_issued_to_user_id uuid DEFAULT NULL::uuid, p_note text DEFAULT NULL::text)
 RETURNS membership_passes
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_admin_id uuid := auth.uid();
  v_pass public.membership_passes%ROWTYPE;
  v_code text;
  v_attempts integer := 0;
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required.';
  END IF;
  IF p_plan_id NOT IN ('connect', 'plus', 'elite') THEN
    RAISE EXCEPTION 'Invalid plan ID. Must be connect, plus, or elite.';
  END IF;
  IF p_duration_days IS NULL OR p_duration_days <= 0 THEN
    RAISE EXCEPTION 'Duration days must be greater than zero.';
  END IF;
  IF p_expires_at IS NOT NULL AND p_expires_at <= now() THEN
    RAISE EXCEPTION 'Pass expiration date must be in the future when supplied.';
  END IF;
  IF p_issued_to_user_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_issued_to_user_id) THEN
    RAISE EXCEPTION 'Assigned user does not exist.';
  END IF;

  LOOP
    v_attempts := v_attempts + 1;
    v_code := datevra_internal.generate_secure_pass_code();
    BEGIN
      INSERT INTO public.membership_passes (
        code, plan_id, duration_days, issued_to_user_id,
        issued_by_admin_id, status, note, expires_at, updated_at
      )
      VALUES (
        v_code, p_plan_id, p_duration_days, p_issued_to_user_id,
        v_admin_id, 'active', NULLIF(pg_catalog.btrim(p_note), ''),
        p_expires_at, now()
      )
      RETURNING * INTO v_pass;
      EXIT;
    EXCEPTION
      WHEN unique_violation THEN
        IF v_attempts >= 10 THEN
          RAISE EXCEPTION 'Failed to generate a unique pass code after % attempts.', v_attempts;
        END IF;
    END;
  END LOOP;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id, 'admin', 'membership_pass.create',
    'Created ' || p_plan_id || ' membership pass ' || v_code ||
    ' valid for ' || p_duration_days || ' days' ||
    CASE WHEN p_expires_at IS NULL THEN ' with no redemption expiry'
         ELSE ' until ' || p_expires_at::text END
  );

  RETURN v_pass;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_extend_subscription(p_subscription_id uuid, p_extension_days integer, p_reason text DEFAULT NULL::text)
 RETURNS subscriptions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_admin_id uuid := auth.uid();
  v_target_user_id uuid;
  v_sub public.subscriptions%ROWTYPE;
  v_old_expiry timestamptz;
  v_new_expiry timestamptz;
  v_clean_reason text := NULLIF(pg_catalog.btrim(p_reason), '');
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required.';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;
  IF p_extension_days IS NULL OR p_extension_days <= 0 THEN
    RAISE EXCEPTION 'INVALID_EXTENSION_DAYS: Extension duration must be a positive integer number of days.';
  END IF;

  SELECT user_id INTO v_target_user_id
  FROM public.subscriptions
  WHERE id = p_subscription_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SUBSCRIPTION_NOT_FOUND: Subscription % not found.', p_subscription_id;
  END IF;

  IF v_target_user_id IS NOT NULL THEN
    PERFORM 1 FROM public.profiles WHERE id = v_target_user_id FOR UPDATE;
  END IF;

  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE id = p_subscription_id
  FOR UPDATE;

  IF v_sub.status NOT IN ('active', 'scheduled') THEN
    RAISE EXCEPTION 'INVALID_SUBSCRIPTION_STATUS: Only active or scheduled subscriptions can be extended (current status: %).', v_sub.status;
  END IF;
  IF v_sub.expires_at IS NULL THEN
    RAISE EXCEPTION 'LIFETIME_ACTIVE: Lifetime subscriptions do not have an expiration date to extend.';
  END IF;

  v_old_expiry := v_sub.expires_at;
  v_new_expiry := v_old_expiry + (p_extension_days || ' days')::interval;

  UPDATE public.subscriptions
  SET expires_at = v_new_expiry,
      duration_days = COALESCE(duration_days, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_new_expiry - started_at)) / 86400)::integer)),
      updated_at = now()
  WHERE id = p_subscription_id
  RETURNING * INTO v_sub;

  -- Preserve queue order: all later scheduled periods move by the same extension.
  IF v_sub.status = 'active' THEN
    UPDATE public.subscriptions
    SET started_at = started_at + (p_extension_days || ' days')::interval,
        expires_at = expires_at + (p_extension_days || ' days')::interval,
        updated_at = now()
    WHERE user_id = v_target_user_id
      AND status = 'scheduled';
  ELSE
    UPDATE public.subscriptions
    SET started_at = started_at + (p_extension_days || ' days')::interval,
        expires_at = expires_at + (p_extension_days || ' days')::interval,
        updated_at = now()
    WHERE user_id = v_target_user_id
      AND status = 'scheduled'
      AND id <> p_subscription_id
      AND started_at >= v_old_expiry;
  END IF;

  IF v_target_user_id IS NOT NULL AND v_sub.status = 'active' THEN
    UPDATE public.profiles
    SET plan_id = v_sub.plan_id,
        plan_expires_at = v_new_expiry
    WHERE id = v_target_user_id;

    INSERT INTO datevra_internal.plan_update_intents
      (user_id, plan_id, expires_at, created_at)
    VALUES (v_target_user_id, v_sub.plan_id, v_new_expiry, now())
    ON CONFLICT (user_id) DO UPDATE
    SET plan_id = EXCLUDED.plan_id,
        expires_at = EXCLUDED.expires_at,
        created_at = now();
  END IF;

  IF v_target_user_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, kind, title, body, link)
    VALUES (
      v_target_user_id, 'membership', 'Membership Extended',
      'Your ' || v_sub.plan_id || ' membership has been extended by ' ||
      p_extension_days::text || ' days.' ||
      CASE WHEN v_clean_reason IS NOT NULL THEN ' (' || v_clean_reason || ')' ELSE '' END,
      '/membership'
    );
  END IF;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id, 'admin', 'subscription.extend',
    'Extended subscription ' || p_subscription_id::text || ' by ' ||
    p_extension_days::text || ' days for user ' ||
    COALESCE(v_target_user_id::text, 'deleted_user') ||
    CASE WHEN v_clean_reason IS NOT NULL THEN ': ' || v_clean_reason ELSE '' END
  );

  RETURN v_sub;
END;
$function$;

CREATE OR REPLACE FUNCTION public.redeem_membership_pass(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_code text;
  v_pass public.membership_passes%ROWTYPE;
  v_active public.subscriptions%ROWTYPE;
  v_last public.subscriptions%ROWTYPE;
  v_attempts datevra_internal.pass_redemption_attempts%ROWTYPE;
  v_has_active boolean := false;
  v_has_scheduled boolean := false;
  v_pass_priority integer;
  v_active_priority integer := 0;
  v_last_priority integer := 0;
  v_start timestamptz;
  v_end timestamptz;
  v_payment_id uuid;
  v_sub_id uuid;
  v_queued boolean := false;
  v_active_plan text;
  v_active_expiry timestamptz;
  v_shift interval;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'success', false, 'error', 'UNAUTHORIZED',
      'message', 'You must be signed in to redeem a membership pass.'
    );
  END IF;

  IF p_code IS NULL OR btrim(p_code) = '' THEN
    RETURN jsonb_build_object(
      'success', false, 'error', 'MISSING_CODE',
      'message', 'A pass code is required.'
    );
  END IF;

  v_code := upper(btrim(p_code));

  PERFORM 1 FROM public.profiles WHERE id = v_uid FOR UPDATE;

  -- Bring any already-due membership transitions up to date first.
  PERFORM public.activate_due_scheduled_subscriptions(v_uid);

  SELECT * INTO v_attempts
  FROM datevra_internal.pass_redemption_attempts
  WHERE user_id = v_uid
  FOR UPDATE;

  IF FOUND THEN
    IF v_attempts.window_start > v_now - interval '1 hour'
       AND v_attempts.failed_attempts >= 10 THEN
      RETURN jsonb_build_object(
        'success', false, 'error', 'RATE_LIMITED',
        'message', 'Too many invalid attempts. Please try again in an hour.'
      );
    ELSIF v_attempts.window_start <= v_now - interval '1 hour' THEN
      UPDATE datevra_internal.pass_redemption_attempts
      SET failed_attempts = 0, window_start = v_now, last_attempt_at = v_now
      WHERE user_id = v_uid;
    END IF;
  ELSE
    INSERT INTO datevra_internal.pass_redemption_attempts
      (user_id, failed_attempts, window_start, last_attempt_at)
    VALUES (v_uid, 0, v_now, v_now)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  SELECT * INTO v_pass
  FROM public.membership_passes
  WHERE code = v_code
  FOR UPDATE;

  IF NOT FOUND THEN
    UPDATE datevra_internal.pass_redemption_attempts
    SET failed_attempts = failed_attempts + 1, last_attempt_at = v_now
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
      'success', false, 'error', 'INVALID_CODE',
      'message', 'Invalid membership pass code.'
    );
  END IF;

  IF v_pass.status = 'redeemed' OR v_pass.redeemed_at IS NOT NULL THEN
    UPDATE datevra_internal.pass_redemption_attempts
    SET failed_attempts = failed_attempts + 1, last_attempt_at = v_now
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
      'success', false, 'error', 'ALREADY_REDEEMED',
      'message', 'This membership pass has already been redeemed.'
    );
  END IF;

  IF v_pass.status = 'revoked' OR v_pass.revoked_at IS NOT NULL THEN
    UPDATE datevra_internal.pass_redemption_attempts
    SET failed_attempts = failed_attempts + 1, last_attempt_at = v_now
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
      'success', false, 'error', 'PASS_REVOKED',
      'message', 'This membership pass has been revoked.'
    );
  END IF;

  -- Preserve the original expiry rules for already-issued expiring passes.
  IF v_pass.status = 'expired'
     OR (v_pass.expires_at IS NOT NULL AND v_pass.expires_at < v_now) THEN
    UPDATE public.membership_passes
    SET status = 'expired', updated_at = v_now
    WHERE id = v_pass.id;

    UPDATE datevra_internal.pass_redemption_attempts
    SET failed_attempts = failed_attempts + 1, last_attempt_at = v_now
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
      'success', false, 'error', 'PASS_EXPIRED',
      'message', 'This membership pass has expired.'
    );
  END IF;

  IF v_pass.issued_to_user_id IS NOT NULL
     AND v_pass.issued_to_user_id <> v_uid THEN
    UPDATE datevra_internal.pass_redemption_attempts
    SET failed_attempts = failed_attempts + 1, last_attempt_at = v_now
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
      'success', false, 'error', 'NOT_ASSIGNED_TO_CALLER',
      'message', 'This membership pass was issued to a different account.'
    );
  END IF;

  IF v_pass.plan_id NOT IN ('connect', 'plus', 'elite')
     OR v_pass.duration_days IS NULL OR v_pass.duration_days <= 0 THEN
    RAISE EXCEPTION 'INVALID_PASS_CONFIGURATION';
  END IF;

  SELECT * INTO v_active
  FROM public.subscriptions
  WHERE user_id = v_uid
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > v_now)
  ORDER BY started_at DESC, created_at DESC
  LIMIT 1
  FOR UPDATE;

  v_has_active := FOUND;

  SELECT * INTO v_last
  FROM public.subscriptions
  WHERE user_id = v_uid
    AND status = 'scheduled'
  ORDER BY started_at DESC, created_at DESC, id DESC
  LIMIT 1
  FOR UPDATE;

  v_has_scheduled := FOUND;

  v_pass_priority := CASE v_pass.plan_id
    WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;

  IF v_has_active THEN
    IF v_active.expires_at IS NULL THEN
      RETURN jsonb_build_object(
        'success', false, 'error', 'LIFETIME_ACTIVE',
        'message', 'Passes cannot be applied while you hold a lifetime membership.'
      );
    END IF;

    v_active_priority := CASE v_active.plan_id
      WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;

    IF v_pass_priority < v_active_priority THEN
      RETURN jsonb_build_object(
        'success', false, 'error', 'DOWNGRADE_NOT_PERMITTED',
        'message', 'You cannot apply a lower-tier pass while a higher-tier membership is active.'
      );
    END IF;

    v_active_plan := v_active.plan_id;
    v_active_expiry := v_active.expires_at;
  END IF;

  IF v_has_scheduled THEN
    v_last_priority := CASE v_last.plan_id
      WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;

    IF v_pass_priority < v_last_priority
       AND NOT (v_has_active AND v_pass.plan_id = v_active.plan_id) THEN
      RETURN jsonb_build_object(
        'success', false, 'error', 'DOWNGRADE_NOT_PERMITTED',
        'message', 'A higher-tier membership is already queued.'
      );
    END IF;
  END IF;

  -- Record the pass redemption and its genuine zero-value payment.
  UPDATE public.membership_passes
  SET status = 'redeemed',
      redeemed_at = v_now,
      issued_to_user_id = COALESCE(issued_to_user_id, v_uid),
      updated_at = v_now
  WHERE id = v_pass.id;

  INSERT INTO public.payments (
    user_id, kind, amount, plan_id, status,
    razorpay_order_id, razorpay_payment_id, method
  )
  VALUES (
    v_uid, 'membership', 0, v_pass.plan_id, 'verified',
    NULL, NULL, 'membership_pass'
  )
  RETURNING id INTO v_payment_id;

  IF v_has_active AND v_active.plan_id = v_pass.plan_id THEN
    -- Same tier: extend current entitlement and shift every queued period.
    v_shift := (v_pass.duration_days || ' days')::interval;
    v_end := v_active.expires_at + v_shift;

    UPDATE public.subscriptions
    SET expires_at = v_end, updated_at = v_now
    WHERE id = v_active.id;

    UPDATE public.subscriptions
    SET started_at = started_at + v_shift,
        expires_at = expires_at + v_shift,
        updated_at = v_now
    WHERE user_id = v_uid AND status = 'scheduled';

    v_sub_id := v_active.id;
    v_start := v_active.started_at;
    v_active_plan := v_active.plan_id;
    v_active_expiry := v_end;

  ELSIF NOT v_has_active AND NOT v_has_scheduled THEN
    -- No existing entitlement: activate immediately.
    v_start := v_now;
    v_end := v_now + (v_pass.duration_days || ' days')::interval;
    v_active_plan := v_pass.plan_id;
    v_active_expiry := v_end;

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, source_pass_id, duration_days,
      status, started_at, activated_at, expires_at, auto_renew
    )
    VALUES (
      v_uid, v_pass.plan_id, v_payment_id, v_pass.id, v_pass.duration_days,
      'active', v_start, v_now, v_end, false
    )
    RETURNING id INTO v_sub_id;

  ELSE
    -- Higher tier or another queued pass: append after the last entitlement.
    v_queued := true;

    IF v_has_scheduled THEN
      v_start := v_last.expires_at;
    ELSE
      v_start := v_active.expires_at;
    END IF;

    IF v_start IS NULL THEN
      RAISE EXCEPTION 'CANNOT_QUEUE_AFTER_LIFETIME_MEMBERSHIP';
    END IF;

    v_end := v_start + (v_pass.duration_days || ' days')::interval;

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, source_pass_id, duration_days,
      status, started_at, activated_at, expires_at, auto_renew
    )
    VALUES (
      v_uid, v_pass.plan_id, v_payment_id, v_pass.id, v_pass.duration_days,
      'scheduled', v_start, NULL, v_end, false
    )
    RETURNING id INTO v_sub_id;

    IF v_has_active THEN
      v_active_plan := v_active.plan_id;
      v_active_expiry := v_active.expires_at;
    ELSE
      v_active_plan := NULL;
      v_active_expiry := NULL;
    END IF;
  END IF;

  -- Sync profile only to the currently active membership.
  IF NOT v_queued THEN
    INSERT INTO datevra_internal.plan_update_intents
      (user_id, plan_id, expires_at, created_at)
    VALUES (v_uid, v_active_plan, v_active_expiry, v_now)
    ON CONFLICT (user_id) DO UPDATE
    SET plan_id = EXCLUDED.plan_id,
        expires_at = EXCLUDED.expires_at,
        created_at = v_now;

    UPDATE public.profiles
    SET plan_id = v_active_plan,
        plan_expires_at = v_active_expiry
    WHERE id = v_uid;
  END IF;

  UPDATE datevra_internal.pass_redemption_attempts
  SET failed_attempts = 0, last_attempt_at = v_now
  WHERE user_id = v_uid;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    v_uid,
    'membership',
    CASE WHEN v_queued THEN 'Higher-tier membership scheduled'
         ELSE 'Membership pass activated' END,
    CASE WHEN v_queued THEN
      'Your ' || v_pass.plan_id || ' pass is scheduled to start on ' ||
      to_char(v_start AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.'
    ELSE
      'Your ' || v_pass.plan_id || ' membership is active until ' ||
      to_char(v_end AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.'
    END,
    '/membership'
  );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_uid,
    'user',
    CASE WHEN v_queued THEN 'membership_pass.redeem_queued'
         ELSE 'membership_pass.redeem' END,
    'Redeemed pass ' || v_pass.code || ' for ' || v_pass.plan_id ||
    ' (' || v_pass.duration_days || ' days)'
  );

  RETURN jsonb_build_object(
    'success', true,
    'code', v_pass.code,
    'plan_id', v_pass.plan_id,
    'duration_days', v_pass.duration_days,
    'queued', v_queued,
    'starts_at', v_start,
    'expires_at', v_end,
    'active_plan_id', v_active_plan,
    'active_expires_at', v_active_expiry,
    'payment_id', v_payment_id,
    'subscription_id', v_sub_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.evaluate_initial_auto_date_offers(p_triggered_by text DEFAULT 'system'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_batch_key       constant text := 'initial_100_match_batch';
  v_threshold       constant integer := 100;
  v_target_offers   constant integer := 10;
  v_existing        public.auto_date_offer_batches%ROWTYPE;
  v_has_existing    boolean := false;
  v_batch_id        uuid;
  v_eligible_count  integer := 0;
  v_created_count   integer := 0;
  v_remaining_quota integer := 0;
  v_shortfall       integer := 0;
  v_exp             RECORD;
  v_has_exp         boolean := false;
  v_cafe            RECORD;
  v_has_cafe        boolean := false;
  v_match           RECORD;
  v_offer_id        uuid;
  v_suggested_date  text;
  v_suggested_time  text := '19:30';
  v_venue           text;
  v_expires_at      timestamptz := now() + interval '7 days';
  v_clean_trigger   text := COALESCE(NULLIF(btrim(COALESCE(p_triggered_by, '')), ''), 'system');
BEGIN
  -- Serialize all concurrent evaluations across the entire database
  PERFORM pg_advisory_xact_lock(hashtext('datevra:initial_auto_date_offer_batch'));

  -- Expire stale pending offers before checking batch state or selecting candidates
  PERFORM public.expire_stale_date_offers();

  -- Lookup singleton batch record and persist existence immediately in v_has_existing
  SELECT * INTO v_existing
  FROM public.auto_date_offer_batches
  WHERE batch_key = v_batch_key
  FOR UPDATE;
  v_has_existing := FOUND;

  -- One-time batch already completed: never re-run
  IF v_has_existing AND v_existing.status = 'completed' THEN
    RETURN jsonb_build_object(
      'triggered', false,
      'already_completed', true,
      'batch_id', v_existing.id,
      'eligible_matches', v_existing.eligible_match_count,
      'created_offers', v_existing.created_offer_count,
      'shortfall', v_existing.shortfall_count
    );
  END IF;

  -- Existing processing batch: never attempt a duplicate singleton INSERT
  IF v_has_existing AND v_existing.status = 'processing' THEN
    RETURN jsonb_build_object(
      'triggered', false,
      'already_completed', false,
      'in_progress', true,
      'batch_id', v_existing.id,
      'eligible_matches', v_existing.eligible_match_count,
      'created_offers', v_existing.created_offer_count,
      'shortfall', v_existing.shortfall_count
    );
  END IF;

  -- Count distinct genuine, eligible mutual pairs (>= 75% compatibility, non-blocked, existing profiles, reciprocal likes)
  SELECT count(DISTINCT (LEAST(m.user_a, m.user_b), GREATEST(m.user_a, m.user_b)))::integer INTO v_eligible_count
  FROM public.matches m
  WHERE m.user_a <> m.user_b
    AND COALESCE(m.compatibility, 0) >= 75
    AND NOT public.blocked_pair(m.user_a, m.user_b)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_a)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_b)
    AND EXISTS (SELECT 1 FROM public.likes l1 WHERE l1.from_user_id = m.user_a AND l1.to_user_id = m.user_b)
    AND EXISTS (SELECT 1 FROM public.likes l2 WHERE l2.from_user_id = m.user_b AND l2.to_user_id = m.user_a);

  -- Threshold check: must reach 100 eligible mutual matches before firing
  IF v_eligible_count < v_threshold THEN
    RETURN jsonb_build_object(
      'triggered', false,
      'already_completed', false,
      'threshold_target', v_threshold,
      'eligible_matches', v_eligible_count,
      'remaining_to_threshold', v_threshold - v_eligible_count
    );
  END IF;

  -- Acquire singleton batch record or safely recover a prior failed batch using v_has_existing
  IF v_has_existing AND v_existing.status = 'failed' THEN
    UPDATE public.auto_date_offer_batches
       SET status = 'processing',
           eligible_match_count = v_eligible_count,
           error_detail = NULL,
           triggered_by = v_clean_trigger
     WHERE id = v_existing.id
    RETURNING id INTO v_batch_id;
  ELSE
    INSERT INTO public.auto_date_offer_batches (
      batch_key, threshold_target, target_offer_count, eligible_match_count,
      status, triggered_by
    ) VALUES (
      v_batch_key, v_threshold, v_target_offers, v_eligible_count,
      'processing', v_clean_trigger
    )
    RETURNING id INTO v_batch_id;
  END IF;

  -- Count any offers already attached to this batch (protects cap <= 10 on failed-batch recovery)
  SELECT count(*)::integer INTO v_created_count
  FROM public.automatic_date_offers
  WHERE batch_id = v_batch_id;

  v_remaining_quota := GREATEST(0, v_target_offers - v_created_count);

  -- Select a default curated experience (non-elite preferred)
  SELECT id, title INTO v_exp
  FROM public.experiences
  ORDER BY elite_only ASC, price_from ASC, id ASC
  LIMIT 1;
  v_has_exp := FOUND;

  IF NOT v_has_exp THEN
    UPDATE public.auto_date_offer_batches
       SET status = 'failed',
           eligible_match_count = v_eligible_count,
           created_offer_count = v_created_count,
           shortfall_count = GREATEST(0, v_target_offers - v_created_count),
           error_detail = 'No curated experience configured in public.experiences.'
     WHERE id = v_batch_id;

    RETURN jsonb_build_object(
      'triggered', false,
      'already_completed', false,
      'error', 'NO_EXPERIENCE_CONFIGURED',
      'batch_id', v_batch_id
    );
  END IF;

  -- Suggest a date 5 days ahead
  v_suggested_date := to_char((now() AT TIME ZONE 'Asia/Kolkata') + interval '5 days', 'YYYY-MM-DD');

  -- Iterate distinct eligible canonical pairs in priority order WITHOUT premature LIMIT so
  -- avoidable per-pair conflicts never silently cut the batch short of 10 offers.
  IF v_remaining_quota > 0 THEN
    FOR v_match IN
      SELECT cand.id, cand.ua, cand.ub, cand.compatibility, cand.created_at
      FROM (
        SELECT DISTINCT ON (LEAST(m.user_a, m.user_b), GREATEST(m.user_a, m.user_b))
          m.id,
          LEAST(m.user_a, m.user_b) AS ua,
          GREATEST(m.user_a, m.user_b) AS ub,
          m.compatibility,
          m.created_at
        FROM public.matches m
        WHERE m.user_a <> m.user_b
          AND COALESCE(m.compatibility, 0) >= 75
          AND NOT public.blocked_pair(m.user_a, m.user_b)
          AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_a)
          AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_b)
          AND EXISTS (SELECT 1 FROM public.likes l1 WHERE l1.from_user_id = m.user_a AND l1.to_user_id = m.user_b)
          AND EXISTS (SELECT 1 FROM public.likes l2 WHERE l2.from_user_id = m.user_b AND l2.to_user_id = m.user_a)
          AND NOT public.pair_has_active_offer_or_booking(m.user_a, m.user_b)
          AND NOT EXISTS (
            SELECT 1 FROM public.automatic_date_offers ao
            WHERE ao.user_a = LEAST(m.user_a, m.user_b)
              AND ao.user_b = GREATEST(m.user_a, m.user_b)
              AND (
                ao.batch_id = v_batch_id
                OR ao.status IN ('pending', 'accepted')
              )
          )
        ORDER BY LEAST(m.user_a, m.user_b), GREATEST(m.user_a, m.user_b), m.compatibility DESC, m.created_at ASC, m.id ASC
      ) AS cand
      ORDER BY cand.compatibility DESC, cand.created_at ASC, cand.id ASC
    LOOP
      EXIT WHEN v_created_count >= v_target_offers;

      -- Acquire canonical pair advisory lock and re-verify eligibility under the lock
      PERFORM public.lock_matchmaking_pair(v_match.ua, v_match.ub);

      IF public.blocked_pair(v_match.ua, v_match.ub)
         OR public.pair_has_active_offer_or_booking(v_match.ua, v_match.ub)
         OR EXISTS (
           SELECT 1 FROM public.automatic_date_offers ao
           WHERE ao.user_a = v_match.ua
             AND ao.user_b = v_match.ub
             AND (ao.batch_id = v_batch_id OR ao.status IN ('pending', 'accepted'))
         ) THEN
        CONTINUE;
      END IF;

      -- Pick a partner cafe matching member A's city if available, else best rated partner cafe
      SELECT c.id, c.name, c.city INTO v_cafe
      FROM public.cafes c
      LEFT JOIN public.profiles pa ON pa.id = v_match.ua
      ORDER BY (lower(btrim(c.city)) = lower(btrim(COALESCE(pa.city, '')))) DESC, c.partner DESC, c.rating DESC NULLS LAST, c.id ASC
      LIMIT 1;
      v_has_cafe := FOUND;

      v_venue := CASE
        WHEN v_has_cafe THEN v_cafe.name || ', ' || v_cafe.city
        ELSE 'Curated Partner Venue'
      END;

      v_offer_id := NULL;
      INSERT INTO public.automatic_date_offers (
        batch_id, match_id, user_a, user_b, experience_id, cafe_id,
        suggested_date, suggested_time, venue, message,
        status, expires_at
      ) VALUES (
        v_batch_id, v_match.id, v_match.ua, v_match.ub, v_exp.id,
        CASE WHEN v_has_cafe THEN v_cafe.id ELSE NULL END,
        v_suggested_date, v_suggested_time, v_venue,
        'Congratulations on being selected in Datevra''s milestone 100-match curated date celebration. Both partners must accept to confirm.',
        'pending', v_expires_at
      )
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_offer_id;

      IF v_offer_id IS NOT NULL THEN
        v_created_count := v_created_count + 1;

        INSERT INTO public.date_offer_events (offer_source, offer_id, actor_role, event_type, detail)
        VALUES ('automatic', v_offer_id, 'system', 'created', 'Created in initial 100-match automatic date offer batch.');

        INSERT INTO public.notifications (user_id, kind, title, body, link, read)
        VALUES
          (v_match.ua, 'date_offer', 'You received a Curated Date Offer', 'You and your match were selected for an exclusive Datevra date offer at ' || v_venue || '. Accept before it expires.', '/bookings', false),
          (v_match.ub, 'date_offer', 'You received a Curated Date Offer', 'You and your match were selected for an exclusive Datevra date offer at ' || v_venue || '. Accept before it expires.', '/bookings', false);
      END IF;
    END LOOP;
  END IF;

  v_shortfall := GREATEST(0, v_target_offers - v_created_count);

  UPDATE public.auto_date_offer_batches
     SET status = 'completed',
         eligible_match_count = v_eligible_count,
         created_offer_count = v_created_count,
         shortfall_count = v_shortfall,
         error_detail = NULL,
         completed_at = now()
   WHERE id = v_batch_id;

  INSERT INTO public.activity_logs (actor_role, action, detail)
  VALUES (
    'system',
    'auto_date_offers.initial_batch_completed',
    'One-time 100-match automatic date offer batch completed: ' || v_created_count || ' offers created (shortfall ' || v_shortfall || ') from ' || v_eligible_count || ' eligible matches.'
  );

  RETURN jsonb_build_object(
    'triggered', true,
    'already_completed', false,
    'batch_id', v_batch_id,
    'eligible_matches', v_eligible_count,
    'created_offers', v_created_count,
    'shortfall', v_shortfall
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.respond_to_automatic_date_offer(p_offer_id uuid, p_accept boolean)
 RETURNS automatic_date_offers
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid                 uuid := auth.uid();
  v_a                   uuid;
  v_b                   uuid;
  v_offer               public.automatic_date_offers%ROWTYPE;
  v_booking_id          uuid;
  v_existing_booking_id uuid;
  v_other_id            uuid;
  v_venue               text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  IF p_accept IS NULL THEN
    RAISE EXCEPTION 'INVALID_RESPONSE: Acceptance decision is required.';
  END IF;

  -- Lightweight lookup for canonical pair lock ordering
  SELECT user_a, user_b INTO v_a, v_b
  FROM public.automatic_date_offers
  WHERE id = p_offer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'OFFER_NOT_FOUND: Automatic date offer not found.';
  END IF;

  IF v_uid <> v_a AND v_uid <> v_b THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only participants may respond to this date offer.';
  END IF;

  -- Canonical Lock Order Step 1: advisory pair lock precedes row FOR UPDATE lock
  PERFORM public.lock_matchmaking_pair(v_a, v_b);

  -- Canonical Lock Order Step 2: row-level lock on offer
  SELECT * INTO v_offer
  FROM public.automatic_date_offers
  WHERE id = p_offer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'OFFER_NOT_FOUND: Automatic date offer not found.';
  END IF;

  -- Transaction-safe expiry: persist expired state + audit event and return updated row
  IF v_offer.status = 'pending' AND v_offer.expires_at <= now() THEN
    UPDATE public.automatic_date_offers
       SET status = 'expired',
           updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('automatic', v_offer.id, v_uid, 'system', 'expired', 'Offer expired before response.');

    RETURN v_offer;
  END IF;

  IF v_offer.status <> 'pending' THEN
    RAISE EXCEPTION 'OFFER_NOT_PENDING: Offer is already %.', v_offer.status;
  END IF;

  -- Transaction-safe pair-block handling: block prevents acceptance, persists cancelled state & audit event
  IF p_accept AND public.blocked_pair(v_offer.user_a, v_offer.user_b) THEN
    UPDATE public.automatic_date_offers
       SET status = 'cancelled',
           updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('automatic', v_offer.id, v_uid, 'system', 'cancelled_blocked', 'Offer cancelled due to an active block between participants.');

    RETURN v_offer;
  END IF;

  -- Guard against duplicate response by the same participant
  IF v_uid = v_offer.user_a AND v_offer.user_a_response IS NOT NULL THEN
    IF v_offer.user_a_response = p_accept THEN
      RETURN v_offer;
    END IF;
    RAISE EXCEPTION 'ALREADY_RESPONDED: You have already responded to this date offer.';
  END IF;
  IF v_uid = v_offer.user_b AND v_offer.user_b_response IS NOT NULL THEN
    IF v_offer.user_b_response = p_accept THEN
      RETURN v_offer;
    END IF;
    RAISE EXCEPTION 'ALREADY_RESPONDED: You have already responded to this date offer.';
  END IF;

  v_other_id := CASE WHEN v_uid = v_offer.user_a THEN v_offer.user_b ELSE v_offer.user_a END;
  v_venue := COALESCE(NULLIF(btrim(COALESCE(v_offer.venue, '')), ''), 'Curated Partner Venue');

  -- Record caller's response
  IF v_uid = v_offer.user_a THEN
    v_offer.user_a_response := p_accept;
    v_offer.user_a_responded_at := now();
  ELSE
    v_offer.user_b_response := p_accept;
    v_offer.user_b_responded_at := now();
  END IF;

  IF NOT p_accept THEN
    UPDATE public.automatic_date_offers
       SET user_a_response = v_offer.user_a_response,
           user_b_response = v_offer.user_b_response,
           user_a_responded_at = v_offer.user_a_responded_at,
           user_b_responded_at = v_offer.user_b_responded_at,
           status = 'declined',
           updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('automatic', v_offer.id, v_uid, 'user', 'declined', 'Participant declined automatic date offer.');

    RETURN v_offer;
  END IF;

  -- If BOTH accepted, verify under the canonical pair lock that no active booking already exists
  -- (status IN ('pending', 'confirmed', 'upcoming')) before creating strictly one booking.
  IF COALESCE(v_offer.user_a_response, false) AND COALESCE(v_offer.user_b_response, false) THEN
    IF v_offer.booking_id IS NULL THEN
      SELECT b.id INTO v_existing_booking_id
      FROM public.date_bookings b
      WHERE b.status IN ('pending', 'confirmed', 'upcoming')
        AND (
          (b.user_id = v_offer.user_a AND b.partner_id = v_offer.user_b)
          OR (b.user_id = v_offer.user_b AND b.partner_id = v_offer.user_a)
        )
      ORDER BY b.created_at DESC
      LIMIT 1
      FOR UPDATE;

      IF v_existing_booking_id IS NOT NULL THEN
        UPDATE public.automatic_date_offers
           SET user_a_response = v_offer.user_a_response,
               user_b_response = v_offer.user_b_response,
               user_a_responded_at = v_offer.user_a_responded_at,
               user_b_responded_at = v_offer.user_b_responded_at,
               status = 'cancelled',
               updated_at = now()
         WHERE id = v_offer.id
        RETURNING * INTO v_offer;

        INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
        VALUES (
          'automatic',
          v_offer.id,
          v_uid,
          'system',
          'cancelled_active_booking_exists',
          'Active booking ' || v_existing_booking_id::text || ' already exists for this pair; duplicate booking prevented.'
        );

        RETURN v_offer;
      END IF;

      INSERT INTO public.date_bookings (
        user_id, partner_id, experience_id, cafe_id,
        date, time, venue, status, amount, payment_status
      ) VALUES (
        v_offer.user_a, v_offer.user_b, v_offer.experience_id, v_offer.cafe_id,
        v_offer.suggested_date, v_offer.suggested_time, v_venue,
        'upcoming', 0, 'pending'
      )
      RETURNING id INTO v_booking_id;
    ELSE
      v_booking_id := v_offer.booking_id;
    END IF;

    UPDATE public.automatic_date_offers
       SET user_a_response = v_offer.user_a_response,
           user_b_response = v_offer.user_b_response,
           user_a_responded_at = v_offer.user_a_responded_at,
           user_b_responded_at = v_offer.user_b_responded_at,
           status = 'accepted',
           booking_id = v_booking_id,
           updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('automatic', v_offer.id, v_uid, 'user', 'accepted_booking_created', 'Both participants accepted; booking ' || v_booking_id::text || ' confirmed.');

    INSERT INTO public.notifications (user_id, kind, title, body, link, read)
    VALUES
      (v_offer.user_a, 'booking', 'Curated Date Confirmed', 'Both partners accepted! Your date at ' || v_venue || ' on ' || v_offer.suggested_date || ' is confirmed.', '/bookings', false),
      (v_offer.user_b, 'booking', 'Curated Date Confirmed', 'Both partners accepted! Your date at ' || v_venue || ' on ' || v_offer.suggested_date || ' is confirmed.', '/bookings', false);
  ELSE
    UPDATE public.automatic_date_offers
       SET user_a_response = v_offer.user_a_response,
           user_b_response = v_offer.user_b_response,
           user_a_responded_at = v_offer.user_a_responded_at,
           user_b_responded_at = v_offer.user_b_responded_at,
           updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('automatic', v_offer.id, v_uid, 'user', 'accepted_partial', 'First participant accepted; waiting for partner.');

    INSERT INTO public.notifications (user_id, kind, title, body, link, read)
    VALUES (
      v_other_id, 'date_offer', 'Your match accepted the Date Offer',
      'Your match accepted the curated date offer at ' || v_venue || '. Respond before it expires to confirm.', '/bookings', false
    );
  END IF;

  RETURN v_offer;
END;
$function$;

-- Restrict privileged membership operations to authenticated callers; each RPC
-- performs its own auth/admin authorization check internally.
REVOKE ALL ON FUNCTION public.activate_due_scheduled_subscriptions(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_my_membership_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_my_membership_state() TO authenticated;

REVOKE ALL ON FUNCTION public.admin_verify_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_verify_payment(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.create_membership_pass(text, integer, timestamptz, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_membership_pass(text, integer, timestamptz, uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_extend_subscription(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_extend_subscription(uuid, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.redeem_membership_pass(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_membership_pass(text) TO authenticated;

REVOKE ALL ON FUNCTION public.evaluate_initial_auto_date_offers(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.respond_to_automatic_date_offer(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_automatic_date_offer(uuid, boolean) TO authenticated;

-- The member-code assignment function is trigger-only, never a direct RPC.
REVOKE ALL ON FUNCTION public.trg_profiles_assign_public_member_code() FROM PUBLIC, anon, authenticated;

-- Keep exactly one named scheduler; it activates queued memberships every 5 minutes.
DO $$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id
  FROM cron.job
  WHERE jobname = 'datevra-membership-activation'
  LIMIT 1;

  IF v_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_job_id);
  END IF;

  PERFORM cron.schedule(
    'datevra-membership-activation',
    '*/5 * * * *',
    'SELECT public.activate_due_scheduled_subscriptions(NULL);'
  );
END
$$;

COMMIT;
