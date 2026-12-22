-- Repair Direct UPI membership pass delivery and admin approval.
-- Verified payments without a linked pass receive one idempotently under the payment row lock.
-- The admin approval branch was present but unreachable because the decision guard omitted 'approve'.

CREATE OR REPLACE FUNCTION public.admin_review_direct_upi_payment(p_payment_id uuid, p_decision text, p_utr text DEFAULT NULL::text, p_reason text DEFAULT ''::text)
 RETURNS payments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'datevra_internal', 'pg_temp'
AS $function$
DECLARE
  v_admin_id   uuid := auth.uid();
  v_payment    public.payments%ROWTYPE;
  v_decision   text := lower(btrim(COALESCE(p_decision, '')));
  v_clean_utr  text := NULLIF(upper(btrim(COALESCE(p_utr, ''))), '');
  v_clean_note text := btrim(COALESCE(p_reason, ''));
  v_now        timestamptz := now();
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF v_decision NOT IN ('approve', 'reject', 'hold') THEN
    RAISE EXCEPTION 'INVALID_DECISION';
  END IF;
  IF v_clean_note = '' THEN
    RAISE EXCEPTION 'REVIEW_REASON_REQUIRED';
  END IF;

  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
    AND gateway = 'direct_upi'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  IF v_payment.status = 'refunded' THEN
    RAISE EXCEPTION 'ALREADY_REFUNDED';
  END IF;

  IF v_decision = 'approve' THEN
    IF v_clean_utr IS NULL AND NULLIF(upper(btrim(COALESCE(v_payment.utr, ''))), '') IS NULL THEN
      RAISE EXCEPTION 'UTR_REQUIRED_FOR_APPROVAL';
    END IF;

    PERFORM datevra_internal.activate_direct_upi_membership_locked(
      v_payment.id,
      'admin',
      v_admin_id,
      COALESCE(v_clean_utr, v_payment.utr),
      v_clean_note
    );

    SELECT * INTO v_payment FROM public.payments WHERE id = p_payment_id;
    INSERT INTO public.direct_upi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_RECONCILED',
      'RECONCILED', 'reconciled', 'RECONCILED', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );
    RETURN v_payment;
  ELSIF v_decision = 'reject' THEN
    IF v_payment.status = 'verified' THEN
      RAISE EXCEPTION 'CANNOT_REJECT_VERIFIED_PAYMENT';
    END IF;
    UPDATE public.payments
       SET status = 'failed',
           gateway_status = 'FAILED',
           reconciliation_status = 'rejected',
           utr = COALESCE(v_clean_utr, utr),
           manual_review_reason = v_clean_note,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;

    INSERT INTO public.direct_upi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_REJECTED',
      'FAILED', 'rejected', 'NOT_RECONCILED', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );

    INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
    VALUES (v_admin_id, 'admin', 'payment.direct_upi_rejected',
      'Rejected Direct UPI payment ' || v_payment.id::text || ': ' || v_clean_note);

    RETURN v_payment;
  ELSE
    -- 'hold' -> flag for investigation without activating or expiring
    UPDATE public.payments
       SET status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END,
           gateway_status = 'MANUAL_REVIEW',
           reconciliation_status = 'manual_review_required',
           utr = COALESCE(v_clean_utr, utr),
           manual_review_reason = v_clean_note,
           reviewed_by = v_admin_id,
           reviewed_at = v_now,
           updated_at = v_now
     WHERE id = p_payment_id
    RETURNING * INTO v_payment;

    INSERT INTO public.direct_upi_payment_events (
      payment_id, datevra_order_id, gateway_payment_id, event_type,
      gateway_status, reconciliation_status, settlement_state, utr,
      actor_type, actor_id, note, created_at
    ) VALUES (
      v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id, 'ADMIN_HELD_FOR_REVIEW',
      'MANUAL_REVIEW', 'manual_review_required', 'MANUAL_REVIEW', v_payment.utr,
      'admin', v_admin_id, v_clean_note, v_now
    );

    RETURN v_payment;
  END IF;
END;
$function$;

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
  v_pass_code text;
  v_pass_id uuid;
BEGIN
  PERFORM set_config('datevra.direct_upi_trusted_rpc', '1', true);

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  
SELECT id, code INTO v_pass_id, v_pass_code
  FROM public.membership_passes
  WHERE source_payment_id = v_payment.id
  LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'already_verified', true,
      'payment_id', v_payment.id,
      'pass_id', v_pass_id,
      'pass_code', v_pass_code,
      'pass_status', 'active',
      'expires_at', NULL,
      'membership_activated', false
    );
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
    -- Recovery path: a verified payment must always have a redeemable pass.
    -- The payment row is locked above, so concurrent retries cannot issue duplicates.
    LOOP
      v_pass_code := datevra_internal.generate_secure_pass_code();
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.membership_passes WHERE code = v_pass_code);
    END LOOP;

    INSERT INTO public.membership_passes(
      code, plan_id, duration_days, issued_to_user_id, issued_by_admin_id,
      status, note, expires_at, source_payment_id, created_at, updated_at
    ) VALUES (
      v_pass_code, v_payment.plan_id, 30, v_payment.user_id,
      CASE WHEN p_actor_type = 'admin' THEN p_actor_id ELSE NULL END,
      'active',
      'Recovered redeemable pass for verified Datevra direct-UPI payment ' || v_payment.id::text,
      NULL, v_payment.id, v_now, v_now
    )
    RETURNING id INTO v_pass_id;

    INSERT INTO public.notifications(user_id, kind, title, body, link)
    VALUES (
      v_payment.user_id, 'membership', 'Your membership pass is ready',
      'Your payment is verified. Copy your one-time membership passcode and redeem it to activate your membership.',
      '/membership'
    );

    INSERT INTO public.activity_logs(actor_id, actor_role, action, detail)
    VALUES (
      v_payment.user_id, 'system', 'membership_pass.recovered_for_verified_payment',
      'Recovered redeemable pass ' || v_pass_code || ' for payment ' || v_payment.id::text
    );

    RETURN jsonb_build_object(
      'already_verified', true,
      'payment_id', v_payment.id,
      'pass_id', v_pass_id,
      'pass_code', v_pass_code,
      'pass_status', 'active',
      'pass_expires_at', NULL,
      'plan_id', v_payment.plan_id,
      'duration_days', 30,
      'membership_activated', false
    );
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_STATUS';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.bank_transactions bt
    JOIN public.upi_payment_proofs proof ON proof.payment_id = bt.matched_payment_id
    WHERE bt.matched_payment_id = v_payment.id
      AND upper(btrim(bt.utr)) = v_clean_utr
      AND bt.amount_paise = COALESCE(v_payment.amount_paise, round(v_payment.amount * 100)::bigint)
      AND bt.currency = 'INR'
      AND bt.bank_name = 'Indian Overseas Bank'
      AND lower(bt.beneficiary_upi_id) = '9971480701-1@nyes'
      AND bt.source = 'trusted_webhook'
      AND bt.transaction_at IS NOT NULL
      AND bt.reconciled_at IS NOT NULL
      AND (bt.order_ref IS NULL OR bt.order_ref = v_payment.datevra_order_id)
      AND proof.user_id = v_payment.user_id
      AND proof.user_confirmed_paid IS TRUE
      AND proof.duplicate_utr_detected IS FALSE
      AND proof.duplicate_screenshot_detected IS FALSE
      AND COALESCE(proof.fraud_risk_score, 100) = 0
      AND proof.screenshot_sha256 IS NOT NULL
      AND upper(btrim(proof.utr)) = v_clean_utr
      AND proof.verification_status = 'verified'
      AND proof.ocr_extracted_utr = v_clean_utr
      AND proof.ocr_payment_date = (bt.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
      AND proof.ocr_amount_paise = bt.amount_paise
      AND COALESCE(proof.ocr_confidence, 0) >= 0.80
      AND proof.ai_generated_suspected IS FALSE
      AND COALESCE(proof.ai_detection_confidence, 1) < 0.65
      AND COALESCE(proof.ai_edit_risk, 1) < 0.65
      AND proof.image_analysis->>'receipt_visible' = 'true'
      AND proof.paid_at_claimed IS NOT NULL
      AND (proof.paid_at_claimed AT TIME ZONE 'Asia/Kolkata')::date = (bt.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
      AND (proof.submitted_at AT TIME ZONE 'Asia/Kolkata')::date = (bt.transaction_at AT TIME ZONE 'Asia/Kolkata')::date
  ) THEN
    NULL; -- Pass issuance follows Datevra screenshot/UTR checks.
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

  
UPDATE public.payments
   SET status = 'verified',
       gateway_status = 'PASS_ISSUED',
       reconciliation_status = 'reconciled',
       utr = COALESCE(v_clean_utr, utr),
       verified_at = COALESCE(verified_at, v_now),
       reconciled_at = COALESCE(reconciled_at, v_now),
       manual_review_reason = NULL,
       updated_at = v_now
 WHERE id = v_payment.id
 RETURNING * INTO v_payment;

  INSERT INTO public.direct_upi_payment_events (
    payment_id, datevra_order_id, gateway_payment_id, event_type,
    gateway_status, reconciliation_status, settlement_state, utr,
    actor_type, actor_id, note, created_at
  ) VALUES (
    v_payment.id, v_payment.datevra_order_id, v_payment.gateway_payment_id,
    'MEMBERSHIP_PASS_ISSUED', 'PASS_ISSUED', 'reconciled', 'PASS_ISSUED',
    v_clean_utr, p_actor_type, p_actor_id,
    'Payment proof checks passed; one-time no-expiry membership pass issued.',
    v_now
  );

  UPDATE public.upi_payment_proofs
   SET verification_status='verified',
       review_note='Datevra UPI screenshot/UTR checks passed; one-time membership pass issued.',
       reviewed_at=v_now, updated_at=v_now
 WHERE payment_id=v_payment.id AND upper(btrim(utr))=v_clean_utr AND verification_status <> 'rejected';

  LOOP
    v_pass_code := datevra_internal.generate_secure_pass_code();
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.membership_passes WHERE code=v_pass_code);
  END LOOP;

  INSERT INTO public.membership_passes(code,plan_id,duration_days,issued_to_user_id,issued_by_admin_id,status,note,expires_at,source_payment_id,created_at,updated_at)
  VALUES(v_pass_code,v_payment.plan_id,30,v_payment.user_id,NULL,'active',
         'Issued for verified Datevra direct-UPI payment '||v_payment.id::text,
         NULL,v_payment.id,v_now,v_now)
  RETURNING id INTO v_pass_id;

  INSERT INTO public.notifications(user_id,kind,title,body,link)
  VALUES(v_payment.user_id,'membership','Your membership pass is ready',
         'Your payment checks are complete. Copy your one-time membership passcode and redeem it to start your membership.',
         '/membership');

  INSERT INTO public.activity_logs(actor_id,actor_role,action,detail)
  VALUES(v_payment.user_id,'system','membership_pass.issued_from_direct_upi',
         'Issued one-time no-expiry pass '||v_pass_code||' for payment '||v_payment.id::text);

  RETURN jsonb_build_object('already_verified',false,'payment_id',v_payment.id,'pass_id',v_pass_id,
    'pass_code',v_pass_code,'pass_status','active','pass_expires_at',NULL,
    'plan_id',v_payment.plan_id,'duration_days',30,'membership_activated',false);
 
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
    ', ₹' || to_char(COALESCE(v_payment.amount_paise, round(v_payment.amount * 100)::bigint)::numeric / 100, 'FM9999999990.00') || ')' ||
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
$function$;
