-- ===========================================================================
-- brewOS roles: label your two Supabase users as "owner" and "device".
--
-- lockdown.sql only lets the user labelled "device" add rows, and only the
-- user labelled "owner" edit them. The label lives in each user's
-- app_metadata, which only an admin (this SQL editor) can change; a user
-- can't give themselves a role.
--
-- How to run:
--   1. Create both users first (Authentication > Users > Add user).
--   2. SQL Editor > New query > paste this file.
--   3. Replace the two example emails below with the real ones.
--      Do this only in the SQL editor: don't save your emails into this
--      file in the repo (it's public).
--   4. Run. The last query should list both users with their role.
--
-- If you were already signed in on the dashboard, sign out and in again:
-- the label is copied into your token when you sign in.
-- ===========================================================================

-- You (the owner): may edit shots.
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"brewos_role": "owner"}'
where email = 'YOUR-OWN-EMAIL@example.com';

-- The ESP32 board (the device user): may add shots and readings.
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"brewos_role": "device"}'
where email = 'BOARD-EMAIL@example.com';

-- Check: both users should be listed, one "owner" and one "device".
select email, raw_app_meta_data ->> 'brewos_role' as brewos_role
from auth.users
order by email;
