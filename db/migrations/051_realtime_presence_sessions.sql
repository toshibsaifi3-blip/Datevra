-- ============================================================================
-- DATEVRA MIGRATION 051 — REAL-TIME SESSION-AWARE ONLINE PRESENCE
-- ============================================================================
-- DO NOT EXECUTE AUTOMATICALLY ON PRODUCTION WITHOUT REVIEW & BACKUP.
--
-- Purpose:
--   Replaces long 15-minute implicit presence with strict multi-tab /
--   multi-device session tracking and a 55-second server-side expiry window:
--     1. Creates public.user_presence_sessions keyed by (user_id, session_id).
--     2. Enforces least-privilege RLS so members can never read or spoof
--        another user's presence session IDs.
--     3. Adds SECURITY DEFINER RPCs:
--          - public.presence_heartbeat(p_session_id text)
--          - public.presence_leave(p_session_id text)
--        Both derive caller identity strictly from auth.uid() (never trusting
--        any client-supplied user_id) and update public.profiles.last_active
--        atomically while preserving profiles.online ("Show me as online" privacy).
--     4. On presence_leave, profiles.last_active is backdated past the 55s
--        expiry window ONLY when zero other active sessions exist for the user
--        within the last 55 seconds — keeping multi-tab and multi-device users
--        online until their last active session becomes inactive or logs out.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. SESSION TABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_presence_sessions (
  user_id      uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  session_id   text        NOT NULL CHECK (char_length(session_id) BETWEEN 8 AND 128),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, session_id)
);

CREATE INDEX IF NOT EXISTS idx_user_presence_sessions_user_last_seen
  ON public.user_presence_sessions (user_id, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_presence_sessions_last_seen
  ON public.user_presence_sessions (last_seen_at);

COMMENT ON TABLE public.user_presence_sessions IS
  'Ephemeral active browser tab / device heartbeats for real-time Datevra online presence (55s expiry window).';

-- ----------------------------------------------------------------------------
-- 2. LEAST-PRIVILEGE RLS
-- ----------------------------------------------------------------------------
ALTER TABLE public.user_presence_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "presence_sessions_select_own_or_admin" ON public.user_presence_sessions;
DROP POLICY IF EXISTS "presence_sessions_insert_own" ON public.user_presence_sessions;
DROP POLICY IF EXISTS "presence_sessions_update_own" ON public.user_presence_sessions;
DROP POLICY IF EXISTS "presence_sessions_delete_own" ON public.user_presence_sessions;

CREATE POLICY "presence_sessions_select_own_or_admin"
  ON public.user_presence_sessions
  FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.is_admin());

CREATE POLICY "presence_sessions_insert_own"
  ON public.user_presence_sessions
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "presence_sessions_update_own"
  ON public.user_presence_sessions
  FOR UPDATE
  TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY "presence_sessions_delete_own"
  ON public.user_presence_sessions
  FOR DELETE
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ----------------------------------------------------------------------------
-- 3. SECURITY DEFINER RPCS (CALLER IDENTITY DERIVED STRICTLY FROM auth.uid())
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.presence_heartbeat(p_session_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid             uuid := auth.uid();
  v_session         text := nullif(btrim(coalesce(p_session_id, '')), '');
  v_now             timestamptz := now();
  v_active_sessions int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  IF v_session IS NULL OR char_length(v_session) < 8 OR char_length(v_session) > 128 THEN
    RAISE EXCEPTION 'INVALID_SESSION_ID: Presence session ID must be 8..128 characters.';
  END IF;

  INSERT INTO public.user_presence_sessions (user_id, session_id, last_seen_at, created_at)
  VALUES (v_uid, v_session, v_now, v_now)
  ON CONFLICT (user_id, session_id)
  DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at;

  -- Prune stale presence sessions belonging to this user
  DELETE FROM public.user_presence_sessions
  WHERE user_id = v_uid
    AND last_seen_at < v_now - interval '90 seconds';

  -- Refresh verifiable activity timestamp without altering profiles.online privacy setting
  UPDATE public.profiles
  SET last_active = v_now
  WHERE id = v_uid;

  SELECT count(*)::int
  INTO v_active_sessions
  FROM public.user_presence_sessions
  WHERE user_id = v_uid
    AND last_seen_at >= v_now - interval '55 seconds';

  RETURN jsonb_build_object(
    'ok', true,
    'last_seen_at', v_now,
    'active_sessions', v_active_sessions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.presence_heartbeat(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.presence_heartbeat(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.presence_leave(p_session_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid             uuid := auth.uid();
  v_session         text := nullif(btrim(coalesce(p_session_id, '')), '');
  v_now             timestamptz := now();
  v_active_sessions int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  IF v_session IS NULL OR char_length(v_session) < 8 OR char_length(v_session) > 128 THEN
    RAISE EXCEPTION 'INVALID_SESSION_ID: Presence session ID must be 8..128 characters.';
  END IF;

  DELETE FROM public.user_presence_sessions
  WHERE user_id = v_uid
    AND (session_id = v_session OR last_seen_at < v_now - interval '55 seconds');

  SELECT count(*)::int
  INTO v_active_sessions
  FROM public.user_presence_sessions
  WHERE user_id = v_uid
    AND last_seen_at >= v_now - interval '55 seconds';

  -- Only mark the member offline when their LAST active tab/device session ends
  IF v_active_sessions = 0 THEN
    UPDATE public.profiles
    SET last_active = v_now - interval '2 minutes'
    WHERE id = v_uid;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'marked_offline', (v_active_sessions = 0),
    'active_sessions', v_active_sessions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.presence_leave(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.presence_leave(text) TO authenticated;

COMMIT;
