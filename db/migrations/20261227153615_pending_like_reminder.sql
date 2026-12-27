-- Keep at most one in-app reminder per member. Immediate like alerts stay unchanged.
CREATE UNIQUE INDEX notifications_pending_like_reminder_idx
  ON public.notifications(user_id)
  WHERE kind = 'like' AND link = '/likes?reminder=pending';

CREATE FUNCTION datevra_internal.refresh_pending_like_reminders()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  -- The cron role has no member session. Check both membership sources directly.
  WITH eligible AS MATERIALIZED (
    SELECT DISTINCT l.to_user_id AS user_id
    FROM public.likes l
    JOIN public.profiles recipient ON recipient.id = l.to_user_id
    JOIN public.profiles sender ON sender.id = l.from_user_id
    WHERE l.created_at <= now() - interval '96 hours'
      AND l.from_user_id <> l.to_user_id
      AND NOT coalesce(recipient.is_admin, false)
      AND NOT coalesce(sender.is_admin, false)
      AND (recipient.plan_id IS NULL OR recipient.plan_expires_at <= now())
      AND NOT EXISTS (
        SELECT 1 FROM public.subscriptions s
        WHERE s.user_id = recipient.id AND s.status = 'active'
          AND (s.expires_at IS NULL OR s.expires_at > now())
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.blocks b
        WHERE (b.blocker_id = l.from_user_id AND b.blocked_id = l.to_user_id)
           OR (b.blocker_id = l.to_user_id AND b.blocked_id = l.from_user_id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.matches m
        WHERE (m.user_a = l.from_user_id AND m.user_b = l.to_user_id)
           OR (m.user_b = l.from_user_id AND m.user_a = l.to_user_id)
      )
  ), retire AS (
    UPDATE public.notifications n SET read = true
    WHERE n.kind = 'like' AND n.link = '/likes?reminder=pending' AND NOT n.read
      AND NOT EXISTS (SELECT 1 FROM eligible e WHERE e.user_id = n.user_id)
  )
  INSERT INTO public.notifications AS n (user_id,kind,title,body,link,read,created_at)
  SELECT e.user_id, 'like', '* Someone liked your profile',
         'Reminder — you have a pending like. Upgrade to see who liked you.',
         '/likes?reminder=pending', false, now()
  FROM eligible e
  WHERE NOT EXISTS (
    SELECT 1 FROM public.notifications r
    WHERE r.user_id = e.user_id AND r.kind = 'like' AND r.link = '/likes?reminder=pending'
      AND r.created_at > now() - interval '96 hours'
  )
  ON CONFLICT (user_id) WHERE kind = 'like' AND link = '/likes?reminder=pending'
  DO UPDATE SET read = false, created_at = excluded.created_at, title = excluded.title, body = excluded.body
    WHERE n.created_at <= now() - interval '96 hours';
END;
$fn$;
REVOKE ALL ON FUNCTION datevra_internal.refresh_pending_like_reminders()
  FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule('datevra-pending-like-reminders', '17 * * * *',
                     'SELECT datevra_internal.refresh_pending_like_reminders()');
