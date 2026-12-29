# Database (Supabase)

The tables were made in the Supabase dashboard; [`schema.sql`](schema.sql) is
for reference only. Run the other files by hand in the **SQL Editor**.

| File            | What it does |
|-----------------|--------------|
| `roles.sql`     | Gives the owner and board accounts their role. |
| `lockdown.sql`  | Access rules and value limits. Safe to re-run. |
| `photos.sql`    | `shot-photos` storage bucket for shot photos. |
| `rollback.sql`  | Undoes `lockdown.sql` (old firmware works again). |

## Tables

**`shots`**: one row per shot.

| Column       | Meaning |
|--------------|---------|
| `id`         | Shot number. |
| `created_at` | Upload time. |
| `drink`      | Card title (Latte, Cappuccino...). Empty on board shots for now. |
| `bean`       | Bean. `SIMULATED` from the board for now; the title when there's no drink. |
| `rating`     | 1–5 in half steps, set by the owner. |
| `date`       | Roast date. |
| `notes`      | Tasting notes. `SIMULATED` from the board. |
| `grind`      | Grinder setting. |

**`readings`**: 150 per shot (every 200 ms for 30 s).
`shot_id`, `t_ms` (ms since start), `temp_c`, `pressure_bar`, `weight_g`.
`null` means that sensor isn't fitted.

## Who can do what

| Who | Signs in as | Allowed |
|-----|-------------|---------|
| Anyone | publishable key only | Read shots and readings. |
| The board | device user (`device` role) | Add shots (`bean`, `notes`, `drink`) and readings for shots under 15 minutes old. |
| Owner | owner user (`owner` role) | Edit `drink`, `bean`, `date`, `grind`, `rating`, `notes`. |

The role is `brewos_role` in each user's `app_metadata`, which users can't
change themselves. Nobody can delete through the API.

## Setup (once, in order)

1. **Authentication > Users > Add user** (Auto Confirm on), twice:
   the owner (you) and the board (an unused email and a long random password).
2. **Authentication > Sign In / Providers:** turn off new sign-ups and
   anonymous sign-ins.
3. Run `roles.sql` with the two real emails typed into the editor (not saved
   to the repo). The result should list one `owner` and one `device`.
4. Run `lockdown.sql`. A CHECK error names a row that breaks a limit; fix
   that row and re-run.
5. Optional: run `photos.sql`.
6. Put the board's login in `firmware/brewos/main/secrets.h`, flash, and look
   for `sign in as device user -> HTTP 200` and `POST shots -> HTTP 201`.

## Exposure

- Reads are public on purpose.
- The board's password is in its flash. If the board is lost, change that
  password in Supabase. The account can only add new shots, never edit.
- The old unused `temp` table is not covered by these rules: delete it or
  enable RLS on it.
