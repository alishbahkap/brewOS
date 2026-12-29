-- Roles come from app_metadata.brewos_role (roles.sql): device adds shots, owner edits, everyone reads.
-- Undo with rollback.sql.

begin;

-- Drink is the card title; ratings allow halves.
alter table public.shots add column if not exists drink text;
alter table public.shots alter column rating type numeric(2,1);

alter table public.shots    enable row level security;
alter table public.readings enable row level security;

revoke all on table public.shots    from anon, authenticated;
revoke all on table public.readings from anon, authenticated;

grant select on table public.shots    to anon, authenticated;
grant select on table public.readings to anon, authenticated;

-- Column grants limit what each write can touch.
grant insert (bean, notes, drink) on table public.shots to authenticated;

grant insert (shot_id, t_ms, temp_c, pressure_bar, weight_g) on table public.readings to authenticated;

-- "date" is quoted because it is also a type name.
grant update (drink, bean, "date", grind, rating, notes) on table public.shots to authenticated;

drop policy if exists "brewos: anyone can read shots" on public.shots;
create policy "brewos: anyone can read shots"
  on public.shots for select
  to anon, authenticated
  using (true);

drop policy if exists "brewos: board can add shots" on public.shots;
create policy "brewos: board can add shots"
  on public.shots for insert
  to authenticated
  with check ((auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'device');

drop policy if exists "brewos: owner can edit shots" on public.shots;
create policy "brewos: owner can edit shots"
  on public.shots for update
  to authenticated
  using      ((auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner')
  with check ((auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'owner');

drop policy if exists "brewos: anyone can read readings" on public.readings;
create policy "brewos: anyone can read readings"
  on public.readings for select
  to anon, authenticated
  using (true);

drop policy if exists "brewos: board can add readings to new shots" on public.readings;
create policy "brewos: board can add readings to new shots"
  on public.readings for insert
  to authenticated
  -- Only shots from the last 15 minutes, so old shots can't be padded later.
  with check (
    (auth.jwt() -> 'app_metadata' ->> 'brewos_role') = 'device'
    and exists (
      select 1 from public.shots s
      where s.id = shot_id
        and s.created_at > now() - interval '15 minutes'
    )
  );

-- Sanity limits on values.
alter table public.shots drop constraint if exists shots_bean_length;
alter table public.shots add  constraint shots_bean_length  check (char_length(bean)  <= 200);
alter table public.shots drop constraint if exists shots_notes_length;
alter table public.shots add  constraint shots_notes_length check (char_length(notes) <= 2000);

alter table public.shots drop constraint if exists shots_drink_length;
alter table public.shots add  constraint shots_drink_length check (char_length(drink) <= 100);

alter table public.shots drop constraint if exists shots_rating_half;
alter table public.shots add  constraint shots_rating_half  check (rating * 2 = round(rating * 2));

alter table public.shots drop constraint if exists shots_grind_range;
alter table public.shots add  constraint shots_grind_range  check (grind >= 0 and grind <= 1000);

alter table public.readings drop constraint if exists readings_t_ms_range;
alter table public.readings add  constraint readings_t_ms_range check (t_ms between 0 and 600000);

alter table public.readings drop constraint if exists readings_temp_range;
alter table public.readings add  constraint readings_temp_range check (temp_c between -20 and 150);

alter table public.readings drop constraint if exists readings_pressure_range;
alter table public.readings add  constraint readings_pressure_range check (pressure_bar between -1 and 20);

alter table public.readings drop constraint if exists readings_weight_range;
alter table public.readings add  constraint readings_weight_range check (weight_g between -100 and 5000);

commit;
