-- Restore Likes-page access without exposing membership checks for arbitrary users.
-- Authenticated callers can only check their own membership; service-role jobs remain supported.
CREATE OR REPLACE FUNCTION public._has_active_membership(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
BEGIN
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_user_id IS DISTINCT FROM auth.uid()
     AND COALESCE(auth.jwt() ->> 'role', '') <> 'service_role' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.subscriptions s
    WHERE s.user_id = p_user_id
      AND s.status = 'active'
      AND (s.expires_at IS NULL OR s.expires_at > now())
  ) OR EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_user_id
      AND p.plan_id IS NOT NULL
      AND (p.plan_expires_at IS NULL OR p.plan_expires_at > now())
  );
END;
$function$;

REVOKE ALL ON FUNCTION public._has_active_membership(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._has_active_membership(uuid) TO authenticated, service_role;

-- Preserve the user's requested show time separately from the admin-issued show time.
ALTER TABLE public.movie_ticket_requests
  ADD COLUMN IF NOT EXISTS requested_show_time time without time zone;

COMMENT ON COLUMN public.movie_ticket_requests.requested_show_time
  IS 'Member-selected preferred show time for the KING movie ticket request.';
