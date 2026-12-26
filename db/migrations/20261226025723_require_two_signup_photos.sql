-- Only new Datevra profiles. Keep existing profiles, update permissions,
-- and the original profiles_insert_own checks unchanged.
-- Apply after deploying the registration form. Rollback:
-- DROP POLICY profiles_require_signup_photos ON public.profiles;
create policy profiles_require_signup_photos
on public.profiles as restrictive for insert to authenticated
with check (
  array_ndims(photos) = 1 and array_lower(photos, 1) = 1
  and cardinality(photos) between 2 and 6
  and cardinality(photos) = (
    select count(distinct nullif(o.metadata->>'eTag', ''))
    from storage.objects as o
    where o.bucket_id = 'profile-photos'
      and o.owner_id = profiles.id::text
      and split_part(o.name, '/', 1) = profiles.id::text
      and o.metadata->>'mimetype' in ('image/jpeg', 'image/png', 'image/webp')
      and (o.metadata->>'size')::bigint between 1 and 5242880
      and o.name = any(array(
        select substr(u.url, length(prefix.base) + 1)
        from unnest(profiles.photos) as u(url)
        cross join (values ('https://buendstsgzdcmzaodurp.supabase.co/storage/v1/object/public/profile-photos/')) as prefix(base)
        where starts_with(u.url, prefix.base)
      ))
  )
);
