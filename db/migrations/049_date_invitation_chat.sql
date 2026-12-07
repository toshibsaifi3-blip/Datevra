-- ============================================================================
-- Datevra Migration 049: Date Invitation "CHAT" Option
-- ============================================================================
-- Adds the third post-acceptance action ("CHAT") to the accepted member Date
-- Invitation flow while preserving existing MAKE A RESERVATION and MANAGE BY
-- OWN workflows untouched.
--
-- What this migration does (strictly additive & idempotent):
--   1. Creates SECURITY DEFINER RPC public.open_date_invitation_chat(p_invitation_id uuid)
--      which:
--      - Requires an authenticated caller who is a direct participant
--        (sender_id or recipient_id) of the invitation.
--      - Requires the invitation status to be 'accepted'.
--      - Enforces bidirectional block exclusion via public.blocks.
--      - Acquires canonical pair lock (public.lock_matchmaking_pair) to
--        eliminate race conditions and duplicate conversations.
--      - Reuses any existing public.conversations row between the two
--        participants instead of creating a duplicate.
--      - If no conversation exists yet, reuses or creates the canonical
--        public.matches row and public.conversations row without creating any
--        café reservation, without altering invitation arrangement, and
--        without inserting duplicate notifications.
--   2. Updates public.respond_to_member_date_invitation acceptance
--      notification copy to mention all three post-acceptance options:
--      Make a Reservation, Manage by Own, or Chat.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. RPC: OPEN OR CREATE CONVERSATION FOR AN ACCEPTED MEMBER DATE INVITATION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.open_date_invitation_chat(
  p_invitation_id uuid
)
RETURNS public.conversations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_inv      public.member_date_invitations%ROWTYPE;
  v_a        uuid;
  v_b        uuid;
  v_match_id uuid;
  v_compat   integer;
  v_conv     public.conversations%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED: Sign in required.';
  END IF;

  IF p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Date Invitation not found.';
  END IF;

  SELECT * INTO v_inv
  FROM public.member_date_invitations
  WHERE id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Date Invitation not found.';
  END IF;

  -- Strict participant authorization: unrelated users cannot open this chat
  IF v_inv.sender_id <> v_uid AND v_inv.recipient_id <> v_uid THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only participants of this invitation can open its chat.';
  END IF;

  IF v_inv.status <> 'accepted' THEN
    RAISE EXCEPTION 'INVITATION_NOT_ACCEPTED: Chat is available once the Date Invitation has been accepted.';
  END IF;

  v_a := LEAST(v_inv.sender_id, v_inv.recipient_id);
  v_b := GREATEST(v_inv.sender_id, v_inv.recipient_id);

  -- Canonical pair lock prevents concurrent duplicate match/conversation creation
  PERFORM public.lock_matchmaking_pair(v_a, v_b);

  -- Enforce bidirectional block rules (neither blocked party can open chat)
  IF EXISTS (
    SELECT 1
    FROM public.blocks bl
    WHERE (bl.blocker_id = v_a AND bl.blocked_id = v_b)
       OR (bl.blocker_id = v_b AND bl.blocked_id = v_a)
  ) THEN
    RAISE EXCEPTION 'USER_BLOCKED: Chat is unavailable because a block exists between these members.';
  END IF;

  -- Both member profiles must still exist
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_a)
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_b) THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND: One of the participants is no longer available.';
  END IF;

  -- 1) Reuse existing private conversation between these exact two participants
  SELECT c.* INTO v_conv
  FROM public.conversations c
  WHERE c.participant_ids @> ARRAY[v_a, v_b]
    AND array_length(c.participant_ids, 1) = 2
  ORDER BY c.created_at ASC
  LIMIT 1;

  IF FOUND THEN
    RETURN v_conv;
  END IF;

  -- 2) Otherwise reuse or create the canonical pair match row required by conversations.match_id FK
  SELECT m.id INTO v_match_id
  FROM public.matches m
  WHERE m.user_a = v_a
    AND m.user_b = v_b
  LIMIT 1;

  IF v_match_id IS NULL THEN
    BEGIN
      v_compat := LEAST(100, GREATEST(0, COALESCE(public.calculate_pair_compatibility(v_a, v_b), 0)));
    EXCEPTION WHEN OTHERS THEN
      v_compat := 0;
    END;

    INSERT INTO public.matches (user_a, user_b, compatibility, factors)
    VALUES (v_a, v_b, v_compat, ARRAY['Accepted Date Invitation'])
    ON CONFLICT (user_a, user_b) DO NOTHING
    RETURNING id INTO v_match_id;

    IF v_match_id IS NULL THEN
      SELECT m.id INTO v_match_id
      FROM public.matches m
      WHERE m.user_a = v_a
        AND m.user_b = v_b
      LIMIT 1;
    END IF;
  END IF;

  -- 3) Create or retrieve the single conversation for this match (no duplicate notifications, no reservation)
  INSERT INTO public.conversations (match_id, participant_ids)
  VALUES (v_match_id, ARRAY[v_a, v_b])
  ON CONFLICT (match_id) DO NOTHING
  RETURNING * INTO v_conv;

  IF v_conv.id IS NULL THEN
    SELECT c.* INTO v_conv
    FROM public.conversations c
    WHERE c.match_id = v_match_id
    LIMIT 1;
  END IF;

  RETURN v_conv;
END;
$$;

REVOKE ALL ON FUNCTION public.open_date_invitation_chat(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_date_invitation_chat(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. UPDATE ACCEPTED INVITATION NOTIFICATION COPY TO INCLUDE ALL 3 OPTIONS
-- ----------------------------------------------------------------------------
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
      WHEN p_accept THEN 'Choose Make a Reservation, Manage by Own, or Chat to plan your date.'
      ELSE v_recipient.first_name || ' respectfully declined your Date Invitation.'
    END,
    '/bookings?memberInvite=' || v_inv.id::text
  );

  RETURN v_inv;
END;
$$;

REVOKE ALL ON FUNCTION public.respond_to_member_date_invitation(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_member_date_invitation(uuid, boolean) TO authenticated;

COMMIT;
