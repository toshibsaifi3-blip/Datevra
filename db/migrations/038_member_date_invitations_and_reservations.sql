-- =====================================================================
-- Migration 038: Complete Subscription Plans & Member Date Invitations
--                + Café Reservation Requests
-- =====================================================================
-- IMPORTANT: Prepare-only migration file. Apply via Supabase SQL Editor
-- or Supabase CLI after review.
--
-- What this migration adds (strictly additive & idempotent):
--   1. Adds `description` column to `public.membership_plans` and updates
--      `connect` (Select ₹499), `plus` (Signature ₹799), and `elite`
--      (Privé ₹1,199) with the authoritative client-approved copy.
--   2. Adds a non-private, publicly searchable `public_member_code`
--      column on `public.profiles` (e.g. 'DVR-482913') with automatic
--      generation & backfill so members can search by name or public
--      code digits without ever exposing email, phone, or private data.
--   3. Creates `public.member_date_invitations` for Instagram-style
--      member-to-member Date Invitations with server-enforced membership
--      eligibility and concurrency-safe 50-per-billing-period quota for
--      Signature (`plus`), unlimited for Privé (`elite`), and blocked for
--      Free / Select (`connect`).
--   4. Creates `public.date_invitation_reservations` for post-acceptance
--      café reservation requests (`pending` by default, linked to real
--      `public.cafes` records, 1 reservation max per accepted invitation)
--      plus independent planning (`arrangement = 'manage_by_own'`).
--   5. Enforces strict RLS (SELECT only for participants/admin; zero
--      direct client writes) and hardened SECURITY DEFINER RPCs with
--      row-level locking, input validation, audit logging, and persistent
--      in-app notifications.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. MEMBERSHIP PLANS: AUTHORITATIVE COPY & PRICING (₹499 / ₹799 / ₹1,199)
-- ---------------------------------------------------------------------
ALTER TABLE public.membership_plans
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';

INSERT INTO public.membership_plans (id, name, price, tagline, description, features, priority, badge)
VALUES
  (
    'connect',
    'Select',
    499,
    'Begin with intention.',
    'For people who want a better dating experience.',
    ARRAY[
      'Premium membership badge',
      'Priority profile visibility',
      '5 Daily Super Likes',
      '3 Profile Boosts per month',
      'Advanced age and distance filters',
      'See who liked your profile',
      'Unlimited profile discovery',
      'Rewind your last 5 skipped profiles',
      'Verified profile preference',
      'Premium profile themes'
    ],
    1,
    'Select'
  ),
  (
    'plus',
    'Signature',
    799,
    'Be discovered, beautifully.',
    'For people who want to make meaningful connections.',
    ARRAY[
      'Everything in Select, plus:',
      '10 Daily Super Likes',
      '6 Profile Boosts per month',
      'Priority discovery placement',
      'Advanced compatibility filters',
      'See who viewed your profile',
      'Read receipts for your messages',
      'Unlimited profile rewinds',
      'Incognito browsing mode',
      'Exclusive profile customization',
      'Voice introduction on your profile',
      'Priority customer support'
    ],
    2,
    'Signature'
  ),
  (
    'elite',
    'Privé',
    1199,
    'The Datevra signature.',
    'For those who appreciate something beyond ordinary dating.',
    ARRAY[
      'Everything in Signature, plus:',
      '15 Daily Super Likes',
      '12 Profile Boosts per month',
      'Highest discovery priority',
      'Exclusive Privé membership badge',
      'Advanced compatibility insights',
      'Private browsing experience',
      'Unlimited profile customization',
      'Exclusive profile spotlight',
      'Personalised dating recommendations',
      'Priority assistance from the Datevra team',
      'Monthly curated introductions (mutual interest required)',
      'Early access to new Datevra features',
      'Invitations to selected Privé experiences and events'
    ],
    3,
    'Privé'
  )
ON CONFLICT (id) DO UPDATE SET
  name        = EXCLUDED.name,
  price       = EXCLUDED.price,
  tagline     = EXCLUDED.tagline,
  description = EXCLUDED.description,
  features    = EXCLUDED.features,
  priority    = EXCLUDED.priority,
  badge       = EXCLUDED.badge,
  updated_at  = now();

-- ---------------------------------------------------------------------
-- 2. SAFE PUBLIC SEARCHABLE MEMBER IDENTIFIER ON PROFILES
-- ---------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS public_member_code text;

CREATE OR REPLACE FUNCTION public.generate_public_member_code(p_seed uuid DEFAULT gen_random_uuid())
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_hash  bigint;
  v_num   int;
  v_code  text;
  v_tries int := 0;
BEGIN
  v_hash := abs(('x' || substr(md5(p_seed::text), 1, 8))::bit(32)::int);
  v_num  := (v_hash % 900000)::int + 100000;
  v_code := 'DVR-' || lpad(v_num::text, 6, '0');

  WHILE EXISTS (SELECT 1 FROM public.profiles WHERE public_member_code = v_code) LOOP
    v_tries := v_tries + 1;
    IF v_tries > 20 THEN
      v_code := 'DVR-' || lpad(((floor(random() * 90000000)::bigint + 10000000)::text), 8, '0');
    ELSE
      v_num  := ((v_num + v_tries * 7919) % 900000) + 100000;
      v_code := 'DVR-' || lpad(v_num::text, 6, '0');
    END IF;
  END LOOP;

  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_public_member_code(uuid) FROM PUBLIC, anon, authenticated;

-- Backfill existing profiles missing a public_member_code
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT id FROM public.profiles WHERE public_member_code IS NULL OR btrim(public_member_code) = '' LOOP
    UPDATE public.profiles
    SET public_member_code = public.generate_public_member_code(r.id)
    WHERE id = r.id;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_public_member_code
  ON public.profiles (public_member_code)
  WHERE public_member_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_first_name_lower
  ON public.profiles (lower(first_name));

CREATE OR REPLACE FUNCTION public.trg_profiles_assign_public_member_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.public_member_code IS NULL OR btrim(NEW.public_member_code) = '' THEN
    NEW.public_member_code := public.generate_public_member_code(COALESCE(NEW.id, gen_random_uuid()));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_assign_public_member_code ON public.profiles;
CREATE TRIGGER trg_profiles_assign_public_member_code
  BEFORE INSERT ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_profiles_assign_public_member_code();

-- ---------------------------------------------------------------------
-- 3. MEMBER DATE INVITATIONS & CAFÉ RESERVATION REQUEST TABLES
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.member_date_invitations (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id               uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id            uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status                  text NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending','accepted','declined','cancelled','expired')),
  arrangement             text NOT NULL DEFAULT 'undecided'
                          CHECK (arrangement IN ('undecided','reservation_requested','manage_by_own')),
  subscription_id         uuid NOT NULL REFERENCES public.subscriptions(id) ON DELETE RESTRICT,
  plan_id                 text NOT NULL CHECK (plan_id IN ('plus','elite')),
  billing_period_start    timestamptz NOT NULL,
  billing_period_end      timestamptz NOT NULL,
  message                 text DEFAULT NULL CHECK (message IS NULL OR char_length(message) <= 500),
  responded_at            timestamptz,
  arrangement_selected_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  arrangement_selected_at timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (sender_id <> recipient_id),
  CHECK (billing_period_end > billing_period_start)
);

COMMENT ON TABLE public.member_date_invitations IS
  'Member-to-member Date Invitations. Signature (plus) capped at 50 per billing period; Privé (elite) unlimited; Free & Select ineligible. Mutations strictly via SECURITY DEFINER RPCs.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_member_date_invitations_pending_pair
  ON public.member_date_invitations (LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id))
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_member_date_invitations_quota
  ON public.member_date_invitations (sender_id, subscription_id, billing_period_start, billing_period_end);

CREATE INDEX IF NOT EXISTS idx_member_date_invitations_recipient
  ON public.member_date_invitations (recipient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_member_date_invitations_sender
  ON public.member_date_invitations (sender_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_member_date_invitations_updated_at ON public.member_date_invitations;
CREATE TRIGGER trg_member_date_invitations_updated_at
  BEFORE UPDATE ON public.member_date_invitations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.date_invitation_reservations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id        uuid NOT NULL UNIQUE REFERENCES public.member_date_invitations(id) ON DELETE CASCADE,
  sender_id            uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id         uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  requested_by_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  cafe_id              text NOT NULL REFERENCES public.cafes(id) ON DELETE RESTRICT,
  cafe_name            text NOT NULL,
  reservation_date     text NOT NULL CHECK (reservation_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  preferred_time       text NOT NULL CHECK (char_length(btrim(preferred_time)) BETWEEN 2 AND 40),
  guest_count          int  NOT NULL DEFAULT 2 CHECK (guest_count BETWEEN 1 AND 10),
  special_requests     text NOT NULL DEFAULT '' CHECK (char_length(special_requests) <= 1000),
  status               text NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','approved','confirmed','rejected','cancelled')),
  admin_note           text NOT NULL DEFAULT '' CHECK (char_length(admin_note) <= 1000),
  reviewed_by_admin_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (sender_id <> recipient_id),
  CHECK (requested_by_user_id = sender_id OR requested_by_user_id = recipient_id)
);

COMMENT ON TABLE public.date_invitation_reservations IS
  'Café reservation requests created after a member_date_invitations record is accepted. Always starts in pending status until reviewed by an authorized admin.';

CREATE INDEX IF NOT EXISTS idx_date_invitation_reservations_status
  ON public.date_invitation_reservations (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_date_invitation_reservations_participants
  ON public.date_invitation_reservations (sender_id, recipient_id);

DROP TRIGGER IF EXISTS trg_date_invitation_reservations_updated_at ON public.date_invitation_reservations;
CREATE TRIGGER trg_date_invitation_reservations_updated_at
  BEFORE UPDATE ON public.date_invitation_reservations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------
-- 4. ROW LEVEL SECURITY & LEAST-PRIVILEGE GRANTS
-- ---------------------------------------------------------------------
ALTER TABLE public.member_date_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.date_invitation_reservations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.member_date_invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.member_date_invitations TO authenticated;

REVOKE ALL ON public.date_invitation_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.date_invitation_reservations TO authenticated;

DROP POLICY IF EXISTS "member_date_invitations_select_participants_or_admin" ON public.member_date_invitations;
CREATE POLICY "member_date_invitations_select_participants_or_admin"
  ON public.member_date_invitations
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = sender_id
    OR auth.uid() = recipient_id
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "date_invitation_reservations_select_participants_or_admin" ON public.date_invitation_reservations;
CREATE POLICY "date_invitation_reservations_select_participants_or_admin"
  ON public.date_invitation_reservations
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = sender_id
    OR auth.uid() = recipient_id
    OR public.is_admin()
  );

-- ---------------------------------------------------------------------
-- 5. BILLING PERIOD HELPER (30-DAY CYCLES ANCHORED AT SUBSCRIPTION START)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_subscription_billing_period(
  p_started_at timestamptz,
  p_expires_at timestamptz,
  p_now        timestamptz DEFAULT now()
)
RETURNS TABLE (
  period_start timestamptz,
  period_end   timestamptz
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_anchor       timestamptz;
  v_elapsed_days bigint;
  v_cycle_index  bigint;
  v_start        timestamptz;
  v_end          timestamptz;
BEGIN
  v_anchor := COALESCE(p_started_at, p_now);
  IF p_now <= v_anchor THEN
    v_cycle_index := 0;
  ELSE
    v_elapsed_days := floor(extract(epoch FROM (p_now - v_anchor)) / 86400.0);
    v_cycle_index  := floor(v_elapsed_days / 30.0);
  END IF;

  v_start := v_anchor + make_interval(days => (v_cycle_index * 30)::int);
  v_end   := v_start + interval '30 days';

  IF p_expires_at IS NOT NULL AND p_expires_at > v_start AND p_expires_at < v_end THEN
    v_end := p_expires_at;
  END IF;

  RETURN QUERY SELECT v_start, v_end;
END;
$$;

REVOKE ALL ON FUNCTION public.compute_subscription_billing_period(timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. RPC: INSTAGRAM-STYLE SAFE MEMBER SEARCH (EMPTY QUERY => 0 ROWS)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.search_members_for_date_invitation(
  p_query text,
  p_limit int DEFAULT 20
)
RETURNS TABLE (
  id                 uuid,
  first_name         text,
  age                int,
  city               text,
  photo              text,
  verified           boolean,
  plan_id            text,
  public_member_code text
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_clean      text := btrim(COALESCE(p_query, ''));
  v_escaped    text;
  v_digits     text;
  v_safe_limit int := GREATEST(1, LEAST(COALESCE(p_limit, 20), 30));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in to search members.';
  END IF;

  -- Strictly return ZERO members when search input is empty
  IF char_length(v_clean) = 0 THEN
    RETURN;
  END IF;

  v_escaped := replace(replace(replace(v_clean, '\', '\\'), '%', '\%'), '_', '\_');
  v_digits  := regexp_replace(v_clean, '[^0-9]', '', 'g');

  RETURN QUERY
  SELECT
    p.id,
    p.first_name,
    p.age,
    p.city,
    COALESCE(p.photos[1], '') AS photo,
    p.verified,
    CASE
      WHEN p.plan_id IN ('connect', 'plus', 'elite')
        AND (p.plan_expires_at IS NULL OR p.plan_expires_at > now())
      THEN p.plan_id
      ELSE NULL
    END AS plan_id,
    COALESCE(p.public_member_code, '') AS public_member_code
  FROM public.profiles p
  WHERE p.id <> v_uid
    AND p.is_admin = false
    AND NOT EXISTS (
      SELECT 1 FROM public.blocks b
      WHERE (b.blocker_id = v_uid AND b.blocked_id = p.id)
         OR (b.blocker_id = p.id AND b.blocked_id = v_uid)
    )
    AND (
      p.first_name ILIKE ('%' || v_escaped || '%') ESCAPE '\'
      OR (
        p.public_member_code IS NOT NULL
        AND p.public_member_code ILIKE ('%' || v_escaped || '%') ESCAPE '\'
      )
      OR (
        char_length(v_digits) >= 2
        AND p.public_member_code IS NOT NULL
        AND regexp_replace(p.public_member_code, '[^0-9]', '', 'g') LIKE ('%' || v_digits || '%')
      )
    )
  ORDER BY
    CASE WHEN lower(p.first_name) LIKE (lower(v_escaped) || '%') ESCAPE '\' THEN 0 ELSE 1 END,
    p.verified DESC,
    p.first_name ASC
  LIMIT v_safe_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.search_members_for_date_invitation(text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_members_for_date_invitation(text, int) TO authenticated;

-- ---------------------------------------------------------------------
-- 7. RPC: CALLER'S AUTHORITATIVE DATE INVITATION ALLOWANCE
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_date_invitation_allowance()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid          uuid := auth.uid();
  v_sub          public.subscriptions%ROWTYPE;
  v_period_start timestamptz;
  v_period_end   timestamptz;
  v_used         int := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  SELECT s.*
  INTO v_sub
  FROM public.subscriptions s
  WHERE s.user_id = v_uid
    AND s.status = 'active'
    AND (s.expires_at IS NULL OR s.expires_at > now())
  ORDER BY
    CASE s.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 WHEN 'connect' THEN 1 ELSE 0 END DESC,
    s.expires_at DESC NULLS FIRST,
    s.started_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'plan_id', NULL,
      'eligible', false,
      'reason', 'MEMBERSHIP_REQUIRED',
      'quota_limit', 0,
      'used_count', 0,
      'remaining_count', 0,
      'unlimited', false,
      'subscription_id', NULL,
      'billing_period_start', NULL,
      'billing_period_end', NULL
    );
  END IF;

  IF v_sub.plan_id = 'connect' THEN
    RETURN jsonb_build_object(
      'plan_id', 'connect',
      'eligible', false,
      'reason', 'SELECT_NOT_ELIGIBLE',
      'quota_limit', 0,
      'used_count', 0,
      'remaining_count', 0,
      'unlimited', false,
      'subscription_id', v_sub.id,
      'billing_period_start', v_sub.started_at,
      'billing_period_end', v_sub.expires_at
    );
  END IF;

  SELECT bp.period_start, bp.period_end
  INTO v_period_start, v_period_end
  FROM public.compute_subscription_billing_period(v_sub.started_at, v_sub.expires_at, now()) bp;

  SELECT count(*)::int
  INTO v_used
  FROM public.member_date_invitations mdi
  WHERE mdi.sender_id = v_uid
    AND mdi.subscription_id = v_sub.id
    AND mdi.billing_period_start = v_period_start
    AND mdi.billing_period_end = v_period_end;

  IF v_sub.plan_id = 'elite' THEN
    RETURN jsonb_build_object(
      'plan_id', 'elite',
      'eligible', true,
      'reason', NULL,
      'quota_limit', NULL,
      'used_count', v_used,
      'remaining_count', NULL,
      'unlimited', true,
      'subscription_id', v_sub.id,
      'billing_period_start', v_period_start,
      'billing_period_end', v_period_end
    );
  END IF;

  -- Signature (plus): 50 invitations per billing period
  RETURN jsonb_build_object(
    'plan_id', 'plus',
    'eligible', true,
    'reason', NULL,
    'quota_limit', 50,
    'used_count', v_used,
    'remaining_count', GREATEST(0, 50 - v_used),
    'unlimited', false,
    'subscription_id', v_sub.id,
    'billing_period_start', v_period_start,
    'billing_period_end', v_period_end
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_date_invitation_allowance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_date_invitation_allowance() TO authenticated;

-- ---------------------------------------------------------------------
-- 8. RPC: SEND MEMBER DATE INVITATION (CONCURRENCY-SAFE QUOTA LOCKING)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.send_member_date_invitation(
  p_recipient_id uuid,
  p_message      text DEFAULT NULL
)
RETURNS public.member_date_invitations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid           uuid := auth.uid();
  v_sender        public.profiles%ROWTYPE;
  v_recipient     public.profiles%ROWTYPE;
  v_sub           public.subscriptions%ROWTYPE;
  v_period_start  timestamptz;
  v_period_end    timestamptz;
  v_used          int;
  v_clean_msg     text;
  v_inv           public.member_date_invitations%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in to send a Date Invitation.';
  END IF;

  IF p_recipient_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_RECIPIENT: Select a member to invite.';
  END IF;

  IF p_recipient_id = v_uid THEN
    RAISE EXCEPTION 'SELF_INVITATION_NOT_ALLOWED: You cannot send a Date Invitation to yourself.';
  END IF;

  -- Lock sender profile row FIRST so concurrent requests from the same user serialize cleanly
  SELECT * INTO v_sender
  FROM public.profiles
  WHERE id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND: Sender profile does not exist.';
  END IF;

  -- Lock active, non-expired, non-cancelled subscription record
  SELECT s.* INTO v_sub
  FROM public.subscriptions s
  WHERE s.user_id = v_uid
    AND s.status = 'active'
    AND (s.expires_at IS NULL OR s.expires_at > now())
  ORDER BY
    CASE s.plan_id WHEN 'elite' THEN 3 WHEN 'plus' THEN 2 WHEN 'connect' THEN 1 ELSE 0 END DESC,
    s.expires_at DESC NULLS FIRST,
    s.started_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MEMBERSHIP_REQUIRED: Date Invitations require an active Signature or Privé membership.';
  END IF;

  IF v_sub.plan_id = 'connect' THEN
    RAISE EXCEPTION 'SELECT_NOT_ELIGIBLE: Select members cannot send Date Invitations. Upgrade to Signature (50/period) or Privé (unlimited).';
  END IF;

  IF v_sub.plan_id NOT IN ('plus', 'elite') THEN
    RAISE EXCEPTION 'MEMBERSHIP_REQUIRED: Active Signature or Privé membership required.';
  END IF;

  -- Verify recipient exists and is eligible
  SELECT * INTO v_recipient
  FROM public.profiles
  WHERE id = p_recipient_id;

  IF NOT FOUND OR v_recipient.is_admin = true THEN
    RAISE EXCEPTION 'RECIPIENT_NOT_FOUND: Member is not available for Date Invitations.';
  END IF;

  -- Bidirectional block check
  IF EXISTS (
    SELECT 1 FROM public.blocks b
    WHERE (b.blocker_id = v_uid AND b.blocked_id = p_recipient_id)
       OR (b.blocker_id = p_recipient_id AND b.blocked_id = v_uid)
  ) THEN
    RAISE EXCEPTION 'USER_BLOCKED: Cannot send a Date Invitation to this member.';
  END IF;

  -- Prevent duplicate pending invitation between the same pair
  IF EXISTS (
    SELECT 1 FROM public.member_date_invitations mdi
    WHERE mdi.status = 'pending'
      AND LEAST(mdi.sender_id, mdi.recipient_id) = LEAST(v_uid, p_recipient_id)
      AND GREATEST(mdi.sender_id, mdi.recipient_id) = GREATEST(v_uid, p_recipient_id)
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_PENDING_INVITATION: A pending Date Invitation already exists between you and this member.';
  END IF;

  -- Compute active billing period window & enforce Signature 50-invitation cap
  SELECT bp.period_start, bp.period_end
  INTO v_period_start, v_period_end
  FROM public.compute_subscription_billing_period(v_sub.started_at, v_sub.expires_at, now()) bp;

  IF v_sub.plan_id = 'plus' THEN
    SELECT count(*)::int INTO v_used
    FROM public.member_date_invitations mdi
    WHERE mdi.sender_id = v_uid
      AND mdi.subscription_id = v_sub.id
      AND mdi.billing_period_start = v_period_start
      AND mdi.billing_period_end = v_period_end;

    IF v_used >= 50 THEN
      RAISE EXCEPTION 'INVITATION_QUOTA_EXCEEDED: You have used all 50 Date Invitations for this Signature billing period. Upgrade to Privé for unlimited invitations.';
    END IF;
  END IF;

  v_clean_msg := NULLIF(btrim(COALESCE(p_message, '')), '');
  IF v_clean_msg IS NOT NULL AND char_length(v_clean_msg) > 500 THEN
    RAISE EXCEPTION 'MESSAGE_TOO_LONG: Invitation note must be 500 characters or fewer.';
  END IF;

  INSERT INTO public.member_date_invitations (
    sender_id,
    recipient_id,
    status,
    arrangement,
    subscription_id,
    plan_id,
    billing_period_start,
    billing_period_end,
    message
  )
  VALUES (
    v_uid,
    p_recipient_id,
    'pending',
    'undecided',
    v_sub.id,
    v_sub.plan_id,
    v_period_start,
    v_period_end,
    v_clean_msg
  )
  RETURNING * INTO v_inv;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    p_recipient_id,
    'date_invitation',
    'New Date Invitation from ' || v_sender.first_name,
    v_sender.first_name || ' sent you a Date Invitation. Open Dates & invitations to accept or decline.',
    '/bookings?memberInvite=' || v_inv.id::text
  );

  RETURN v_inv;
END;
$$;

REVOKE ALL ON FUNCTION public.send_member_date_invitation(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_member_date_invitation(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------
-- 9. RPC: RESPOND TO MEMBER DATE INVITATION (ACCEPT / DECLINE)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_to_member_date_invitation(
  p_invitation_id uuid,
  p_accept        boolean
)
RETURNS public.member_date_invitations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid       uuid := auth.uid();
  v_inv       public.member_date_invitations%ROWTYPE;
  v_recipient public.profiles%ROWTYPE;
  v_new_stat  text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in to respond.';
  END IF;

  SELECT * INTO v_inv
  FROM public.member_date_invitations
  WHERE id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Date Invitation not found.';
  END IF;

  IF v_inv.recipient_id <> v_uid THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only the invited member can respond to this Date Invitation.';
  END IF;

  IF v_inv.status <> 'pending' THEN
    RAISE EXCEPTION 'ALREADY_RESPONDED: This Date Invitation has already been %.', v_inv.status;
  END IF;

  IF p_accept AND EXISTS (
    SELECT 1 FROM public.blocks b
    WHERE (b.blocker_id = v_inv.sender_id AND b.blocked_id = v_inv.recipient_id)
       OR (b.blocker_id = v_inv.recipient_id AND b.blocked_id = v_inv.sender_id)
  ) THEN
    RAISE EXCEPTION 'USER_BLOCKED: Cannot accept an invitation from a blocked member.';
  END IF;

  SELECT * INTO v_recipient FROM public.profiles WHERE id = v_uid;

  v_new_stat := CASE WHEN p_accept THEN 'accepted' ELSE 'declined' END;

  UPDATE public.member_date_invitations
  SET status       = v_new_stat,
      responded_at = now()
  WHERE id = v_inv.id
  RETURNING * INTO v_inv;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    v_inv.sender_id,
    'date_invitation',
    CASE
      WHEN p_accept THEN v_recipient.first_name || ' accepted your Date Invitation'
      ELSE v_recipient.first_name || ' declined your Date Invitation'
    END,
    CASE
      WHEN p_accept THEN 'Choose Make a Reservation at a Datevra café or Manage by Own to plan your date.'
      ELSE v_recipient.first_name || ' respectfully declined your Date Invitation.'
    END,
    '/bookings?memberInvite=' || v_inv.id::text
  );

  RETURN v_inv;
END;
$$;

REVOKE ALL ON FUNCTION public.respond_to_member_date_invitation(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_member_date_invitation(uuid, boolean) TO authenticated;

-- ---------------------------------------------------------------------
-- 10. RPC: POST-ACCEPTANCE CHOICE — MANAGE BY OWN
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.choose_date_invitation_manage_by_own(
  p_invitation_id uuid
)
RETURNS public.member_date_invitations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_inv      public.member_date_invitations%ROWTYPE;
  v_actor    public.profiles%ROWTYPE;
  v_other_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  SELECT * INTO v_inv
  FROM public.member_date_invitations
  WHERE id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Date Invitation not found.';
  END IF;

  IF v_inv.sender_id <> v_uid AND v_inv.recipient_id <> v_uid THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only participants of this invitation can update its arrangement.';
  END IF;

  IF v_inv.status <> 'accepted' THEN
    RAISE EXCEPTION 'INVITATION_NOT_ACCEPTED: Only accepted Date Invitations can be arranged.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.date_invitation_reservations r
    WHERE r.invitation_id = v_inv.id
  ) OR v_inv.arrangement = 'reservation_requested' THEN
    RAISE EXCEPTION 'RESERVATION_ALREADY_EXISTS: A café reservation request already exists for this invitation.';
  END IF;

  -- Idempotent guard: already set to manage_by_own → return without duplicate notification
  IF v_inv.arrangement = 'manage_by_own' THEN
    RETURN v_inv;
  END IF;

  SELECT * INTO v_actor FROM public.profiles WHERE id = v_uid;
  v_other_id := CASE WHEN v_inv.sender_id = v_uid THEN v_inv.recipient_id ELSE v_inv.sender_id END;

  UPDATE public.member_date_invitations
  SET arrangement             = 'manage_by_own',
      arrangement_selected_by = v_uid,
      arrangement_selected_at = now()
  WHERE id = v_inv.id
  RETURNING * INTO v_inv;

  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES (
    v_other_id,
    'date_invitation',
    'Date will be managed independently',
    v_actor.first_name || ' selected Manage by Own for your accepted Date Invitation. No café reservation request was submitted.',
    '/bookings?memberInvite=' || v_inv.id::text
  );

  RETURN v_inv;
END;
$$;

REVOKE ALL ON FUNCTION public.choose_date_invitation_manage_by_own(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.choose_date_invitation_manage_by_own(uuid) TO authenticated;

-- ---------------------------------------------------------------------
-- 11. RPC: POST-ACCEPTANCE CHOICE — MAKE A RESERVATION (REAL CAFÉS)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_date_invitation_reservation(
  p_invitation_id    uuid,
  p_cafe_id          text,
  p_reservation_date text,
  p_preferred_time   text,
  p_guest_count      int DEFAULT 2,
  p_special_requests text DEFAULT ''
)
RETURNS public.date_invitation_reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid           uuid := auth.uid();
  v_inv           public.member_date_invitations%ROWTYPE;
  v_cafe          public.cafes%ROWTYPE;
  v_actor         public.profiles%ROWTYPE;
  v_res           public.date_invitation_reservations%ROWTYPE;
  v_parsed_date   date;
  v_clean_time    text := btrim(COALESCE(p_preferred_time, ''));
  v_clean_notes   text := btrim(COALESCE(p_special_requests, ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in to request a café reservation.';
  END IF;

  SELECT * INTO v_inv
  FROM public.member_date_invitations
  WHERE id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Date Invitation not found.';
  END IF;

  IF v_inv.sender_id <> v_uid AND v_inv.recipient_id <> v_uid THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only participants of this invitation can submit a reservation request.';
  END IF;

  IF v_inv.status <> 'accepted' THEN
    RAISE EXCEPTION 'INVITATION_NOT_ACCEPTED: Reservations can only be requested for accepted Date Invitations.';
  END IF;

  IF v_inv.arrangement = 'manage_by_own' THEN
    RAISE EXCEPTION 'ARRANGEMENT_ALREADY_CHOSEN: This accepted invitation is already set to Manage by Own.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.date_invitation_reservations r
    WHERE r.invitation_id = v_inv.id
  ) THEN
    RAISE EXCEPTION 'RESERVATION_ALREADY_EXISTS: A reservation request has already been submitted for this Date Invitation.';
  END IF;

  -- Validate café exists in real public.cafes table
  SELECT * INTO v_cafe
  FROM public.cafes
  WHERE id = btrim(COALESCE(p_cafe_id, ''));

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAFE_NOT_FOUND: Selected café does not exist.';
  END IF;

  -- Validate date format and non-past date
  IF p_reservation_date IS NULL OR p_reservation_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'INVALID_DATE: Reservation date must use YYYY-MM-DD format.';
  END IF;

  BEGIN
    v_parsed_date := p_reservation_date::date;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'INVALID_DATE: Reservation date is not a valid calendar date.';
  END;

  IF v_parsed_date < current_date THEN
    RAISE EXCEPTION 'INVALID_DATE: Reservation date cannot be in the past.';
  END IF;

  IF char_length(v_clean_time) < 2 OR char_length(v_clean_time) > 40 THEN
    RAISE EXCEPTION 'INVALID_TIME: Please select a valid preferred time.';
  END IF;

  IF p_guest_count IS NULL OR p_guest_count < 1 OR p_guest_count > 10 THEN
    RAISE EXCEPTION 'INVALID_GUEST_COUNT: Number of guests must be between 1 and 10.';
  END IF;

  IF char_length(v_clean_notes) > 1000 THEN
    RAISE EXCEPTION 'NOTES_TOO_LONG: Special requests must be 1000 characters or fewer.';
  END IF;

  SELECT * INTO v_actor FROM public.profiles WHERE id = v_uid;

  INSERT INTO public.date_invitation_reservations (
    invitation_id,
    sender_id,
    recipient_id,
    requested_by_user_id,
    cafe_id,
    cafe_name,
    reservation_date,
    preferred_time,
    guest_count,
    special_requests,
    status
  )
  VALUES (
    v_inv.id,
    v_inv.sender_id,
    v_inv.recipient_id,
    v_uid,
    v_cafe.id,
    v_cafe.name,
    p_reservation_date,
    v_clean_time,
    p_guest_count,
    v_clean_notes,
    'pending'
  )
  RETURNING * INTO v_res;

  UPDATE public.member_date_invitations
  SET arrangement             = 'reservation_requested',
      arrangement_selected_by = v_uid,
      arrangement_selected_at = now()
  WHERE id = v_inv.id;

  -- Notify both participants
  INSERT INTO public.notifications (user_id, kind, title, body, link)
  VALUES
    (
      v_inv.sender_id,
      'booking',
      'Reservation request submitted — ' || v_cafe.name,
      v_actor.first_name || ' requested a table at ' || v_cafe.name || ' for ' || p_reservation_date || ' at ' || v_clean_time || ' (' || p_guest_count || ' guests). Status: Pending review.',
      '/bookings?memberInvite=' || v_inv.id::text
    ),
    (
      v_inv.recipient_id,
      'booking',
      'Reservation request submitted — ' || v_cafe.name,
      v_actor.first_name || ' requested a table at ' || v_cafe.name || ' for ' || p_reservation_date || ' at ' || v_clean_time || ' (' || p_guest_count || ' guests). Status: Pending review.',
      '/bookings?memberInvite=' || v_inv.id::text
    );

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_date_invitation_reservation(uuid, text, text, text, int, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_date_invitation_reservation(uuid, text, text, text, int, text) TO authenticated;

-- ---------------------------------------------------------------------
-- 12. RPC: ADMIN UPDATE RESERVATION STATUS (ADMIN-ONLY + NOTIFICATIONS)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_invitation_reservation_status(
  p_reservation_id uuid,
  p_status         text,
  p_admin_note     text DEFAULT NULL
)
RETURNS public.date_invitation_reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin_id   uuid := auth.uid();
  v_res        public.date_invitation_reservations%ROWTYPE;
  v_prev_stat  text;
  v_clean_stat text := lower(btrim(COALESCE(p_status, '')));
  v_clean_note text;
  v_body       text;
BEGIN
  IF v_admin_id IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  IF v_clean_stat NOT IN ('pending','approved','confirmed','rejected','cancelled') THEN
    RAISE EXCEPTION 'INVALID_STATUS: Status must be pending, approved, confirmed, rejected, or cancelled.';
  END IF;

  SELECT * INTO v_res
  FROM public.date_invitation_reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND: Reservation request not found.';
  END IF;

  v_prev_stat := v_res.status;
  v_clean_note := CASE
    WHEN p_admin_note IS NULL THEN v_res.admin_note
    ELSE left(btrim(p_admin_note), 1000)
  END;

  UPDATE public.date_invitation_reservations
  SET status               = v_clean_stat,
      admin_note           = v_clean_note,
      reviewed_by_admin_id = v_admin_id,
      reviewed_at          = now()
  WHERE id = v_res.id
  RETURNING * INTO v_res;

  INSERT INTO public.activity_logs (actor_id, actor_role, action, detail)
  VALUES (
    v_admin_id,
    'admin',
    'invitation_reservation.status',
    'Reservation ' || v_res.id::text || ' at ' || v_res.cafe_name || ': ' || v_prev_stat || ' -> ' || v_clean_stat
      || CASE WHEN v_clean_note <> '' THEN ' (' || v_clean_note || ')' ELSE '' END
  );

  -- Send notifications only when status actually changed (avoid duplicate spam)
  IF v_prev_stat <> v_clean_stat THEN
    v_body := 'Your reservation request at ' || v_res.cafe_name || ' on ' || v_res.reservation_date
      || ' at ' || v_res.preferred_time || ' is now ' || v_clean_stat || '.'
      || CASE WHEN v_clean_note <> '' THEN ' Note: ' || v_clean_note ELSE '' END;

    INSERT INTO public.notifications (user_id, kind, title, body, link)
    VALUES
      (
        v_res.sender_id,
        'booking',
        'Reservation ' || initcap(v_clean_stat) || ' — ' || v_res.cafe_name,
        v_body,
        '/bookings?memberInvite=' || v_res.invitation_id::text
      ),
      (
        v_res.recipient_id,
        'booking',
        'Reservation ' || initcap(v_clean_stat) || ' — ' || v_res.cafe_name,
        v_body,
        '/bookings?memberInvite=' || v_res.invitation_id::text
      );
  END IF;

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_invitation_reservation_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_invitation_reservation_status(uuid, text, text) TO authenticated;

-- ---------------------------------------------------------------------
-- 13. READ RPCs WITH SAFE PUBLIC PROFILE PROJECTIONS
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_my_member_date_invitations()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_out jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', mdi.id,
        'sender_id', mdi.sender_id,
        'recipient_id', mdi.recipient_id,
        'status', mdi.status,
        'arrangement', mdi.arrangement,
        'subscription_id', mdi.subscription_id,
        'plan_id', mdi.plan_id,
        'billing_period_start', mdi.billing_period_start,
        'billing_period_end', mdi.billing_period_end,
        'message', mdi.message,
        'responded_at', mdi.responded_at,
        'arrangement_selected_by', mdi.arrangement_selected_by,
        'arrangement_selected_at', mdi.arrangement_selected_at,
        'created_at', mdi.created_at,
        'updated_at', mdi.updated_at,
        'sender', jsonb_build_object(
          'id', sp.id,
          'first_name', sp.first_name,
          'age', sp.age,
          'city', sp.city,
          'photo', COALESCE(sp.photos[1], ''),
          'verified', sp.verified,
          'plan_id', CASE WHEN sp.plan_id IN ('connect','plus','elite') AND (sp.plan_expires_at IS NULL OR sp.plan_expires_at > now()) THEN sp.plan_id ELSE NULL END,
          'public_member_code', COALESCE(sp.public_member_code, '')
        ),
        'recipient', jsonb_build_object(
          'id', rp.id,
          'first_name', rp.first_name,
          'age', rp.age,
          'city', rp.city,
          'photo', COALESCE(rp.photos[1], ''),
          'verified', rp.verified,
          'plan_id', CASE WHEN rp.plan_id IN ('connect','plus','elite') AND (rp.plan_expires_at IS NULL OR rp.plan_expires_at > now()) THEN rp.plan_id ELSE NULL END,
          'public_member_code', COALESCE(rp.public_member_code, '')
        ),
        'reservation', CASE
          WHEN r.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', r.id,
            'invitation_id', r.invitation_id,
            'sender_id', r.sender_id,
            'recipient_id', r.recipient_id,
            'requested_by_user_id', r.requested_by_user_id,
            'cafe_id', r.cafe_id,
            'cafe_name', r.cafe_name,
            'reservation_date', r.reservation_date,
            'preferred_time', r.preferred_time,
            'guest_count', r.guest_count,
            'special_requests', r.special_requests,
            'status', r.status,
            'admin_note', r.admin_note,
            'reviewed_by_admin_id', r.reviewed_by_admin_id,
            'reviewed_at', r.reviewed_at,
            'created_at', r.created_at,
            'updated_at', r.updated_at
          )
        END
      )
      ORDER BY mdi.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_out
  FROM public.member_date_invitations mdi
  JOIN public.profiles sp ON sp.id = mdi.sender_id
  JOIN public.profiles rp ON rp.id = mdi.recipient_id
  LEFT JOIN public.date_invitation_reservations r ON r.invitation_id = mdi.id
  WHERE mdi.sender_id = v_uid OR mdi.recipient_id = v_uid;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.list_my_member_date_invitations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_member_date_invitations() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_invitation_reservations()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_out jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Administrator privileges required.';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'invitation_id', r.invitation_id,
        'sender_id', r.sender_id,
        'recipient_id', r.recipient_id,
        'requested_by_user_id', r.requested_by_user_id,
        'sender_name', sp.first_name,
        'recipient_name', rp.first_name,
        'requested_by_name', reqp.first_name,
        'cafe_id', r.cafe_id,
        'cafe_name', r.cafe_name,
        'cafe_city', COALESCE(c.city, ''),
        'reservation_date', r.reservation_date,
        'preferred_time', r.preferred_time,
        'guest_count', r.guest_count,
        'special_requests', r.special_requests,
        'status', r.status,
        'admin_note', r.admin_note,
        'reviewed_by_admin_id', r.reviewed_by_admin_id,
        'reviewed_at', r.reviewed_at,
        'created_at', r.created_at,
        'updated_at', r.updated_at
      )
      ORDER BY
        CASE r.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 WHEN 'confirmed' THEN 2 ELSE 3 END,
        r.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_out
  FROM public.date_invitation_reservations r
  JOIN public.profiles sp   ON sp.id = r.sender_id
  JOIN public.profiles rp   ON rp.id = r.recipient_id
  JOIN public.profiles reqp ON reqp.id = r.requested_by_user_id
  LEFT JOIN public.cafes c  ON c.id = r.cafe_id;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_invitation_reservations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_invitation_reservations() TO authenticated;
