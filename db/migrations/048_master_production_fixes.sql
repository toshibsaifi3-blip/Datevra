-- ============================================================================
-- DATEVRA MIGRATION 048 — MASTER PRODUCTION FIXES (TASKS 1–7)
-- ============================================================================
-- IMPORTANT: DO NOT EXECUTE WITHOUT TAKING A FULL SUPABASE BACKUP FIRST.
--
-- BACKUP GATE (MANDATORY BEFORE RUNNING THIS FILE):
--   1. Open Supabase Dashboard -> Database -> Backups and trigger a manual backup
--      (or verify a fresh Point-in-Time Recovery / pg_dump snapshot exists).
--   2. Run the READ-ONLY PREFLIGHT QUERIES below in the SQL Editor first and
--      confirm the expected tables/functions exist.
--   3. Execute this migration in a single transaction inside Supabase SQL Editor.
--
-- READ-ONLY PREFLIGHT CHECKS (run separately before applying):
--   SELECT to_regclass('public.profiles')   AS profiles_tbl,
--          to_regclass('public.likes')      AS likes_tbl,
--          to_regclass('public.matches')    AS matches_tbl,
--          to_regclass('public.conversations') AS conversations_tbl,
--          to_regclass('public.messages')   AS messages_tbl,
--          to_regclass('public.blocks')     AS blocks_tbl,
--          to_regclass('public.subscriptions') AS subscriptions_tbl,
--          to_regclass('public.daily_limits') AS daily_limits_tbl,
--          to_regclass('public.member_date_invitations') AS member_invites_tbl;
--
--   SELECT proname, pg_get_function_identity_arguments(oid) AS args
--   FROM pg_proc
--   WHERE pronamespace = 'public'::regnamespace
--     AND proname IN (
--       'is_admin', 'blocked_pair', 'enforce_like_limit', 'get_daily_usage',
--       'notify_on_like', 'discovery_profile', 'discovery_profiles',
--       'search_members_for_date_invitation', 'list_my_member_date_invitations'
--     )
--   ORDER BY proname;
--
-- WHAT THIS MIGRATION DOES (NON-DESTRUCTIVE, IDEMPOTENT):
--   1. Membership Helper: public._has_active_membership(uuid) checks active
--      non-expired subscriptions OR active profiles.plan_id.
--   2. Task 2 (Membership-Restricted Likes):
--      - Hardens likes_select_participants RLS so free non-members CANNOT read
--        unmatched incoming liker user IDs directly via PostgREST.
--      - Adds SECURITY DEFINER RPC public.get_received_likes_summary() returning
--        full likes for paid members, and count + opaque redacted slots ONLY
--        (zero liker IDs/names/photos) for free non-members.
--      - Updates public.notify_on_like() so non-members receive:
--        "Someone liked your profile. Purchase a membership plan to see who liked you."
--        without exposing the liker's identity, and skips notifications across blocks.
--   3. Task 3 (Rolling 24-Hour Free Account Like Quota):
--      - Creates additive table public.like_quota_usage (user_id, period_index).
--      - Adds public._like_quota_window(uuid) computing rolling 24-hour windows
--        from profiles.created_at (fallback auth.users.created_at):
--          * First 24 hours (period_index = 0): 25 free likes
--          * Every subsequent 24-hour cycle (period_index >= 1): 5 free likes
--          * Paid members: unlimited
--      - Updates public.enforce_like_limit() BEFORE INSERT trigger on public.likes
--        with atomic row locking, rollout seeding from existing likes in the
--        current 24-hour window, and zero consumption on self/blocked/duplicate likes.
--      - Updates public.get_daily_usage() to return likes_used, likes_remaining,
--        like_limit, is_first_24h, likes_resets_at, interests_used, interest_limit,
--        interests_resets_at, is_paid.
--   4. Task 4 (Matchmaking Safety Verification Fix):
--      - Updates public.blocked_pair(a, b) so authenticated admins (public.is_admin())
--        can verify block status for arbitrary member pairs without hanging or
--        permission errors, while keeping third-party member probing denied.
--   5. Task 7 (Complete Block & Unblock System):
--      - Tightens public.blocks RLS (blocks_select_own_or_admin, blocks_insert_own,
--        blocks_delete_own so nobody can delete another user's block).
--      - Adds SECURITY DEFINER RPC public.get_my_blocked_users() returning minimal
--        safe display data (id, first_name, photo, created_at) ONLY to the blocker.
--      - Enforces bidirectional block exclusion in matches, conversations, messages,
--        discovery_profile(), and list_my_member_date_invitations() WITHOUT deleting
--        historical matches, conversations, or messages.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. ACTIVE MEMBERSHIP HELPER
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._has_active_membership(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM public.subscriptions s
      WHERE s.user_id = p_user_id
        AND s.status = 'active'
        AND (s.expires_at IS NULL OR s.expires_at > now())
    )
    OR EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = p_user_id
        AND p.plan_id IS NOT NULL
        AND (p.plan_expires_at IS NULL OR p.plan_expires_at > now())
    );
$$;

REVOKE ALL ON FUNCTION public._has_active_membership(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public._has_active_membership(uuid) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. TASK 4 & TASK 7 — BLOCKED_PAIR HELPER (ADMIN-SAFE, ZERO MEMBER PROBING)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.blocked_pair(a uuid, b uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF a IS NULL OR b IS NULL THEN
    RETURN false;
  END IF;

  -- Allow internal triggers / service_role (v_uid IS NULL), admins, or either participant.
  -- Regular members cannot probe whether two unrelated third-party users blocked each other.
  IF v_uid IS NOT NULL AND v_uid <> a AND v_uid <> b AND NOT public.is_admin() THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.blocks bl
    WHERE (bl.blocker_id = a AND bl.blocked_id = b)
       OR (bl.blocker_id = b AND bl.blocked_id = a)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.blocked_pair(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.blocked_pair(uuid, uuid) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. TASK 7 — LEAST-PRIVILEGE BLOCKS RLS + GET_MY_BLOCKED_USERS RPC
-- ----------------------------------------------------------------------------
ALTER TABLE public.blocks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "blocks_select_own" ON public.blocks;
DROP POLICY IF EXISTS "blocks_select_own_or_admin" ON public.blocks;
DROP POLICY IF EXISTS "blocks_insert_own" ON public.blocks;
DROP POLICY IF EXISTS "blocks_delete_own" ON public.blocks;
DROP POLICY IF EXISTS "blocks_manage_own" ON public.blocks;

CREATE POLICY "blocks_select_own_or_admin"
  ON public.blocks
  FOR SELECT
  TO authenticated
  USING (blocker_id = (SELECT auth.uid()) OR public.is_admin());

CREATE POLICY "blocks_insert_own"
  ON public.blocks
  FOR INSERT
  TO authenticated
  WITH CHECK (
    blocker_id = (SELECT auth.uid())
    AND blocker_id <> blocked_id
  );

CREATE POLICY "blocks_delete_own"
  ON public.blocks
  FOR DELETE
  TO authenticated
  USING (blocker_id = (SELECT auth.uid()));

-- Blocker-only safe display summary of accounts they blocked
CREATE OR REPLACE FUNCTION public.get_my_blocked_users()
RETURNS TABLE (
  block_id uuid,
  blocked_id uuid,
  first_name text,
  photo text,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    bl.id AS block_id,
    bl.blocked_id,
    COALESCE(NULLIF(trim(p.first_name), ''), 'Datevra Member') AS first_name,
    CASE
      WHEN p.photos IS NOT NULL AND array_length(p.photos, 1) >= 1 THEN p.photos[1]
      ELSE NULL
    END AS photo,
    bl.created_at
  FROM public.blocks bl
  LEFT JOIN public.profiles p ON p.id = bl.blocked_id
  WHERE bl.blocker_id = auth.uid()
  ORDER BY bl.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.get_my_blocked_users() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_blocked_users() TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. TASK 7 — BIDIRECTIONAL BLOCK HIDING (PRESERVES CHAT/MATCH HISTORY!)
-- ----------------------------------------------------------------------------
-- Matches: hide blocked pairs without deleting match rows
DROP POLICY IF EXISTS "matches_select_participants" ON public.matches;
CREATE POLICY "matches_select_participants"
  ON public.matches
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR (
      ((SELECT auth.uid()) = user_a OR (SELECT auth.uid()) = user_b)
      AND NOT public.blocked_pair(user_a, user_b)
    )
  );

-- Conversations: hide blocked pairs without deleting conversation rows
DROP POLICY IF EXISTS "conversations_participants" ON public.conversations;
DROP POLICY IF EXISTS "conversations_select_participants" ON public.conversations;
CREATE POLICY "conversations_participants"
  ON public.conversations
  FOR ALL
  TO authenticated
  USING (
    public.is_admin()
    OR (
      (SELECT auth.uid()) = ANY(participant_ids)
      AND NOT EXISTS (
        SELECT 1
        FROM public.blocks bl
        WHERE (bl.blocker_id = (SELECT auth.uid()) AND bl.blocked_id = ANY(participant_ids))
           OR (bl.blocked_id = (SELECT auth.uid()) AND bl.blocker_id = ANY(participant_ids))
      )
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      (SELECT auth.uid()) = ANY(participant_ids)
      AND NOT EXISTS (
        SELECT 1
        FROM public.blocks bl
        WHERE (bl.blocker_id = (SELECT auth.uid()) AND bl.blocked_id = ANY(participant_ids))
           OR (bl.blocked_id = (SELECT auth.uid()) AND bl.blocker_id = ANY(participant_ids))
      )
    )
  );

-- Messages: hide & prevent new messages across blocked conversations without deleting rows
DROP POLICY IF EXISTS "messages_select_participants" ON public.messages;
CREATE POLICY "messages_select_participants"
  ON public.messages
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (SELECT auth.uid()) = ANY(c.participant_ids)
        AND NOT EXISTS (
          SELECT 1
          FROM public.blocks bl
          WHERE (bl.blocker_id = (SELECT auth.uid()) AND bl.blocked_id = ANY(c.participant_ids))
             OR (bl.blocked_id = (SELECT auth.uid()) AND bl.blocker_id = ANY(c.participant_ids))
        )
    )
  );

DROP POLICY IF EXISTS "messages_insert_participant" ON public.messages;
CREATE POLICY "messages_insert_participant"
  ON public.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (
    sender_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (SELECT auth.uid()) = ANY(c.participant_ids)
        AND NOT EXISTS (
          SELECT 1
          FROM public.blocks bl
          WHERE (bl.blocker_id = (SELECT auth.uid()) AND bl.blocked_id = ANY(c.participant_ids))
             OR (bl.blocked_id = (SELECT auth.uid()) AND bl.blocker_id = ANY(c.participant_ids))
        )
    )
  );

DROP POLICY IF EXISTS "messages_update_participant" ON public.messages;
CREATE POLICY "messages_update_participant"
  ON public.messages
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (SELECT auth.uid()) = ANY(c.participant_ids)
        AND NOT EXISTS (
          SELECT 1
          FROM public.blocks bl
          WHERE (bl.blocker_id = (SELECT auth.uid()) AND bl.blocked_id = ANY(c.participant_ids))
             OR (bl.blocked_id = (SELECT auth.uid()) AND bl.blocker_id = ANY(c.participant_ids))
        )
    )
  );

-- Ensure discovery_profile(p_id) excludes blocked pairs bidirectionally
CREATE OR REPLACE FUNCTION public.discovery_profile(p_id uuid)
RETURNS TABLE (
  id uuid,
  first_name text,
  last_name text,
  age int,
  gender text,
  interested_in text,
  city text,
  bio text,
  interests text[],
  hobbies text[],
  relationship_intent text,
  lifestyle text[],
  photos text[],
  verified boolean,
  online boolean,
  last_active timestamptz,
  profile_complete int,
  plan_id text,
  plan_expires_at timestamptz,
  public_member_code text,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p.id,
    p.first_name,
    p.last_name,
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
      WHEN public._has_active_membership(p.id) THEN p.plan_id
      ELSE NULL
    END AS plan_id,
    CASE
      WHEN public._has_active_membership(p.id) THEN p.plan_expires_at
      ELSE NULL
    END AS plan_expires_at,
    p.public_member_code,
    p.created_at
  FROM public.profiles p
  WHERE p.id = p_id
    AND (
      p.id = auth.uid()
      OR public.is_admin()
      OR (
        COALESCE(p.suspended, false) = false
        AND NOT public.blocked_pair(auth.uid(), p.id)
      )
    );
$$;

REVOKE ALL ON FUNCTION public.discovery_profile(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.discovery_profile(uuid) TO authenticated;

-- Ensure list_my_member_date_invitations() excludes blocked pairs bidirectionally
DO $$
BEGIN
  IF to_regclass('public.member_date_invitations') IS NOT NULL THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.list_my_member_date_invitations()
      RETURNS jsonb
      LANGUAGE sql
      STABLE
      SECURITY DEFINER
      SET search_path = public
      AS $body$
        SELECT COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', i.id,
              'senderId', i.sender_id,
              'recipientId', i.recipient_id,
              'status', i.status,
              'message', i.message,
              'planChoice', i.plan_choice,
              'createdAt', i.created_at,
              'respondedAt', i.responded_at,
              'sender', jsonb_build_object(
                'id', sp.id,
                'firstName', COALESCE(sp.first_name, 'Member'),
                'age', COALESCE(sp.age, 25),
                'city', COALESCE(sp.city, ''),
                'photo', CASE WHEN sp.photos IS NOT NULL AND array_length(sp.photos, 1) >= 1 THEN sp.photos[1] ELSE NULL END,
                'verified', COALESCE(sp.verified, false),
                'plan', CASE WHEN public._has_active_membership(sp.id) THEN sp.plan_id ELSE NULL END,
                'publicMemberCode', COALESCE(sp.public_member_code, '')
              ),
              'recipient', jsonb_build_object(
                'id', rp.id,
                'firstName', COALESCE(rp.first_name, 'Member'),
                'age', COALESCE(rp.age, 25),
                'city', COALESCE(rp.city, ''),
                'photo', CASE WHEN rp.photos IS NOT NULL AND array_length(rp.photos, 1) >= 1 THEN rp.photos[1] ELSE NULL END,
                'verified', COALESCE(rp.verified, false),
                'plan', CASE WHEN public._has_active_membership(rp.id) THEN rp.plan_id ELSE NULL END,
                'publicMemberCode', COALESCE(rp.public_member_code, '')
              ),
              'reservation', (
                SELECT to_jsonb(r.*)
                FROM public.date_invitation_reservations r
                WHERE r.invitation_id = i.id
                ORDER BY r.created_at DESC
                LIMIT 1
              )
            )
            ORDER BY i.created_at DESC
          ),
          '[]'::jsonb
        )
        FROM public.member_date_invitations i
        JOIN public.profiles sp ON sp.id = i.sender_id
        JOIN public.profiles rp ON rp.id = i.recipient_id
        WHERE (i.sender_id = auth.uid() OR i.recipient_id = auth.uid())
          AND NOT public.blocked_pair(i.sender_id, i.recipient_id);
      $body$;
    $fn$;
    REVOKE ALL ON FUNCTION public.list_my_member_date_invitations() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.list_my_member_date_invitations() TO authenticated;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. TASK 2 — MEMBERSHIP-RESTRICTED LIKES (RLS + RPC + NOTIFICATION TRIGGER)
-- ----------------------------------------------------------------------------
ALTER TABLE public.likes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "likes_select_participants" ON public.likes;
CREATE POLICY "likes_select_participants"
  ON public.likes
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR (
      NOT public.blocked_pair(from_user_id, to_user_id)
      AND (
        -- Sender can always view their own sent likes
        from_user_id = (SELECT auth.uid())
        -- Recipient can ONLY read incoming like rows if they hold an active membership
        -- OR if the pair is already mutually matched
        OR (
          to_user_id = (SELECT auth.uid())
          AND (
            public._has_active_membership((SELECT auth.uid()))
            OR EXISTS (
              SELECT 1
              FROM public.matches m
              WHERE (m.user_a = from_user_id AND m.user_b = to_user_id)
                 OR (m.user_a = to_user_id AND m.user_b = from_user_id)
            )
          )
        )
      )
    )
  );

-- Backend-enforced summary RPC:
-- - Active paid members receive full real incoming likes.
-- - Non-members receive ONLY count + opaque hashed redacted slots (zero liker IDs/names/photos).
CREATE OR REPLACE FUNCTION public.get_received_likes_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_paid boolean;
  v_likes jsonb := '[]'::jsonb;
  v_redacted jsonb := '[]'::jsonb;
  v_total int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'is_paid', false,
      'total_count', 0,
      'likes', '[]'::jsonb,
      'redacted_slots', '[]'::jsonb
    );
  END IF;

  v_is_paid := public._has_active_membership(v_uid);

  IF v_is_paid THEN
    SELECT
      COUNT(*)::int,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', l.id,
            'from_user_id', l.from_user_id,
            'to_user_id', l.to_user_id,
            'created_at', l.created_at
          )
          ORDER BY l.created_at DESC
        ),
        '[]'::jsonb
      )
    INTO v_total, v_likes
    FROM public.likes l
    WHERE l.to_user_id = v_uid
      AND NOT public.blocked_pair(l.from_user_id, l.to_user_id)
      AND NOT EXISTS (
        SELECT 1
        FROM public.matches m
        WHERE (m.user_a = l.from_user_id AND m.user_b = l.to_user_id)
           OR (m.user_a = l.to_user_id AND m.user_b = l.from_user_id)
      );

    RETURN jsonb_build_object(
      'is_paid', true,
      'total_count', v_total,
      'likes', v_likes,
      'redacted_slots', '[]'::jsonb
    );
  ELSE
    SELECT
      COUNT(*)::int,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'slot_id', md5(l.id::text || ':datevra-locked-like'),
            'created_at', l.created_at
          )
          ORDER BY l.created_at DESC
        ),
        '[]'::jsonb
      )
    INTO v_total, v_redacted
    FROM public.likes l
    WHERE l.to_user_id = v_uid
      AND NOT public.blocked_pair(l.from_user_id, l.to_user_id)
      AND NOT EXISTS (
        SELECT 1
        FROM public.matches m
        WHERE (m.user_a = l.from_user_id AND m.user_b = l.to_user_id)
           OR (m.user_a = l.to_user_id AND m.user_b = l.from_user_id)
      );

    RETURN jsonb_build_object(
      'is_paid', false,
      'total_count', v_total,
      'likes', '[]'::jsonb,
      'redacted_slots', v_redacted
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.get_received_likes_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_received_likes_summary() TO authenticated;

-- Update like notification trigger to hide liker identity from non-members & respect blocks
CREATE OR REPLACE FUNCTION public.notify_on_like()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sender_name text;
  v_recipient_paid boolean;
BEGIN
  IF public.blocked_pair(NEW.from_user_id, NEW.to_user_id) THEN
    RETURN NEW;
  END IF;

  v_recipient_paid := public._has_active_membership(NEW.to_user_id);

  IF v_recipient_paid THEN
    SELECT first_name INTO v_sender_name
    FROM public.profiles
    WHERE id = NEW.from_user_id;

    INSERT INTO public.notifications (user_id, kind, title, body, link)
    VALUES (
      NEW.to_user_id,
      'like',
      COALESCE(NULLIF(trim(v_sender_name), ''), 'Someone') || ' liked your profile',
      'Take a look — maybe it''s mutual.',
      '/likes'
    );
  ELSE
    INSERT INTO public.notifications (user_id, kind, title, body, link)
    VALUES (
      NEW.to_user_id,
      'like',
      'Someone liked your profile',
      'Someone liked your profile. Purchase a membership plan to see who liked you.',
      '/likes'
    );
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. TASK 3 — ROLLING 24-HOUR FREE ACCOUNT LIKE QUOTA (25 FIRST 24H, THEN 5/24H)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.like_quota_usage (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  period_index integer NOT NULL CHECK (period_index >= 0),
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  likes_count integer NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, period_index)
);

CREATE INDEX IF NOT EXISTS idx_like_quota_usage_user_window
  ON public.like_quota_usage (user_id, window_end DESC);

ALTER TABLE public.like_quota_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "like_quota_usage_select_own" ON public.like_quota_usage;
CREATE POLICY "like_quota_usage_select_own"
  ON public.like_quota_usage
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.is_admin());

-- Compute rolling 24-hour window anchored to user's account creation timestamp
CREATE OR REPLACE FUNCTION public._like_quota_window(p_user_id uuid)
RETURNS TABLE (
  period_index integer,
  window_start timestamptz,
  window_end timestamptz,
  like_limit integer,
  is_first_24h boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_created_at timestamptz;
  v_elapsed_seconds double precision;
  v_period integer;
BEGIN
  SELECT p.created_at INTO v_created_at
  FROM public.profiles p
  WHERE p.id = p_user_id;

  IF v_created_at IS NULL THEN
    SELECT u.created_at INTO v_created_at
    FROM auth.users u
    WHERE u.id = p_user_id;
  END IF;

  v_created_at := COALESCE(v_created_at, now());
  v_elapsed_seconds := GREATEST(0, EXTRACT(EPOCH FROM (now() - v_created_at)));
  v_period := FLOOR(v_elapsed_seconds / 86400.0)::integer;

  RETURN QUERY
  SELECT
    v_period AS period_index,
    v_created_at + make_interval(hours => v_period * 24) AS window_start,
    v_created_at + make_interval(hours => (v_period + 1) * 24) AS window_end,
    CASE WHEN v_period = 0 THEN 25 ELSE 5 END AS like_limit,
    (v_period = 0) AS is_first_24h;
END;
$$;

REVOKE ALL ON FUNCTION public._like_quota_window(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public._like_quota_window(uuid) TO authenticated, service_role;

-- Atomic BEFORE INSERT trigger enforcing rolling 24h quota on public.likes
CREATE OR REPLACE FUNCTION public.enforce_like_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_win record;
  v_existing_count integer;
  v_current_count integer;
BEGIN
  -- 1. Reject self-likes and blocked pairs BEFORE touching quota
  IF NEW.from_user_id = NEW.to_user_id THEN
    RAISE EXCEPTION 'Cannot like yourself' USING ERRCODE = '22023';
  END IF;

  IF public.blocked_pair(NEW.from_user_id, NEW.to_user_id) THEN
    RAISE EXCEPTION 'Cannot like a blocked user' USING ERRCODE = '42501';
  END IF;

  -- 2. Duplicate likes must never consume extra quota
  IF EXISTS (
    SELECT 1
    FROM public.likes l
    WHERE l.from_user_id = NEW.from_user_id
      AND l.to_user_id = NEW.to_user_id
  ) THEN
    RETURN NEW;
  END IF;

  -- 3. Active paid members have unlimited likes
  IF public._has_active_membership(NEW.from_user_id) THEN
    RETURN NEW;
  END IF;

  -- 4. Compute current rolling 24h cycle anchored to account creation
  SELECT * INTO v_win FROM public._like_quota_window(NEW.from_user_id);

  -- Seed row atomically from existing likes already created inside this 24h window
  -- (ensures seamless migration rollout without resetting in-flight windows)
  SELECT COUNT(*)::integer INTO v_existing_count
  FROM public.likes l
  WHERE l.from_user_id = NEW.from_user_id
    AND l.created_at >= v_win.window_start
    AND l.created_at < v_win.window_end;

  INSERT INTO public.like_quota_usage (
    user_id, period_index, window_start, window_end, likes_count, updated_at
  )
  VALUES (
    NEW.from_user_id, v_win.period_index, v_win.window_start, v_win.window_end, v_existing_count, now()
  )
  ON CONFLICT (user_id, period_index) DO NOTHING;

  -- Lock the user's current period row to prevent concurrent burst bypasses
  SELECT likes_count INTO v_current_count
  FROM public.like_quota_usage
  WHERE user_id = NEW.from_user_id
    AND period_index = v_win.period_index
  FOR UPDATE;

  IF v_current_count >= v_win.like_limit THEN
    RAISE EXCEPTION 'DAILY_LIKE_LIMIT_REACHED'
      USING ERRCODE = 'P0001',
            DETAIL = format(
              'Used %s/%s likes in period %s (resets at %s)',
              v_current_count, v_win.like_limit, v_win.period_index, v_win.window_end
            );
  END IF;

  UPDATE public.like_quota_usage
  SET likes_count = likes_count + 1,
      updated_at = now()
  WHERE user_id = NEW.from_user_id
    AND period_index = v_win.period_index;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_like_limit ON public.likes;
CREATE TRIGGER trg_enforce_like_limit
  BEFORE INSERT ON public.likes
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_like_limit();

-- Update get_daily_usage() to return rolling 24h like quota + reset timestamp
CREATE OR REPLACE FUNCTION public.get_daily_usage()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_paid boolean;
  v_win record;
  v_tracked integer;
  v_actual integer;
  v_likes_used integer := 0;
  v_interests_used integer := 0;
  v_today_ist date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_next_ist_midnight timestamptz := (((now() AT TIME ZONE 'Asia/Kolkata')::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata');
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'likes_used', 0,
      'likes_remaining', 25,
      'like_limit', 25,
      'is_first_24h', true,
      'likes_resets_at', now() + interval '24 hours',
      'interests_used', 0,
      'interest_limit', 20,
      'interests_resets_at', v_next_ist_midnight,
      'is_paid', false
    );
  END IF;

  v_is_paid := public._has_active_membership(v_uid);
  SELECT * INTO v_win FROM public._like_quota_window(v_uid);

  SELECT lq.likes_count INTO v_tracked
  FROM public.like_quota_usage lq
  WHERE lq.user_id = v_uid
    AND lq.period_index = v_win.period_index;

  SELECT COUNT(*)::integer INTO v_actual
  FROM public.likes l
  WHERE l.from_user_id = v_uid
    AND l.created_at >= v_win.window_start
    AND l.created_at < v_win.window_end;

  v_likes_used := GREATEST(COALESCE(v_tracked, 0), COALESCE(v_actual, 0));

  IF to_regclass('public.daily_limits') IS NOT NULL THEN
    SELECT COALESCE(dl.interests_count, 0) INTO v_interests_used
    FROM public.daily_limits dl
    WHERE dl.user_id = v_uid
      AND dl.day = v_today_ist;
  END IF;

  RETURN jsonb_build_object(
    'likes_used', v_likes_used,
    'likes_remaining', CASE WHEN v_is_paid THEN 999999 ELSE GREATEST(0, v_win.like_limit - v_likes_used) END,
    'like_limit', v_win.like_limit,
    'is_first_24h', v_win.is_first_24h,
    'likes_resets_at', v_win.window_end,
    'interests_used', COALESCE(v_interests_used, 0),
    'interest_limit', 20,
    'interests_resets_at', v_next_ist_midnight,
    'is_paid', v_is_paid
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_daily_usage() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_daily_usage() TO authenticated;

-- ============================================================================
-- SECTION 8: SERVER-SIDE BOOKING CONFIRMATION VALIDATION (PARTNER + DETAILS)
-- Ensures admin_create_booking requires a valid partner_id, distinct members,
-- non-empty venue, valid schedule, and non-negative amount server-side.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_create_booking(
  p_user_id        uuid,
  p_partner_id     uuid,
  p_experience_id  text,
  p_cafe_id        text DEFAULT NULL::text,
  p_date           text DEFAULT NULL::text,
  p_time           text DEFAULT NULL::text,
  p_venue          text DEFAULT ''::text,
  p_status         text DEFAULT 'confirmed'::text,
  p_amount         integer DEFAULT 0,
  p_payment_status text DEFAULT 'pending'::text
)
RETURNS public.date_bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin_id            uuid := auth.uid();
  v_a                   uuid;
  v_b                   uuid;
  v_exp_id              text := NULLIF(btrim(COALESCE(p_experience_id, '')), '');
  v_cafe_id             text := NULLIF(btrim(COALESCE(p_cafe_id, '')), '');
  v_date                text := btrim(COALESCE(p_date, ''));
  v_time                text := btrim(COALESCE(p_time, ''));
  v_venue               text := NULLIF(btrim(COALESCE(p_venue, '')), '');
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

  IF p_partner_id IS NULL THEN
    RAISE EXCEPTION 'PARTNER_REQUIRED: A valid partnerId is required to confirm a booking.';
  END IF;

  IF p_user_id = p_partner_id THEN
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

  IF NOT EXISTS (SELECT 1 FROM public.experiences WHERE id = v_exp_id) THEN
    RAISE EXCEPTION 'EXPERIENCE_NOT_FOUND: Selected experience does not exist.';
  END IF;

  IF v_cafe_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.cafes WHERE id = v_cafe_id) THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND: Selected café does not exist.';
  END IF;

  IF v_venue IS NULL AND v_cafe_id IS NOT NULL THEN
    SELECT name || ', ' || city INTO v_venue
    FROM public.cafes
    WHERE id = v_cafe_id;
  END IF;

  IF v_venue IS NULL THEN
    RAISE EXCEPTION 'VENUE_REQUIRED: A booking venue is required.';
  END IF;

  INSERT INTO public.date_bookings (
    user_id, partner_id, experience_id, cafe_id,
    date, time, venue, status, amount, payment_status
  ) VALUES (
    p_user_id, p_partner_id, v_exp_id, v_cafe_id,
    v_date, v_time, v_venue, v_status, v_amount, v_payment_status
  )
  RETURNING * INTO v_booking;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id,
    'admin',
    'booking.create',
    'Booking ' || v_booking.id::text || ' at ' || v_booking.venue || ' on ' || v_booking.date
  );

  RETURN v_booking;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_booking(uuid, uuid, text, text, text, text, text, text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_booking(uuid, uuid, text, text, text, text, text, text, integer, text) TO authenticated;

COMMIT;
