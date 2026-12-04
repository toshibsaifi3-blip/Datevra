-- Datevra Migration 043: Pin the booking notification trigger function search_path.
-- Logic is unchanged; pg_catalog is explicitly first and pg_temp is isolated.
BEGIN;
CREATE OR REPLACE FUNCTION public.notify_on_booking()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO public.notifications (user_id, kind, title, body, link)
  SELECT uid, 'booking', 'Your date is confirmed',
         NEW.venue || ' — ' || NEW.date || ' at ' || NEW.time,
         '/app/bookings'
  FROM unnest(ARRAY[NEW.user_id, NEW.partner_id]) AS uid
  WHERE uid IS NOT NULL;
  RETURN NEW;
END;
$function$;
COMMIT;
