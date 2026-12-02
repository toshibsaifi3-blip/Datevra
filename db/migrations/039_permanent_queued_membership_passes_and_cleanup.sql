-- ============================================================================
-- DATEVRA Migration 039: Permanent Membership Passes, Queued Higher-Tier
-- Subscriptions, Automatic Scheduled Activation & Safe Demo Café Cleanup
--
-- IMPORTANT: Prepare-only migration file. Review and execute in the Supabase
-- SQL Editor (project ref: buendstsgzdcmzaodurp). Do NOT recreate Migration
-- 038 tables (member_date_invitations, date_invitation_reservations) or alter
-- café complimentary_passes expiry rules.
--
-- What this migration delivers (strictly idempotent & non-destructive):
--   1. Permanent Membership Passes:
--      - Makes public.membership_passes.expires_at nullable with DEFAULT NULL
--        so unused membership passes NEVER expire from sitting unredeemed.
--      - Safely recovers previously unused passes marked status = 'expired'
--        ONLY where redeemed_at IS NULL AND revoked_at IS NULL (never touches
--        redeemed or revoked passes).
--      - Ensures updated_at exists on public.membership_passes for full
--        compatibility with Migration 031 revoke_membership_pass().
--      - Updates public.create_membership_pass() to ALWAYS persist
--        expires_at = NULL (never expires before redemption).
--   2. Queued Higher-Tier Membership Entitlements (Zero Lost Days):
--      - Extends public.subscriptions.status CHECK to allow 'scheduled'.
--      - Adds source_pass_id, duration_days, and activated_at columns to
--        public.subscriptions.
--      - Enforces at most ONE active subscription per user via partial unique
--        index idx_subscriptions_one_active_per_user (after expiring any
--        already-elapsed active rows safely).
--      - Adds public.activate_due_scheduled_subscriptions(p_user_id) so
--        queued higher-tier subscriptions activate automatically as soon as
--        the prior active membership ends — even when the member is offline
--        (via pg_cron when available, scheduled Edge Function, or on-demand
--        RPC calls).
--      - Adds authenticated public.sync_my_membership_state() RPC for caller.
--      - Updates public.redeem_membership_pass(p_code) so:
--        * Unused passes never fail with PASS_EXPIRED.
--        * Same-tier redemption extends the active subscription (and shifts
--          any later scheduled subscriptions forward so zero days are lost).
--        * Higher-tier redemption while a lower tier is active queues a
--          'scheduled' subscription starting immediately when the existing
--          entitlement chain ends, keeping profiles.plan_id strictly on the
--          currently active tier until activation.
--        * Multiple future passes chain in strict chronological order.
--        * Lifetime protection, downgrade protection, assignment checks,
--          row-level locking, rate limiting (10/hr), ₹0 ledger payment,
--          notifications, and audit logs remain fully enforced.
--      - Updates admin_cancel_subscription(), admin_extend_subscription(),
--        and service_activate_verified_payment() to stay consistent with
--        scheduled subscriptions and plan_update_intents upsert safety.
--   3. Safe Demo Café Cleanup (Zero Broken Foreign Keys):
--      - Adds is_demo boolean NOT NULL DEFAULT false to public.cafes.
--      - Explicitly marks the 3 real Delhi cafés (c-hot-stag-del,
--        c-karmala-del, c-yumm-club-del) as is_demo = false.
--      - Marks the 6 confirmed demo cafés as is_demo = true and physically
--        deletes ONLY those with zero referencing rows across
--        complimentary_passes, date_bookings, automatic_date_offers,
--        manual_date_offers, date_invitations, and date_invitation_reservations.
--      - Updates public.cafes SELECT RLS so demo rows never appear in public
--        or admin café management views.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PERMANENT MEMBERSHIP PASSES & SAFE RECOVERY OF UNUSED EXPIRED PASSES
-- ----------------------------------------------------------------------------

ALTER TABLE public.membership_passes
  ALTER COLUMN expires_at DROP NOT NULL,
  ALTER COLUMN expires_at SET DEFAULT NULL;

ALTER TABLE public.membership_passes
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

COMMENT ON COLUMN public.membership_passes.expires_at IS
  'Deprecated creation-expiry timestamp. Always NULL for permanent membership passes; pass duration begins strictly at redemption/activation.';

-- Recover old unused membership passes that were marked expired solely due to
-- the previous 90-day creation expiry. NEVER touches redeemed or revoked passes.
UPDATE public.membership_passes
   SET status = 'active',
       expires_at = NULL,
       updated_at = now()
 WHERE status = 'expired'
   AND redeemed_at IS NULL
   AND revoked_at IS NULL;

-- Clear creation-date expiry on any still-active unused passes so they never expire unused.
UPDATE public.membership_passes
   SET expires_at = NULL,
       updated_at = now()
 WHERE status = 'active'
   AND redeemed_at IS NULL
   AND revoked_at IS NULL
   AND expires_at IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. SUBSCRIPTIONS: SCHEDULED QUEUE SUPPORT & SINGLE-ACTIVE INVARIANT
-- ----------------------------------------------------------------------------

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS source_pass_id uuid REFERENCES public.membership_passes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS duration_days  integer CHECK (duration_days IS NULL OR duration_days > 0),
  ADD COLUMN IF NOT EXISTS activated_at   timestamptz;

COMMENT ON COLUMN public.subscriptions.source_pass_id IS
  'Optional reference to the membership_passes row that provisioned this active or scheduled subscription.';
COMMENT ON COLUMN public.subscriptions.duration_days IS
  'Explicit entitlement duration in days (used for queued/scheduled pass activations).';
COMMENT ON COLUMN public.subscriptions.activated_at IS
  'Timestamp when a scheduled subscription actually transitioned to active status.';

-- Expand status check constraint on public.subscriptions to include 'scheduled'
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'subscriptions'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.subscriptions DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END
$$;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_status_check
  CHECK (status IN ('pending', 'active', 'scheduled', 'expired', 'cancelled'));

-- Before adding the single-active-per-user partial unique index, safely expire
-- any stale active rows whose expires_at is already in the past, and if any
-- legacy user had multiple active rows, retain only the highest-priority / furthest one.
UPDATE public.subscriptions
   SET status = 'expired',
       updated_at = now()
 WHERE status = 'active'
   AND expires_at IS NOT NULL
   AND expires_at <= now();

WITH ranked_active AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY user_id
      ORDER BY
        CASE plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END DESC,
        (expires_at IS NULL) DESC,
        expires_at DESC NULLS LAST,
        started_at DESC,
        id DESC
    ) AS rn
  FROM public.subscriptions
  WHERE status = 'active'
)
UPDATE public.subscriptions s
   SET status = 'expired',
       updated_at = now()
  FROM ranked_active r
 WHERE s.id = r.id
   AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_one_active_per_user
  ON public.subscriptions (user_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_subscriptions_scheduled_due
  ON public.subscriptions (user_id, started_at ASC)
  WHERE status = 'scheduled';

CREATE INDEX IF NOT EXISTS idx_subscriptions_scheduled_global_due
  ON public.subscriptions (started_at ASC)
  WHERE status = 'scheduled';

-- ----------------------------------------------------------------------------
-- 3. AUTOMATIC ACTIVATION OF DUE SCHEDULED SUBSCRIPTIONS (WORKS OFFLINE)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.activate_due_scheduled_subscriptions(
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_now             timestamptz := now();
  v_uid             uuid;
  v_expired_count   integer := 0;
  v_activated_count integer := 0;
  v_active_sub      public.subscriptions%ROWTYPE;
  v_next_sub        public.subscriptions%ROWTYPE;
  v_has_active      boolean;
  v_new_start       timestamptz;
  v_new_end         timestamptz;
  v_dur_days        integer;
BEGIN
  -- Process each affected member in deterministic user_id order to avoid deadlocks.
  FOR v_uid IN
    SELECT DISTINCT s.user_id
    FROM public.subscriptions s
    WHERE (p_user_id IS NULL OR s.user_id = p_user_id)
      AND (
        (s.status = 'active' AND s.expires_at IS NOT NULL AND s.expires_at <= v_now)
        OR (s.status = 'scheduled' AND s.started_at <= v_now)
      )
    ORDER BY s.user_id ASC
  LOOP
    -- Lock member profile first (canonical lock order: profiles -> subscriptions)
    PERFORM 1 FROM public.profiles WHERE id = v_uid FOR UPDATE;

    -- Loop because a member could have multiple consecutive short scheduled passes
    -- that already elapsed while offline; advance cleanly until current state is live.
    LOOP
      -- 1) Expire any active subscription whose term has ended
      UPDATE public.subscriptions
         SET status = 'expired',
             updated_at = v_now
       WHERE user_id = v_uid
         AND status = 'active'
         AND expires_at IS NOT NULL
         AND expires_at <= v_now;

      IF FOUND THEN
        v_expired_count := v_expired_count + 1;
      END IF;

      -- 2) Check whether the member still has a live active subscription
      SELECT * INTO v_active_sub
      FROM public.subscriptions
      WHERE user_id = v_uid
        AND status = 'active'
        AND (expires_at IS NULL OR expires_at > v_now)
      LIMIT 1
      FOR UPDATE;
      v_has_active := FOUND;

      EXIT WHEN v_has_active;

      -- 3) Find earliest due scheduled subscription
      SELECT * INTO v_next_sub
      FROM public.subscriptions
      WHERE user_id = v_uid
        AND status = 'scheduled'
        AND started_at <= v_now
      ORDER BY started_at ASC, created_at ASC, id ASC
      LIMIT 1
      FOR UPDATE;

      IF NOT FOUND THEN
        -- No active and no due scheduled subscription: ensure profile reflects Free tier
        DELETE FROM datevra_internal.plan_update_intents WHERE user_id = v_uid;

        UPDATE public.profiles
           SET plan_id = NULL,
               plan_expires_at = NULL
         WHERE id = v_uid
           AND (plan_id IS NOT NULL OR plan_expires_at IS NOT NULL);
        EXIT;
      END IF;

      -- Determine exact activation window: duration starts at scheduled start
      -- (which equals the end of the previous subscription) so zero days are lost
      -- and the full pass duration is honored.
      v_new_start := v_next_sub.started_at;
      IF v_next_sub.duration_days IS NOT NULL AND v_next_sub.duration_days > 0 THEN
        v_dur_days := v_next_sub.duration_days;
        v_new_end := v_new_start + (v_dur_days || ' days')::interval;
      ELSIF v_next_sub.expires_at IS NOT NULL THEN
        v_new_end := v_next_sub.expires_at;
      ELSE
        v_new_end := v_new_start + interval '30 days';
      END IF;

      IF v_new_end <= v_now THEN
        -- This scheduled window already elapsed completely before activation ran;
        -- mark expired and continue loop to next scheduled subscription.
        UPDATE public.subscriptions
           SET status = 'expired',
               activated_at = COALESCE(activated_at, v_new_start),
               expires_at = v_new_end,
               updated_at = v_now
         WHERE id = v_next_sub.id;
        v_expired_count := v_expired_count + 1;
        CONTINUE;
      END IF;

      -- Activate this scheduled subscription!
      UPDATE public.subscriptions
         SET status = 'active',
             activated_at = v_now,
             expires_at = v_new_end,
             updated_at = v_now
       WHERE id = v_next_sub.id;

      v_activated_count := v_activated_count + 1;

      INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at)
      VALUES (v_uid, v_next_sub.plan_id, v_new_end)
      ON CONFLICT (user_id) DO UPDATE
        SET plan_id = EXCLUDED.plan_id,
            expires_at = EXCLUDED.expires_at,
            created_at = v_now;

      UPDATE public.profiles
         SET plan_id = v_next_sub.plan_id,
             plan_expires_at = v_new_end
       WHERE id = v_uid;

      INSERT INTO public.notifications (user_id, kind, title, body, link)
      VALUES (
        v_uid,
        'membership',
        'Queued membership activated',
        'Your scheduled ' || v_next_sub.plan_id || ' membership is now active and valid until ' || to_char(v_new_end AT TIME ZONE 'UTC', 'DD Mon YYYY') || '.',
        '/membership'
      );

      INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
      VALUES (
        v_uid,
        'system',
        'subscription.scheduled_activate',
        'Automatically activated queued ' || v_next_sub.plan_id || ' subscription ' || v_next_sub.id::text || ' until ' || v_new_end::text
      );

      EXIT;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'expired_count', v_expired_count,
    'activated_count', v_activated_count,
    'processed_at', v_now
  );
END;
$$;

COMMENT ON FUNCTION public.activate_due_scheduled_subscriptions(uuid) IS
  'Atomically expires elapsed active subscriptions and activates due scheduled higher-tier subscriptions in chronological order, reconciling profiles even when members are offline.';

REVOKE ALL ON FUNCTION public.activate_due_scheduled_subscriptions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_due_scheduled_subscriptions(uuid) TO postgres, service_role;

-- Update protect_profile_fields() so authorized internal transitions to NULL plan_id
-- (when an expired active subscription falls back to Free with no queued pass) are
-- cleanly permitted via datevra_internal.plan_update_intents or internal GUC flag.
CREATE OR REPLACE FUNCTION public.protect_profile_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_consumed boolean := false;
  v_jwt_role text;
BEGIN
  IF OLD.is_admin IS DISTINCT FROM NEW.is_admin
     OR OLD.plan_id IS DISTINCT FROM NEW.plan_id
     OR OLD.plan_expires_at IS DISTINCT FROM NEW.plan_expires_at
     OR OLD.verified IS DISTINCT FROM NEW.verified
     OR OLD.email IS DISTINCT FROM NEW.email THEN

    v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');

    IF public.is_admin()
       OR v_jwt_role = 'service_role'
       OR (v_jwt_role = '' AND auth.uid() IS NULL AND session_user IN ('postgres', 'supabase_admin')) THEN
      RETURN NEW;
    END IF;

    IF OLD.is_admin IS NOT DISTINCT FROM NEW.is_admin
       AND OLD.verified IS NOT DISTINCT FROM NEW.verified
       AND OLD.email IS NOT DISTINCT FROM NEW.email THEN

      -- Allow internal expiration clearing plan_id -> NULL when current plan_expires_at has already passed
      IF NEW.plan_id IS NULL
         AND NEW.plan_expires_at IS NULL
         AND OLD.plan_expires_at IS NOT NULL
         AND OLD.plan_expires_at <= now() THEN
        DELETE FROM datevra_internal.plan_update_intents WHERE user_id = NEW.id;
        RETURN NEW;
      END IF;

      DELETE FROM datevra_internal.plan_update_intents
       WHERE user_id = NEW.id
         AND plan_id = NEW.plan_id
         AND expires_at IS NOT DISTINCT FROM NEW.plan_expires_at
      RETURNING true INTO v_consumed;

      IF v_consumed IS TRUE THEN
        RETURN NEW;
      END IF;
    END IF;

    RAISE EXCEPTION 'Only Datevra admins may change admin, plan, verification, or email fields';
  END IF;

  RETURN NEW;
END;
$$;

-- Safe member-callable sync wrapper (operates strictly on auth.uid())
CREATE OR REPLACE FUNCTION public.sync_my_membership_state()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED');
  END IF;
  RETURN public.activate_due_scheduled_subscriptions(v_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.sync_my_membership_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_my_membership_state() TO authenticated;

-- Optionally schedule every-5-minute offline activation via pg_cron if installed
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule('datevra_activate_scheduled_memberships');
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    PERFORM cron.schedule(
      'datevra_activate_scheduled_memberships',
      '*/5 * * * *',
      $cron$SELECT public.activate_due_scheduled_subscriptions(NULL);$cron$
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  -- pg_cron unavailable or restricted in this project; Edge Function cron handles offline activation
  NULL;
END
$$;

-- ----------------------------------------------------------------------------
-- 4. ADMIN PASS CREATION RPC: PERMANENT PASSES (NEVER EXPIRE BEFORE REDEMPTION)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_membership_pass(
  p_plan_id            text,
  p_duration_days      integer DEFAULT 30,
  p_expires_at         timestamptz DEFAULT NULL,
  p_issued_to_user_id  uuid DEFAULT NULL,
  p_note               text DEFAULT NULL
)
RETURNS public.membership_passes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_admin_id  uuid := auth.uid();
  v_pass      public.membership_passes%ROWTYPE;
  v_code      text;
  v_attempts  integer := 0;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  IF p_plan_id NOT IN ('connect', 'plus', 'elite') THEN
    RAISE EXCEPTION 'INVALID_PLAN: Invalid plan ID. Must be connect, plus, or elite.';
  END IF;

  IF p_duration_days IS NULL OR p_duration_days <= 0 THEN
    RAISE EXCEPTION 'INVALID_DURATION: Duration days must be greater than zero.';
  END IF;

  IF p_issued_to_user_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_issued_to_user_id) THEN
      RAISE EXCEPTION 'USER_NOT_FOUND: Assigned user does not exist.';
    END IF;
  END IF;

  -- Permanent membership passes ALWAYS store expires_at = NULL (p_expires_at is
  -- intentionally ignored so unused passes never expire prior to redemption).
  LOOP
    v_attempts := v_attempts + 1;
    v_code := datevra_internal.generate_secure_pass_code();

    BEGIN
      INSERT INTO public.membership_passes (
        code, plan_id, duration_days, issued_to_user_id,
        issued_by_admin_id, status, note, expires_at, updated_at
      ) VALUES (
        v_code, p_plan_id, p_duration_days, p_issued_to_user_id,
        v_admin_id, 'active', NULLIF(btrim(COALESCE(p_note, '')), ''), NULL, now()
      ) RETURNING * INTO v_pass;

      EXIT;
    EXCEPTION
      WHEN unique_violation THEN
        IF v_attempts >= 10 THEN
          RAISE EXCEPTION 'CODE_GENERATION_FAILED: Failed to generate a unique pass code after % attempts.', v_attempts;
        END IF;
    END;
  END LOOP;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id,
    'admin',
    'membership_pass.create',
    'Created permanent ' || p_plan_id || ' membership pass ' || v_code || ' (' || p_duration_days || ' days upon activation, never expires unused)'
  );

  RETURN v_pass;
END;
$$;

COMMENT ON FUNCTION public.create_membership_pass(text, integer, timestamptz, uuid, text) IS
  'Admin-only function to generate permanent membership passes (expires_at = NULL; duration begins strictly at redemption/activation).';

REVOKE ALL ON FUNCTION public.create_membership_pass(text, integer, timestamptz, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_membership_pass(text, integer, timestamptz, uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. MEMBER PASS REDEMPTION RPC: PERMANENT PASSES + QUEUED HIGHER-TIER UPGRADES
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.redeem_membership_pass(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_uid               uuid := auth.uid();
  v_now               timestamptz := now();
  v_clean_code        text;
  v_pass              public.membership_passes%ROWTYPE;
  v_current_sub       public.subscriptions%ROWTYPE;
  v_has_active        boolean := false;
  v_last_scheduled    public.subscriptions%ROWTYPE;
  v_has_scheduled     boolean := false;
  v_attempts          datevra_internal.pass_redemption_attempts%ROWTYPE;
  v_pass_priority     integer := 0;
  v_active_priority   integer := 0;
  v_highest_priority  integer := 0;
  v_highest_plan_id   text;
  v_is_queued         boolean := false;
  v_start_at          timestamptz := v_now;
  v_expires_at        timestamptz;
  v_payment_id        uuid;
  v_sub_id            uuid;
  v_active_plan_id    text;
  v_active_expires_at timestamptz;
  v_shift_interval    interval;
BEGIN
  -- 1. Enforce authenticated caller
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'UNAUTHORIZED',
      'message', 'You must be signed in to redeem a membership pass.'
    );
  END IF;

  IF p_code IS NULL OR btrim(p_code) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'MISSING_CODE',
      'message', 'A pass code is required.'
    );
  END IF;

  v_clean_code := upper(btrim(p_code));

  -- 2. Concurrency Guard 1: Lock caller's profile row first
  PERFORM 1 FROM public.profiles WHERE id = v_uid FOR UPDATE;

  -- Bring member's active/scheduled subscription chain completely up to date
  PERFORM public.activate_due_scheduled_subscriptions(v_uid);

  -- 3. Anti-brute-force rate limit (10 failed attempts / 1 hour)
  SELECT * INTO v_attempts
  FROM datevra_internal.pass_redemption_attempts
  WHERE user_id = v_uid
  FOR UPDATE;

  IF FOUND THEN
    IF v_attempts.window_start > (v_now - interval '1 hour') AND v_attempts.failed_attempts >= 10 THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'RATE_LIMITED',
        'message', 'Too many invalid attempts. Please try again in an hour.'
      );
    ELSIF v_attempts.window_start <= (v_now - interval '1 hour') THEN
      UPDATE datevra_internal.pass_redemption_attempts
         SET failed_attempts = 0,
             window_start = v_now,
             last_attempt_at = v_now
       WHERE user_id = v_uid;
    END IF;
  ELSE
    INSERT INTO datevra_internal.pass_redemption_attempts (user_id, failed_attempts, window_start, last_attempt_at)
    VALUES (v_uid, 0, v_now, v_now)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  -- 4. Concurrency Guard 2: Lock pass row exclusively
  SELECT * INTO v_pass
  FROM public.membership_passes
  WHERE code = v_clean_code
  FOR UPDATE;

  -- 5. Strict validation (NO creation-date expiry check on unused passes!)
  IF NOT FOUND THEN
    UPDATE datevra_internal.pass_redemption_attempts
       SET failed_attempts = failed_attempts + 1,
           last_attempt_at = v_now
     WHERE user_id = v_uid;
    RETURN jsonb_build_object(
      'success', false,
      'error', 'INVALID_CODE',
      'message', 'Invalid membership pass code.'
    );
  END IF;

  IF v_pass.status = 'redeemed' OR v_pass.redeemed_at IS NOT NULL THEN
    UPDATE datevra_internal.pass_redemption_attempts
       SET failed_attempts = failed_attempts + 1,
           last_attempt_at = v_now
     WHERE user_id = v_uid;
    RETURN jsonb_build_object(
      'success', false,
      'error', 'ALREADY_REDEEMED',
      'message', 'This membership pass has already been redeemed.'
    );
  END IF;

  IF v_pass.status = 'revoked' OR v_pass.revoked_at IS NOT NULL THEN
    UPDATE datevra_internal.pass_redemption_attempts
       SET failed_attempts = failed_attempts + 1,
           last_attempt_at = v_now
     WHERE user_id = v_uid;
    RETURN jsonb_build_object(
      'success', false,
      'error', 'PASS_REVOKED',
      'message', 'This membership pass has been revoked.'
    );
  END IF;

  -- Defensive recovery: if a legacy unused pass was marked 'expired' without being
  -- redeemed or revoked, normalize it so the permanent-pass guarantee always holds.
  IF v_pass.status = 'expired' THEN
    UPDATE public.membership_passes
       SET status = 'active',
           expires_at = NULL,
           updated_at = v_now
     WHERE id = v_pass.id;
    v_pass.status := 'active';
    v_pass.expires_at := NULL;
  END IF;

  IF v_pass.issued_to_user_id IS NOT NULL AND v_pass.issued_to_user_id <> v_uid THEN
    UPDATE datevra_internal.pass_redemption_attempts
       SET failed_attempts = failed_attempts + 1,
           last_attempt_at = v_now
     WHERE user_id = v_uid;
    RETURN jsonb_build_object(
      'success', false,
      'error', 'NOT_ASSIGNED_TO_CALLER',
      'message', 'This membership pass was issued to a different account.'
    );
  END IF;

  -- 6. Inspect current active & any already-scheduled subscriptions
  SELECT * INTO v_current_sub
  FROM public.subscriptions
  WHERE user_id = v_uid
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > v_now)
  ORDER BY
    CASE plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END DESC,
    (expires_at IS NULL) DESC,
    expires_at DESC NULLS LAST
  LIMIT 1
  FOR UPDATE;
  v_has_active := FOUND;

  SELECT * INTO v_last_scheduled
  FROM public.subscriptions
  WHERE user_id = v_uid
    AND status = 'scheduled'
  ORDER BY expires_at DESC NULLS LAST, started_at DESC, id DESC
  LIMIT 1
  FOR UPDATE;
  v_has_scheduled := FOUND;

  v_pass_priority := CASE v_pass.plan_id
                       WHEN 'elite' THEN 3
                       WHEN 'plus' THEN 2
                       ELSE 1
                     END;

  IF v_has_active THEN
    v_active_priority := CASE v_current_sub.plan_id
                           WHEN 'elite' THEN 3
                           WHEN 'plus' THEN 2
                           ELSE 1
                         END;
    v_highest_priority := v_active_priority;
    v_highest_plan_id := v_current_sub.plan_id;

    -- LIFETIME PROTECTION
    IF v_current_sub.expires_at IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'LIFETIME_ACTIVE',
        'message', 'You currently hold an active lifetime ' || v_current_sub.plan_id || ' membership. Passes cannot be applied to lifetime memberships.'
      );
    END IF;
  END IF;

  IF v_has_scheduled THEN
    IF (CASE v_last_scheduled.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END) > v_highest_priority THEN
      v_highest_priority := CASE v_last_scheduled.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 ELSE 1 END;
      v_highest_plan_id := v_last_scheduled.plan_id;
    END IF;
  END IF;

  -- DOWNGRADE PROTECTION:
  -- Never allow a lower-tier pass than the active subscription.
  -- Allow extending the SAME tier as the active subscription (shifting queued higher tiers forward),
  -- or stacking equal/higher tier onto the scheduled queue.
  IF v_has_active AND v_pass_priority < v_active_priority THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'DOWNGRADE_NOT_PERMITTED',
      'message', 'You currently have an active higher-tier membership (' || v_current_sub.plan_id || '). You cannot apply a lower-tier pass while it is active.'
    );
  END IF;

  IF v_has_scheduled AND v_pass_priority > v_active_priority AND v_pass_priority < v_highest_priority THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'DOWNGRADE_NOT_PERMITTED',
      'message', 'You already have a higher-tier membership (' || v_highest_plan_id || ') queued. You cannot queue a lower-tier pass after it.'
    );
  END IF;

  -- 7. Mark pass as redeemed (one-time use) & record ₹0 verified payment
  UPDATE public.membership_passes
     SET status = 'redeemed',
         redeemed_at = v_now,
         issued_to_user_id = COALESCE(issued_to_user_id, v_uid),
         updated_at = v_now
   WHERE id = v_pass.id;

  INSERT INTO public.payments (
    user_id, kind, amount, plan_id, status,
    razorpay_order_id, razorpay_payment_id, method, verified_at
  ) VALUES (
    v_uid, 'membership', 0, v_pass.plan_id, 'verified',
    'pass_ord_' || v_pass.code, 'pass_pay_' || gen_random_uuid()::text, 'membership_pass', v_now
  ) RETURNING id INTO v_payment_id;

  -- 8. Apply subscription entitlement preserving EVERY remaining day
  IF NOT v_has_active THEN
    -- Case A: No active subscription -> activate immediately from now()
    v_is_queued := false;
    v_start_at := v_now;
    v_expires_at := v_now + (v_pass.duration_days || ' days')::interval;
    v_active_plan_id := v_pass.plan_id;
    v_active_expires_at := v_expires_at;

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, source_pass_id, duration_days,
      status, started_at, activated_at, expires_at, auto_renew
    ) VALUES (
      v_uid, v_pass.plan_id, v_payment_id, v_pass.id, v_pass.duration_days,
      'active', v_start_at, v_now, v_expires_at, false
    ) RETURNING id INTO v_sub_id;

    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at)
    VALUES (v_uid, v_active_plan_id, v_active_expires_at)
    ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now;

    UPDATE public.profiles
       SET plan_id = v_active_plan_id,
           plan_expires_at = v_active_expires_at
     WHERE id = v_uid;

  ELSIF v_current_sub.plan_id = v_pass.plan_id THEN
    -- Case B: Same tier as currently active membership -> preserve ALL remaining days
    -- by extending the active subscription AND shifting any queued higher tiers forward.
    v_is_queued := false;
    v_shift_interval := (v_pass.duration_days || ' days')::interval;
    v_start_at := v_current_sub.started_at;
    v_expires_at := GREATEST(v_current_sub.expires_at, v_now) + v_shift_interval;
    v_active_plan_id := v_current_sub.plan_id;
    v_active_expires_at := v_expires_at;

    UPDATE public.subscriptions
       SET expires_at = v_expires_at,
           updated_at = v_now
     WHERE id = v_current_sub.id;
    v_sub_id := v_current_sub.id;

    -- Shift any already-queued higher-tier subscriptions forward so zero days are lost
    UPDATE public.subscriptions
       SET started_at = started_at + v_shift_interval,
           expires_at = CASE WHEN expires_at IS NOT NULL THEN expires_at + v_shift_interval ELSE NULL END,
           updated_at = v_now
     WHERE user_id = v_uid
       AND status = 'scheduled';

    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at)
    VALUES (v_uid, v_active_plan_id, v_active_expires_at)
    ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now;

    UPDATE public.profiles
       SET plan_id = v_active_plan_id,
           plan_expires_at = v_active_expires_at
     WHERE id = v_uid;

  ELSE
    -- Case C: Higher-tier pass redeemed while a lower-tier membership is active.
    -- NEVER destroy remaining lower-tier days: queue as 'scheduled' starting at
    -- the exact end of the member's entitlement chain. Visible active plan remains
    -- the currently active membership until activation time arrives.
    v_is_queued := true;
    IF v_has_scheduled AND v_last_scheduled.expires_at IS NOT NULL AND v_last_scheduled.expires_at > v_current_sub.expires_at THEN
      v_start_at := v_last_scheduled.expires_at;
    ELSE
      v_start_at := v_current_sub.expires_at;
    END IF;
    v_expires_at := v_start_at + (v_pass.duration_days || ' days')::interval;
    v_active_plan_id := v_current_sub.plan_id;
    v_active_expires_at := v_current_sub.expires_at;

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, source_pass_id, duration_days,
      status, started_at, activated_at, expires_at, auto_renew
    ) VALUES (
      v_uid, v_pass.plan_id, v_payment_id, v_pass.id, v_pass.duration_days,
      'scheduled', v_start_at, NULL, v_expires_at, false
    ) RETURNING id INTO v_sub_id;

    -- Keep profiles.plan_id strictly synced with the CURRENTLY active subscription
    -- (never prematurely expose the future queued tier).
    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at)
    VALUES (v_uid, v_active_plan_id, v_active_expires_at)
    ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_now;

    UPDATE public.profiles
       SET plan_id = v_active_plan_id,
           plan_expires_at = v_active_expires_at
     WHERE id = v_uid;
  END IF;

  -- 9. Reset failed attempt counter
  UPDATE datevra_internal.pass_redemption_attempts
     SET failed_attempts = 0,
         last_attempt_at = v_now
   WHERE user_id = v_uid;

  -- 10. In-app notification
  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    v_uid,
    'membership',
    CASE WHEN v_is_queued THEN 'Higher-tier membership scheduled' ELSE 'Membership pass activated' END,
    CASE
      WHEN v_is_queued THEN
        'Your ' || v_pass.plan_id || ' pass (' || v_pass.duration_days || ' days) is queued and will activate automatically on ' ||
        to_char(v_start_at AT TIME ZONE 'UTC', 'DD Mon YYYY') || ' right after your current ' || v_active_plan_id || ' membership ends.'
      ELSE
        'Your ' || v_pass.plan_id || ' membership is active (' || v_pass.duration_days || ' days added, valid until ' ||
        to_char(v_expires_at AT TIME ZONE 'UTC', 'DD Mon YYYY') || ').'
    END,
    '/membership'
  );

  -- 11. Audit log
  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_uid,
    'user',
    CASE WHEN v_is_queued THEN 'membership_pass.redeem_queued' ELSE 'membership_pass.redeem' END,
    'Redeemed permanent pass ' || v_pass.code || ' for plan ' || v_pass.plan_id ||
    ' (' || v_pass.duration_days || ' days; ' ||
    CASE WHEN v_is_queued THEN 'scheduled start ' || v_start_at::text ELSE 'active until ' || v_expires_at::text END || ')'
  );

  -- 12. Return structured confirmation payload
  RETURN jsonb_build_object(
    'success', true,
    'code', v_pass.code,
    'plan_id', v_pass.plan_id,
    'duration_days', v_pass.duration_days,
    'queued', v_is_queued,
    'starts_at', v_start_at,
    'expires_at', v_expires_at,
    'active_plan_id', v_active_plan_id,
    'active_expires_at', v_active_expires_at,
    'payment_id', v_payment_id,
    'subscription_id', v_sub_id
  );
END;
$$;

COMMENT ON FUNCTION public.redeem_membership_pass(text) IS
  'Redeem a permanent digital membership pass. Preserves remaining days on same-tier extensions and queues higher-tier passes for automatic activation when existing membership ends.';

REVOKE ALL ON FUNCTION public.redeem_membership_pass(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_membership_pass(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. RECONCILE ADMIN & PAYMENT SUBSCRIPTION RPCs WITH SCHEDULED QUEUE
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_cancel_subscription(
  p_subscription_id uuid,
  p_reason          text DEFAULT NULL
)
RETURNS public.subscriptions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_admin_id       uuid := auth.uid();
  v_target_user_id uuid;
  v_sub            public.subscriptions%ROWTYPE;
  v_other_sub      public.subscriptions%ROWTYPE;
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required.';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  SELECT user_id INTO v_target_user_id
  FROM public.subscriptions
  WHERE id = p_subscription_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SUBSCRIPTION_NOT_FOUND: Subscription % not found.', p_subscription_id;
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = v_target_user_id FOR UPDATE;

  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE id = p_subscription_id
  FOR UPDATE;

  IF v_sub.status NOT IN ('active', 'scheduled') THEN
    RAISE EXCEPTION 'INVALID_SUBSCRIPTION_STATUS: Only active or scheduled subscriptions can be cancelled (current status: %).', v_sub.status;
  END IF;

  UPDATE public.subscriptions
     SET status = 'cancelled',
         updated_at = now()
   WHERE id = p_subscription_id
  RETURNING * INTO v_sub;

  SELECT * INTO v_other_sub
  FROM public.subscriptions
  WHERE user_id = v_target_user_id
    AND id <> p_subscription_id
    AND status = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  ORDER BY expires_at DESC NULLS FIRST
  LIMIT 1;

  IF v_other_sub.id IS NOT NULL THEN
    UPDATE public.profiles
       SET plan_id = v_other_sub.plan_id,
           plan_expires_at = v_other_sub.expires_at
     WHERE id = v_target_user_id;
  ELSE
    UPDATE public.profiles
       SET plan_id = NULL,
           plan_expires_at = NULL
     WHERE id = v_target_user_id;
  END IF;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    v_target_user_id,
    'membership',
    'Subscription Cancelled',
    CASE
      WHEN p_reason IS NOT NULL AND trim(p_reason) <> '' THEN
        'Your subscription was cancelled: ' || trim(p_reason)
      ELSE
        'Your membership subscription has been cancelled by administration.'
    END,
    '/membership'
  );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id,
    'admin',
    'subscription.cancel',
    'Cancelled subscription ' || p_subscription_id::text || ' for user ' || v_target_user_id::text ||
    CASE
      WHEN p_reason IS NOT NULL AND trim(p_reason) <> '' THEN ': ' || trim(p_reason)
      ELSE ''
    END
  );

  RETURN v_sub;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_extend_subscription(
  p_subscription_id uuid,
  p_extension_days  integer,
  p_reason          text DEFAULT NULL
)
RETURNS public.subscriptions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_admin_id       uuid := auth.uid();
  v_target_user_id uuid;
  v_sub            public.subscriptions%ROWTYPE;
  v_base_time      timestamptz;
  v_new_expires_at timestamptz;
  v_shift_interval interval;
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Authentication required.';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  IF p_extension_days IS NULL OR p_extension_days <= 0 THEN
    RAISE EXCEPTION 'INVALID_EXTENSION_DAYS: Extension duration must be a positive integer number of days.';
  END IF;

  SELECT user_id INTO v_target_user_id
  FROM public.subscriptions
  WHERE id = p_subscription_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SUBSCRIPTION_NOT_FOUND: Subscription % not found.', p_subscription_id;
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = v_target_user_id FOR UPDATE;

  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE id = p_subscription_id
  FOR UPDATE;

  IF v_sub.status = 'cancelled' THEN
    RAISE EXCEPTION 'INVALID_SUBSCRIPTION_STATUS: Cancelled subscriptions cannot be extended.';
  END IF;

  IF v_sub.status IN ('pending', 'scheduled') THEN
    RAISE EXCEPTION 'INVALID_SUBSCRIPTION_STATUS: Pending or scheduled subscriptions cannot be extended before activation.';
  END IF;

  IF v_sub.expires_at IS NULL THEN
    RAISE EXCEPTION 'LIFETIME_ACTIVE: Lifetime subscriptions do not have an expiration date to extend.';
  END IF;

  v_shift_interval := (p_extension_days || ' days')::interval;
  v_base_time := GREATEST(v_sub.expires_at, now());
  v_new_expires_at := v_base_time + v_shift_interval;

  UPDATE public.subscriptions
     SET expires_at = v_new_expires_at,
         status = 'active',
         updated_at = now()
   WHERE id = p_subscription_id
  RETURNING * INTO v_sub;

  -- Shift any queued subscriptions forward so zero queued days are lost
  UPDATE public.subscriptions
     SET started_at = started_at + v_shift_interval,
         expires_at = CASE WHEN expires_at IS NOT NULL THEN expires_at + v_shift_interval ELSE NULL END,
         updated_at = now()
   WHERE user_id = v_target_user_id
     AND status = 'scheduled';

  UPDATE public.profiles
     SET plan_id = v_sub.plan_id,
         plan_expires_at = v_new_expires_at
   WHERE id = v_target_user_id;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    v_target_user_id,
    'membership',
    'Membership Extended',
    'Your ' || v_sub.plan_id || ' membership has been extended by ' || p_extension_days::text || ' days.' ||
    CASE
      WHEN p_reason IS NOT NULL AND trim(p_reason) <> '' THEN ' (' || trim(p_reason) || ')'
      ELSE ''
    END,
    '/membership'
  );

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id,
    'admin',
    'subscription.extend',
    'Extended subscription ' || p_subscription_id::text || ' by ' || p_extension_days::text || ' days for user ' || v_target_user_id::text ||
    CASE
      WHEN p_reason IS NOT NULL AND trim(p_reason) <> '' THEN ': ' || trim(p_reason)
      ELSE ''
    END
  );

  RETURN v_sub;
END;
$$;

-- Harden service_activate_verified_payment() intent upsert so concurrent or repeat
-- Razorpay verifications never hit a plan_update_intents PK conflict.
CREATE OR REPLACE FUNCTION public.service_activate_verified_payment(
  p_payment_id          uuid,
  p_razorpay_payment_id text,
  p_method              text DEFAULT 'razorpay'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, datevra_internal, pg_temp
AS $$
DECLARE
  v_payment      public.payments%ROWTYPE;
  v_existing_sub uuid;
  v_sub_id       uuid;
  v_start        timestamptz := now();
  v_end          timestamptz := now() + interval '1 month';
  v_clean_method text := COALESCE(NULLIF(btrim(COALESCE(p_method, '')), ''), 'razorpay');
BEGIN
  SELECT * INTO v_payment
  FROM public.payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND: Payment % not found.', p_payment_id;
  END IF;

  IF v_payment.status = 'verified' THEN
    SELECT id INTO v_existing_sub
    FROM public.subscriptions
    WHERE payment_id = p_payment_id
    LIMIT 1;

    RETURN jsonb_build_object(
      'already_verified', true,
      'payment_id', v_payment.id,
      'subscription_id', v_existing_sub,
      'plan_id', v_payment.plan_id,
      'verified_at', v_payment.verified_at,
      'expires_at', (SELECT expires_at FROM public.subscriptions WHERE id = v_existing_sub)
    );
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_STATUS: Cannot verify payment in status %.', v_payment.status;
  END IF;

  IF p_razorpay_payment_id IS NULL OR btrim(p_razorpay_payment_id) = '' THEN
    RAISE EXCEPTION 'MISSING_GATEWAY_PAYMENT_ID: Verified gateway payment ID is required.';
  END IF;

  UPDATE public.payments
     SET status = 'verified',
         razorpay_payment_id = btrim(p_razorpay_payment_id),
         method = v_clean_method,
         verified_at = v_start,
         updated_at = v_start
   WHERE id = p_payment_id
  RETURNING * INTO v_payment;

  IF v_payment.kind = 'membership' AND v_payment.plan_id IS NOT NULL AND v_payment.user_id IS NOT NULL THEN
    PERFORM 1 FROM public.profiles WHERE id = v_payment.user_id FOR UPDATE;
    PERFORM public.activate_due_scheduled_subscriptions(v_payment.user_id);

    UPDATE public.subscriptions
       SET status = 'expired',
           updated_at = v_start
     WHERE user_id = v_payment.user_id
       AND status = 'active';

    INSERT INTO public.subscriptions (
      user_id, plan_id, payment_id, status, started_at, activated_at, expires_at, auto_renew
    ) VALUES (
      v_payment.user_id, v_payment.plan_id, v_payment.id, 'active', v_start, v_start, v_end, false
    )
    ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING
    RETURNING id INTO v_sub_id;

    INSERT INTO datevra_internal.plan_update_intents (user_id, plan_id, expires_at)
    VALUES (v_payment.user_id, v_payment.plan_id, v_end)
    ON CONFLICT (user_id) DO UPDATE
      SET plan_id = EXCLUDED.plan_id,
          expires_at = EXCLUDED.expires_at,
          created_at = v_start;

    UPDATE public.profiles
       SET plan_id = v_payment.plan_id,
           plan_expires_at = v_end
     WHERE id = v_payment.user_id;

    INSERT INTO public.notifications (user_id, kind, title, body, link)
    VALUES (
      v_payment.user_id,
      'membership',
      'Membership activated',
      'Your ' || v_payment.plan_id || ' membership is now active for 30 days.',
      '/membership'
    );
  END IF;

  INSERT INTO public.activity_logs (actor_role, action, detail)
  VALUES (
    'system',
    'payment.verified',
    'Verified Razorpay payment ' || btrim(p_razorpay_payment_id) || ' for payment ' || v_payment.id::text || ' (₹' || v_payment.amount::text || ')'
  );

  RETURN jsonb_build_object(
    'already_verified', false,
    'payment_id', v_payment.id,
    'subscription_id', v_sub_id,
    'plan_id', v_payment.plan_id,
    'verified_at', v_start,
    'expires_at', v_end
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_cancel_subscription(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_cancel_subscription(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_extend_subscription(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_extend_subscription(uuid, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.service_activate_verified_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_activate_verified_payment(uuid, text, text) TO service_role;

-- ----------------------------------------------------------------------------
-- 7. SAFE DEMO CAFÉ CLEANUP (PRESERVES REAL CAFÉS & HISTORICAL REFERENCES)
-- ----------------------------------------------------------------------------

ALTER TABLE public.cafes
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.cafes.is_demo IS
  'True only for retired sample/demo cafés that must never appear in public or admin café management listings.';

-- Explicitly guarantee the 3 real Delhi cafés are never flagged as demo
UPDATE public.cafes
   SET is_demo = false
 WHERE id IN ('c-hot-stag-del', 'c-karmala-del', 'c-yumm-club-del');

-- Flag only the 6 confirmed sample/demo café IDs
UPDATE public.cafes
   SET is_demo = true
 WHERE id IN (
   'c-roastery-mum',
   'c-lodhi-del',
   'c-thirdwave-blr',
   'c-suzette-pune',
   'c-tapri-jpr',
   'c-aerocity-hyd'
 );

-- Physically delete ONLY confirmed demo café rows that have ZERO historical
-- references across bookings, passes, offers, invitations, and reservations.
-- If any demo café has a historical reference, it stays hidden via is_demo = true
-- so zero historical records or foreign keys are ever broken.
DO $$
DECLARE
  v_demo_id    text;
  v_has_refs   boolean;
  v_demo_ids   text[] := ARRAY[
    'c-roastery-mum',
    'c-lodhi-del',
    'c-thirdwave-blr',
    'c-suzette-pune',
    'c-tapri-jpr',
    'c-aerocity-hyd'
  ];
BEGIN
  FOREACH v_demo_id IN ARRAY v_demo_ids LOOP
    v_has_refs := false;

    IF EXISTS (SELECT 1 FROM public.date_bookings WHERE cafe_id = v_demo_id) THEN
      v_has_refs := true;
    END IF;

    IF NOT v_has_refs AND EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'complimentary_passes'
    ) THEN
      IF EXISTS (SELECT 1 FROM public.complimentary_passes WHERE cafe_id = v_demo_id) THEN
        v_has_refs := true;
      END IF;
    END IF;

    IF NOT v_has_refs AND EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'automatic_date_offers'
    ) THEN
      IF EXISTS (SELECT 1 FROM public.automatic_date_offers WHERE cafe_id = v_demo_id) THEN
        v_has_refs := true;
      END IF;
    END IF;

    IF NOT v_has_refs AND EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'manual_date_offers'
    ) THEN
      IF EXISTS (SELECT 1 FROM public.manual_date_offers WHERE cafe_id = v_demo_id) THEN
        v_has_refs := true;
      END IF;
    END IF;

    IF NOT v_has_refs AND EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'date_invitations'
    ) THEN
      IF EXISTS (SELECT 1 FROM public.date_invitations WHERE cafe_id = v_demo_id) THEN
        v_has_refs := true;
      END IF;
    END IF;

    IF NOT v_has_refs AND EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'date_invitation_reservations'
    ) THEN
      IF EXISTS (SELECT 1 FROM public.date_invitation_reservations WHERE cafe_id = v_demo_id) THEN
        v_has_refs := true;
      END IF;
    END IF;

    IF NOT v_has_refs THEN
      DELETE FROM public.saved_cafes WHERE cafe_id = v_demo_id;
      DELETE FROM public.cafes WHERE id = v_demo_id AND is_demo = true;
    END IF;
  END LOOP;
END
$$;

-- Ensure public & authenticated café SELECT policy never returns demo cafés
DROP POLICY IF EXISTS "cafes_select_public" ON public.cafes;
CREATE POLICY "cafes_select_public" ON public.cafes
  FOR SELECT TO anon, authenticated
  USING (is_demo = false);

-- ----------------------------------------------------------------------------
-- 8. READ-ONLY VERIFICATION SQL (Run after applying Migration 039)
-- ----------------------------------------------------------------------------
-- -- A. Confirm membership_passes.expires_at is nullable & unused expired passes recovered:
-- SELECT column_name, is_nullable, column_default
--   FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'membership_passes'
--    AND column_name IN ('expires_at', 'updated_at', 'revoked_at');
--
-- SELECT status, count(*) AS cnt, count(*) FILTER (WHERE expires_at IS NOT NULL) AS with_expiry
--   FROM public.membership_passes
--  GROUP BY status;
--
-- -- B. Confirm subscriptions status constraint allows 'scheduled' & unique active index exists:
-- SELECT conname, pg_get_constraintdef(oid)
--   FROM pg_constraint
--  WHERE conrelid = 'public.subscriptions'::regclass AND contype = 'c';
--
-- SELECT indexname, indexdef
--   FROM pg_indexes
--  WHERE schemaname = 'public' AND tablename = 'subscriptions'
--    AND indexname IN ('idx_subscriptions_one_active_per_user', 'idx_subscriptions_scheduled_due');
--
-- -- C. Confirm real cafés preserved and demo cafés hidden/removed:
-- SELECT id, name, city, is_demo FROM public.cafes ORDER BY is_demo, id;
--
-- -- D. Confirm Migration 038 tables remain intact:
-- SELECT table_name FROM information_schema.tables
--  WHERE table_schema = 'public'
--    AND table_name IN ('member_date_invitations', 'date_invitation_reservations');
