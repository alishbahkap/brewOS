# brewOS

An IoT espresso shot profiler.

```
ESP32  ->  WiFi  ->  Supabase (Postgres + REST)  ->  web dashboard
```

The ESP32 samples temperature, pressure and weight during a shot (5 times per
second), then uploads the shot and its readings to Supabase. A static web
dashboard shows the shots live as they arrive and plots each shot's profile.
Anyone can look; only the signed-in owner can rate and annotate shots.

Sensors are currently **simulated** in firmware, so the whole pipeline can be
built and tested before real sensors are wired in.

## Layout

| Folder              | What it holds                                  |
|---------------------|------------------------------------------------|
| `firmware/brewos/`  | ESP-IDF project for the ESP32                  |
| `frontend/`         | Static dashboard (HTML/CSS/JS, Chart.js)       |
| `database/`         | Schema notes, `lockdown.sql` (access rules)    |
| `scripts/`          | `make-config.js`, used when deploying          |
| `.github/workflows/`| GitHub Pages deploy                            |
| `notes/`            | Project notes                                  |

The dashboard is hosted on GitHub Pages: see [`HOSTING.md`](HOSTING.md).
Lock the database down first ([`database/README.md`](database/README.md)).
