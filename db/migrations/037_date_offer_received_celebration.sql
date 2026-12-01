-- =====================================================================
-- 037_date_offer_received_celebration.sql
--
-- Additive server-side per-recipient acknowledgement for the Date Offer
-- Received celebration video.
--
-- Goals:
-- 1. Persist per-recipient celebration consumption across devices,
--    sessions, page refreshes, and realtime reconnects.
-- 2. Backfill existing pre-migration rows so historical date offers
--    never trigger as new celebrations after this migration is applied.
-- 3. Provide a single idempotent, recipient-scoped SECURITY DEFINER RPC
--    `public.acknowledge_date_offer_celebration(text, uuid)` without
--    altering any acceptance, booking, payment, membership, or admin
--    workflows.
-- =====================================================================

-- 1. Additive per-recipient celebration acknowledgement columns
ALTER TABLE public.automatic_date_offers
  ADD COLUMN IF NOT EXISTS user_a_celebration_shown_at timestamptz,
  ADD COLUMN IF NOT EXISTS user_b_celebration_shown_at timestamptz;

ALTER TABLE public.manual_date_offers
  ADD COLUMN IF NOT EXISTS user_a_celebration_shown_at timestamptz,
  ADD COLUMN IF NOT EXISTS user_b_celebration_shown_at timestamptz;

-- 2. Backfill existing historical rows so old date offers never fire
--    as new celebrations when this migration is applied.
--    All newly created offers after this migration start with NULL.
UPDATE public.automatic_date_offers
   SET user_a_celebration_shown_at = COALESCE(user_a_celebration_shown_at, created_at),
       user_b_celebration_shown_at = COALESCE(user_b_celebration_shown_at, created_at)
 WHERE user_a_celebration_shown_at IS NULL
    OR user_b_celebration_shown_at IS NULL;

UPDATE public.manual_date_offers
   SET user_a_celebration_shown_at = COALESCE(user_a_celebration_shown_at, created_at),
       user_b_celebration_shown_at = COALESCE(user_b_celebration_shown_at, created_at)
 WHERE user_a_celebration_shown_at IS NULL
    OR user_b_celebration_shown_at IS NULL;

-- 3. Idempotent, recipient-scoped acknowledgement RPC
CREATE OR REPLACE FUNCTION public.acknowledge_date_offer_celebration(
  p_offer_source text,
  p_offer_id uuid
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_source text := lower(trim(coalesce(p_offer_source, '')));
  v_shown_at timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Sign in required to acknowledge a date offer celebration.';
  END IF;

  IF p_offer_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_OFFER_ID: Offer ID is required.';
  END IF;

  IF v_source NOT IN ('automatic', 'manual') THEN
    RAISE EXCEPTION 'INVALID_OFFER_SOURCE: Offer source must be automatic or manual.';
  END IF;

  IF v_source = 'automatic' THEN
    UPDATE public.automatic_date_offers
       SET user_a_celebration_shown_at = CASE
             WHEN user_a = v_uid THEN COALESCE(user_a_celebration_shown_at, now())
             ELSE user_a_celebration_shown_at
           END,
           user_b_celebration_shown_at = CASE
             WHEN user_b = v_uid THEN COALESCE(user_b_celebration_shown_at, now())
             ELSE user_b_celebration_shown_at
           END
     WHERE id = p_offer_id
       AND (user_a = v_uid OR user_b = v_uid)
    RETURNING CASE
      WHEN user_a = v_uid THEN user_a_celebration_shown_at
      ELSE user_b_celebration_shown_at
    END
      INTO v_shown_at;
  ELSE
    UPDATE public.manual_date_offers
       SET user_a_celebration_shown_at = CASE
             WHEN user_a = v_uid THEN COALESCE(user_a_celebration_shown_at, now())
             ELSE user_a_celebration_shown_at
           END,
           user_b_celebration_shown_at = CASE
             WHEN user_b = v_uid THEN COALESCE(user_b_celebration_shown_at, now())
             ELSE user_b_celebration_shown_at
           END
     WHERE id = p_offer_id
       AND (user_a = v_uid OR user_b = v_uid)
    RETURNING CASE
      WHEN user_a = v_uid THEN user_a_celebration_shown_at
      ELSE user_b_celebration_shown_at
    END
      INTO v_shown_at;
  END IF;

  IF v_shown_at IS NULL THEN
    RAISE EXCEPTION 'OFFER_NOT_FOUND_OR_UNAUTHORIZED: Date offer not found for caller.';
  END IF;

  RETURN v_shown_at;
END;
$$;

REVOKE ALL ON FUNCTION public.acknowledge_date_offer_celebration(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_date_offer_celebration(text, uuid) TO authenticated;
