# brewOS database

The database is a Supabase (PostgreSQL) project. The tables were created by
hand in the **Supabase dashboard**. [`schema.sql`](schema.sql) documents them;
you don't need to run it.

The ESP32 and the web dashboard both talk to it through Supabase's REST API
(`https://<project-ref>.supabase.co/rest/v1/<table>`), using only the
**publishable** key in the `apikey` header.

## `shots`: one row per espresso shot

| Column       | Type          | Meaning |
|--------------|---------------|---------|
| `id`         | bigint        | Shot number, assigned automatically. |
| `created_at` | timestamptz   | When the shot was uploaded (defaults to `now()`). |
| `bean`       | text          | Coffee bean name. The firmware writes `SIMULATED` while sensors are fake. |
| `rating`     | bigint        | Your rating, 1 (worst) to 5 (best). The `rating_range` check rejects anything else. Empty until you rate it. |
| `date`       | date          | Roast date of the beans. |
| `notes`      | text          | Free-text tasting notes. The firmware writes `simulated`. |
| `grind`      | real          | Grinder setting. |

The firmware only fills in `bean` and `notes`; you fill in the rest later in
the dashboard.

## `readings`: sensor samples during a shot

5 samples per second for 30 s, so 150 rows per shot.

| Column         | Type             | Meaning |
|----------------|------------------|---------|
| `id`           | bigint           | Row number, assigned automatically. |
| `shot_id`      | bigint           | Which shot this sample belongs to (foreign key to `shots.id`). |
| `t_ms`         | integer          | Milliseconds since the shot started (0, 200, 400 ... 29800). |
| `temp_c`       | double precision | Water temperature in °C. |
| `pressure_bar` | double precision | Brew pressure in bar. |
| `weight_g`     | double precision | Weight of espresso in the cup, in grams. |

A `null` sensor value means that sensor isn't fitted (its `SIM_*` flag in the
firmware's `config.h` is 0).

## Permissions

The publishable key acts as Postgres's `anon` role. That role was given
`select, insert, update` on `shots` and `select, insert` on `readings`.
Anyone who has the publishable key can therefore read and add shots.

There is also an old, unused table `temp`. brewOS doesn't use it.
