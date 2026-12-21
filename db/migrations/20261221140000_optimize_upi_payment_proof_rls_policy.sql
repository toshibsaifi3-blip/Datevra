-- Evaluate auth identity/admin status once per statement rather than once per proof row.
-- This preserves the same member-own / admin-read access boundary.

ALTER POLICY upi_payment_proofs_member_select_own
ON public.upi_payment_proofs
USING (
  user_id = (SELECT auth.uid())
  OR (SELECT public.is_admin())
);