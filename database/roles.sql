-- Gives each account its role. Put the real emails in only in the SQL editor, never in this file.

update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"brewos_role": "owner"}'
where email = 'YOUR-OWN-EMAIL@example.com';

update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"brewos_role": "device"}'
where email = 'BOARD-EMAIL@example.com';

-- Check.
select email, raw_app_meta_data ->> 'brewos_role' as brewos_role
from auth.users
order by email;
