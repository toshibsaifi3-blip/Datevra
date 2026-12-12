-- ============================================================================
-- Migration 052: Client Updates Support
--   1. Messages Realtime read-receipt delivery (REPLICA IDENTITY FULL + read_at)
--   2. Non-destructive demo experience flagging & admin manual offer validation
--   3. Idempotent dual-acceptance date confirmation email claiming & audit trail
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. CHAT READ RECEIPTS & REALTIME SYNC (Requirement 1)
-- ----------------------------------------------------------------------------
-- Supabase Realtime filtered UPDATE subscriptions (`filter: conversation_id=eq...`)
-- require REPLICA IDENTITY FULL so `conversation_id`, `delivered`, `read`, and
-- `read_at` are included in the replication stream when `read` flips to true.
ALTER TABLE public.messages REPLICA IDENTITY FULL;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS read_at timestamptz;

CREATE OR REPLACE FUNCTION public.set_message_read_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.read IS TRUE AND COALESCE(OLD.read, false) IS FALSE THEN
    NEW.read_at := COALESCE(NEW.read_at, now());
  ELSIF NEW.read IS FALSE THEN
    NEW.read_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_set_read_at ON public.messages;
CREATE TRIGGER trg_messages_set_read_at
  BEFORE UPDATE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.set_message_read_at();

-- Backfill read_at on existing read messages without modifying read status
UPDATE public.messages
   SET read_at = COALESCE(read_at, updated_at, created_at)
 WHERE read IS TRUE
   AND read_at IS NULL;

-- Ensure messages and conversations are present in supabase_realtime publication
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'conversations'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.conversations;
    END IF;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. DEMO CAFÉ & EXPERIENCE EXCLUSION + ADMIN DATE OFFER VALIDATION (Req 4)
-- ----------------------------------------------------------------------------
ALTER TABLE public.experiences
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.experiences.is_demo IS
  'True only for retired sample/demo experiences. Preserved for historical FK integrity while excluded from new selections and admin offer creation.';

UPDATE public.experiences
   SET is_demo = true
 WHERE id IN (
   'e-golden-hour',
   'e-courtyard',
   'e-chefs-table',
   'e-first-sip',
   'e-heritage',
   'e-patisserie'
 );

UPDATE public.experiences
   SET is_demo = false
 WHERE id IN (
   'e-hotstag-premium-date',
   'e-hotstag-coffee-date',
   'e-hotstag-italian',
   'e-karmala-karaoke'
 );

-- Enforce server-side validation so admin manual date offers can never use
-- retired demo cafés/experiences or admin accounts.
CREATE OR REPLACE FUNCTION public.admin_create_manual_date_offer(
  p_user_a_id uuid,
  p_user_b_id uuid,
  p_experience_id text,
  p_cafe_id text DEFAULT NULL::text,
  p_date text DEFAULT NULL::text,
  p_time text DEFAULT NULL::text,
  p_venue text DEFAULT ''::text,
  p_message text DEFAULT NULL::text,
  p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS manual_date_offers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_admin_id   uuid := auth.uid();
  v_a          uuid;
  v_b          uuid;
  v_exp_id     text := NULLIF(btrim(COALESCE(p_experience_id, '')), '');
  v_cafe_id    text := NULLIF(btrim(COALESCE(p_cafe_id, '')), '');
  v_date       text := btrim(COALESCE(p_date, ''));
  v_time       text := btrim(COALESCE(p_time, ''));
  v_match_id   uuid;
  v_venue      text;
  v_expires    timestamptz;
  v_expired_id uuid;
  v_offer      public.manual_date_offers%ROWTYPE;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  IF p_user_a_id IS NULL OR p_user_b_id IS NULL OR p_user_a_id = p_user_b_id THEN
    RAISE EXCEPTION 'INVALID_PAIR: Two distinct members must be selected.';
  END IF;

  PERFORM public.validate_date_offer_schedule(v_date, v_time);

  IF v_exp_id IS NULL THEN
    RAISE EXCEPTION 'EXPERIENCE_REQUIRED: A valid curated experience is required.';
  END IF;

  v_a := LEAST(p_user_a_id, p_user_b_id);
  v_b := GREATEST(p_user_a_id, p_user_b_id);

  PERFORM public.lock_matchmaking_pair(v_a, v_b);

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_a AND COALESCE(is_admin, false) = false)
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_b AND COALESCE(is_admin, false) = false) THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND: Both selected members must be valid non-admin member profiles.';
  END IF;

  IF EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = v_a AND bl.blocked_id = v_b)
         OR (bl.blocker_id = v_b AND bl.blocked_id = v_a)
    ) THEN
    RAISE EXCEPTION 'PAIR_BLOCKED: Cannot create a manual date offer between blocked members.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.experiences ex
     WHERE ex.id = v_exp_id
       AND COALESCE(ex.is_demo, false) = false
       AND ex.id NOT IN (
         'e-golden-hour', 'e-courtyard', 'e-chefs-table',
         'e-first-sip', 'e-heritage', 'e-patisserie'
       )
  ) THEN
    RAISE EXCEPTION 'EXPERIENCE_NOT_FOUND: Selected curated experience is unavailable or retired.';
  END IF;

  IF v_cafe_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.cafes c
     WHERE c.id = v_cafe_id
       AND COALESCE(c.is_demo, false) = false
       AND c.id NOT IN (
         'c-roastery-mum', 'c-lodhi-del', 'c-thirdwave-blr',
         'c-suzette-pune', 'c-tapri-jpr', 'c-aerocity-hyd'
       )
  ) THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND: Selected café is unavailable or retired.';
  END IF;

  v_venue := NULLIF(btrim(COALESCE(p_venue, '')), '');
  IF v_venue IS NULL AND v_cafe_id IS NOT NULL THEN
    SELECT name || ', ' || city INTO v_venue FROM public.cafes WHERE id = v_cafe_id;
  END IF;
  v_venue := COALESCE(v_venue, 'Curated Partner Venue');

  v_expires := COALESCE(p_expires_at, now() + interval '5 days');
  IF v_expires <= now() THEN
    RAISE EXCEPTION 'INVALID_EXPIRY: Offer expiry must be in the future.';
  END IF;

  FOR v_expired_id IN
    UPDATE public.manual_date_offers
       SET status = 'expired',
           updated_at = now()
     WHERE user_a = v_a
       AND user_b = v_b
       AND status = 'pending'
       AND expires_at <= now()
    RETURNING id
  LOOP
    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_role, event_type, detail)
    VALUES ('manual', v_expired_id, 'system', 'expired', 'Stale manual date offer expired prior to replacement creation.');
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM public.manual_date_offers
    WHERE user_a = v_a
      AND user_b = v_b
      AND suggested_date = v_date
      AND status = 'pending'
      AND expires_at > now()
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_ACTIVE_OFFER: An active manual date offer already exists for this pair on %.', v_date;
  END IF;

  SELECT id INTO v_match_id
  FROM public.matches
  WHERE user_a = v_a AND user_b = v_b
  LIMIT 1;

  INSERT INTO public.manual_date_offers (
    user_a, user_b, match_id, experience_id, cafe_id,
    suggested_date, suggested_time, venue, message,
    status, expires_at, created_by_admin_id
  ) VALUES (
    v_a, v_b, v_match_id, v_exp_id, v_cafe_id,
    v_date, v_time, v_venue, NULLIF(btrim(COALESCE(p_message, '')), ''),
    'pending', v_expires, v_admin_id
  )
  RETURNING * INTO v_offer;

  INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
  VALUES ('manual', v_offer.id, v_admin_id, 'admin', 'created', 'Admin created manual date offer for ' || v_venue || ' on ' || v_offer.suggested_date || '.');

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (v_admin_id, 'admin', 'manual_date_offer.create', 'Created manual date offer ' || v_offer.id::text || ' at ' || v_venue || ' on ' || v_offer.suggested_date);

  INSERT INTO public.notifications (user_id, kind, title, body, link, read)
  VALUES
    (v_a, 'date_offer', 'Concierge Date Offer Received', 'Datevra concierge curated a date for you at ' || v_venue || ' on ' || v_offer.suggested_date || '. Review and respond.', '/bookings', false),
    (v_b, 'date_offer', 'Concierge Date Offer Received', 'Datevra concierge curated a date for you at ' || v_venue || ' on ' || v_offer.suggested_date || '. Review and respond.', '/bookings', false);

  RETURN v_offer;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_create_manual_date_offer(uuid, uuid, text, text, text, text, text, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_manual_date_offer(uuid, uuid, text, text, text, text, text, text, timestamptz) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. DUAL-ACCEPTANCE DATE CONFIRMATION EMAIL AUDIT & IDEMPOTENCY (Req 5)
-- ----------------------------------------------------------------------------
ALTER TABLE public.date_bookings
  ADD COLUMN IF NOT EXISTS confirmation_email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmation_email_error text,
  ADD COLUMN IF NOT EXISTS user_confirmation_email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS partner_confirmation_email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmation_email_claiming_at timestamptz;

CREATE OR REPLACE FUNCTION public.service_claim_date_confirmation_email(
  p_booking_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_booking     public.date_bookings%ROWTYPE;
  v_user        public.profiles%ROWTYPE;
  v_partner     public.profiles%ROWTYPE;
  v_exp_title   text;
  v_cafe_name   text;
  v_cafe_city   text;
  v_now         timestamptz := now();
BEGIN
  IF p_booking_id IS NULL THEN
    RETURN jsonb_build_object('eligible', false, 'reason', 'INVALID_BOOKING_ID');
  END IF;

  SELECT * INTO v_booking
  FROM public.date_bookings
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('eligible', false, 'reason', 'BOOKING_NOT_FOUND');
  END IF;

  IF v_booking.partner_id IS NULL THEN
    RETURN jsonb_build_object('eligible', false, 'reason', 'SINGLE_PARTICIPANT_BOOKING');
  END IF;

  IF v_booking.status NOT IN ('confirmed', 'upcoming', 'completed') THEN
    RETURN jsonb_build_object('eligible', false, 'reason', 'BOOKING_NOT_CONFIRMED');
  END IF;

  -- Already completed both participant confirmation emails
  IF v_booking.confirmation_email_sent_at IS NOT NULL
     OR (v_booking.user_confirmation_email_sent_at IS NOT NULL
         AND v_booking.partner_confirmation_email_sent_at IS NOT NULL) THEN
    RETURN jsonb_build_object(
      'eligible', true,
      'already_sent', true,
      'booking_id', v_booking.id,
      'confirmation_email_sent_at', COALESCE(v_booking.confirmation_email_sent_at, v_now)
    );
  END IF;

  -- Short atomic lease prevents duplicate concurrent dispatch across simultaneous accepts
  IF v_booking.confirmation_email_claiming_at IS NOT NULL
     AND v_booking.confirmation_email_claiming_at > (v_now - interval '60 seconds') THEN
    RETURN jsonb_build_object(
      'eligible', true,
      'already_sent', false,
      'in_progress', true,
      'booking_id', v_booking.id
    );
  END IF;

  UPDATE public.date_bookings
     SET confirmation_email_claiming_at = v_now,
         updated_at = v_now
   WHERE id = v_booking.id;

  SELECT * INTO v_user FROM public.profiles WHERE id = v_booking.user_id;
  SELECT * INTO v_partner FROM public.profiles WHERE id = v_booking.partner_id;

  SELECT ex.title INTO v_exp_title
  FROM public.experiences ex
  WHERE ex.id = v_booking.experience_id;

  IF v_booking.cafe_id IS NOT NULL THEN
    SELECT c.name, c.city INTO v_cafe_name, v_cafe_city
    FROM public.cafes c
    WHERE c.id = v_booking.cafe_id;
  END IF;

  RETURN jsonb_build_object(
    'eligible', true,
    'already_sent', false,
    'in_progress', false,
    'booking_id', v_booking.id,
    'user_id', v_booking.user_id,
    'partner_id', v_booking.partner_id,
    'user_name', COALESCE(NULLIF(btrim(COALESCE(v_user.first_name, '') || ' ' || COALESCE(v_user.last_name, '')), ''), 'Datevra Member'),
    'partner_name', COALESCE(NULLIF(btrim(COALESCE(v_partner.first_name, '') || ' ' || COALESCE(v_partner.last_name, '')), ''), 'Datevra Member'),
    'user_email', NULLIF(btrim(COALESCE(v_user.email, '')), ''),
    'partner_email', NULLIF(btrim(COALESCE(v_partner.email, '')), ''),
    'user_sent', (v_booking.user_confirmation_email_sent_at IS NOT NULL),
    'partner_sent', (v_booking.partner_confirmation_email_sent_at IS NOT NULL),
    'date', v_booking.date,
    'time', v_booking.time,
    'venue', COALESCE(NULLIF(btrim(v_booking.venue), ''), NULLIF(btrim(COALESCE(v_cafe_name, '') || CASE WHEN v_cafe_city IS NOT NULL AND v_cafe_city <> '' THEN ', ' || v_cafe_city ELSE '' END), ''), 'Curated Partner Venue'),
    'experience_title', NULLIF(btrim(COALESCE(v_exp_title, '')), '')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_claim_date_confirmation_email(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_claim_date_confirmation_email(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.service_mark_date_confirmation_recipient_sent(
  p_booking_id uuid,
  p_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_booking public.date_bookings%ROWTYPE;
  v_now     timestamptz := now();
  v_both    boolean := false;
BEGIN
  IF p_role NOT IN ('user', 'partner') THEN
    RAISE EXCEPTION 'INVALID_RECIPIENT_ROLE: Expected user or partner.';
  END IF;

  SELECT * INTO v_booking
  FROM public.date_bookings
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'BOOKING_NOT_FOUND');
  END IF;

  IF p_role = 'user' THEN
    UPDATE public.date_bookings
       SET user_confirmation_email_sent_at = COALESCE(user_confirmation_email_sent_at, v_now),
           updated_at = v_now
     WHERE id = p_booking_id
    RETURNING * INTO v_booking;
  ELSE
    UPDATE public.date_bookings
       SET partner_confirmation_email_sent_at = COALESCE(partner_confirmation_email_sent_at, v_now),
           updated_at = v_now
     WHERE id = p_booking_id
    RETURNING * INTO v_booking;
  END IF;

  v_both := (
    v_booking.user_confirmation_email_sent_at IS NOT NULL
    AND v_booking.partner_confirmation_email_sent_at IS NOT NULL
  );

  IF v_both THEN
    UPDATE public.date_bookings
       SET confirmation_email_sent_at = COALESCE(confirmation_email_sent_at, v_now),
           confirmation_email_error = NULL,
           confirmation_email_claiming_at = NULL,
           updated_at = v_now
     WHERE id = p_booking_id
    RETURNING * INTO v_booking;

    INSERT INTO public.activity_logs (actor_role, action, detail)
    VALUES (
      'system',
      'date_booking.confirmation_emails_sent',
      'Sent date confirmation emails to both participants for booking ' || p_booking_id::text || '.'
    );
  END IF;

  RETURN jsonb_build_object(
    'updated', true,
    'all_sent', v_both,
    'confirmation_email_sent_at', v_booking.confirmation_email_sent_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_mark_date_confirmation_recipient_sent(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_mark_date_confirmation_recipient_sent(uuid, text) TO service_role;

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
  IF p_kind IN ('experience', 'date_booking') THEN
    UPDATE public.date_bookings
       SET confirmation_email_error = v_err,
           confirmation_email_claiming_at = NULL,
           updated_at = now()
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

COMMIT;
