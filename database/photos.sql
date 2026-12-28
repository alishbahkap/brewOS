-- ===========================================================================
-- brewOS photos: a place to keep your own photos for the shot cards.
--
-- Creates a Supabase Storage "bucket" (a folder for files) called
-- shot-photos, and the rules for it:
--   anyone        can SEE the photos (the website is public)
--   you (owner)   can upload, replace and remove photos
--   everyone else (including the board) can't change anything
--
-- Each photo is stored as <shot id>.jpg, e.g. 57.jpg for shot #57. The
-- dashboard shrinks photos to at most 1600 px and re-saves them as JPEG
-- before uploading, which also strips hidden data such as the GPS location
-- a phone camera puts in its photos.
--
-- Run it ONCE, after roles.sql (it uses the "owner" label):
-- SQL Editor > New query > paste the whole file > Run.
-- Safe to run twice.
-- ===========================================================================

begin;

-- The bucket. public = true: photos can be viewed by URL without signing in.
-- Max 5 MB per file, images only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shot-photos', 'shot-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Anyone may list and view the photos in this bucket (the dashboard asks
-- for the list to know which shots have a photo).
drop policy if exists "brewos: anyone can see shot photos" on storage.objects;
create policy "brewos: anyone can see shot photos"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'shot-photos');

-- Only you may add a photo...
drop policy if exists "brewos: owner can upload shot photos" on storage.objects;
create policy "brewos: owner can upload shot photos"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'shot-photos'
              and (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner');

-- ...replace one (uploading a new photo for the same shot)...
drop policy if exists "brewos: owner can replace shot photos" on storage.objects;
create policy "brewos: owner can replace shot photos"
  on storage.objects for update
  to authenticated
  using      (bucket_id = 'shot-photos' and (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner')
  with check (bucket_id = 'shot-photos' and (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner');

-- ...or remove one (the card then goes back to a stock coffee photo).
drop policy if exists "brewos: owner can remove shot photos" on storage.objects;
create policy "brewos: owner can remove shot photos"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'shot-photos'
         and (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner');

commit;

-- Check (optional): the bucket and its four policies.
--   select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'shot-photos';
--   select policyname, cmd, roles from pg_policies where schemaname = 'storage' and policyname like 'brewos:%';

-- ===========================================================================
-- UNDO (only if you want photos gone completely):
--   1. Dashboard > Storage > shot-photos > the bucket's "..." menu >
--      Empty bucket, then Delete bucket. (Supabase doesn't allow deleting
--      buckets or files with SQL.)
--   2. Remove the "--" from these lines and run them:
-- ===========================================================================
-- drop policy if exists "brewos: anyone can see shot photos"     on storage.objects;
-- drop policy if exists "brewos: owner can upload shot photos"   on storage.objects;
-- drop policy if exists "brewos: owner can replace shot photos"  on storage.objects;
-- drop policy if exists "brewos: owner can remove shot photos"   on storage.objects;
