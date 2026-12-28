-- ===========================================================================
-- brewOS lockdown: public can READ, only the signed-in owner can EDIT.
--
-- Run this ONCE in the Supabase dashboard: SQL Editor > New query > paste the
-- whole file > Run. Do the manual steps in database/README.md FIRST (create
-- your user, turn off sign-ups).
--
-- Who is who (Supabase "roles"):
--   anon           = any request that only has the publishable key: website
--                    visitors AND the ESP32 board.
--   authenticated  = a request that also carries a signed-in user's token.
--                    Sign-ups are turned off, so the only such user is you.
--
-- (The Table Editor and SQL Editor in the dashboard use an admin role that
-- ignores all of this, so you can always fix things there.)
--
-- What it sets up:
--   anon           read shots + readings; add new shots + readings (the board
--                  needs this); nothing else: no edits, no deletes.
--   authenticated  read shots + readings; edit ONLY bean, date, grind, rating,
--                  notes on shots. No deletes, no other columns.
--
-- Everything runs inside one transaction (begin ... commit): if any
-- statement fails, NOTHING is changed, and you can fix it and run it again.
-- It's also safe to run twice.
-- ===========================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Turn on Row Level Security (RLS).
--    With RLS on, a role can only touch rows that a "policy" (step 4) allows,
--    on top of the normal table permissions (steps 2-3). Both must say yes.
-- ---------------------------------------------------------------------------
alter table public.shots    enable row level security;
alter table public.readings enable row level security;

-- ---------------------------------------------------------------------------
-- 2. Remove every old permission first, so nothing broad is left over (for
--    example the earlier "grant update on public.shots to anon").
--    "all" covers select, insert, update, delete, truncate, references, trigger.
-- ---------------------------------------------------------------------------
revoke all on table public.shots    from anon, authenticated;
revoke all on table public.readings from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Give back exactly what's needed, column by column where it matters.
-- ---------------------------------------------------------------------------

-- Everyone may read both tables (the website shows everything).
grant select on table public.shots    to anon, authenticated;
grant select on table public.readings to anon, authenticated;

-- The board (anon) may add shots, but only fill in bean and notes, which is
-- all the firmware sends. id and created_at are always filled in by the
-- database, so nobody can pick their own id or back-date a fake shot.
-- (If the firmware ever sends more columns, add them here.)
grant insert (bean, notes) on table public.shots to anon;

-- The board may add readings (all the columns the firmware sends).
grant insert (shot_id, t_ms, temp_c, pressure_bar, weight_g) on table public.readings to anon;

-- You (authenticated) may change only these five columns of a shot.
-- "date" is quoted because it's also the name of a type.
grant update (bean, "date", grind, rating, notes) on table public.shots to authenticated;

-- Nobody gets DELETE. To remove a fake row, use the Table Editor in the
-- dashboard (it uses an admin role that ignores these rules).

-- ---------------------------------------------------------------------------
-- 4. Row Level Security policies: which ROWS each role may see or change.
--    "drop policy if exists" first, so the file can be run again safely.
-- ---------------------------------------------------------------------------

-- shots: anyone can read every row.
drop policy if exists "brewos: anyone can read shots" on public.shots;
create policy "brewos: anyone can read shots"
  on public.shots for select
  to anon, authenticated
  using (true);

-- shots: the board (anon) can insert. The board also asks for the new row
-- back ("Prefer: return=representation") to learn the new id; that works
-- because of the read policy above.
drop policy if exists "brewos: board can add shots" on public.shots;
create policy "brewos: board can add shots"
  on public.shots for insert
  to anon
  with check (true);

-- shots: the signed-in owner can update any row (but only the five columns
-- granted in step 3). Supabase also has "anonymous sign-ins", which hand out
-- authenticated tokens to anyone who asks; they're off by default, and this
-- check refuses them anyway, so turning that setting on by mistake can't
-- open up editing.
drop policy if exists "brewos: owner can edit shots" on public.shots;
create policy "brewos: owner can edit shots"
  on public.shots for update
  to authenticated
  using      ((auth.jwt() ->> 'is_anonymous')::boolean is not true)
  with check ((auth.jwt() ->> 'is_anonymous')::boolean is not true);

-- readings: anyone can read every row.
drop policy if exists "brewos: anyone can read readings" on public.readings;
create policy "brewos: anyone can read readings"
  on public.readings for select
  to anon, authenticated
  using (true);

-- readings: the board can insert, but only for a shot created in the last
-- 15 minutes. The board uploads readings within seconds of creating the
-- shot, so this never gets in its way, but it stops anyone from adding
-- fake readings to your OLD shots and spoiling their traces.
drop policy if exists "brewos: board can add readings to new shots" on public.readings;
create policy "brewos: board can add readings to new shots"
  on public.readings for insert
  to anon
  with check (
    exists (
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
--   select tablename, policyname, cmd, roles from pg_policies
--   where schemaname = 'public' and tablename in ('shots', 'readings');
--
-- Column permissions for anon and authenticated:
--   select grantee, table_name, privilege_type, column_name
--   from information_schema.column_privileges
--   where table_schema = 'public' and table_name in ('shots', 'readings')
--     and grantee in ('anon', 'authenticated')
--   order by grantee, table_name, privilege_type, column_name;


-- ===========================================================================
-- ROLLBACK: puts things back to how they were before this file.
-- Only if something goes wrong. Remove the "--" at the start of each line
-- between "begin;" and "commit;" (select them and press Ctrl+/), then run.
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
-- alter table public.shots    drop constraint if exists shots_bean_length;
-- alter table public.shots    drop constraint if exists shots_notes_length;
-- alter table public.shots    drop constraint if exists shots_grind_range;
-- alter table public.readings drop constraint if exists readings_t_ms_range;
-- alter table public.readings drop constraint if exists readings_temp_range;
-- alter table public.readings drop constraint if exists readings_pressure_range;
-- alter table public.readings drop constraint if exists readings_weight_range;
--
-- commit;
