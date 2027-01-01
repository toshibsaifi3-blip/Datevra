-- Decide at the time of a genuine like. The sender is the signed-in user,
-- so the caller-only _has_active_membership RPC cannot check the recipient.
-- Keep the recipient lookup inside this trigger and leave RPC access unchanged.
CREATE OR REPLACE FUNCTION public.notify_on_like()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  recipient_paid boolean;
BEGIN
  IF NEW.from_user_id = NEW.to_user_id
     OR public.blocked_pair(NEW.from_user_id, NEW.to_user_id) THEN
    RETURN NEW;
  END IF;

  recipient_paid := EXISTS (
    SELECT 1 FROM public.subscriptions s
    WHERE s.user_id = NEW.to_user_id AND s.status = 'active'
      AND (s.expires_at IS NULL OR s.expires_at > now())
  ) OR EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = NEW.to_user_id AND p.plan_id IS NOT NULL
      AND (p.plan_expires_at IS NULL OR p.plan_expires_at > now())
  );

  -- The website adds the pricing link only for currently locked, pending likes.
  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    NEW.to_user_id, 'like',
    CASE WHEN recipient_paid THEN 'Someone is waiting for you'
         ELSE 'Someone liked your profile' END,
    CASE WHEN recipient_paid THEN 'View your likes.'
         ELSE 'Upgrade to see who liked you.' END,
    '/likes'
  );
  RETURN NEW;
END;
$function$;
