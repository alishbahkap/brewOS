# brewOS

ESP32 espresso shot profiler.

```
ESP32  ->  WiFi  ->  Supabase (Postgres + REST)  ->  web dashboard
```

The board samples temperature, pressure and weight 5 times a second during a
shot and uploads it. The dashboard shows shots live and plots each one.
Anyone can view; only the owner can edit. Sensors are simulated for now.

Live site: https://alishbahkap.github.io/brewOS/

| Folder               | Contents                                    |
|----------------------|---------------------------------------------|
| `firmware/brewos/`   | ESP-IDF project for the ESP32               |
| `frontend/`          | Static dashboard (HTML/CSS/JS, Chart.js)    |
| `database/`          | Schema and access rules (SQL)               |
| `scripts/`           | `make-config.js`, used by the deploy        |
| `.github/workflows/` | GitHub Pages deploy                         |

Setup order: [`database/README.md`](database/README.md), then
[`firmware/brewos/README.md`](firmware/brewos/README.md), then
[`HOSTING.md`](HOSTING.md).
