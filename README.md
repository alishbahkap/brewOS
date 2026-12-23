# brewOS

An IoT espresso shot profiler.

```
ESP32  ->  WiFi  ->  Supabase (Postgres + REST)  ->  web dashboard
```

The ESP32 samples temperature, pressure and weight during a shot (5 times per
second), then uploads the shot and its readings to Supabase. A static web
dashboard lists the shots, plots each shot's profile, and lets you rate and
annotate them.

Sensors are currently **simulated** in firmware, so the whole pipeline can be
built and tested before real sensors are wired in.

## Layout

| Folder              | What it holds                                  |
|---------------------|------------------------------------------------|
| `firmware/brewos/`  | ESP-IDF project for the ESP32                  |
| `frontend/`         | Static dashboard (HTML/CSS/JS, Chart.js)       |
| `database/`         | Schema notes for the Supabase tables           |
| `notes/`            | Project notes                                  |
