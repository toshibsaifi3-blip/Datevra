-- ============================================================================
-- Migration 050: Table Reservation Flow & Dormant Premium Date Experiences
-- ============================================================================
-- Additive, idempotent migration introducing:
--   1. `public.platform_settings.premium_experiences_enabled` (DEFAULT false)
--      so Premium Date Experiences stay dormant without deleting schema/data.
--   2. Isolated `'table_reservation'` payment kind & `date_bookings.booking_type`
--      (`experience` vs `table_reservation`), enforcing `experience_id IS NULL`
--      and `partner_id IS NULL` for table reservations while preserving
--      `experience_id IS NOT NULL` for all Premium Experience bookings.
--   3. Duplicate-slot protection & atomic `service_role` activation RPC
--      (`service_activate_verified_table_reservation_payment`) priced
--      strictly from `public.cafes.reservation_fee` (default ₹499).
--   4. Refund reconciliation, confirmation email error logging, and booking
--      notification trigger support for `table_reservation`.
-- ============================================================================

BEGIN;

-- 1. Dormant Premium Date Experiences feature flag (default OFF)
ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS premium_experiences_enabled boolean NOT NULL DEFAULT false;

-- Ensure existing singleton settings row keeps premium experiences dormant by default
UPDATE public.platform_settings
   SET premium_experiences_enabled = COALESCE(premium_experiences_enabled, false)
 WHERE id = 1;

-- 2. Extend public.payments.kind CHECK constraint to allow 'table_reservation'
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%kind%'
  LOOP
    EXECUTE format('ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.payments
    ADD CONSTRAINT payments_kind_check
    CHECK (kind IN ('membership', 'experience', 'date_invitation_reservation', 'table_reservation', 'cash'));
END $$;

CREATE INDEX IF NOT EXISTS idx_payments_pending_table_reservation
  ON public.payments (user_id, created_at DESC)
  WHERE kind = 'table_reservation' AND status = 'pending';

-- 3. Isolate Table Reservations inside date_bookings while preserving experience integrity
ALTER TABLE public.date_bookings
  ADD COLUMN IF NOT EXISTS booking_type text NOT NULL DEFAULT 'experience';

ALTER TABLE public.date_bookings
  ALTER COLUMN experience_id DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'date_bookings_booking_type_check'
      AND conrelid = 'public.date_bookings'::regclass
  ) THEN
    ALTER TABLE public.date_bookings DROP CONSTRAINT date_bookings_booking_type_check;
  END IF;

  ALTER TABLE public.date_bookings
    ADD CONSTRAINT date_bookings_booking_type_check
    CHECK (booking_type IN ('experience', 'table_reservation'));

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'date_bookings_type_integrity_check'
      AND conrelid = 'public.date_bookings'::regclass
  ) THEN
    ALTER TABLE public.date_bookings DROP CONSTRAINT date_bookings_type_integrity_check;
  END IF;

  ALTER TABLE public.date_bookings
    ADD CONSTRAINT date_bookings_type_integrity_check
    CHECK (
      (booking_type = 'table_reservation' AND experience_id IS NULL AND partner_id IS NULL AND cafe_id IS NOT NULL)
      OR (booking_type = 'experience' AND experience_id IS NOT NULL)
    );
END $$;

-- Prevent duplicate active table reservations for the same user, café, date & time slot
CREATE UNIQUE INDEX IF NOT EXISTS idx_date_bookings_unique_active_table_slot
  ON public.date_bookings (user_id, cafe_id, date, time)
  WHERE booking_type = 'table_reservation'
    AND status <> 'cancelled'
    AND payment_status <> 'refunded';

-- 4. Update notification trigger for isolated table reservations vs curated dates
CREATE OR REPLACE FUNCTION public.notify_on_booking()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.booking_type = 'table_reservation' THEN
    INSERT INTO public.notifications (user_id, kind, title, body, link)
    VALUES (
      NEW.user_id,
      'booking',
      'Your table reservation is confirmed.',
      NEW.venue || ' — ' || NEW.date || ' at ' || NEW.time,
      '/bookings'
    );
  ELSE
    INSERT INTO public.notifications (user_id, kind, title, body, link)
    SELECT uid, 'booking', 'Your date is confirmed',
           NEW.venue || ' — ' || NEW.date || ' at ' || NEW.time,
           '/app/bookings'
    FROM unnest(ARRAY[NEW.user_id, NEW.partner_id]) AS uid
    WHERE uid IS NOT NULL;
  END IF;
  RETURN NEW;
END;
$function$;

-- 5. Atomic service_role RPC for verified Table Reservation payments (authoritative cafés.reservation_fee)
CREATE OR REPLACE FUNCTION public.service_activate_verified_table_reservation_payment(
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
  v_payment       public.payments%ROWTYPE;
  v_cafe          public.cafes%ROWTYPE;
  v_booking       public.date_bookings%ROWTYPE;
  v_meta          jsonb;
  v_slot_date     text;
  v_slot_time     text;
  v_cafe_id       text;
  v_venue         text;
  v_guest_count   integer;
  v_contact_name  text;
  v_contact_email text;
  v_note          text;
  v_expected_fee  integer;
  v_clean_rpay    text;
  v_now           timestamptz := now();
BEGIN
  v_clean_rpay := btrim(COALESCE(p_razorpay_payment_id, ''));
  IF v_clean_rpay = '' OR left(v_clean_rpay, 4) <> 'pay_' THEN
    RAISE EXCEPTION 'INVALID_RAZORPAY_PAYMENT_ID';
  END IF;

  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND';
  END IF;

  IF v_payment.kind <> 'table_reservation' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_KIND';
  END IF;

  IF v_payment.user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_TABLE_RESERVATION_PAYMENT';
  END IF;

  v_meta := COALESCE(v_payment.metadata, '{}'::jsonb);
  v_cafe_id := NULLIF(btrim(COALESCE(v_meta->>'cafeId', v_meta->>'cafe_id', '')), '');
  v_slot_date := btrim(COALESCE(v_meta->>'slotDate', v_meta->>'reservationDate', v_meta->>'slot_date', ''));
  v_slot_time := btrim(COALESCE(v_meta->>'slotTime', v_meta->>'preferredTime', v_meta->>'slot_time', ''));
  v_venue := NULLIF(btrim(COALESCE(v_meta->>'venue', '')), '');
  v_guest_count := GREATEST(1, LEAST(10, COALESCE(NULLIF(v_meta->>'guestCount', '')::integer, NULLIF(v_meta->>'guest_count', '')::integer, 2)));
  v_contact_name := NULLIF(btrim(COALESCE(v_meta->>'contactName', v_meta->>'contact_name', '')), '');
  v_contact_email := NULLIF(btrim(COALESCE(v_meta->>'contactEmail', v_meta->>'contact_email', '')), '');
  v_note := NULLIF(left(btrim(COALESCE(v_meta->>'note', '')), 600), '');

  IF v_cafe_id IS NULL THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND';
  END IF;

  SELECT * INTO v_cafe
  FROM public.cafes
  WHERE id = v_cafe_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND';
  END IF;

  v_expected_fee := GREATEST(1, COALESCE(v_cafe.reservation_fee, 499));

  -- Idempotency: if already verified with same gateway payment ID, return existing confirmed table reservation
  IF v_payment.status = 'verified' THEN
    IF v_payment.razorpay_payment_id IS DISTINCT FROM v_clean_rpay THEN
      RAISE EXCEPTION 'VERIFIED_PAYMENT_ID_MISMATCH';
    END IF;

    SELECT * INTO v_booking
    FROM public.date_bookings
    WHERE payment_id = v_payment.id
       OR id = v_payment.booking_id
    LIMIT 1;

    RETURN jsonb_build_object(
      'already_verified', true,
      'payment_id', v_payment.id,
      'booking_id', v_booking.id,
      'cafe_id', v_cafe.id,
      'cafe_name', v_cafe.name,
      'cafe_city', v_cafe.city,
      'venue', COALESCE(v_booking.venue, v_cafe.name || ', ' || v_cafe.city),
      'date', COALESCE(v_booking.date, v_slot_date),
      'time', COALESCE(v_booking.time, v_slot_time),
      'guest_count', COALESCE(v_booking.guest_count, v_guest_count),
      'amount', v_payment.amount,
      'payment_reference', COALESCE(v_booking.payment_reference, v_payment.razorpay_payment_id),
      'contact_name', v_booking.contact_name,
      'contact_email', v_booking.contact_email,
      'verified_at', v_payment.verified_at,
      'paid_at', COALESCE(v_booking.paid_at, v_payment.verified_at),
      'confirmed_at', COALESCE(v_booking.confirmed_at, v_payment.verified_at),
      'reservation_status', 'CONFIRMED',
      'confirmation_email_sent_at', v_booking.confirmation_email_sent_at,
      'confirmation_email_error', v_booking.confirmation_email_error
    );
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_STATUS';
  END IF;

  IF v_payment.amount <> v_expected_fee THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH';
  END IF;

  IF v_slot_date = '' OR v_slot_time = '' THEN
    RAISE EXCEPTION 'INVALID_RESERVATION_SCHEDULE';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.date_bookings b
    WHERE b.user_id = v_payment.user_id
      AND b.booking_type = 'table_reservation'
      AND b.cafe_id = v_cafe.id
      AND b.date = v_slot_date
      AND b.time = v_slot_time
      AND b.status <> 'cancelled'
      AND b.payment_status <> 'refunded'
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_TABLE_RESERVATION';
  END IF;

  v_venue := COALESCE(v_venue, v_cafe.name || ', ' || v_cafe.city);

  IF v_contact_name IS NULL OR v_contact_email IS NULL THEN
    SELECT
      COALESCE(v_contact_name, NULLIF(btrim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), ''), 'Datevra Member'),
      COALESCE(v_contact_email, NULLIF(btrim(COALESCE(p.email, '')), ''))
    INTO v_contact_name, v_contact_email
    FROM public.profiles p
    WHERE p.id = v_payment.user_id;
  END IF;

  UPDATE public.payments
     SET status = 'verified',
         razorpay_payment_id = v_clean_rpay,
         method = COALESCE(NULLIF(btrim(p_method), ''), 'razorpay'),
         verified_at = v_now,
         updated_at = v_now
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  INSERT INTO public.date_bookings (
    user_id,
    partner_id,
    experience_id,
    booking_type,
    cafe_id,
    date,
    time,
    venue,
    status,
    amount,
    payment_status,
    payment_reference,
    paid_at,
    confirmed_at,
    guest_count,
    contact_name,
    contact_email,
    note,
    payment_id
  ) VALUES (
    v_payment.user_id,
    NULL,
    NULL,
    'table_reservation',
    v_cafe.id,
    v_slot_date,
    v_slot_time,
    v_venue,
    'confirmed',
    v_payment.amount,
    'verified',
    v_clean_rpay,
    v_now,
    v_now,
    v_guest_count,
    v_contact_name,
    v_contact_email,
    v_note,
    v_payment.id
  )
  RETURNING * INTO v_booking;

  UPDATE public.payments
     SET booking_id = v_booking.id,
         updated_at = v_now
   WHERE id = v_payment.id;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_payment.user_id,
    'system',
    'table_reservation.booking_verified',
    'Automatically confirmed table reservation ' || v_booking.id::text || ' at ' || v_cafe.name || ' after verified payment ' || v_clean_rpay || ' (₹' || v_payment.amount::text || ')'
  );

  RETURN jsonb_build_object(
    'already_verified', false,
    'payment_id', v_payment.id,
    'booking_id', v_booking.id,
    'cafe_id', v_cafe.id,
    'cafe_name', v_cafe.name,
    'cafe_city', v_cafe.city,
    'venue', v_booking.venue,
    'date', v_booking.date,
    'time', v_booking.time,
    'guest_count', v_booking.guest_count,
    'amount', v_payment.amount,
    'payment_reference', v_clean_rpay,
    'contact_name', v_booking.contact_name,
    'contact_email', v_booking.contact_email,
    'verified_at', v_payment.verified_at,
    'paid_at', v_booking.paid_at,
    'confirmed_at', v_booking.confirmed_at,
    'reservation_status', 'CONFIRMED',
    'confirmation_email_sent_at', v_booking.confirmation_email_sent_at,
    'confirmation_email_error', v_booking.confirmation_email_error
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_activate_verified_table_reservation_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_activate_verified_table_reservation_payment(uuid, text, text) TO service_role;

-- 6. Extend confirmation email error logger to also support 'table_reservation'
CREATE OR REPLACE FUNCTION public.service_record_reservation_email_error(
  p_kind text,
  p_record_id uuid,
  p_error text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_err text := left(btrim(COALESCE(p_error, 'EMAIL_DELIVERY_FAILED')), 300);
BEGIN
  IF p_kind IN ('experience', 'table_reservation') THEN
    UPDATE public.date_bookings
       SET confirmation_email_error = v_err
     WHERE id = p_record_id
       AND confirmation_email_sent_at IS NULL;
  ELSIF p_kind = 'date_invitation_reservation' THEN
    UPDATE public.date_invitation_reservations
       SET confirmation_email_error = v_err,
           updated_at = now()
     WHERE id = p_record_id
       AND confirmation_email_sent_at IS NULL;
  END IF;

  INSERT INTO public.activity_logs (actor_role, action, detail)
  VALUES (
    'system',
    'reservation.confirmation_email_failed',
    'Reservation (' || COALESCE(p_kind, 'unknown') || ') ' || COALESCE(p_record_id::text, '') || ' remained CONFIRMED; email delivery failed: ' || v_err
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_record_reservation_email_error(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_record_reservation_email_error(text, uuid, text) TO service_role;

-- 7. Extend refund reconciliation to also handle 'table_reservation'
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
  WHERE razorpay_payment_id = btrim(COALESCE(p_razorpay_payment_id, ''))
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('reconciled', false, 'reason', 'payment_not_found');
  END IF;
  IF v_payment.status = 'refunded' THEN
    RETURN jsonb_build_object('reconciled', true, 'already_refunded', true, 'payment_id', v_payment.id);
  END IF;

  UPDATE public.payments SET status = 'refunded', updated_at = now() WHERE id = v_payment.id;

  IF v_payment.kind IN ('experience', 'table_reservation') THEN
    UPDATE public.date_bookings
       SET payment_status = 'refunded',
           status = 'cancelled',
           updated_at = now()
     WHERE payment_id = v_payment.id
        OR id = v_payment.booking_id;

    IF v_payment.user_id IS NOT NULL THEN
      INSERT INTO public.notifications(user_id, kind, title, body, link)
      VALUES(
        v_payment.user_id,
        'payment',
        'Reservation payment refunded',
        CASE
          WHEN v_payment.kind = 'table_reservation'
            THEN 'Your table reservation payment has been refunded and the reservation has been marked cancelled.'
          ELSE 'Your experience reservation payment has been refunded and the reservation has been marked cancelled.'
        END,
        '/bookings'
      );
    END IF;
  ELSIF v_payment.kind = 'date_invitation_reservation' THEN
    UPDATE public.date_invitation_reservations
       SET payment_status = 'refunded',
           status = 'cancelled',
           updated_at = now()
     WHERE payment_id = v_payment.id
        OR id = v_payment.invitation_reservation_id;

    IF v_payment.user_id IS NOT NULL THEN
      INSERT INTO public.notifications(user_id, kind, title, body, link)
      VALUES(
        v_payment.user_id,
        'payment',
        'Reservation payment refunded',
        'Your café reservation payment has been refunded and the reservation has been marked cancelled.',
        '/bookings'
      );
    END IF;
  ELSE
    SELECT * INTO v_sub FROM public.subscriptions
    WHERE payment_id = v_payment.id LIMIT 1 FOR UPDATE;

    IF FOUND AND v_payment.user_id IS NOT NULL THEN
      IF v_sub.status = 'active' THEN
        UPDATE public.subscriptions SET status = 'cancelled', updated_at = now() WHERE id = v_sub.id;
        SELECT * INTO v_next FROM public.subscriptions
        WHERE user_id = v_payment.user_id AND status = 'scheduled'
        ORDER BY started_at, created_at, id LIMIT 1 FOR UPDATE;

        IF FOUND THEN
          v_shift := now() - v_next.started_at;
          UPDATE public.subscriptions
          SET started_at = started_at + v_shift, expires_at = expires_at + v_shift, updated_at = now()
          WHERE user_id = v_payment.user_id AND status = 'scheduled';
          PERFORM public.activate_due_scheduled_subscriptions(v_payment.user_id);
        ELSE
          INSERT INTO datevra_internal.plan_update_intents(user_id, plan_id, expires_at, created_at)
          VALUES(v_payment.user_id, v_sub.plan_id, now(), now())
          ON CONFLICT(user_id) DO UPDATE
            SET plan_id = EXCLUDED.plan_id, expires_at = EXCLUDED.expires_at, created_at = now();
          UPDATE public.profiles SET plan_id = v_sub.plan_id, plan_expires_at = now()
          WHERE id = v_payment.user_id;
        END IF;
      ELSIF v_sub.status = 'scheduled' THEN
        UPDATE public.subscriptions SET status = 'cancelled', updated_at = now() WHERE id = v_sub.id;
        v_duration := COALESCE(v_sub.duration_days,
          GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_sub.expires_at - v_sub.started_at)) / 86400)::integer));
        IF v_sub.expires_at IS NOT NULL THEN
          v_shift := make_interval(days => -v_duration);
          UPDATE public.subscriptions
          SET started_at = started_at + v_shift, expires_at = expires_at + v_shift, updated_at = now()
          WHERE user_id = v_payment.user_id AND status = 'scheduled' AND started_at >= v_sub.expires_at;
        END IF;
        PERFORM public.activate_due_scheduled_subscriptions(v_payment.user_id);
      END IF;
    ELSE
      v_manual_review := (v_payment.kind = 'membership');
    END IF;

    IF v_payment.user_id IS NOT NULL THEN
      INSERT INTO public.notifications(user_id, kind, title, body, link)
      VALUES(
        v_payment.user_id,
        'payment',
        'Payment refunded',
        'Your Razorpay payment was refunded. Your membership entitlement has been reconciled where it could be linked automatically.',
        '/membership'
      );
    END IF;
  END IF;

  INSERT INTO public.activity_logs(actor_role, action, detail)
  VALUES(
    'system',
    'payment.refunded_webhook',
    'Reconciled Razorpay refund ' || p_razorpay_payment_id || ': ' || COALESCE(p_reason, 'refund')
  );

  RETURN jsonb_build_object(
    'reconciled', true,
    'already_refunded', false,
    'payment_id', v_payment.id,
    'manual_review_required', v_manual_review
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_reconcile_refunded_payment(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_reconcile_refunded_payment(text, text) TO service_role;

COMMIT;
