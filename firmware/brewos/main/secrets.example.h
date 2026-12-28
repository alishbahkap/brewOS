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

// The board's own Supabase user (Authentication > Users > Add user). The
// board signs in with these before uploading; the publishable key alone
// can't add rows. Use a long random password that you use nowhere else:
// it only lets the board add shots, and is stored on the board's flash.
#define DEVICE_EMAIL     "brewos-board@example.com"
#define DEVICE_PASSWORD  "a-long-random-password"
