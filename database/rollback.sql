-- Undoes lockdown.sql: back to the old open grants (the publishable key can add and edit shots).
-- The old firmware (no device sign-in) only works with these.

begin;

drop policy if exists "brewos: anyone can read shots"               on public.shots;
drop policy if exists "brewos: board can add shots"                 on public.shots;
drop policy if exists "brewos: owner can edit shots"                on public.shots;
drop policy if exists "brewos: anyone can read readings"            on public.readings;
drop policy if exists "brewos: board can add readings to new shots" on public.readings;

alter table public.shots    disable row level security;
alter table public.readings disable row level security;

revoke all on table public.shots    from anon, authenticated;
revoke all on table public.readings from anon, authenticated;
grant select, insert, update on table public.shots    to anon;
grant select, insert         on table public.readings to anon;

-- rating_range predates lockdown.sql and stays.
-- The drink column and decimal rating stay (no data is lost).
alter table public.shots    drop constraint if exists shots_drink_length;
alter table public.shots    drop constraint if exists shots_rating_half;
alter table public.shots    drop constraint if exists shots_bean_length;
alter table public.shots    drop constraint if exists shots_notes_length;
alter table public.shots    drop constraint if exists shots_grind_range;
alter table public.readings drop constraint if exists readings_t_ms_range;
alter table public.readings drop constraint if exists readings_temp_range;
alter table public.readings drop constraint if exists readings_pressure_range;
alter table public.readings drop constraint if exists readings_weight_range;

commit;
