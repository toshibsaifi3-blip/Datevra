-- ============================================================================
-- DATEVRA MIGRATION 054 — ADMIN-ONLY LIVE WEBSITE VISITOR COUNT
-- ============================================================================
-- DO NOT EXECUTE AUTOMATICALLY ON PRODUCTION WITHOUT REVIEW & BACKUP.
--
-- Purpose:
--   Adds privacy-preserving, real-time live website visitor counting for BOTH
--   anonymous/logged-out visitors AND logged-in members browsing any page:
--     1. Creates public.visitor_presence_sessions keyed by (visitor_id, session_id).
--        Stores zero PII (no IP, user-agent, user_id, email, phone, URL, or referrer).
--        Direct table access is REVOKED from PUBLIC, anon, and authenticated.
--     2. Creates single-row public.live_visitor_counter_state (id = 1) holding
--        ONLY anonymous aggregate counts (total, members, guests, updated_at).
--        RLS restricts SELECT strictly to authorized admins via public.is_admin().
--        Published to supabase_realtime so Admin Overview & Analytics update
--        automatically without refreshing (and never broadcast identities).
--     3. Adds SECURITY DEFINER RPCs:
--          - public.visitor_presence_heartbeat(p_visitor_id text, p_session_id text)
--          - public.visitor_presence_leave(p_visitor_id text, p_session_id text)
--            Both callable by anon and authenticated; return only {"ok": true}
--            so non-admins never receive live visitor counts or identities.
--            Authentication status is derived strictly server-side from auth.uid().
--          - public.admin_get_live_visitor_stats()
--            Callable strictly by authenticated admins (public.is_admin()).
--            Reconciles expired sessions (>55s), refreshes the summary row if
--            needed, and returns anonymous aggregate counts only.
--     4. Preserves existing migration 051 logged-in member presence intact.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. PRIVATE EPHEMERAL VISITOR SESSIONS (NO PII, NO DIRECT CLIENT ACCESS)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.visitor_presence_sessions (
  visitor_id       text        NOT NULL CHECK (
                                 char_length(visitor_id) BETWEEN 16 AND 128
                                 AND visitor_id ~ '^[A-Za-z0-9_-]+$'
                               ),
  session_id       text        NOT NULL CHECK (
                                 char_length(session_id) BETWEEN 8 AND 128
                                 AND session_id ~ '^[A-Za-z0-9_-]+$'
                               ),
  is_authenticated boolean     NOT NULL DEFAULT false,
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visitor_id, session_id)
);

CREATE INDEX IF NOT EXISTS idx_visitor_presence_sessions_last_seen
  ON public.visitor_presence_sessions (last_seen_at);

COMMENT ON TABLE public.visitor_presence_sessions IS
  'Ephemeral anonymous visitor/tab heartbeats for Datevra admin-only live visitor counting (55s expiry window, zero PII).';

ALTER TABLE public.visitor_presence_sessions ENABLE ROW LEVEL SECURITY;

-- Zero direct table access for clients; only SECURITY DEFINER RPCs interact with rows.
REVOKE ALL ON TABLE public.visitor_presence_sessions FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. ADMIN-ONLY SINGLE-ROW AGGREGATE COUNTER (REALTIME TARGET)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.live_visitor_counter_state (
  id              integer     PRIMARY KEY CHECK (id = 1),
  total_visitors  integer     NOT NULL DEFAULT 0 CHECK (total_visitors >= 0),
  member_visitors integer     NOT NULL DEFAULT 0 CHECK (member_visitors >= 0),
  guest_visitors  integer     NOT NULL DEFAULT 0 CHECK (guest_visitors >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (total_visitors = member_visitors + guest_visitors)
);

INSERT INTO public.live_visitor_counter_state (id, total_visitors, member_visitors, guest_visitors, updated_at)
VALUES (1, 0, 0, 0, now())
ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE public.live_visitor_counter_state IS
  'Single-row anonymous aggregate live visitor counter readable exclusively by authorized admins for real-time updates.';

ALTER TABLE public.live_visitor_counter_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.live_visitor_counter_state FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.live_visitor_counter_state TO authenticated;

DROP POLICY IF EXISTS "live_visitor_counter_state_select_admin" ON public.live_visitor_counter_state;
CREATE POLICY "live_visitor_counter_state_select_admin"
  ON public.live_visitor_counter_state
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Ensure Realtime publication broadcasts aggregate counter changes to authorized admins.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1
       FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'live_visitor_counter_state'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.live_visitor_counter_state;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. INTERNAL AGGREGATE SYNC HELPER (NOT CALLABLE BY CLIENTS)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._refresh_live_visitor_counter_state(
  p_now timestamptz DEFAULT now(),
  p_prune_expired boolean DEFAULT true
)
RETURNS TABLE (
  total_visitors  integer,
  member_visitors integer,
  guest_visitors  integer,
  updated_at      timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_total   integer := 0;
  v_members integer := 0;
  v_guests  integer := 0;
  v_cutoff  timestamptz := p_now - interval '55 seconds';
  v_prune   timestamptz := p_now - interval '90 seconds';
  v_updated timestamptz := p_now;
BEGIN
  IF p_prune_expired THEN
    DELETE FROM public.visitor_presence_sessions
    WHERE ctid IN (
      SELECT ctid
      FROM public.visitor_presence_sessions
      WHERE last_seen_at < v_prune
      LIMIT 500
    );
  END IF;

  -- Deduplicate multiple tabs sharing the same visitor_id; if any active tab is signed in,
  -- classify that unique visitor once as a member so members + guests always equals total.
  WITH active_visitors AS (
    SELECT
      vps.visitor_id,
      bool_or(vps.is_authenticated) AS is_member
    FROM public.visitor_presence_sessions vps
    WHERE vps.last_seen_at >= v_cutoff
    GROUP BY vps.visitor_id
  )
  SELECT
    count(*)::int,
    count(*) FILTER (WHERE is_member)::int,
    count(*) FILTER (WHERE NOT is_member)::int
  INTO v_total, v_members, v_guests
  FROM active_visitors;

  -- Update the single summary row only when counts actually change (reduces lock/Realtime churn).
  UPDATE public.live_visitor_counter_state AS s
  SET total_visitors  = v_total,
      member_visitors = v_members,
      guest_visitors  = v_guests,
      updated_at      = p_now
  WHERE s.id = 1
    AND (
      s.total_visitors IS DISTINCT FROM v_total
      OR s.member_visitors IS DISTINCT FROM v_members
      OR s.guest_visitors IS DISTINCT FROM v_guests
    )
  RETURNING s.updated_at INTO v_updated;

  IF v_updated IS NULL THEN
    SELECT s.updated_at
    INTO v_updated
    FROM public.live_visitor_counter_state s
    WHERE s.id = 1;
    v_updated := coalesce(v_updated, p_now);
  END IF;

  RETURN QUERY SELECT v_total, v_members, v_guests, v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public._refresh_live_visitor_counter_state(timestamptz, boolean) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4. VISITOR HEARTBEAT & LEAVE RPCS (ANON + AUTHENTICATED, RETURN {"ok": true})
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.visitor_presence_heartbeat(
  p_visitor_id text,
  p_session_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_visitor       text := nullif(btrim(coalesce(p_visitor_id, '')), '');
  v_session       text := nullif(btrim(coalesce(p_session_id, '')), '');
  v_is_auth       boolean := (auth.uid() IS NOT NULL);
  v_now           timestamptz := now();
  v_prev_auth     boolean := NULL;
  v_prev_seen     timestamptz := NULL;
  v_should_sync   boolean := false;
BEGIN
  IF v_visitor IS NULL
     OR char_length(v_visitor) < 16
     OR char_length(v_visitor) > 128
     OR v_visitor !~ '^[A-Za-z0-9_-]+$' THEN
    RAISE EXCEPTION 'INVALID_VISITOR_ID: Visitor session ID must be 16..128 URL-safe characters.';
  END IF;

  IF v_session IS NULL
     OR char_length(v_session) < 8
     OR char_length(v_session) > 128
     OR v_session !~ '^[A-Za-z0-9_-]+$' THEN
    RAISE EXCEPTION 'INVALID_SESSION_ID: Tab session ID must be 8..128 URL-safe characters.';
  END IF;

  SELECT vps.is_authenticated, vps.last_seen_at
  INTO v_prev_auth, v_prev_seen
  FROM public.visitor_presence_sessions vps
  WHERE vps.visitor_id = v_visitor
    AND vps.session_id = v_session;

  INSERT INTO public.visitor_presence_sessions (
    visitor_id,
    session_id,
    is_authenticated,
    last_seen_at,
    created_at
  )
  VALUES (v_visitor, v_session, v_is_auth, v_now, v_now)
  ON CONFLICT (visitor_id, session_id)
  DO UPDATE SET
    is_authenticated = EXCLUDED.is_authenticated,
    last_seen_at     = EXCLUDED.last_seen_at;

  -- Recalculate aggregate counts on arrival, auth state change, expiry recovery,
  -- or periodically when the summary row is stale (> 10s) to evict crashed sessions.
  v_should_sync := (
    v_prev_seen IS NULL
    OR v_prev_auth IS DISTINCT FROM v_is_auth
    OR v_prev_seen < v_now - interval '55 seconds'
    OR EXISTS (
      SELECT 1
      FROM public.live_visitor_counter_state s
      WHERE s.id = 1
        AND s.updated_at < v_now - interval '10 seconds'
    )
  );

  IF v_should_sync THEN
    PERFORM public._refresh_live_visitor_counter_state(v_now, true);
  END IF;

  -- Return strictly minimal acknowledgement — never expose live counts to non-admins.
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.visitor_presence_heartbeat(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.visitor_presence_heartbeat(text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.visitor_presence_leave(
  p_visitor_id text,
  p_session_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_visitor text := nullif(btrim(coalesce(p_visitor_id, '')), '');
  v_session text := nullif(btrim(coalesce(p_session_id, '')), '');
  v_now     timestamptz := now();
  v_deleted integer := 0;
BEGIN
  IF v_visitor IS NULL
     OR char_length(v_visitor) < 16
     OR char_length(v_visitor) > 128
     OR v_visitor !~ '^[A-Za-z0-9_-]+$' THEN
    RAISE EXCEPTION 'INVALID_VISITOR_ID: Visitor session ID must be 16..128 URL-safe characters.';
  END IF;

  IF v_session IS NULL
     OR char_length(v_session) < 8
     OR char_length(v_session) > 128
     OR v_session !~ '^[A-Za-z0-9_-]+$' THEN
    RAISE EXCEPTION 'INVALID_SESSION_ID: Tab session ID must be 8..128 URL-safe characters.';
  END IF;

  DELETE FROM public.visitor_presence_sessions
  WHERE visitor_id = v_visitor
    AND session_id = v_session;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  IF v_deleted > 0 THEN
    PERFORM public._refresh_live_visitor_counter_state(v_now, true);
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.visitor_presence_leave(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.visitor_presence_leave(text, text) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. ADMIN-ONLY LIVE VISITOR STATS RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_live_visitor_stats()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_row record;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED: Authorized admin access required.';
  END IF;

  SELECT *
  INTO v_row
  FROM public._refresh_live_visitor_counter_state(v_now, true);

  RETURN jsonb_build_object(
    'total', coalesce(v_row.total_visitors, 0),
    'members', coalesce(v_row.member_visitors, 0),
    'guests', coalesce(v_row.guest_visitors, 0),
    'windowSeconds', 55,
    'updatedAt', coalesce(v_row.updated_at, v_now)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_live_visitor_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_live_visitor_stats() TO authenticated;

COMMIT;
