-- Apply after the post-auth photo setup has been deployed, so an old client
-- does not create new members without the receipt.
-- Existing profiles, their updates, and service-role operations are untouched.
create policy profiles_require_signup_privacy_consent
on public.profiles as restrictive for insert to authenticated
with check (
  public.is_admin() or exists (
    select 1 from public.signup_privacy_consents c
    where c.user_id = profiles.id and c.notice_version = '2026-12-26'
  )
);
