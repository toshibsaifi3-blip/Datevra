-- ============================================================================
-- DATEVRA Migration 036: Server-Side Active Membership Tier Resolution in
-- Discovery RPCs
--
-- Prerequisites:
--   - Migrations 001–003 applied (public.profiles, public.blocks,
--     public.discovery_profiles(), public.discovery_profile(uuid)).
--
-- Problem addressed:
--   - public.discovery_profiles() and public.discovery_profile(p_id uuid)
--     previously returned raw p.plan_id while intentionally withholding
--     p.plan_expires_at for member privacy.
--   - If a paid membership expired before cached profiles.plan_id was
--     reconciled, other members viewing that profile via discovery RPCs
--     could still see the stale paid tier.
--
-- Fix (additive, non-destructive, idempotent):
--   - Re-creates public.discovery_profiles() and public.discovery_profile(uuid)
--     with identical signatures, 18 return columns/types, SECURITY DEFINER,
--     STABLE volatility, search_path, auth.uid() guard, bidirectional block
--     filtering, and REVOKE/GRANT permissions.
--   - Resolves plan_id server-side using p.plan_id and p.plan_expires_at:
--       * 'connect' → 'connect' (Select)   when active or lifetime
--       * 'plus'    → 'plus'    (Signature) when active or lifetime
--       * 'elite'   → 'elite'   (Privé)     when active or lifetime
--       * expired (plan_expires_at <= now()), NULL, or unrecognized → NULL (Free)
--   - Preserves Datevra lifetime-membership semantics:
--       plan_expires_at IS NULL with a valid paid plan_id remains active.
--   - Never exposes plan_expires_at, email, subscription IDs, or payment
--     details to other members.
--
-- Re-runnable: CREATE OR REPLACE FUNCTION + explicit REVOKE/GRANT.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. All discoverable profiles for the caller (server-normalized active tier)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.discovery_profiles()
RETURNS TABLE (
  id                  uuid,
  first_name          text,
  age                 int,
  gender              text,
  interested_in       text,
  city                text,
  bio                 text,
  interests           text[],
  hobbies             text[],
  relationship_intent text,
  lifestyle           text[],
  photos              text[],
  verified            boolean,
  online              boolean,
  last_active         timestamptz,
  profile_complete    int,
  plan_id             text,
  created_at          timestamptz
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    p.id,
    p.first_name,
    p.age,
    p.gender,
    p.interested_in,
    p.city,
    p.bio,
    p.interests,
    p.hobbies,
    p.relationship_intent,
    p.lifestyle,
    p.photos,
    p.verified,
    p.online,
    p.last_active,
    p.profile_complete,
    CASE
      WHEN p.plan_id IN ('connect', 'plus', 'elite')
       AND (p.plan_expires_at IS NULL OR p.plan_expires_at > now())
      THEN p.plan_id
      ELSE NULL
    END AS plan_id,
    p.created_at
  FROM public.profiles p
  WHERE auth.uid() IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.blocks b
      WHERE (b.blocker_id = auth.uid() AND b.blocked_id = p.id)
         OR (b.blocker_id = p.id AND b.blocked_id = auth.uid())
    );
$$;

COMMENT ON FUNCTION public.discovery_profiles() IS
  'Member-safe discovery set. SECURITY DEFINER bypasses own-row profiles RLS while enforcing caller auth.uid() and bidirectional block filtering. Normalizes plan_id server-side using plan_expires_at (preserving NULL lifetime memberships, returning NULL when expired or invalid) without exposing email, plan_expires_at, or billing details.';

REVOKE ALL ON FUNCTION public.discovery_profiles() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discovery_profiles() TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Single discoverable profile for the caller (server-normalized active tier)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.discovery_profile(p_id uuid)
RETURNS TABLE (
  id                  uuid,
  first_name          text,
  age                 int,
  gender              text,
  interested_in       text,
  city                text,
  bio                 text,
  interests           text[],
  hobbies             text[],
  relationship_intent text,
  lifestyle           text[],
  photos              text[],
  verified            boolean,
  online              boolean,
  last_active         timestamptz,
  profile_complete    int,
  plan_id             text,
  created_at          timestamptz
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    p.id,
    p.first_name,
    p.age,
    p.gender,
    p.interested_in,
    p.city,
    p.bio,
    p.interests,
    p.hobbies,
    p.relationship_intent,
    p.lifestyle,
    p.photos,
    p.verified,
    p.online,
    p.last_active,
    p.profile_complete,
    CASE
      WHEN p.plan_id IN ('connect', 'plus', 'elite')
       AND (p.plan_expires_at IS NULL OR p.plan_expires_at > now())
      THEN p.plan_id
      ELSE NULL
    END AS plan_id,
    p.created_at
  FROM public.profiles p
  WHERE p.id = p_id
    AND auth.uid() IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.blocks b
      WHERE (b.blocker_id = auth.uid() AND b.blocked_id = p.id)
         OR (b.blocker_id = p.id AND b.blocked_id = auth.uid())
    );
$$;

COMMENT ON FUNCTION public.discovery_profile(uuid) IS
  'Single member-safe profile lookup. Returns zero rows when blocked in either direction or not found. Normalizes plan_id server-side using plan_expires_at (preserving NULL lifetime memberships, returning NULL when expired or invalid) without exposing email, plan_expires_at, or billing details.';

REVOKE ALL ON FUNCTION public.discovery_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discovery_profile(uuid) TO authenticated;
