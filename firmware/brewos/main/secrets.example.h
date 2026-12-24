// secrets.example.h - TEMPLATE ONLY. Safe to commit.
//
// To use: copy this file to secrets.h (same folder) and fill in real values.
// secrets.h is listed in .gitignore so it is never committed.
#pragma once

// Your WiFi network (2.4 GHz - the classic ESP32 has no 5 GHz radio)
#define WIFI_SSID      "your-wifi-name"
#define WIFI_PASSWORD  "your-wifi-password"

// Supabase project URL, no trailing slash: https://<project-ref>.supabase.co
#define SUPABASE_URL   "https://your-project-ref.supabase.co"

// Supabase PUBLISHABLE key (starts with sb_publishable_).
// NEVER put a secret key (sb_secret_...) on the device.
#define SUPABASE_KEY   "sb_publishable_xxxxxxxxxxxxxxxx"
