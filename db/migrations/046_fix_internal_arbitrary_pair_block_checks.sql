-- Datevra Migration 046: Use direct protected block-table checks in trusted internal workflows.
-- blocked_pair() intentionally restricts authenticated members to pairs containing themselves.
-- Admin/batch/trigger functions must check arbitrary candidate pairs directly under SECURITY DEFINER.
BEGIN;
CREATE OR REPLACE FUNCTION public.handle_mutual_like()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  a uuid := LEAST(NEW.from_user_id, NEW.to_user_id);
  b uuid := GREATEST(NEW.from_user_id, NEW.to_user_id);
  m_id uuid;
  v_compat integer;
BEGIN
  -- Canonical pair lock first
  PERFORM public.lock_matchmaking_pair(a, b);

  -- Reciprocal like check
  IF NOT EXISTS (
    SELECT 1 FROM public.likes
    WHERE from_user_id = NEW.to_user_id
      AND to_user_id = NEW.from_user_id
  ) THEN
    RETURN NEW;
  END IF;

  -- Block check
  IF EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = a AND bl.blocked_id = b)
         OR (bl.blocker_id = b AND bl.blocked_id = a)
    ) THEN
    RETURN NEW;
  END IF;

  -- Existing match: ensure conversation, no duplicate notifications
  SELECT id INTO m_id
    FROM public.matches
   WHERE user_a = a AND user_b = b;

  IF m_id IS NOT NULL THEN
    INSERT INTO public.conversations (match_id, participant_ids)
    VALUES (m_id, ARRAY[a, b])
    ON CONFLICT (match_id) DO NOTHING;

    RETURN NEW;
  END IF;

  -- Enforce 75% threshold
  v_compat := public.calculate_pair_compatibility(
    NEW.from_user_id,
    NEW.to_user_id
  );

  IF NOT public.is_compatibility_eligible(v_compat) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.matches (user_a, user_b, compatibility)
  VALUES (a, b, v_compat)
  ON CONFLICT (user_a, user_b) DO NOTHING
  RETURNING id INTO m_id;

  -- Only the transaction that created the match emits side effects
  IF m_id IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.conversations (match_id, participant_ids)
  VALUES (m_id, ARRAY[a, b])
  ON CONFLICT (match_id) DO NOTHING;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES
    (NEW.from_user_id, 'match', 'It''s a match!',
     'You and your new match liked each other. Say hello!', '/matches'),
    (NEW.to_user_id, 'match', 'It''s a match!',
     'You and your new match liked each other. Say hello!', '/matches');

  UPDATE public.match_proposals
     SET status = 'declined',
         responded_at = now()
   WHERE LEAST(user_a_id, user_b_id) = a
     AND GREATEST(user_a_id, user_b_id) = b
     AND status = 'pending';

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.check_match_proposal_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_u1 uuid := LEAST(NEW.user_a_id, NEW.user_b_id);
  v_u2 uuid := GREATEST(NEW.user_a_id, NEW.user_b_id);
BEGIN
  IF NEW.user_a_id = NEW.user_b_id THEN
    RAISE EXCEPTION 'Cannot create match proposal with the same person.';
  END IF;

  -- Canonical Lock Hierarchy Step 1: Advisory Pair Lock
  PERFORM public.lock_matchmaking_pair(v_u1, v_u2);

  IF EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = NEW.user_a_id AND bl.blocked_id = NEW.user_b_id)
         OR (bl.blocker_id = NEW.user_b_id AND bl.blocked_id = NEW.user_a_id)
    ) THEN
    RAISE EXCEPTION 'This introduction cannot be created because a blocking restriction exists.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.matches
    WHERE user_a = v_u1 AND user_b = v_u2
  ) THEN
    RAISE EXCEPTION 'These members are already matched.';
  END IF;

  IF NEW.status = 'pending' AND EXISTS (
    SELECT 1 FROM public.match_proposals
    WHERE LEAST(user_a_id, user_b_id) = v_u1
      AND GREATEST(user_a_id, user_b_id) = v_u2
      AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'A proposal is already pending between these members.';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_eligible_mutual_match_row(p_match_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_m public.matches%ROWTYPE;
BEGIN
  SELECT * INTO v_m FROM public.matches WHERE id = p_match_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_m.user_a IS NULL OR v_m.user_b IS NULL OR v_m.user_a = v_m.user_b THEN
    RETURN false;
  END IF;

  -- Must meet authoritative minimum compatibility threshold (public.min_match_compatibility())
  IF COALESCE(v_m.compatibility, 0) < public.min_match_compatibility() THEN
    RETURN false;
  END IF;

  -- Must not be blocked
  IF EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = v_m.user_a AND bl.blocked_id = v_m.user_b)
         OR (bl.blocker_id = v_m.user_b AND bl.blocked_id = v_m.user_a)
    ) THEN
    RETURN false;
  END IF;

  -- Both member profiles must exist (active/non-deleted)
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_m.user_a)
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_m.user_b) THEN
    RETURN false;
  END IF;

  -- Must be a genuine mutual match (both directional likes exist)
  IF NOT EXISTS (
    SELECT 1 FROM public.likes WHERE from_user_id = v_m.user_a AND to_user_id = v_m.user_b
  ) OR NOT EXISTS (
    SELECT 1 FROM public.likes WHERE from_user_id = v_m.user_b AND to_user_id = v_m.user_a
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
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
  v_min_compat      constant integer := public.min_match_compatibility();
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
  PERFORM pg_advisory_xact_lock(hashtext('datevra:initial_auto_date_offer_batch'));
  PERFORM public.expire_stale_date_offers();

  SELECT * INTO v_existing
  FROM public.auto_date_offer_batches
  WHERE batch_key = v_batch_key
  FOR UPDATE;
  v_has_existing := FOUND;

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

  -- Count distinct genuine, eligible mutual pairs (>= min_match_compatibility(), non-blocked, existing profiles, reciprocal likes)
  SELECT count(DISTINCT (LEAST(m.user_a, m.user_b), GREATEST(m.user_a, m.user_b)))::integer INTO v_eligible_count
  FROM public.matches m
  WHERE m.user_a <> m.user_b
    AND COALESCE(m.compatibility, 0) >= v_min_compat
    AND NOT EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = m.user_a AND bl.blocked_id = m.user_b)
         OR (bl.blocker_id = m.user_b AND bl.blocked_id = m.user_a)
    )
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_a)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_b)
    AND EXISTS (SELECT 1 FROM public.likes l1 WHERE l1.from_user_id = m.user_a AND l1.to_user_id = m.user_b)
    AND EXISTS (SELECT 1 FROM public.likes l2 WHERE l2.from_user_id = m.user_b AND l2.to_user_id = m.user_a);

  IF v_eligible_count < v_threshold THEN
    RETURN jsonb_build_object(
      'triggered', false,
      'already_completed', false,
      'threshold_target', v_threshold,
      'eligible_matches', v_eligible_count,
      'remaining_to_threshold', v_threshold - v_eligible_count
    );
  END IF;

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

  SELECT count(*)::integer INTO v_created_count
  FROM public.automatic_date_offers
  WHERE batch_id = v_batch_id;

  v_remaining_quota := GREATEST(0, v_target_offers - v_created_count);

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

  v_suggested_date := to_char((now() AT TIME ZONE 'Asia/Kolkata') + interval '5 days', 'YYYY-MM-DD');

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
          AND COALESCE(m.compatibility, 0) >= v_min_compat
          AND NOT EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = m.user_a AND bl.blocked_id = m.user_b)
         OR (bl.blocker_id = m.user_b AND bl.blocked_id = m.user_a)
    )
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

      PERFORM public.lock_matchmaking_pair(v_match.ua, v_match.ub);

      IF EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = v_match.ua AND bl.blocked_id = v_match.ub)
         OR (bl.blocker_id = v_match.ub AND bl.blocked_id = v_match.ua)
    )
         OR public.pair_has_active_offer_or_booking(v_match.ua, v_match.ub)
         OR EXISTS (
           SELECT 1 FROM public.automatic_date_offers ao
           WHERE ao.user_a = v_match.ua
             AND ao.user_b = v_match.ub
             AND (ao.batch_id = v_batch_id OR ao.status IN ('pending', 'accepted'))
         ) THEN
        CONTINUE;
      END IF;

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

CREATE OR REPLACE FUNCTION public.admin_create_manual_date_offer(p_user_a_id uuid, p_user_b_id uuid, p_experience_id text, p_cafe_id text DEFAULT NULL::text, p_date text DEFAULT NULL::text, p_time text DEFAULT NULL::text, p_venue text DEFAULT ''::text, p_message text DEFAULT NULL::text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS manual_date_offers
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_admin_id   uuid := auth.uid();
  v_a          uuid;
  v_b          uuid;  v_exp_id     text := NULLIF(btrim(COALESCE(p_experience_id, '')), '');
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

  -- Canonical Lock Order Step 1: advisory pair lock precedes row-level checks/writes
  PERFORM public.lock_matchmaking_pair(v_a, v_b);

  -- Verify both profiles exist
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_a)
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_b) THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND: Both selected members must exist.';
  END IF;

  -- Verify no block exists between the pair
  IF EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = v_a AND bl.blocked_id = v_b)
         OR (bl.blocker_id = v_b AND bl.blocked_id = v_a)
    ) THEN
    RAISE EXCEPTION 'PAIR_BLOCKED: Cannot create a manual date offer between blocked members.';
  END IF;

  -- Verify experience exists
  IF NOT EXISTS (SELECT 1 FROM public.experiences WHERE id = v_exp_id) THEN
    RAISE EXCEPTION 'EXPERIENCE_NOT_FOUND: Selected experience does not exist.';
  END IF;

  -- Verify optional cafe exists
  IF v_cafe_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.cafes WHERE id = v_cafe_id) THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND: Selected café does not exist.';
  END IF;

  -- Resolve venue from cafe if omitted
  v_venue := NULLIF(btrim(COALESCE(p_venue, '')), '');
  IF v_venue IS NULL AND v_cafe_id IS NOT NULL THEN
    SELECT name || ', ' || city INTO v_venue FROM public.cafes WHERE id = v_cafe_id;
  END IF;
  v_venue := COALESCE(v_venue, 'Curated Partner Venue');

  v_expires := COALESCE(p_expires_at, now() + interval '5 days');
  IF v_expires <= now() THEN
    RAISE EXCEPTION 'INVALID_EXPIRY: Offer expiry must be in the future.';
  END IF;

  -- Expire any stale pending manual offers for this pair so expired rows never block replacements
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

  -- Prevent duplicate active offer for same pair and date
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

CREATE OR REPLACE FUNCTION public.admin_create_date_invitation(p_title text, p_invitation_mode text, p_user_ids uuid[], p_experience_id text DEFAULT NULL::text, p_cafe_id text DEFAULT NULL::text, p_date text DEFAULT NULL::text, p_time text DEFAULT NULL::text, p_venue text DEFAULT ''::text, p_message text DEFAULT NULL::text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS date_invitations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_admin_id      uuid := auth.uid();
  v_clean_ids     uuid[];
  v_profile_count integer := 0;
  v_exp_id        text := NULLIF(btrim(COALESCE(p_experience_id, '')), '');
  v_cafe_id       text := NULLIF(btrim(COALESCE(p_cafe_id, '')), '');
  v_date          text := btrim(COALESCE(p_date, ''));
  v_time          text := btrim(COALESCE(p_time, ''));
  v_inv           public.date_invitations%ROWTYPE;
  v_venue         text;
  v_expires       timestamptz;
  v_expired_inv   uuid;
  v_uid           uuid;
  v_partner       uuid;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  IF p_invitation_mode IS NULL OR p_invitation_mode NOT IN ('individual', 'group', 'pair') THEN
    RAISE EXCEPTION 'INVALID_MODE: Invitation mode must be individual, group, or pair.';
  END IF;

  IF p_title IS NULL OR btrim(p_title) = '' THEN
    RAISE EXCEPTION 'INVALID_TITLE: Invitation title is required.';
  END IF;

  PERFORM public.validate_date_offer_schedule(v_date, v_time);

  IF p_invitation_mode = 'pair' AND v_exp_id IS NULL THEN
    RAISE EXCEPTION 'EXPERIENCE_REQUIRED: Paired invitations must specify a valid experience.';
  END IF;

  IF v_exp_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.experiences WHERE id = v_exp_id) THEN
    RAISE EXCEPTION 'EXPERIENCE_NOT_FOUND: Selected experience does not exist.';
  END IF;

  IF v_cafe_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.cafes WHERE id = v_cafe_id) THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND: Selected café does not exist.';
  END IF;

  IF p_user_ids IS NULL OR array_length(p_user_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'NO_INVITEES: Select at least one member to invite.';
  END IF;

  IF EXISTS (SELECT 1 FROM unnest(p_user_ids) AS u WHERE u IS NULL) THEN
    RAISE EXCEPTION 'INVALID_INVITEES: Invitee list must not contain null member IDs.';
  END IF;

  SELECT array_agg(DISTINCT u ORDER BY u) INTO v_clean_ids
  FROM unnest(p_user_ids) AS u;

  IF v_clean_ids IS NULL OR array_length(v_clean_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'NO_INVITEES: Select at least one member to invite.';
  END IF;

  IF p_invitation_mode = 'individual' AND array_length(v_clean_ids, 1) <> 1 THEN
    RAISE EXCEPTION 'INVALID_INVITEE_COUNT: Individual invitation must target exactly 1 member.';
  END IF;

  v_expires := COALESCE(p_expires_at, now() + interval '7 days');
  IF v_expires <= now() THEN
    RAISE EXCEPTION 'INVALID_EXPIRY: Invitation expiry must be in the future.';
  END IF;

  IF p_invitation_mode = 'pair' THEN
    IF array_length(v_clean_ids, 1) <> 2 THEN
      RAISE EXCEPTION 'INVALID_INVITEE_COUNT: Paired invitation must target exactly 2 distinct members.';
    END IF;

    PERFORM public.lock_matchmaking_pair(v_clean_ids[1], v_clean_ids[2]);

    IF EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = v_clean_ids[1] AND bl.blocked_id = v_clean_ids[2])
         OR (bl.blocker_id = v_clean_ids[2] AND bl.blocked_id = v_clean_ids[1])
    ) THEN
      RAISE EXCEPTION 'PAIR_BLOCKED: Cannot send a paired invitation to blocked members.';
    END IF;

    FOR v_expired_inv IN
      UPDATE public.date_invitations i
         SET status = 'expired',
             updated_at = now()
       WHERE i.invitation_mode = 'pair'
         AND i.status = 'active'
         AND i.expires_at <= now()
         AND EXISTS (
           SELECT 1 FROM public.date_invitation_recipients r
           WHERE r.invitation_id = i.id
             AND r.user_id = v_clean_ids[1]
             AND r.partner_user_id = v_clean_ids[2]
         )
      RETURNING i.id
    LOOP
      UPDATE public.date_invitation_recipients
         SET response = 'expired',
             updated_at = now()
       WHERE invitation_id = v_expired_inv
         AND response = 'pending';
    END LOOP;

    IF EXISTS (
      SELECT 1
      FROM public.date_invitations i
      JOIN public.date_invitation_recipients r
        ON r.invitation_id = i.id
      WHERE i.invitation_mode = 'pair'
        AND i.status = 'active'
        AND i.expires_at > now()
        AND i.date = v_date
        AND r.user_id = v_clean_ids[1]
        AND r.partner_user_id = v_clean_ids[2]
    ) THEN
      RAISE EXCEPTION 'DUPLICATE_ACTIVE_INVITATION: An active paired invitation already exists for this pair on %.', v_date;
    END IF;
  END IF;

  SELECT count(*)::integer INTO v_profile_count
  FROM public.profiles
  WHERE id = ANY(v_clean_ids);

  IF v_profile_count <> array_length(v_clean_ids, 1) THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND: One or more selected invitees do not exist.';
  END IF;

  v_venue := NULLIF(btrim(COALESCE(p_venue, '')), '');
  IF v_venue IS NULL AND v_cafe_id IS NOT NULL THEN
    SELECT name || ', ' || city INTO v_venue FROM public.cafes WHERE id = v_cafe_id;
  END IF;
  v_venue := COALESCE(v_venue, 'Curated Venue');

  INSERT INTO public.date_invitations (
    invitation_mode, title, experience_id, cafe_id,
    date, time, venue, message, expires_at,
    status, created_by_admin_id
  ) VALUES (
    p_invitation_mode, btrim(p_title), v_exp_id, v_cafe_id,
    v_date, v_time, v_venue, NULLIF(btrim(COALESCE(p_message, '')), ''),
    v_expires, 'active', v_admin_id
  )
  RETURNING * INTO v_inv;

  FOREACH v_uid IN ARRAY v_clean_ids LOOP
    v_partner := CASE
      WHEN p_invitation_mode = 'pair' THEN
        CASE WHEN v_uid = v_clean_ids[1] THEN v_clean_ids[2] ELSE v_clean_ids[1] END
      ELSE NULL
    END;

    INSERT INTO public.date_invitation_recipients (
      invitation_id, user_id, partner_user_id, response
    ) VALUES (
      v_inv.id, v_uid, v_partner, 'pending'
    );

    INSERT INTO public.notifications (user_id, kind, title, body, link, read)
    VALUES (
      v_uid, 'date_invitation', 'You''re Invited: ' || v_inv.title,
      'You received a personal Datevra invitation for ' || v_inv.date || ' at ' || v_inv.venue || '.', '/bookings', false
    );
  END LOOP;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id, 'admin', 'date_invitation.create',
    'Created ' || p_invitation_mode || ' invitation "' || v_inv.title || '" for ' || array_length(v_clean_ids, 1)::text || ' member(s).'
  );

  RETURN v_inv;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_create_booking(p_user_id uuid, p_partner_id uuid, p_experience_id text, p_cafe_id text DEFAULT NULL::text, p_date text DEFAULT NULL::text, p_time text DEFAULT NULL::text, p_venue text DEFAULT ''::text, p_status text DEFAULT 'confirmed'::text, p_amount integer DEFAULT 0, p_payment_status text DEFAULT 'pending'::text)
 RETURNS date_bookings
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_admin_id            uuid := auth.uid();
  v_a                   uuid;
  v_b                   uuid;
  v_exp_id              text := NULLIF(btrim(COALESCE(p_experience_id, '')), '');
  v_cafe_id             text := NULLIF(btrim(COALESCE(p_cafe_id, '')), '');
  v_date                text := btrim(COALESCE(p_date, ''));
  v_time                text := btrim(COALESCE(p_time, ''));
  v_venue               text;
  v_status              text := lower(btrim(COALESCE(p_status, 'confirmed')));
  v_payment_status      text := lower(btrim(COALESCE(p_payment_status, 'pending')));
  v_amount              integer := COALESCE(p_amount, 0);
  v_existing_booking_id uuid;
  v_booking             public.date_bookings%ROWTYPE;
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_USER: Primary member is required.';
  END IF;

  IF p_partner_id IS NOT NULL AND p_user_id = p_partner_id THEN
    RAISE EXCEPTION 'INVALID_PAIR: Booking participants must be two distinct members.';
  END IF;

  IF v_exp_id IS NULL THEN
    RAISE EXCEPTION 'EXPERIENCE_REQUIRED: A valid curated experience is required.';
  END IF;

  PERFORM public.validate_date_offer_schedule(v_date, v_time);

  IF v_amount < 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: Booking amount must be zero or greater.';
  END IF;

  IF v_status = 'upcoming' THEN
    v_status := 'confirmed';
  END IF;

  IF v_status NOT IN ('pending', 'confirmed', 'upcoming') THEN
    RAISE EXCEPTION 'INVALID_STATUS: New bookings must start in pending, confirmed, or upcoming status.';
  END IF;

  IF v_payment_status = 'paid' THEN
    v_payment_status := 'verified';
  END IF;

  IF v_payment_status NOT IN ('pending', 'verified', 'failed', 'refunded') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_STATUS: Unsupported payment status "%".', p_payment_status;
  END IF;

  IF p_partner_id IS NOT NULL THEN
    v_a := LEAST(p_user_id, p_partner_id);
    v_b := GREATEST(p_user_id, p_partner_id);

    PERFORM public.lock_matchmaking_pair(v_a, v_b);

    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_a)
       OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_b) THEN
      RAISE EXCEPTION 'PROFILE_NOT_FOUND: Both booking participants must exist.';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.blocks bl
      WHERE (bl.blocker_id = v_a AND bl.blocked_id = v_b)
         OR (bl.blocker_id = v_b AND bl.blocked_id = v_a)
    ) THEN
      RAISE EXCEPTION 'PAIR_BLOCKED: Cannot create a booking between blocked members.';
    END IF;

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
      RAISE EXCEPTION 'ACTIVE_BOOKING_EXISTS: An active booking (%) already exists for this pair.', v_existing_booking_id;
    END IF;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('datevra:solo_booking:' || p_user_id::text));

    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id) THEN
      RAISE EXCEPTION 'PROFILE_NOT_FOUND: Selected member does not exist.';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.experiences WHERE id = v_exp_id) THEN
    RAISE EXCEPTION 'EXPERIENCE_NOT_FOUND: Selected experience does not exist.';
  END IF;

  IF v_cafe_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.cafes WHERE id = v_cafe_id) THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND: Selected café does not exist.';
  END IF;

  v_venue := NULLIF(btrim(COALESCE(p_venue, '')), '');

  IF v_venue IS NULL AND v_cafe_id IS NOT NULL THEN
    SELECT name || ', ' || city INTO v_venue
    FROM public.cafes
    WHERE id = v_cafe_id;
  END IF;

  v_venue := COALESCE(v_venue, 'Curated Venue');

  INSERT INTO public.date_bookings (
    user_id, partner_id, experience_id, cafe_id,
    date, time, venue, status, amount, payment_status
  ) VALUES (
    p_user_id, p_partner_id, v_exp_id, v_cafe_id,
    v_date, v_time, v_venue, v_status, v_amount, v_payment_status
  )
  RETURNING * INTO v_booking;

  -- Existing trg_notify_on_booking automatically notifies both participants.

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id,
    'admin',
    'booking.create',
    'Booking ' || v_booking.id::text || ' at ' || v_booking.venue || ' on ' || v_booking.date
  );

  RETURN v_booking;
END;
$function$;
COMMIT;
