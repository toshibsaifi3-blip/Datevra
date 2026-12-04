-- Datevra Migration 044: Cache auth helper calls in RLS policy expressions.
-- Merge the two authenticated payments INSERT policies without changing access.
BEGIN;

DROP POLICY IF EXISTS date_invitation_reservations_select_participants_or_admin ON public.date_invitation_reservations;
CREATE POLICY date_invitation_reservations_select_participants_or_admin
ON public.date_invitation_reservations
FOR SELECT TO authenticated
USING (
  (SELECT auth.uid()) = sender_id
  OR (SELECT auth.uid()) = recipient_id
  OR (SELECT public.is_admin())
);

DROP POLICY IF EXISTS member_date_invitations_select_participants_or_admin ON public.member_date_invitations;
CREATE POLICY member_date_invitations_select_participants_or_admin
ON public.member_date_invitations
FOR SELECT TO authenticated
USING (
  (SELECT auth.uid()) = sender_id
  OR (SELECT auth.uid()) = recipient_id
  OR (SELECT public.is_admin())
);

DROP POLICY IF EXISTS payments_select_own ON public.payments;
CREATE POLICY payments_select_own
ON public.payments
FOR SELECT TO authenticated
USING (
  (SELECT auth.uid()) = user_id
  OR (SELECT public.is_admin())
);

DROP POLICY IF EXISTS subscriptions_select_own ON public.subscriptions;
CREATE POLICY subscriptions_select_own
ON public.subscriptions
FOR SELECT TO authenticated
USING (
  (SELECT auth.uid()) = user_id
  OR (SELECT public.is_admin())
);

DROP POLICY IF EXISTS payments_admin_insert ON public.payments;
DROP POLICY IF EXISTS payments_insert_own_pending ON public.payments;
CREATE POLICY payments_insert_admin_or_own_pending
ON public.payments
FOR INSERT TO authenticated
WITH CHECK (
  (SELECT public.is_admin())
  OR (
    (SELECT auth.uid()) = user_id
    AND status = 'pending'
    AND amount > 0
  )
);

COMMIT;
