-- No accounts or files are removed when this migration runs.
-- Retire the legacy endpoint: direct writes to storage.objects are unsupported.
create or replace function public.delete_own_account()
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  raise exception 'Reload Datevra and use Delete account in Profile.';
end;
$$;
revoke all on function public.delete_own_account() from public, anon, authenticated, service_role;
comment on function public.delete_own_account() is 'Retired. Use the authenticated delete-own-account Edge Function.';

create schema if not exists datevra_account_private;
revoke all on schema datevra_account_private from public, anon, authenticated;
grant usage on schema datevra_account_private to service_role;

-- The Edge Function verifies the bearer through Auth. Only that server may submit
-- the verified subject/session pair. Member clients cannot execute either function.
create function datevra_account_private.remove_member(p_member uuid, p_session uuid, p_finish boolean)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  paths jsonb;
begin
  if (auth.jwt()->>'role') is distinct from 'service_role'
    or p_member is null or p_session is null or p_finish is null
    or p_member = 'e0934a1e-cbf4-434d-93f1-56ead67e8df7'::uuid then
    raise exception 'Deletion unavailable' using errcode = '42501';
  end if;

  perform 1 from auth.users u where u.id = p_member for update;
  if not found or not exists (
    select 1 from auth.sessions s where s.id = p_session and s.user_id = p_member
      and (s.not_after is null or s.not_after > now())
  ) then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  perform 1 from public.profiles p where p.id = p_member for update;
  if exists (select 1 from public.profiles p where p.id = p_member and p.is_admin)
    or exists (select 1 from public.membership_passes where issued_by_admin_id = p_member)
    or exists (select 1 from public.complimentary_passes where issued_by_admin_id = p_member)
    or exists (select 1 from public.manual_date_offers where created_by_admin_id = p_member)
    or exists (select 1 from public.date_invitations where created_by_admin_id = p_member)
    or exists (select 1 from public.match_proposals where proposed_by_admin_id = p_member)
    or exists (select 1 from public.bank_transactions where recorded_by = p_member)
    or exists (select 1 from public.upi_payment_proofs where reviewed_by = p_member)
  then
    raise exception 'Protected account' using errcode = '42501';
  end if;

  -- Fail closed on unexpected ownership. No payment proofs or shared media are deleted.
  if exists (
    select 1 from storage.objects o where
      (o.owner_id = p_member::text and
        (o.bucket_id <> 'profile-photos' or split_part(o.name, '/', 1) <> p_member::text))
      or (o.bucket_id = 'profile-photos' and split_part(o.name, '/', 1) = p_member::text
          and o.owner_id is distinct from p_member::text)
  ) then
    raise exception 'Storage ownership review required';
  end if;
  select coalesce(jsonb_agg(o.name), '[]'::jsonb) into paths
    from storage.objects o where o.bucket_id = 'profile-photos'
      and o.owner_id = p_member::text and split_part(o.name, '/', 1) = p_member::text;

  if not p_finish then return jsonb_build_object('paths', paths); end if;
  if jsonb_array_length(paths) <> 0 then raise exception 'Photo removal incomplete'; end if;

  -- Existing cascade removes sessions, profile, matches and related member data.
  -- Payment/subscription references use ON DELETE SET NULL (migration 008).
  delete from auth.users where id = p_member;
  if not found then raise exception 'Deletion could not be confirmed'; end if;
  return jsonb_build_object('deleted', true);
end;
$$;
revoke all on function datevra_account_private.remove_member(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function datevra_account_private.remove_member(uuid,uuid,boolean) to service_role;

create function public.service_delete_own_account(p_member uuid, p_session uuid, p_finish boolean)
returns jsonb language sql security invoker set search_path = ''
as $$ select datevra_account_private.remove_member(p_member,p_session,p_finish); $$;
revoke all on function public.service_delete_own_account(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.service_delete_own_account(uuid,uuid,boolean) to service_role;
