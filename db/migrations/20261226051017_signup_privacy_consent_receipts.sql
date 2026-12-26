-- A signed-in person explicitly accepts this version of the notice during
-- profile setup. Record only the identity, notice version and server time.
-- Existing accounts and their access policies remain unchanged.
create table public.signup_privacy_consents (
  user_id uuid not null references auth.users(id) on delete cascade,
  notice_version text not null check (notice_version = '2026-12-26'),
  accepted_at timestamptz not null default now(),
  primary key (user_id, notice_version)
);
alter table public.signup_privacy_consents enable row level security;
revoke all on public.signup_privacy_consents from public, anon, authenticated;
grant select on public.signup_privacy_consents to authenticated;
grant insert (user_id, notice_version) on public.signup_privacy_consents to authenticated;
grant all on public.signup_privacy_consents to service_role;
create policy signup_privacy_consents_read_own
on public.signup_privacy_consents for select to authenticated
using ((select auth.uid()) = user_id);
create policy signup_privacy_consents_insert_own
on public.signup_privacy_consents for insert to authenticated
with check ((select auth.uid()) = user_id);
