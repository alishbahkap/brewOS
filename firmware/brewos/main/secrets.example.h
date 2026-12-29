#pragma once
// Copy to secrets.h (gitignored) and fill in.

#define WIFI_SSID      "your-wifi-name"
#define WIFI_PASSWORD  "your-wifi-password"

#define SUPABASE_URL   "https://your-project-ref.supabase.co"

// Publishable key only, never an sb_secret_ key.
#define SUPABASE_KEY   "sb_publishable_xxxxxxxxxxxxxxxx"

// The board's own insert-only account (database/roles.sql).
#define DEVICE_EMAIL     "brewos-board@example.com"
#define DEVICE_PASSWORD  "a-long-random-password"
