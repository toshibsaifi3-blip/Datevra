-- Keep initial member-created profiles unprivileged; admin provisioning is unchanged.
alter policy profiles_insert_own on public.profiles to authenticated with check (
  public.is_admin() OR (
    (select auth.uid()) = id
    AND is_admin = false
    AND verified = false
    AND verification_status = 'pending'
    AND verification_reviewed_at IS NULL
    AND verification_reviewed_by IS NULL
    AND verification_note IS NULL
    AND plan_id IS NULL
    AND plan_expires_at IS NULL
  )
);
