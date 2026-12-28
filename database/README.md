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

## Permissions: public read, owner-only edit

The dashboard is a public website, and the publishable key is inside it for
anyone to see. That's normal for Supabase: the key isn't a password. What
protects the data is the set of rules in the database. Supabase calls these
**roles**:

| Role            | Who that is | Allowed after `lockdown.sql` |
|-----------------|-------------|------------------------------|
| `anon`          | Anyone with only the publishable key: website visitors **and** the ESP32. | Read both tables. Add new shots (only `bean`, `notes`) and readings (only for a shot from the last 15 minutes). No edits, no deletes. |
| `authenticated` | Someone who is also signed in. Sign-ups are off, so that's only you. | Read both tables. Change only `bean`, `date`, `grind`, `rating`, `notes` on shots. No deletes. |

[`lockdown.sql`](lockdown.sql) also adds CHECK constraints (text length
limits and sensible ranges for grind and the sensor values) so the database
refuses obviously bad values, whoever sends them.

### Setting it up (do this once, in this order)

Do all of this **before** the site is put online (see `HOSTING.md`).

1. **Create your owner account.** Supabase dashboard > **Authentication** >
   **Users** > **Add user** > **Create new user**. Enter your email and a
   strong password and tick **Auto Confirm User**. This is what you'll type
   into "Owner sign in" on the dashboard.
2. **Turn off sign-ups.** **Authentication** > **Sign In / Providers**
   (called **Providers** on some projects) > switch **off** "Allow new users
   to sign up", then **Save**. On the same page, check that "Allow anonymous
   sign-ins" is **off** (it is by default).

   *Why:* sign-up works with the same public key that's in the website. If it
   stayed on, anyone could create an account, become `authenticated`, and edit
   your shots. With it off, the only account is the one you made in step 1.
3. **Run the lockdown.** **SQL Editor** > **New query** > paste all of
   [`lockdown.sql`](lockdown.sql) > **Run**. It should say "Success. No rows
   returned". It runs as one transaction, so if anything fails nothing
   changes; read the error, fix it, and run it again (it's safe to run twice).
   A CHECK constraint error means an existing row breaks the new rule: the
   message names the constraint; fix or delete that row in the Table Editor.
4. **Check the ESP32 still uploads.** Press BOOT on the board and watch the
   serial log: you should still see `HTTP 201` for the shot and the readings.
5. **Check the site.** Open the dashboard: shots load, there is no "Edit
   details" button. Sign in with "Owner sign in" (footer), open a shot, edit
   it, sign out.

If something goes wrong, the bottom of `lockdown.sql` has a commented-out
**ROLLBACK** section that puts the old permissions back.

### What this does NOT fix

The board signs in with nothing but the publishable key, and that key is
public. So **anyone can still add fake shots and readings** (they just can't
change or delete existing ones, back-date a shot, or add readings to old
shots). If junk appears, delete it in the Table Editor.

The proper fix, for later: give the board its own user account (a "device
user") and have it sign in like the owner does, then send its access token
with each upload. Once it does, remove the two "board can add" policies and
the `insert` grants for `anon` from `lockdown.sql`, and grant `insert` to
that user instead. Then the public key can only read.

There is also an old, unused table `temp`. brewOS doesn't use it; delete it
in the Table Editor, or enable RLS on it, so it isn't left open.
