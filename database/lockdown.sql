-- ===========================================================================
-- brewOS lockdown: anyone can READ; only the board can ADD; only you can EDIT.
--
-- Run this ONCE in the Supabase dashboard: SQL Editor > New query > paste the
-- whole file > Run. Do the manual steps in database/README.md FIRST: create
-- the two users, turn off sign-ups, run roles.sql.
--
-- Who is who:
--   anon           = any request with only the publishable key (the key that
--                    is inside the public website). After this file it can
--                    only READ.
--   authenticated  = a request that also carries a signed-in user's token.
--                    Two users exist, told apart by a "brewos_role" label that
--                    roles.sql puts in their app_metadata (users can't change
--                    their own app_metadata, only an admin can):
--                      brewos_role = "device"  the ESP32 board: may ADD shots
--                                              and readings, nothing else
--                      brewos_role = "owner"   you: may EDIT drink, bean,
--                                              date, grind, rating, notes
--                    Any other signed-in user (there shouldn't be one) can
--                    only read, same as anon.
--
-- Nobody can DELETE through the API. The Table Editor and SQL Editor in the
-- dashboard use an admin role that ignores all of this, so you can always
-- fix or delete rows there.
--
-- Everything runs inside one transaction (begin ... commit): if any
-- statement fails, NOTHING is changed, and you can fix it and run it again.
-- It's also safe to run twice.
-- ===========================================================================

begin;

-- ---------------------------------------------------------------------------
-- 0. The "drink" column (Latte, Cappuccino...), filled in by you on the
--    dashboard. "if not exists": does nothing if it's already there.
-- ---------------------------------------------------------------------------
alter table public.shots add column if not exists drink text;

-- ---------------------------------------------------------------------------
-- 1. Turn on Row Level Security (RLS).
--    With RLS on, a role can only touch rows that a "policy" (step 4) allows,
--    on top of the normal table permissions (steps 2-3). Both must say yes.
-- ---------------------------------------------------------------------------
alter table public.shots    enable row level security;
alter table public.readings enable row level security;

-- ---------------------------------------------------------------------------
-- 2. Remove every old permission first, so nothing broad is left over (for
--    example the earlier "grant insert, update on public.shots to anon").
--    "all" covers select, insert, update, delete, truncate, references, trigger.
-- ---------------------------------------------------------------------------
revoke all on table public.shots    from anon, authenticated;
revoke all on table public.readings from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Give back exactly what's needed, column by column where it matters.
--    (The policies in step 4 then decide WHICH signed-in user may use them.)
-- ---------------------------------------------------------------------------

-- Everyone may read both tables (the website is public to look at).
grant select on table public.shots    to anon, authenticated;
grant select on table public.readings to anon, authenticated;

-- Adding a shot: only bean and notes, which is all the firmware sends.
-- id and created_at are always filled in by the database, so nobody can pick
-- their own id or back-date a shot. (If the firmware ever sends more
-- columns, add them here.) Step 4 limits this to the board.
grant insert (bean, notes) on table public.shots to authenticated;

-- Adding readings (all the columns the firmware sends). Board only (step 4).
grant insert (shot_id, t_ms, temp_c, pressure_bar, weight_g) on table public.readings to authenticated;

-- Editing a shot: only these six columns. Owner only (step 4).
-- "date" is quoted because it's also the name of a type.
grant update (drink, bean, "date", grind, rating, notes) on table public.shots to authenticated;

-- anon gets no insert, update or delete at all.

-- ---------------------------------------------------------------------------
-- 4. Row Level Security policies: which ROWS each user may see or change.
--    auth.jwt() is the signed-in user's token; app_metadata.brewos_role is
--    the label set by roles.sql.
--    "drop policy if exists" first, so the file can be run again safely.
-- ---------------------------------------------------------------------------

-- shots: anyone can read every row.
drop policy if exists "brewos: anyone can read shots" on public.shots;
create policy "brewos: anyone can read shots"
  on public.shots for select
  to anon, authenticated
  using (true);

-- shots: only the board can insert. The board also asks for the new row back
-- ("Prefer: return=representation") to learn the new id; that works because
-- of the read policy above.
drop policy if exists "brewos: board can add shots" on public.shots;
create policy "brewos: board can add shots"
  on public.shots for insert
  to authenticated
  with check ((auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'device');

-- shots: only you can update (and only the six columns granted in step 3).
drop policy if exists "brewos: owner can edit shots" on public.shots;
create policy "brewos: owner can edit shots"
  on public.shots for update
  to authenticated
  using      ((auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner')
  with check ((auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner');

-- readings: anyone can read every row.
drop policy if exists "brewos: anyone can read readings" on public.readings;
create policy "brewos: anyone can read readings"
  on public.readings for select
  to anon, authenticated
  using (true);

-- readings: only the board can insert, and only for a shot created in the
-- last 15 minutes. The board uploads readings within seconds of creating the
-- shot, so this never gets in its way, but even with the board's password
-- nobody could add readings to your OLD shots and spoil their traces.
drop policy if exists "brewos: board can add readings to new shots" on public.readings;
create policy "brewos: board can add readings to new shots"
  on public.readings for insert
  to authenticated
  with check (
    (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'device'
    and exists (
      select 1 from public.shots s
      where s.id = shot_id
        and s.created_at > now() - interval '15 minutes'
    )
  );

-- ---------------------------------------------------------------------------
-- 5. CHECK constraints: the database refuses obviously bad values, whoever
--    sends them. (null is still allowed: it means "no sensor".)
--    The existing rating check ("rating_range", 1 to 5) is kept as it is.
--    "drop constraint if exists" first, so the file can be run again safely.
--    If one of these fails, an existing row breaks the rule: the error names
--    the constraint; fix or delete that row in the Table Editor and re-run.
-- ---------------------------------------------------------------------------

-- Text fields can't be used to store huge junk.
alter table public.shots drop constraint if exists shots_drink_length;
alter table public.shots add  constraint shots_drink_length check (char_length(drink) <= 50);
alter table public.shots drop constraint if exists shots_bean_length;
alter table public.shots add  constraint shots_bean_length  check (char_length(bean)  <= 200);
alter table public.shots drop constraint if exists shots_notes_length;
alter table public.shots add  constraint shots_notes_length check (char_length(notes) <= 2000);

-- Grinder setting: a positive number with room for any grinder's scale.
alter table public.shots drop constraint if exists shots_grind_range;
alter table public.shots add  constraint shots_grind_range  check (grind >= 0 and grind <= 1000);

-- Time since shot start: 0 to 10 minutes.
alter table public.readings drop constraint if exists readings_t_ms_range;
alter table public.readings add  constraint readings_t_ms_range check (t_ms between 0 and 600000);

-- Water temperature: -20 to 150 °C (generous, so a cold sensor still logs).
alter table public.readings drop constraint if exists readings_temp_range;
alter table public.readings add  constraint readings_temp_range check (temp_c between -20 and 150);

-- Pressure: -1 to 20 bar (a sensor can read slightly below zero at rest).
alter table public.readings drop constraint if exists readings_pressure_range;
alter table public.readings add  constraint readings_pressure_range check (pressure_bar between -1 and 20);

-- Weight: -100 to 5000 g (a scale can read a bit negative after taring).
alter table public.readings drop constraint if exists readings_weight_range;
alter table public.readings add  constraint readings_weight_range check (weight_g between -100 and 5000);

commit;

-- ---------------------------------------------------------------------------
-- 6. Check the result (optional; run these on their own afterwards).
-- ---------------------------------------------------------------------------
-- Policies on the two tables:
--   select tablename, policyname, cmd, roles, with_check from pg_policies
--   where schemaname = 'public' and tablename in ('shots', 'readings');
--
-- Column permissions for anon and authenticated (anon should only have SELECT):
--   select grantee, table_name, privilege_type, column_name
--   from information_schema.column_privileges
--   where table_schema = 'public' and table_name in ('shots', 'readings')
--     and grantee in ('anon', 'authenticated')
--   order by grantee, table_name, privilege_type, column_name;


-- ===========================================================================
-- ROLLBACK: puts things back to how they were before this file.
-- Only if something goes wrong. Remove the "--" at the start of each line
-- between "begin;" and "commit;" (select them and press Ctrl+/), then run.
-- Note: the old setup let the publishable key add AND change shots, and the
-- old firmware (no sign-in) only works with that.
-- ===========================================================================
-- begin;
--
-- -- Remove the policies.
-- drop policy if exists "brewos: anyone can read shots"               on public.shots;
-- drop policy if exists "brewos: board can add shots"                 on public.shots;
-- drop policy if exists "brewos: owner can edit shots"                on public.shots;
-- drop policy if exists "brewos: anyone can read readings"            on public.readings;
-- drop policy if exists "brewos: board can add readings to new shots" on public.readings;
--
-- -- Turn Row Level Security off again.
-- alter table public.shots    disable row level security;
-- alter table public.readings disable row level security;
--
-- -- Remove the column permissions and give back the old broad ones.
-- revoke all on table public.shots    from anon, authenticated;
-- revoke all on table public.readings from anon, authenticated;
-- grant select, insert, update on table public.shots    to anon;
-- grant select, insert         on table public.readings to anon;
--
-- -- Remove the new CHECK constraints (rating_range was there before; it stays).
-- -- (The drink column is left in place so no data is lost; to remove it:
-- --  alter table public.shots drop column drink;)
-- alter table public.shots    drop constraint if exists shots_drink_length;
-- alter table public.shots    drop constraint if exists shots_bean_length;
-- alter table public.shots    drop constraint if exists shots_notes_length;
-- alter table public.shots    drop constraint if exists shots_grind_range;
-- alter table public.readings drop constraint if exists readings_t_ms_range;
-- alter table public.readings drop constraint if exists readings_temp_range;
-- alter table public.readings drop constraint if exists readings_pressure_range;
-- alter table public.readings drop constraint if exists readings_weight_range;
--
-- commit;
