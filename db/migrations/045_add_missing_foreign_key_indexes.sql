-- Datevra Migration 045: Add missing indexes for existing foreign-key columns.
-- Non-destructive performance improvement; does not drop or rewrite existing indexes.
BEGIN;

CREATE INDEX IF NOT EXISTS idx_plan_update_intents_plan_id_fk
  ON datevra_internal.plan_update_intents (plan_id);

CREATE INDEX IF NOT EXISTS idx_date_invitation_reservations_cafe_id_fk
  ON public.date_invitation_reservations (cafe_id);
CREATE INDEX IF NOT EXISTS idx_date_invitation_reservations_recipient_id_fk
  ON public.date_invitation_reservations (recipient_id);
CREATE INDEX IF NOT EXISTS idx_date_invitation_reservations_requested_by_user_id_fk
  ON public.date_invitation_reservations (requested_by_user_id);
CREATE INDEX IF NOT EXISTS idx_date_invitation_reservations_reviewed_by_admin_id_fk
  ON public.date_invitation_reservations (reviewed_by_admin_id);

CREATE INDEX IF NOT EXISTS idx_member_date_invitations_arrangement_selected_by_fk
  ON public.member_date_invitations (arrangement_selected_by);
CREATE INDEX IF NOT EXISTS idx_member_date_invitations_subscription_id_fk
  ON public.member_date_invitations (subscription_id);

CREATE INDEX IF NOT EXISTS idx_payments_booking_id_fk
  ON public.payments (booking_id);
CREATE INDEX IF NOT EXISTS idx_payments_plan_id_fk
  ON public.payments (plan_id);

CREATE INDEX IF NOT EXISTS idx_subscriptions_plan_id_fk
  ON public.subscriptions (plan_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_source_pass_id_fk
  ON public.subscriptions (source_pass_id);

COMMIT;
