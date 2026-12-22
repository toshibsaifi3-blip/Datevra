-- ============================================================================
-- DATEVRA MIGRATION 20261222060000 — SERVER-SIDE EDGE FUNCTION RATE LIMITING
-- ============================================================================
-- Adds a private, service-role-only rate-limit counter table in datevra_internal
-- and an atomic SECURITY DEFINER RPC callable strictly by service_role.
-- Safe and idempotent to re-run. Does not alter any existing tables or workflows.

CREATE TABLE IF NOT EXISTS datevra_internal.api_rate_limits (
  bucket            text        NOT NULL CHECK (char_length(bucket) BETWEEN 2 AND 64),
  subject           text        NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 128),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  request_count     integer     NOT NULL DEFAULT 1 CHECK (request_count >= 1),
  PRIMARY KEY (bucket, subject)
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_window_started
  ON datevra_internal.api_rate_limits (window_started_at);

REVOKE ALL ON TABLE datevra_internal.api_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE datevra_internal.api_rate_limits TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.service_check_rate_limit(
  p_bucket         text,
  p_subject        text,
  p_max_requests   integer,
  p_window_seconds integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, datevra_internal, pg_temp
AS $$
DECLARE
  v_bucket      text := left(btrim(coalesce(p_bucket, '')), 64);
  v_subject     text := left(btrim(coalesce(p_subject, '')), 128);
  v_max         integer := greatest(1, least(coalesce(p_max_requests, 60), 10000));
  v_window      integer := greatest(1, least(coalesce(p_window_seconds, 60), 86400));
  v_now         timestamptz := now();
  v_window_iv   interval := make_interval(secs => v_window);
  v_count       integer;
  v_started_at  timestamptz;
  v_allowed     boolean;
  v_retry_after integer := 0;
BEGIN
  IF v_bucket = '' OR v_subject = '' THEN
    RAISE EXCEPTION 'INVALID_RATE_LIMIT_KEY';
  END IF;

  INSERT INTO datevra_internal.api_rate_limits AS rl (
    bucket, subject, window_started_at, request_count
  )
  VALUES (v_bucket, v_subject, v_now, 1)
  ON CONFLICT (bucket, subject) DO UPDATE SET
    window_started_at = CASE
      WHEN rl.window_started_at <= v_now - v_window_iv THEN v_now
      ELSE rl.window_started_at
    END,
    request_count = CASE
      WHEN rl.window_started_at <= v_now - v_window_iv THEN 1
      ELSE rl.request_count + 1
    END
  RETURNING rl.request_count, rl.window_started_at
  INTO v_count, v_started_at;

  -- Opportunistic bounded cleanup of stale windows (>24h old)
  IF random() < 0.02 THEN
    DELETE FROM datevra_internal.api_rate_limits
    WHERE (bucket, subject) IN (
      SELECT bucket, subject
      FROM datevra_internal.api_rate_limits
      WHERE window_started_at < v_now - interval '24 hours'
      LIMIT 200
    );
  END IF;

  v_allowed := v_count <= v_max;
  IF NOT v_allowed THEN
    v_retry_after := greatest(
      1,
      ceil(extract(epoch FROM ((v_started_at + v_window_iv) - v_now)))::integer
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', v_allowed,
    'remaining', greatest(0, v_max - v_count),
    'retry_after_seconds', v_retry_after
  );
END;
$$;

REVOKE ALL ON FUNCTION public.service_check_rate_limit(text, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_check_rate_limit(text, text, integer, integer)
  TO service_role;
