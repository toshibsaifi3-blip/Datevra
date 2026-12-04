-- Datevra Migration 042: Complimentary date booking payment state and notification repair.
-- Both accepted participants receive one confirmation via trg_notify_on_booking.
-- Zero-charge offer/invitation bookings are recorded as payment verified (no payment due).
-- Existing data repair is limited to zero-amount bookings linked to accepted offers/invitations.
BEGIN;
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
        'upcoming', 0, 'verified'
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

    -- Booking confirmation notification is emitted once by trg_notify_on_booking.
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
CREATE OR REPLACE FUNCTION public.respond_to_manual_date_offer(p_offer_id uuid, p_accept boolean)
 RETURNS manual_date_offers
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid                 uuid := auth.uid();
  v_a                   uuid;
  v_b                   uuid;
  v_offer               public.manual_date_offers%ROWTYPE;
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

  SELECT user_a, user_b INTO v_a, v_b
  FROM public.manual_date_offers
  WHERE id = p_offer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'OFFER_NOT_FOUND: Manual date offer not found.';
  END IF;

  IF v_uid <> v_a AND v_uid <> v_b THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only participants may respond to this date offer.';
  END IF;

  PERFORM public.lock_matchmaking_pair(v_a, v_b);

  SELECT * INTO v_offer
  FROM public.manual_date_offers
  WHERE id = p_offer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'OFFER_NOT_FOUND: Manual date offer not found.';
  END IF;

  IF v_offer.status = 'pending' AND v_offer.expires_at <= now() THEN
    UPDATE public.manual_date_offers
       SET status = 'expired', updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('manual', v_offer.id, v_uid, 'system', 'expired', 'Manual offer expired before response.');

    RETURN v_offer;
  END IF;

  IF v_offer.status <> 'pending' THEN
    RAISE EXCEPTION 'OFFER_NOT_PENDING: Offer is already %.', v_offer.status;
  END IF;

  IF p_accept AND public.blocked_pair(v_offer.user_a, v_offer.user_b) THEN
    UPDATE public.manual_date_offers
       SET status = 'cancelled',
           cancel_reason = 'Blocked pair',
           updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('manual', v_offer.id, v_uid, 'system', 'cancelled_blocked', 'Cancelled due to active block between participants.');

    RETURN v_offer;
  END IF;

  IF v_uid = v_offer.user_a AND v_offer.user_a_response IS NOT NULL THEN
    IF v_offer.user_a_response = p_accept THEN RETURN v_offer; END IF;
    RAISE EXCEPTION 'ALREADY_RESPONDED: You have already responded to this date offer.';
  END IF;

  IF v_uid = v_offer.user_b AND v_offer.user_b_response IS NOT NULL THEN
    IF v_offer.user_b_response = p_accept THEN RETURN v_offer; END IF;
    RAISE EXCEPTION 'ALREADY_RESPONDED: You have already responded to this date offer.';
  END IF;

  v_other_id := CASE WHEN v_uid = v_offer.user_a THEN v_offer.user_b ELSE v_offer.user_a END;
  v_venue := COALESCE(NULLIF(btrim(COALESCE(v_offer.venue, '')), ''), 'Curated Partner Venue');

  IF v_uid = v_offer.user_a THEN
    v_offer.user_a_response := p_accept;
    v_offer.user_a_responded_at := now();
  ELSE
    v_offer.user_b_response := p_accept;
    v_offer.user_b_responded_at := now();
  END IF;

  IF NOT p_accept THEN
    UPDATE public.manual_date_offers
       SET user_a_response = v_offer.user_a_response,
           user_b_response = v_offer.user_b_response,
           user_a_responded_at = v_offer.user_a_responded_at,
           user_b_responded_at = v_offer.user_b_responded_at,
           status = 'declined',
           updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('manual', v_offer.id, v_uid, 'user', 'declined', 'Participant declined manual date offer.');

    RETURN v_offer;
  END IF;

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
        UPDATE public.manual_date_offers
           SET user_a_response = v_offer.user_a_response,
               user_b_response = v_offer.user_b_response,
               user_a_responded_at = v_offer.user_a_responded_at,
               user_b_responded_at = v_offer.user_b_responded_at,
               status = 'cancelled',
               cancel_reason = 'Active booking already exists for this pair',
               updated_at = now()
         WHERE id = v_offer.id
        RETURNING * INTO v_offer;

        INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
        VALUES ('manual', v_offer.id, v_uid, 'system', 'cancelled_active_booking_exists',
          'Active booking ' || v_existing_booking_id::text || ' already exists for this pair; duplicate booking prevented.');

        RETURN v_offer;
      END IF;

      INSERT INTO public.date_bookings (
        user_id, partner_id, experience_id, cafe_id,
        date, time, venue, status, amount, payment_status
      ) VALUES (
        v_offer.user_a, v_offer.user_b, v_offer.experience_id, v_offer.cafe_id,
        v_offer.suggested_date, v_offer.suggested_time, v_venue,
        'upcoming', 0, 'verified'
      )
      RETURNING id INTO v_booking_id;
    ELSE
      v_booking_id := v_offer.booking_id;
    END IF;

    UPDATE public.manual_date_offers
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
    VALUES ('manual', v_offer.id, v_uid, 'user', 'accepted_booking_created',
      'Both participants accepted; booking ' || v_booking_id::text || ' confirmed.');

    -- Booking confirmation notification is emitted once by trg_notify_on_booking.
  ELSE
    UPDATE public.manual_date_offers
       SET user_a_response = v_offer.user_a_response,
           user_b_response = v_offer.user_b_response,
           user_a_responded_at = v_offer.user_a_responded_at,
           user_b_responded_at = v_offer.user_b_responded_at,
           updated_at = now()
     WHERE id = v_offer.id
    RETURNING * INTO v_offer;

    INSERT INTO public.date_offer_events (offer_source, offer_id, actor_id, actor_role, event_type, detail)
    VALUES ('manual', v_offer.id, v_uid, 'user', 'accepted_partial', 'First participant accepted; waiting for partner.');

    INSERT INTO public.notifications (user_id, kind, title, body, link, read)
    VALUES (v_other_id, 'date_offer', 'Partner accepted your Concierge Date Offer',
      'Your partner accepted the date offer at ' || v_venue || '. Respond before it expires to confirm.', '/bookings', false);
  END IF;

  RETURN v_offer;
END;
$function$;
CREATE OR REPLACE FUNCTION public.respond_to_date_invitation(p_invitation_id uuid, p_accept boolean)
 RETURNS date_invitation_recipients
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid                 uuid := auth.uid();
  v_mode                text;
  v_partner_id          uuid;
  v_inv                 public.date_invitations%ROWTYPE;
  v_rec                 public.date_invitation_recipients%ROWTYPE;
  v_partner_rec         public.date_invitation_recipients%ROWTYPE;
  v_booking_id          uuid;
  v_existing_booking_id uuid;
  v_venue               text;
  v_a                   uuid;
  v_b                   uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  IF p_accept IS NULL THEN
    RAISE EXCEPTION 'INVALID_RESPONSE: Acceptance decision is required.';
  END IF;

  SELECT i.invitation_mode, r.partner_user_id
    INTO v_mode, v_partner_id
  FROM public.date_invitations i
  LEFT JOIN public.date_invitation_recipients r
    ON r.invitation_id = i.id AND r.user_id = v_uid
  WHERE i.id = p_invitation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Invitation not found.';
  END IF;

  IF v_mode = 'pair' AND v_partner_id IS NOT NULL THEN
    PERFORM public.lock_matchmaking_pair(v_uid, v_partner_id);
  END IF;

  SELECT * INTO v_inv
  FROM public.date_invitations
  WHERE id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Invitation not found.';
  END IF;

  IF v_inv.invitation_mode = 'pair' THEN
    PERFORM 1
    FROM public.date_invitation_recipients
    WHERE invitation_id = p_invitation_id
    ORDER BY user_id ASC
    FOR UPDATE;
  END IF;

  SELECT * INTO v_rec
  FROM public.date_invitation_recipients
  WHERE invitation_id = p_invitation_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: You are not an invitee for this invitation.';
  END IF;

  IF v_inv.status = 'active' AND v_inv.expires_at <= now() THEN
    UPDATE public.date_invitations
       SET status = 'expired',
           updated_at = now()
     WHERE id = v_inv.id;

    UPDATE public.date_invitation_recipients
       SET response = 'expired',
           updated_at = now()
     WHERE invitation_id = v_inv.id
       AND response = 'pending';

    SELECT * INTO v_rec
    FROM public.date_invitation_recipients
    WHERE id = v_rec.id;

    RETURN v_rec;
  END IF;

  IF v_inv.status <> 'active' THEN
    RAISE EXCEPTION 'INVITATION_CLOSED: This invitation is %.', v_inv.status;
  END IF;

  IF v_rec.response <> 'pending' THEN
    RAISE EXCEPTION 'ALREADY_RESPONDED: You have already responded (%) to this invitation.', v_rec.response;
  END IF;

  IF v_inv.invitation_mode = 'pair'
     AND p_accept
     AND v_rec.partner_user_id IS NOT NULL
     AND public.blocked_pair(v_uid, v_rec.partner_user_id) THEN

    UPDATE public.date_invitations
       SET status = 'cancelled',
           cancelled_at = now(),
           updated_at = now()
     WHERE id = v_inv.id;

    UPDATE public.date_invitation_recipients
       SET response = 'declined',
           booking_id = NULL,
           responded_at = COALESCE(responded_at, now()),
           updated_at = now()
     WHERE invitation_id = v_inv.id;

    INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
    VALUES (
      v_uid,
      'system',
      'date_invitation.cancelled_blocked',
      'Cancelled paired invitation ' || v_inv.id::text || ' due to active block between invitees.'
    );

    SELECT * INTO v_rec
    FROM public.date_invitation_recipients
    WHERE id = v_rec.id;

    RETURN v_rec;
  END IF;

  IF v_inv.invitation_mode = 'pair' AND NOT p_accept THEN
    UPDATE public.date_invitations
       SET status = 'cancelled',
           cancelled_at = now(),
           updated_at = now()
     WHERE id = v_inv.id;

    UPDATE public.date_invitation_recipients
       SET response = 'declined',
           booking_id = NULL,
           responded_at = COALESCE(responded_at, now()),
           updated_at = now()
     WHERE invitation_id = v_inv.id;

    INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
    VALUES (
      v_uid,
      'user',
      'date_invitation.declined_pair',
      'Cancelled paired invitation ' || v_inv.id::text || ' after invitee declined.'
    );

    SELECT * INTO v_rec
    FROM public.date_invitation_recipients
    WHERE id = v_rec.id;

    RETURN v_rec;
  END IF;

  UPDATE public.date_invitation_recipients
     SET response = CASE WHEN p_accept THEN 'accepted' ELSE 'declined' END,
         responded_at = now(),
         updated_at = now()
   WHERE id = v_rec.id
  RETURNING * INTO v_rec;

  -- Only pair invitations create one booking after BOTH invitees accept.
  -- Individual/group invitations never auto-create a paired booking.
  IF v_inv.invitation_mode = 'pair'
     AND p_accept
     AND v_rec.partner_user_id IS NOT NULL THEN

    SELECT * INTO v_partner_rec
    FROM public.date_invitation_recipients
    WHERE invitation_id = p_invitation_id
      AND user_id = v_rec.partner_user_id;

    IF FOUND
       AND v_partner_rec.response = 'accepted'
       AND v_rec.booking_id IS NULL
       AND v_partner_rec.booking_id IS NULL THEN

      IF v_inv.experience_id IS NULL THEN
        RAISE EXCEPTION 'EXPERIENCE_REQUIRED: Paired invitation is missing a valid experience.';
      END IF;

      v_a := LEAST(v_uid, v_rec.partner_user_id);
      v_b := GREATEST(v_uid, v_rec.partner_user_id);
      v_venue := COALESCE(NULLIF(btrim(COALESCE(v_inv.venue, '')), ''), 'Curated Venue');

      SELECT b.id INTO v_existing_booking_id
      FROM public.date_bookings b
      WHERE b.status IN ('pending', 'confirmed', 'upcoming')
        AND (
          (b.user_id = v_a AND b.partner_id = v_b)
          OR (b.user_id = v_b AND b.partner_id = v_a)
        )
      ORDER BY b.created_at DESC
      LIMIT 1
      FOR UPDATE;

      IF v_existing_booking_id IS NOT NULL THEN
        UPDATE public.date_invitations
           SET status = 'cancelled',
               cancelled_at = now(),
               updated_at = now()
         WHERE id = v_inv.id;

        UPDATE public.date_invitation_recipients
           SET response = 'declined',
               booking_id = NULL,
               responded_at = COALESCE(responded_at, now()),
               updated_at = now()
         WHERE invitation_id = v_inv.id;

        INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
        VALUES (
          v_uid,
          'system',
          'date_invitation.cancelled_active_booking_exists',
          'Cancelled paired invitation ' || v_inv.id::text || ' because active booking ' || v_existing_booking_id::text || ' already exists for this pair.'
        );

        SELECT * INTO v_rec
        FROM public.date_invitation_recipients
        WHERE id = v_rec.id;

        RETURN v_rec;
      END IF;

      INSERT INTO public.date_bookings (
        user_id, partner_id, experience_id, cafe_id,
        date, time, venue, status, amount, payment_status
      ) VALUES (
        v_a, v_b, v_inv.experience_id, v_inv.cafe_id,
        v_inv.date, v_inv.time, v_venue,
        'upcoming', 0, 'verified'
      )
      RETURNING id INTO v_booking_id;

      UPDATE public.date_invitation_recipients
         SET booking_id = v_booking_id,
             updated_at = now()
       WHERE invitation_id = p_invitation_id;

      UPDATE public.date_invitations
         SET status = 'completed',
             updated_at = now()
       WHERE id = p_invitation_id;

      -- trg_notify_on_booking already notifies both participants.
      -- No additional notification INSERT here (prevents duplicates).

      SELECT * INTO v_rec
      FROM public.date_invitation_recipients
      WHERE id = v_rec.id;
    END IF;
  END IF;

  RETURN v_rec;
END;
$function$;
UPDATE public.date_bookings b
SET payment_status = 'verified', updated_at = now()
WHERE b.amount = 0 AND b.payment_status = 'pending'
  AND (
    EXISTS (SELECT 1 FROM public.automatic_date_offers ao WHERE ao.booking_id = b.id AND ao.status = 'accepted')
    OR EXISTS (SELECT 1 FROM public.manual_date_offers mo WHERE mo.booking_id = b.id AND mo.status = 'accepted')
    OR EXISTS (SELECT 1 FROM public.date_invitation_recipients ir WHERE ir.booking_id = b.id)
  );
COMMIT;
