# Firmware (ESP32, ESP-IDF v6.1.1)

Records a 30 s shot (5 samples/s) and uploads it to Supabase. Sensors are
simulated until real ones are fitted.

| File                     | Contents |
|--------------------------|----------|
| `main/brewos_main.c`     | Startup, recording, BOOT button |
| `main/wifi.c`            | Wi-Fi, reconnects forever |
| `main/sensors.c`         | Sensor reads (simulated) |
| `main/supabase.c`        | Device sign-in and uploads |
| `main/config.h`          | Timing, pins, simulation flags |
| `main/secrets.example.h` | Template for the gitignored `secrets.h` |

## Build and flash

Copy `main/secrets.example.h` to `main/secrets.h` and fill it in (board login:
see `database/README.md`). Then:

```powershell
. C:\Espressif\tools\Microsoft.v6.1.1.PowerShell_profile.ps1
cd firmware\brewos
idf.py set-target esp32     # first time only
idf.py build
idf.py -p COM3 flash monitor
```

"Wrong boot mode": hold BOOT, tap EN, release BOOT, flash again.

## Behaviour

Records and uploads one shot after boot, then one per BOOT press. HTTP status
is logged; `201` means saved.

## Real sensors

Replace the matching function in `main/sensors.c`. Until then, setting a
`SIM_*` flag in `config.h` to 0 sends `null` for that sensor.
