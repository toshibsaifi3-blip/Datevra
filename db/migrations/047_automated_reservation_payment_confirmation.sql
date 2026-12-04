-- ============================================================================
-- Migration 047: Automated Payment-Verified Reservation Confirmation System
-- ============================================================================
-- Additive, idempotent migration enabling fully automated, payment-verified
-- reservation confirmation for BOTH:
--   1. Experience Reservations (`public.date_bookings`)
--   2. Date Invitation Café Reservations (`public.date_invitation_reservations`)
--
-- Key guarantees:
--   - Zero destructive changes; all historical reservations & payments preserved.
--   - Server-authoritative pricing: `public.cafes.reservation_fee` (default ₹499)
--     and `public.experiences.price_from` are the sole pricing authorities.
--   - Atomic, idempotent `service_role` RPCs confirm reservations ONLY after
--     server-side Razorpay signature / webhook verification.
--   - Duplicate callbacks and duplicate webhooks never create duplicate
--     reservations, duplicate payments, or duplicate confirmation emails.
--   - Manual admin approval of unpaid reservations is disabled.
--   - Existing RLS policies and member privacy (no phone/email leaks) preserved.
-- ============================================================================

-- 1. Authoritative server-side reservation fee on partner cafés
ALTER TABLE public.cafes
  ADD COLUMN IF NOT EXISTS reservation_fee integer NOT NULL DEFAULT 499;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'cafes_reservation_fee_positive'
      AND conrelid = 'public.cafes'::regclass
  ) THEN
    ALTER TABLE public.cafes
      ADD CONSTRAINT cafes_reservation_fee_positive
      CHECK (reservation_fee > 0);
  END IF;
END $$;

-- 2. Extend public.payments to support `date_invitation_reservation` payments
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS invitation_reservation_id uuid
    REFERENCES public.date_invitation_reservations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_payments_invitation_reservation_id
  ON public.payments (invitation_reservation_id)
  WHERE invitation_reservation_id IS NOT NULL;

DO $$
DECLARE
  v_con record;
BEGIN
  -- Replace existing kind CHECK constraint on public.payments to include 'date_invitation_reservation'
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
    CHECK (kind IN ('membership', 'experience', 'date_invitation_reservation', 'cash'));
END $$;

-- 3. Additive payment & confirmation metadata on public.date_bookings
ALTER TABLE public.date_bookings
  ADD COLUMN IF NOT EXISTS payment_reference text,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmation_email_error text;

CREATE INDEX IF NOT EXISTS idx_date_bookings_confirmed_at
  ON public.date_bookings (confirmed_at DESC NULLS LAST);

-- Backfill confirmed_at / paid_at / payment_reference on existing verified bookings (idempotent)
UPDATE public.date_bookings b
   SET paid_at = COALESCE(b.paid_at, p.verified_at, b.created_at),
       confirmed_at = COALESCE(b.confirmed_at, p.verified_at, b.created_at),
       payment_reference = COALESCE(b.payment_reference, p.razorpay_payment_id)
  FROM public.payments p
 WHERE b.payment_id = p.id
   AND p.status = 'verified'
   AND (b.paid_at IS NULL OR b.confirmed_at IS NULL OR b.payment_reference IS NULL);

-- 4. Additive payment & confirmation metadata on public.date_invitation_reservations
ALTER TABLE public.date_invitation_reservations
  ADD COLUMN IF NOT EXISTS payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS payment_amount integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_reference text,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmation_email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmation_email_error text,
  ADD COLUMN IF NOT EXISTS contact_name text,
  ADD COLUMN IF NOT EXISTS contact_email text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'date_invitation_reservations_payment_status_check'
      AND conrelid = 'public.date_invitation_reservations'::regclass
  ) THEN
    ALTER TABLE public.date_invitation_reservations
      ADD CONSTRAINT date_invitation_reservations_payment_status_check
      CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'date_invitation_reservations_payment_amount_check'
      AND conrelid = 'public.date_invitation_reservations'::regclass
  ) THEN
    ALTER TABLE public.date_invitation_reservations
      ADD CONSTRAINT date_invitation_reservations_payment_amount_check
      CHECK (payment_amount >= 0);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_date_invitation_reservations_unique_payment_id
  ON public.date_invitation_reservations (payment_id)
  WHERE payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_date_invitation_reservations_payment_status
  ON public.date_invitation_reservations (payment_status, created_at DESC);

-- Preserve least-privilege grants (SELECT-only for authenticated, writes via RPC/service_role)
REVOKE ALL ON TABLE public.date_invitation_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.date_invitation_reservations TO authenticated;
GRANT ALL ON TABLE public.date_invitation_reservations TO postgres, service_role;

-- 5. Update Experience reservation payment activation RPC to populate full confirmation fields
CREATE OR REPLACE FUNCTION public.service_activate_verified_experience_payment(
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
  v_exp           public.experiences%ROWTYPE;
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
  v_partner_id    uuid;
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

  IF v_payment.kind <> 'experience' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_KIND';
  END IF;

  IF v_payment.user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_EXPERIENCE_PAYMENT';
  END IF;

  SELECT * INTO v_exp
  FROM public.experiences
  WHERE id = v_payment.experience_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EXPERIENCE_NOT_FOUND';
  END IF;

  -- Idempotency: if already verified with the same gateway payment ID, return existing booking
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
      'experience_id', v_exp.id,
      'experience_title', v_exp.title,
      'venue', v_booking.venue,
      'date', v_booking.date,
      'time', v_booking.time,
      'guest_count', COALESCE(v_booking.guest_count, 1),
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

  IF v_payment.amount <> v_exp.price_from THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH';
  END IF;

  v_meta := COALESCE(v_payment.metadata, '{}'::jsonb);
  v_slot_date := btrim(COALESCE(v_meta->>'slotDate', v_meta->>'slot_date', ''));
  v_slot_time := btrim(COALESCE(v_meta->>'slotTime', v_meta->>'slot_time', ''));
  v_cafe_id := NULLIF(btrim(COALESCE(v_meta->>'cafeId', v_meta->>'cafe_id', '')), '');
  v_venue := NULLIF(btrim(COALESCE(v_meta->>'venue', '')), '');
  v_guest_count := GREATEST(1, LEAST(12, COALESCE(NULLIF(v_meta->>'guestCount', '')::integer, NULLIF(v_meta->>'guest_count', '')::integer, 1)));
  v_contact_name := NULLIF(btrim(COALESCE(v_meta->>'contactName', v_meta->>'contact_name', '')), '');
  v_contact_email := NULLIF(btrim(COALESCE(v_meta->>'contactEmail', v_meta->>'contact_email', '')), '');
  v_note := NULLIF(left(btrim(COALESCE(v_meta->>'note', '')), 600), '');

  IF v_slot_date = '' OR v_slot_time = '' THEN
    RAISE EXCEPTION 'INVALID_RESERVATION_SCHEDULE';
  END IF;

  IF NULLIF(btrim(COALESCE(v_meta->>'partnerId', v_meta->>'partner_id', '')), '') IS NOT NULL THEN
    v_partner_id := (COALESCE(v_meta->>'partnerId', v_meta->>'partner_id'))::uuid;
    IF v_partner_id = v_payment.user_id THEN
      RAISE EXCEPTION 'INVALID_PAIR';
    END IF;
    IF public.blocked_pair(v_payment.user_id, v_partner_id) THEN
      RAISE EXCEPTION 'PAIR_BLOCKED';
    END IF;
  ELSE
    v_partner_id := NULL;
  END IF;

  IF v_cafe_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.cafes WHERE id = v_cafe_id) THEN
      v_cafe_id := NULL;
    ELSIF v_venue IS NULL THEN
      SELECT c.name || ', ' || c.city INTO v_venue
      FROM public.cafes c
      WHERE c.id = v_cafe_id;
    END IF;
  END IF;
  v_venue := COALESCE(v_venue, v_exp.title || ' · ' || v_exp.city);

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
    v_partner_id,
    v_exp.id,
    v_cafe_id,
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
    'experience.booking_verified',
    'Automatically confirmed experience reservation ' || v_booking.id::text || ' after verified payment ' || v_clean_rpay || ' (' || v_exp.title || ')'
  );

  RETURN jsonb_build_object(
    'already_verified', false,
    'payment_id', v_payment.id,
    'booking_id', v_booking.id,
    'experience_id', v_exp.id,
    'experience_title', v_exp.title,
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

REVOKE ALL ON FUNCTION public.service_activate_verified_experience_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_activate_verified_experience_payment(uuid, text, text) TO service_role;

-- 6. Atomic service_role RPC for verified Date Invitation Reservation payments
CREATE OR REPLACE FUNCTION public.service_activate_verified_invitation_reservation_payment(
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
  v_res           public.date_invitation_reservations%ROWTYPE;
  v_inv           public.member_date_invitations%ROWTYPE;
  v_cafe          public.cafes%ROWTYPE;
  v_clean_rpay    text;
  v_contact_name  text;
  v_contact_email text;
  v_sender_name   text;
  v_recip_name    text;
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

  IF v_payment.kind <> 'date_invitation_reservation' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_KIND';
  END IF;

  IF v_payment.user_id IS NULL OR v_payment.invitation_reservation_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INVITATION_RESERVATION_PAYMENT';
  END IF;

  SELECT * INTO v_res
  FROM public.date_invitation_reservations
  WHERE id = v_payment.invitation_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND';
  END IF;

  SELECT * INTO v_inv
  FROM public.member_date_invitations
  WHERE id = v_res.invitation_id
  FOR UPDATE;

  SELECT * INTO v_cafe
  FROM public.cafes
  WHERE id = v_res.cafe_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND';
  END IF;

  -- Resolve contact info for email receipt (strictly server-side)
  SELECT NULLIF(btrim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), ''),
         NULLIF(btrim(COALESCE(p.email, '')), '')
    INTO v_contact_name, v_contact_email
  FROM public.profiles p
  WHERE p.id = v_payment.user_id;

  v_contact_name := COALESCE(NULLIF(btrim(COALESCE(v_res.contact_name, '')), ''), v_contact_name, 'Datevra Member');
  v_contact_email := COALESCE(NULLIF(btrim(COALESCE(v_res.contact_email, '')), ''), v_contact_email);

  SELECT COALESCE(p.first_name, 'Member') INTO v_sender_name FROM public.profiles p WHERE p.id = v_res.sender_id;
  SELECT COALESCE(p.first_name, 'Member') INTO v_recip_name FROM public.profiles p WHERE p.id = v_res.recipient_id;

  -- Idempotency: if already verified with same gateway payment ID, return existing confirmed record
  IF v_payment.status = 'verified' THEN
    IF v_payment.razorpay_payment_id IS DISTINCT FROM v_clean_rpay THEN
      RAISE EXCEPTION 'VERIFIED_PAYMENT_ID_MISMATCH';
    END IF;

    RETURN jsonb_build_object(
      'already_verified', true,
      'payment_id', v_payment.id,
      'reservation_id', v_res.id,
      'invitation_id', v_res.invitation_id,
      'cafe_id', v_res.cafe_id,
      'cafe_name', v_res.cafe_name,
      'cafe_city', v_cafe.city,
      'date', v_res.reservation_date,
      'time', v_res.preferred_time,
      'guest_count', v_res.guest_count,
      'amount', v_payment.amount,
      'payment_reference', COALESCE(v_res.payment_reference, v_payment.razorpay_payment_id),
      'contact_name', v_contact_name,
      'contact_email', v_contact_email,
      'sender_name', v_sender_name,
      'recipient_name', v_recip_name,
      'verified_at', v_payment.verified_at,
      'paid_at', COALESCE(v_res.paid_at, v_payment.verified_at),
      'confirmed_at', COALESCE(v_res.confirmed_at, v_payment.verified_at),
      'reservation_status', 'CONFIRMED',
      'confirmation_email_sent_at', v_res.confirmation_email_sent_at,
      'confirmation_email_error', v_res.confirmation_email_error
    );
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_STATUS';
  END IF;

  -- Verify authoritative server-side pricing
  IF v_payment.amount <> v_cafe.reservation_fee THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH';
  END IF;

  -- Ensure caller is a participant in the accepted invitation
  IF v_payment.user_id <> v_res.sender_id AND v_payment.user_id <> v_res.recipient_id THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;

  IF v_inv.status <> 'accepted' THEN
    RAISE EXCEPTION 'INVITATION_NOT_ACCEPTED';
  END IF;

  -- Mark payment verified atomically
  UPDATE public.payments
     SET status = 'verified',
         razorpay_payment_id = v_clean_rpay,
         method = COALESCE(NULLIF(btrim(p_method), ''), 'razorpay'),
         verified_at = v_now,
         updated_at = v_now
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  -- Automatically confirm the reservation (NO manual admin approval required)
  UPDATE public.date_invitation_reservations
     SET status = 'confirmed',
         payment_id = v_payment.id,
         payment_status = 'paid',
         payment_amount = v_payment.amount,
         payment_reference = v_clean_rpay,
         paid_at = v_now,
         confirmed_at = v_now,
         contact_name = v_contact_name,
         contact_email = v_contact_email,
         updated_at = v_now
   WHERE id = v_res.id
  RETURNING * INTO v_res;

  -- Mark invitation arrangement as reservation_requested once confirmed
  UPDATE public.member_date_invitations
     SET arrangement = 'reservation_requested',
         arrangement_selected_by = COALESCE(arrangement_selected_by, v_payment.user_id),
         arrangement_selected_at = COALESCE(arrangement_selected_at, v_now),
         updated_at = v_now
   WHERE id = v_res.invitation_id;

  -- Notify both participants persistently
  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES
    (
      v_res.sender_id,
      'booking',
      'Your reservation is confirmed.',
      'Your Datevra reservation at ' || v_res.cafe_name || ' on ' || v_res.reservation_date || ' at ' || v_res.preferred_time || ' is confirmed (Ref: ' || v_clean_rpay || ').',
      '/bookings?memberInvite=' || v_res.invitation_id::text
    ),
    (
      v_res.recipient_id,
      'booking',
      'Your reservation is confirmed.',
      'Your Datevra reservation at ' || v_res.cafe_name || ' on ' || v_res.reservation_date || ' at ' || v_res.preferred_time || ' is confirmed (Ref: ' || v_clean_rpay || ').',
      '/bookings?memberInvite=' || v_res.invitation_id::text
    );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_payment.user_id,
    'system',
    'invitation_reservation.payment_confirmed',
    'Automatically confirmed date invitation reservation ' || v_res.id::text || ' at ' || v_res.cafe_name || ' after verified payment ' || v_clean_rpay || ' (₹' || v_payment.amount::text || ')'
  );

  RETURN jsonb_build_object(
    'already_verified', false,
    'payment_id', v_payment.id,
    'reservation_id', v_res.id,
    'invitation_id', v_res.invitation_id,
    'cafe_id', v_res.cafe_id,
    'cafe_name', v_res.cafe_name,
    'cafe_city', v_cafe.city,
    'date', v_res.reservation_date,
    'time', v_res.preferred_time,
    'guest_count', v_res.guest_count,
    'amount', v_payment.amount,
    'payment_reference', v_clean_rpay,
    'contact_name', v_contact_name,
    'contact_email', v_contact_email,
    'sender_name', v_sender_name,
    'recipient_name', v_recip_name,
    'verified_at', v_payment.verified_at,
    'paid_at', v_res.paid_at,
    'confirmed_at', v_res.confirmed_at,
    'reservation_status', 'CONFIRMED',
    'confirmation_email_sent_at', v_res.confirmation_email_sent_at,
    'confirmation_email_error', v_res.confirmation_email_error
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_activate_verified_invitation_reservation_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_activate_verified_invitation_reservation_payment(uuid, text, text) TO service_role;

-- 7. Confirmation email tracking & non-blocking failure recording RPCs
CREATE OR REPLACE FUNCTION public.service_mark_booking_email_sent(p_booking_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.date_bookings
     SET confirmation_email_sent_at = COALESCE(confirmation_email_sent_at, now()),
         confirmation_email_error = NULL
   WHERE id = p_booking_id;
END;
$$;

REVOKE ALL ON FUNCTION public.service_mark_booking_email_sent(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_mark_booking_email_sent(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.service_mark_invitation_reservation_email_sent(p_reservation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.date_invitation_reservations
     SET confirmation_email_sent_at = COALESCE(confirmation_email_sent_at, now()),
         confirmation_email_error = NULL,
         updated_at = now()
   WHERE id = p_reservation_id;
END;
$$;

REVOKE ALL ON FUNCTION public.service_mark_invitation_reservation_email_sent(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_mark_invitation_reservation_email_sent(uuid) TO service_role;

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
  IF p_kind = 'experience' THEN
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

-- 8. Payment failure handler (never confirms; allows safe retry without losing reservation details)
CREATE OR REPLACE FUNCTION public.service_mark_reservation_payment_failed(
  p_razorpay_order_id text,
  p_reason text DEFAULT 'Payment failed'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_clean_order text := btrim(COALESCE(p_razorpay_order_id, ''));
BEGIN
  IF v_clean_order = '' THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'empty_order_id');
  END IF;

  SELECT * INTO v_payment
  FROM public.payments
  WHERE razorpay_order_id = v_clean_order
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'payment_not_found');
  END IF;

  IF v_payment.status <> 'pending' THEN
    RETURN jsonb_build_object('updated', false, 'status', v_payment.status);
  END IF;

  UPDATE public.payments
     SET status = 'failed',
         updated_at = now()
   WHERE id = v_payment.id;

  IF v_payment.kind = 'date_invitation_reservation' AND v_payment.invitation_reservation_id IS NOT NULL THEN
    UPDATE public.date_invitation_reservations
       SET payment_status = 'failed',
           updated_at = now()
     WHERE id = v_payment.invitation_reservation_id
       AND status = 'pending'
       AND payment_status <> 'paid';
  END IF;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_payment.user_id,
    'system',
    'payment.failed_webhook',
    'Payment ' || v_payment.id::text || ' (' || v_payment.kind || ') failed: ' || left(COALESCE(p_reason, 'failed'), 240)
  );

  RETURN jsonb_build_object('updated', true, 'payment_id', v_payment.id, 'kind', v_payment.kind);
END;
$$;

REVOKE ALL ON FUNCTION public.service_mark_reservation_payment_failed(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_mark_reservation_payment_failed(text, text) TO service_role;

-- 9. Update refund reconciliation to also reconcile Experience & Date Invitation reservations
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

  -- Experience reservation refund reconciliation
  IF v_payment.kind = 'experience' THEN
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
        'Your experience reservation payment has been refunded and the reservation has been marked cancelled.',
        '/bookings'
      );
    END IF;
  -- Date invitation reservation refund reconciliation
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
    -- Existing membership subscription refund reconciliation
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

-- 10. Update member invitation listing RPC to include payment & confirmation metadata
--     (strictly excludes email and phone of other members)
CREATE OR REPLACE FUNCTION public.list_my_member_date_invitations()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', inv.id,
        'sender_id', inv.sender_id,
        'recipient_id', inv.recipient_id,
        'status', inv.status,
        'arrangement', inv.arrangement,
        'subscription_id', inv.subscription_id,
        'plan_id', inv.plan_id,
        'billing_period_start', inv.billing_period_start,
        'billing_period_end', inv.billing_period_end,
        'message', inv.message,
        'responded_at', inv.responded_at,
        'arrangement_selected_by', inv.arrangement_selected_by,
        'arrangement_selected_at', inv.arrangement_selected_at,
        'created_at', inv.created_at,
        'updated_at', inv.updated_at,
        'sender', jsonb_build_object(
          'id', ps.id,
          'first_name', ps.first_name,
          'age', ps.age,
          'city', ps.city,
          'photo', COALESCE(ps.photos[1], ''),
          'verified', COALESCE(ps.verified, false),
          'plan_id', CASE
            WHEN ps.plan_id IN ('connect', 'plus', 'elite')
              AND (ps.plan_expires_at IS NULL OR ps.plan_expires_at > now())
            THEN ps.plan_id
            ELSE NULL
          END,
          'plan_expires_at', ps.plan_expires_at,
          'public_member_code', COALESCE(ps.public_member_code, public.derive_public_member_code(ps.id))
        ),
        'recipient', jsonb_build_object(
          'id', pr.id,
          'first_name', pr.first_name,
          'age', pr.age,
          'city', pr.city,
          'photo', COALESCE(pr.photos[1], ''),
          'verified', COALESCE(pr.verified, false),
          'plan_id', CASE
            WHEN pr.plan_id IN ('connect', 'plus', 'elite')
              AND (pr.plan_expires_at IS NULL OR pr.plan_expires_at > now())
            THEN pr.plan_id
            ELSE NULL
          END,
          'plan_expires_at', pr.plan_expires_at,
          'public_member_code', COALESCE(pr.public_member_code, public.derive_public_member_code(pr.id))
        ),
        'reservation', CASE
          WHEN r.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', r.id,
            'invitation_id', r.invitation_id,
            'sender_id', r.sender_id,
            'recipient_id', r.recipient_id,
            'requested_by_user_id', r.requested_by_user_id,
            'cafe_id', r.cafe_id,
            'cafe_name', r.cafe_name,
            'cafe_city', c.city,
            'reservation_date', r.reservation_date,
            'preferred_time', r.preferred_time,
            'guest_count', r.guest_count,
            'special_requests', r.special_requests,
            'status', r.status,
            'payment_id', r.payment_id,
            'payment_status', r.payment_status,
            'payment_amount', r.payment_amount,
            'payment_reference', r.payment_reference,
            'paid_at', r.paid_at,
            'confirmed_at', r.confirmed_at,
            'confirmation_email_sent_at', r.confirmation_email_sent_at,
            'admin_note', r.admin_note,
            'reviewed_by_admin_id', r.reviewed_by_admin_id,
            'reviewed_at', r.reviewed_at,
            'created_at', r.created_at,
            'updated_at', r.updated_at
          )
        END
      )
      ORDER BY inv.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_res
  FROM public.member_date_invitations inv
  JOIN public.profiles ps ON ps.id = inv.sender_id
  JOIN public.profiles pr ON pr.id = inv.recipient_id
  LEFT JOIN public.date_invitation_reservations r ON r.invitation_id = inv.id
  LEFT JOIN public.cafes c ON c.id = r.cafe_id
  WHERE inv.sender_id = v_uid OR inv.recipient_id = v_uid;

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.list_my_member_date_invitations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_member_date_invitations() TO authenticated;

-- 11. Enrich admin reservation history RPC with payment, confirmation, and member email details
--     (strictly gated by public.is_admin())
CREATE OR REPLACE FUNCTION public.admin_list_invitation_reservations()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_res jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'invitation_id', r.invitation_id,
        'sender_id', r.sender_id,
        'recipient_id', r.recipient_id,
        'requested_by_user_id', r.requested_by_user_id,
        'sender_name', ps.first_name,
        'sender_email', ps.email,
        'recipient_name', pr.first_name,
        'recipient_email', pr.email,
        'requested_by_name', pq.first_name,
        'requested_by_email', pq.email,
        'cafe_id', r.cafe_id,
        'cafe_name', r.cafe_name,
        'cafe_city', c.city,
        'reservation_date', r.reservation_date,
        'preferred_time', r.preferred_time,
        'guest_count', r.guest_count,
        'special_requests', r.special_requests,
        'status', r.status,
        'payment_id', r.payment_id,
        'payment_status', r.payment_status,
        'payment_amount', r.payment_amount,
        'payment_reference', r.payment_reference,
        'paid_at', r.paid_at,
        'confirmed_at', r.confirmed_at,
        'confirmation_email_sent_at', r.confirmation_email_sent_at,
        'confirmation_email_error', r.confirmation_email_error,
        'contact_name', r.contact_name,
        'contact_email', r.contact_email,
        'admin_note', r.admin_note,
        'reviewed_by_admin_id', r.reviewed_by_admin_id,
        'reviewed_at', r.reviewed_at,
        'created_at', r.created_at,
        'updated_at', r.updated_at
      )
      ORDER BY r.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_res
  FROM public.date_invitation_reservations r
  LEFT JOIN public.profiles ps ON ps.id = r.sender_id
  LEFT JOIN public.profiles pr ON pr.id = r.recipient_id
  LEFT JOIN public.profiles pq ON pq.id = r.requested_by_user_id
  LEFT JOIN public.cafes c ON c.id = r.cafe_id;

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_invitation_reservations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_invitation_reservations() TO authenticated;

-- 12. Disable manual admin approval/confirmation on unpaid invitation reservations
CREATE OR REPLACE FUNCTION public.admin_update_invitation_reservation_status(
  p_reservation_id uuid,
  p_status text,
  p_admin_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_status  text := lower(btrim(COALESCE(p_status, '')));
  v_note    text := left(btrim(COALESCE(p_admin_note, '')), 1000);
  v_res     public.date_invitation_reservations%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;

  -- Manual approval/confirmation is permanently disabled: reservations are confirmed
  -- automatically by verified payment only.
  IF v_status IN ('approved', 'confirmed', 'rejected', 'pending') THEN
    RAISE EXCEPTION 'MANUAL_APPROVAL_DISABLED: Reservations are confirmed automatically after verified payment.';
  END IF;

  IF v_status <> 'cancelled' THEN
    RAISE EXCEPTION 'INVALID_STATUS';
  END IF;

  SELECT * INTO v_res
  FROM public.date_invitation_reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND';
  END IF;

  UPDATE public.date_invitation_reservations
     SET status = 'cancelled',
         admin_note = CASE WHEN v_note <> '' THEN v_note ELSE admin_note END,
         reviewed_by_admin_id = v_uid,
         reviewed_at = now(),
         updated_at = now()
   WHERE id = v_res.id
  RETURNING * INTO v_res;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES
    (
      v_res.sender_id,
      'booking',
      'Reservation Cancelled',
      'Your café reservation at ' || v_res.cafe_name || ' on ' || v_res.reservation_date || ' was cancelled.' ||
        CASE WHEN v_note <> '' THEN ' Note: ' || v_note ELSE '' END,
      '/bookings?memberInvite=' || v_res.invitation_id::text
    ),
    (
      v_res.recipient_id,
      'booking',
      'Reservation Cancelled',
      'Your café reservation at ' || v_res.cafe_name || ' on ' || v_res.reservation_date || ' was cancelled.' ||
        CASE WHEN v_note <> '' THEN ' Note: ' || v_note ELSE '' END,
      '/bookings?memberInvite=' || v_res.invitation_id::text
    );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_uid,
    'admin',
    'invitation_reservation.cancelled',
    'Cancelled reservation ' || v_res.id::text || ' at ' || v_res.cafe_name ||
      CASE WHEN v_note <> '' THEN ' — ' || v_note ELSE '' END
  );

  RETURN to_jsonb(v_res);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_invitation_reservation_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_invitation_reservation_status(uuid, text, text) TO authenticated;
