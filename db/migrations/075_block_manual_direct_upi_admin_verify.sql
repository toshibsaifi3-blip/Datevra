-- Generic admin verification must never manually activate Datevra direct UPI.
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

  IF v_payment.gateway = 'direct_upi' THEN
    RAISE EXCEPTION 'DIRECT_UPI_AUTO_VERIFICATION_ONLY: Direct UPI membership can only be activated by a matching trusted bank transaction and verified screenshot.';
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
;
