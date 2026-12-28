# brewOS firmware (ESP32, ESP-IDF v6.1.1)

Records an espresso shot (temperature, pressure, weight, 5 samples per second
for 30 s) and uploads it to Supabase over HTTPS.

Sensors are **simulated** for now (see `main/config.h` and `main/sensors.c`).

## Files

| File                     | Purpose                                                   |
|--------------------------|-----------------------------------------------------------|
| `main/brewos_main.c`     | Startup, shot recording, BOOT button                       |
| `main/wifi.c`            | WiFi station: connect, retry forever on disconnect         |
| `main/sensors.c`         | `read_temp_c()`, `read_pressure_bar()`, `read_weight_g()`  |
| `main/supabase.c`        | Signs in as the device user, then HTTPS POSTs to `/rest/v1/shots` and `/rest/v1/readings` |
| `main/config.h`          | Simulation flags, timing, button pin (no secrets)          |
| `main/secrets.example.h` | Template for `main/secrets.h` (gitignored)                 |

## Setup

1. Copy `main/secrets.example.h` to `main/secrets.h` and fill in WiFi name,
   WiFi password, Supabase URL, the **publishable** key, and the board's own
   Supabase login (`DEVICE_EMAIL`, `DEVICE_PASSWORD`; see
   `database/README.md`). The publishable key alone can't add rows: the
   board signs in first and sends its token as `Authorization: Bearer`.
   Never use a `sb_secret_` key on the device.
2. In PowerShell:

   ```powershell
   . C:\Espressif\tools\Microsoft.v6.1.1.PowerShell_profile.ps1
   cd firmware\brewos
   idf.py set-target esp32     # first time only
   idf.py build
   idf.py -p COM3 flash monitor
   ```

   If flashing fails with "Wrong boot mode detected", hold **BOOT**, tap
   **EN**, release **BOOT**, and flash again.

## Behaviour

- After boot: connects to WiFi, records one shot, uploads it.
- Then waits. Each press of **BOOT** (GPIO0) records and uploads another shot.
  It never loops on its own, so the database isn't flooded.
- Every HTTP status is logged; `201` means the insert worked.

## Adding real sensors

Change only the matching function in `main/sensors.c` and set its flag in
`main/config.h`. A flag set to `0` makes the function return `NAN`, which is
uploaded as `null`.
