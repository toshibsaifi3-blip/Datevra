-- Production security hardening for internal SECURITY DEFINER helpers.
-- These helpers are only called from trusted SECURITY DEFINER routines/triggers.
-- They must not be callable directly by anonymous or authenticated API clients.

REVOKE ALL ON FUNCTION public._like_quota_window(uuid)
  FROM PUBLIC, anon, authenticated;

-- These member-facing RPCs already scope results to auth.uid(); anonymous calls
-- return no useful data and are not part of the public application surface.
REVOKE EXECUTE ON FUNCTION public.get_my_blocked_users()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_blocked_users()
  TO authenticated;

REVOKE EXECUTE ON FUNCTION public.get_received_likes_summary()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_received_likes_summary()
  TO authenticated;
