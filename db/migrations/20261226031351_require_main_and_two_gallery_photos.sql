-- New registrations require a primary photo plus two distinct gallery photos.
-- Existing profiles and their update permissions are untouched.
-- Rollback: restore the previous policy WITH CHECK expression (minimum 2).
alter policy profiles_require_signup_photos on public.profiles
with check (
  array_ndims(photos) = 1 and array_lower(photos, 1) = 1
  and cardinality(photos) between 3 and 6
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
