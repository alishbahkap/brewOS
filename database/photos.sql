-- Shot photos, stored as shot-photos/<shot id>.jpg. Anyone can view; only the owner can change.

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shot-photos', 'shot-photos', true, 5242880,  -- public, 5 MB cap array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "brewos: anyone can see shot photos" on storage.objects;
create policy "brewos: anyone can see shot photos"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'shot-photos');

drop policy if exists "brewos: owner can upload shot photos" on storage.objects;
create policy "brewos: owner can upload shot photos"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'shot-photos'
              and (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner');

drop policy if exists "brewos: owner can replace shot photos" on storage.objects;
create policy "brewos: owner can replace shot photos"
  on storage.objects for update
  to authenticated
  using      (bucket_id = 'shot-photos' and (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner')
  with check (bucket_id = 'shot-photos' and (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner');

drop policy if exists "brewos: owner can remove shot photos" on storage.objects;
create policy "brewos: owner can remove shot photos"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'shot-photos'
         and (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner');

commit;
