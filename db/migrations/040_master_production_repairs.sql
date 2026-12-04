-- ============================================================================
-- DATEVRA Migration 040: Master Production Repairs & Feature Enhancements
-- (Additive, Idempotent, Non-Destructive, Production-Safe)
--
-- Covers:
--   1. Profile signup identity fields:
--      - public.profiles.last_name (nullable text)
--      - public.profiles.phone     (nullable text, E.164 normalized)
--   2. Minimum compatibility threshold aligned to 60% everywhere:
--      - public.min_match_compatibility() -> 60
--      - public.is_compatibility_eligible(integer) -> uses min_match_compatibility()
--      - public.is_eligible_mutual_match_row(uuid) -> uses min_match_compatibility()
--      - public.evaluate_initial_auto_date_offers(text) -> uses min_match_compatibility()
--      - public.get_auto_date_offer_summary() -> uses min_match_compatibility()
--      (Does NOT alter public.blocked_pair permissions or Migration 038 RPCs.)
--   3. Strict query-level gender / interested_in filtering in
--      public.discovery_profiles() preserving exact 18-column return signature
--      and safely normalizing legacy values (Man/man/Male, Woman/woman/Female).
--   4. Partner-free Experience Reservations + Server-Verified Payment & Email:
--      - Additive columns on public.date_bookings:
--        guest_count, contact_name, contact_email, note, payment_id,
--        confirmation_email_sent_at
--      - Unique partial index on public.date_bookings(payment_id) WHERE payment_id IS NOT NULL
--      - Additive columns on public.payments:
--        experience_id, booking_id, metadata
--      - Atomic service_role RPC public.service_activate_verified_experience_payment()
--      - Idempotent service_role RPC public.service_mark_booking_email_sent()
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Profile Sign-Up Identity Columns (Additive, Nullable — Safe for Existing Users)
-- ----------------------------------------------------------------------------

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS last_name text,
  ADD COLUMN IF NOT EXISTS phone text;

CREATE INDEX IF NOT EXISTS idx_profiles_phone_lookup
  ON public.profiles (phone)
  WHERE phone IS NOT NULL AND btrim(phone) <> '';

COMMENT ON COLUMN public.profiles.last_name IS
  'Optional member last name captured during registration or profile setup.';
COMMENT ON COLUMN public.profiles.phone IS
  'Optional member phone number stored in E.164 international format (e.g. +919876543210).';

-- ----------------------------------------------------------------------------
-- 2. Align Compatibility Threshold to 60% Across Database Functions
--    (Preserves public.blocked_pair permissions & Migration 038 untouched)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.min_match_compatibility()
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT 60;
$$;

COMMENT ON FUNCTION public.min_match_compatibility() IS
  'Authoritative minimum compatibility percentage (60) required to form a match or qualify for automatic date offers.';

CREATE OR REPLACE FUNCTION public.is_compatibility_eligible(p_score integer)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p_score IS NOT NULL AND p_score >= public.min_match_compatibility();
$$;

REVOKE ALL ON FUNCTION public.min_match_compatibility() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.min_match_compatibility() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_compatibility_eligible(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_compatibility_eligible(integer) TO authenticated, service_role;

-- Update is_eligible_mutual_match_row (from Migration 030) to reference
-- public.min_match_compatibility() (60%) instead of the legacy hardcoded 75% threshold.
CREATE OR REPLACE FUNCTION public.is_eligible_mutual_match_row(
  p_match_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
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
  IF public.blocked_pair(v_m.user_a, v_m.user_b) THEN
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
$$;

REVOKE ALL ON FUNCTION public.is_eligible_mutual_match_row(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_eligible_mutual_match_row(uuid) TO service_role;

-- Update evaluate_initial_auto_date_offers to reference public.min_match_compatibility() (60%)
-- instead of the legacy hardcoded 75% threshold.
CREATE OR REPLACE FUNCTION public.evaluate_initial_auto_date_offers(
  p_triggered_by text DEFAULT 'system'::text
)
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
    AND NOT public.blocked_pair(m.user_a, m.user_b)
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

REVOKE ALL ON FUNCTION public.evaluate_initial_auto_date_offers(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_initial_auto_date_offers(text) TO service_role;

-- Update get_auto_date_offer_summary (from Migration 030) to reference
-- public.min_match_compatibility() (60%) instead of the legacy hardcoded 75% threshold.
CREATE OR REPLACE FUNCTION public.get_auto_date_offer_summary()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_min_compat      constant integer := public.min_match_compatibility();
  v_batch           public.auto_date_offer_batches%ROWTYPE;
  v_has_batch       boolean := false;
  v_eligible_total  integer := 0;
  v_remaining_pairs integer := 0;
  v_created         integer := 0;
  v_pending         integer := 0;
  v_accepted        integer := 0;
  v_declined        integer := 0;
  v_expired         integer := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  -- Expire any overdue pending offers cleanly before aggregating
  PERFORM public.expire_stale_date_offers();

  SELECT * INTO v_batch
  FROM public.auto_date_offer_batches
  WHERE batch_key = 'initial_100_match_batch'
  LIMIT 1;
  v_has_batch := FOUND;

  SELECT count(DISTINCT (LEAST(m.user_a, m.user_b), GREATEST(m.user_a, m.user_b)))::integer INTO v_eligible_total
  FROM public.matches m
  WHERE m.user_a <> m.user_b
    AND COALESCE(m.compatibility, 0) >= v_min_compat
    AND NOT EXISTS (
      SELECT 1
      FROM public.blocks b
      WHERE (b.blocker_id = m.user_a AND b.blocked_id = m.user_b)
         OR (b.blocker_id = m.user_b AND b.blocked_id = m.user_a)
    )
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_a)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_b)
    AND EXISTS (SELECT 1 FROM public.likes l1 WHERE l1.from_user_id = m.user_a AND l1.to_user_id = m.user_b)
    AND EXISTS (SELECT 1 FROM public.likes l2 WHERE l2.from_user_id = m.user_b AND l2.to_user_id = m.user_a);

  SELECT count(DISTINCT (LEAST(m.user_a, m.user_b), GREATEST(m.user_a, m.user_b)))::integer INTO v_remaining_pairs
  FROM public.matches m
  WHERE m.user_a <> m.user_b
    AND COALESCE(m.compatibility, 0) >= v_min_compat
    AND NOT EXISTS (
      SELECT 1
      FROM public.blocks b
      WHERE (b.blocker_id = m.user_a AND b.blocked_id = m.user_b)
         OR (b.blocker_id = m.user_b AND b.blocked_id = m.user_a)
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
          ao.status = 'accepted'
          OR (ao.status = 'pending' AND ao.expires_at > now())
        )
    );

  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE status = 'pending')::integer,
    count(*) FILTER (WHERE status = 'accepted')::integer,
    count(*) FILTER (WHERE status = 'declined')::integer,
    count(*) FILTER (WHERE status = 'expired')::integer
  INTO v_created, v_pending, v_accepted, v_declined, v_expired
  FROM public.automatic_date_offers;

  RETURN jsonb_build_object(
    'thresholdTarget', 100,
    'targetOfferCount', 10,
    'totalEligibleMatches', v_eligible_total,
    'remainingEligiblePairs', v_remaining_pairs,
    'batchStatus', CASE WHEN v_has_batch THEN v_batch.status ELSE 'not_triggered' END,
    'batchId', CASE WHEN v_has_batch THEN v_batch.id ELSE NULL END,
    'batchCompletedAt', CASE WHEN v_has_batch THEN v_batch.completed_at ELSE NULL END,
    'shortfallCount', CASE WHEN v_has_batch THEN v_batch.shortfall_count ELSE 0 END,
    'offersCreated', v_created,
    'offersPending', v_pending,
    'offersAccepted', v_accepted,
    'offersDeclined', v_declined,
    'offersExpired', v_expired
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_auto_date_offer_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_auto_date_offer_summary() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Strict Query-Level Gender / Interest Filtering in public.discovery_profiles()
--    Preserves exact 18-column signature from Migration 036.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.discovery_profiles()
RETURNS TABLE (
  id                  uuid,
  first_name          text,
  age                 int,
  gender              text,
  interested_in       text,
  city                text,
  bio                 text,
  interests           text[],
  hobbies             text[],
  relationship_intent text,
  lifestyle           text[],
  photos              text[],
  verified            boolean,
  online              boolean,
  last_active         timestamptz,
  profile_complete    int,
  plan_id             text,
  created_at          timestamptz
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH caller_pref AS (
    SELECT lower(btrim(COALESCE(
      (SELECT mp.interested_in FROM public.match_preferences mp WHERE mp.user_id = auth.uid() LIMIT 1),
      (SELECT me.interested_in FROM public.profiles me WHERE me.id = auth.uid() LIMIT 1),
      'everyone'
    ))) AS interested_in
  )
  SELECT
    p.id,
    p.first_name,
    p.age,
    p.gender,
    p.interested_in,
    p.city,
    p.bio,
    p.interests,
    p.hobbies,
    p.relationship_intent,
    p.lifestyle,
    p.photos,
    p.verified,
    p.online,
    p.last_active,
    p.profile_complete,
    CASE
      WHEN p.plan_id IN ('connect', 'plus', 'elite')
       AND (p.plan_expires_at IS NULL OR p.plan_expires_at > now())
      THEN p.plan_id
      ELSE NULL
    END AS plan_id,
    p.created_at
  FROM public.profiles p
  CROSS JOIN caller_pref cp
  WHERE auth.uid() IS NOT NULL
    AND p.id <> auth.uid()
    AND COALESCE(p.is_admin, false) IS FALSE
    AND NOT EXISTS (
      SELECT 1 FROM public.blocks b
      WHERE (b.blocker_id = auth.uid() AND b.blocked_id = p.id)
         OR (b.blocker_id = p.id AND b.blocked_id = auth.uid())
    )
    AND (
      CASE
        WHEN cp.interested_in IN ('men', 'man', 'male')
          THEN lower(btrim(COALESCE(p.gender, ''))) IN ('man', 'male')
        WHEN cp.interested_in IN ('women', 'woman', 'female')
          THEN lower(btrim(COALESCE(p.gender, ''))) IN ('woman', 'female')
        ELSE true
      END
    );
$$;

COMMENT ON FUNCTION public.discovery_profiles() IS
  'Member-safe discovery set. Enforces caller auth.uid(), excludes self/admins/blocked pairs, applies strict caller interested_in gender filtering at SQL level (normalizing legacy Man/Male/Woman/Female values), and normalizes active plan_id server-side.';

REVOKE ALL ON FUNCTION public.discovery_profiles() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discovery_profiles() TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Partner-Free Experience Reservations + Server-Verified Payment & Email
-- ----------------------------------------------------------------------------

ALTER TABLE public.date_bookings
  ADD COLUMN IF NOT EXISTS guest_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS contact_name text,
  ADD COLUMN IF NOT EXISTS contact_email text,
  ADD COLUMN IF NOT EXISTS note text,
  ADD COLUMN IF NOT EXISTS payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS confirmation_email_sent_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'date_bookings_guest_count_check'
      AND conrelid = 'public.date_bookings'::regclass
  ) THEN
    ALTER TABLE public.date_bookings
      ADD CONSTRAINT date_bookings_guest_count_check
      CHECK (guest_count >= 1 AND guest_count <= 12);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_date_bookings_unique_payment_id
  ON public.date_bookings (payment_id)
  WHERE payment_id IS NOT NULL;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS experience_id text REFERENCES public.experiences(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS booking_id uuid REFERENCES public.date_bookings(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_payments_experience_id
  ON public.payments (experience_id)
  WHERE experience_id IS NOT NULL;

-- Atomic service_role RPC for verified Experience Reservation payments
-- (called by verify-payment and razorpay-webhook after HMAC-SHA256 verification)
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
  v_payment      public.payments%ROWTYPE;
  v_exp          public.experiences%ROWTYPE;
  v_booking      public.date_bookings%ROWTYPE;
  v_meta         jsonb;
  v_slot_date    text;
  v_slot_time    text;
  v_cafe_id      text;
  v_venue        text;
  v_guest_count  integer;
  v_contact_name text;
  v_contact_email text;
  v_note         text;
  v_partner_id   uuid;
  v_clean_rpay   text;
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
      'contact_name', v_booking.contact_name,
      'contact_email', v_booking.contact_email,
      'verified_at', v_payment.verified_at,
      'confirmation_email_sent_at', v_booking.confirmation_email_sent_at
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

  -- Optional partner_id (partner-free reservations leave this NULL)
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

  -- Resolve venue from cafe if provided, else experience city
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

  -- Fallback contact details from member profile if omitted
  IF v_contact_name IS NULL OR v_contact_email IS NULL THEN
    SELECT
      COALESCE(v_contact_name, NULLIF(btrim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), ''), 'Datevra Member'),
      COALESCE(v_contact_email, NULLIF(btrim(COALESCE(p.email, '')), ''))
    INTO v_contact_name, v_contact_email
    FROM public.profiles p
    WHERE p.id = v_payment.user_id;
  END IF;

  -- Mark payment verified atomically
  UPDATE public.payments
     SET status = 'verified',
         razorpay_payment_id = v_clean_rpay,
         method = COALESCE(NULLIF(btrim(p_method), ''), 'razorpay'),
         verified_at = now(),
         updated_at = now()
   WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  -- Create confirmed booking (partner_id may be NULL for partner-free bookings)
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
    v_guest_count,
    v_contact_name,
    v_contact_email,
    v_note,
    v_payment.id
  )
  RETURNING * INTO v_booking;

  UPDATE public.payments
     SET booking_id = v_booking.id,
         updated_at = now()
   WHERE id = v_payment.id;

  -- Booking confirmation notification is emitted automatically by trg_notify_on_booking
  -- (AFTER INSERT ON public.date_bookings); avoid inserting a duplicate notification here.

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_payment.user_id,
    'system',
    'experience.booking_verified',
    'Verified experience payment ' || v_payment.id::text || ' -> booking ' || v_booking.id::text || ' (' || v_exp.title || ')'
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
    'contact_name', v_booking.contact_name,
    'contact_email', v_booking.contact_email,
    'verified_at', v_payment.verified_at,
    'confirmation_email_sent_at', v_booking.confirmation_email_sent_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_activate_verified_experience_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_activate_verified_experience_payment(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.service_mark_booking_email_sent(p_booking_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.date_bookings
     SET confirmation_email_sent_at = COALESCE(confirmation_email_sent_at, now())
   WHERE id = p_booking_id;
END;
$$;

REVOKE ALL ON FUNCTION public.service_mark_booking_email_sent(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_mark_booking_email_sent(uuid) TO service_role;
