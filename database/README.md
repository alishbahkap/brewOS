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
| `bean`       | text          | Coffee bean name. The firmware writes `SIMULATED` while sensors are fake. It's the title line on the dashboard's cards; **to do:** later this should be the drink name (Latte, Cappuccino...) instead of `SIMULATED`. |
| `rating`     | bigint        | Your rating, 1 (worst) to 5 (best). The `rating_range` check rejects anything else. Empty until you rate it. |
| `date`       | date          | Roast date of the beans. |
| `notes`      | text          | Free-text tasting notes. The firmware writes `SIMULATED` (older shots say `simulated`; the dashboard shows both in capitals). |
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

## Permissions: public read, board-only add, owner-only edit

The dashboard is a public website, and the publishable key is inside it for
anyone to see. That's normal for Supabase: the key isn't a password. What
protects the data is the set of rules in [`lockdown.sql`](lockdown.sql):

| Who | How they connect | Allowed |
|-----|------------------|---------|
| Anyone (website visitors) | publishable key only (`anon`) | **Read** shots and readings. Nothing else. |
| The ESP32 board | signs in as the **device user** (role `device`) | **Add** shots (only `bean`, `notes`) and readings (only for a shot from the last 15 minutes). No edits, no deletes. |
| You | sign in on the dashboard as the **owner** (role `owner`) | **Edit** `bean`, `date`, `grind`, `rating`, `notes` on shots. No deletes. |

The role is a label (`brewos_role`) in each user's `app_metadata`, set by
[`roles.sql`](roles.sql). Users can't change their own `app_metadata`, so
nobody can give themselves a role. Nobody can delete through the API; use the
Table Editor for that.

`lockdown.sql` also adds CHECK constraints (text length limits and sensible
ranges for grind and the sensor values).

### Setting it up (do this once, in this order)

Do all of this **before** the site is put online (see `HOSTING.md`).

1. **Create two users.** Supabase dashboard > **Authentication** > **Users**
   > **Add user** > **Create new user**, with **Auto Confirm User** ticked:
   - **You (owner):** your email and a strong password. This is what you
     type into "Owner sign in" on the dashboard.
   - **The board (device):** an email like `yourname+brewos-board@gmail.com`
     (it never receives mail) and a **long random password you use nowhere
     else**. Make one with a password manager, or in PowerShell:
     `-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 32 | % {[char]$_})`
2. **Turn off sign-ups.** **Authentication** > **Sign In / Providers**
   (called **Providers** on some projects) > switch **off** "Allow new users
   to sign up", then **Save**. Check that "Allow anonymous sign-ins" is off
   too.

   *Why:* sign-up works with the same public key that's in the website. A
   stranger's new account would get no role, so the rules would still stop
   them from changing anything, but there's no reason to let anyone make
   accounts in your project at all.
3. **Label the users.** **SQL Editor** > **New query** > paste
   [`roles.sql`](roles.sql), replace the two example emails with the real
   ones (in the editor only, don't save them into the repo), **Run**. The
   result should list your email as `owner` and the board's as `device`.
4. **Run the lockdown.** **SQL Editor** > **New query** > paste all of
   [`lockdown.sql`](lockdown.sql) > **Run**. It should say "Success. No rows
   returned". It runs as one transaction, so if anything fails nothing
   changes; read the error, fix it, and run it again (it's safe to run twice).
   A CHECK constraint error means an existing row breaks the new rule: the
   message names the constraint; fix or delete that row in the Table Editor.

   From this moment the **old firmware can't upload** (it only has the
   public key). That's expected until step 5.
5. **(Optional) Photos.** To upload your own photos for the cards, run
   [`photos.sql`](photos.sql) the same way. It creates a Storage bucket
   `shot-photos` that anyone can view and only the owner can change.
6. **Give the board its login.** Add two lines to
   `firmware/brewos/main/secrets.h` (see `secrets.example.h`):
   ```c
   #define DEVICE_EMAIL     "the board's email"
   #define DEVICE_PASSWORD  "the board's password"
   ```
   Then build and flash the firmware. Press BOOT and watch the serial log:
   `sign in as device user -> HTTP 200`, then `POST shots -> HTTP 201` and
   `POST readings ... -> HTTP 201`.
7. **Check the site.** Open the dashboard: shots load, there's no "Edit
   details" button. Sign in with "Owner sign in" (footer), open a shot, edit
   it, sign out.

If something goes wrong, the bottom of `lockdown.sql` has a commented-out
**ROLLBACK** section that puts the old permissions back (the old firmware
then works again).

### What's still exposed

- **Reading is public on purpose**: anyone can see your shots and readings.
- **The board's password is on the board.** Someone with physical access
  could read it out of the flash. With it they could add fake shots (only
  `bean`/`notes`, never back-dated) and readings for brand-new shots. They
  could not edit, delete, or touch your old shots. If the board is ever
  lost, change the device user's password in Supabase and in `secrets.h`.
- Sign-in failures are rate-limited by Supabase, so guessing the passwords
  over the network isn't practical if they're long and random.

There is also an old, unused table `temp`. brewOS doesn't use it; delete it
in the Table Editor, or enable RLS on it, so it isn't left open.
