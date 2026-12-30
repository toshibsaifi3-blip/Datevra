-- Keep the event and its payment reference. The actual pass stays in its own table.
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION datevra_internal.mask_activity_passcodes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.detail := regexp_replace(
    NEW.detail, '\mMEM-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\M', '[redacted]', 'gi'
  );
  -- Public member numbers also start with DVR-. Only mask a labelled pass.
  NEW.detail := regexp_replace(
    NEW.detail, '(\mcomplimentary pass[[:space:]]+)DVR-[A-Z0-9]{6}\M', '\1[redacted]', 'gi'
  );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION datevra_internal.mask_activity_passcodes() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER mask_activity_passcodes
BEFORE INSERT ON public.activity_logs
FOR EACH ROW
WHEN (NEW.detail IS NOT NULL AND (
  starts_with(NEW.action, 'membership_pass.') OR NEW.action IN ('pass.create', 'pass.revoke')
))
EXECUTE FUNCTION datevra_internal.mask_activity_passcodes();
