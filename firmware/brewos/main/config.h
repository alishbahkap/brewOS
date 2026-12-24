// config.h - settings that are safe to commit (no secrets here).
//
// Secrets (WiFi password, Supabase URL/key) live in secrets.h, which is
// gitignored. See secrets.example.h.
#pragma once

// ---------------------------------------------------------------------------
// Sensor simulation flags
// 1 = return a fake (simulated) value for that sensor.
// 0 = sensor not available: the read function returns NAN, which is uploaded
//     to Supabase as JSON null.
// When a real sensor is wired in, change only its read_*() function in
// sensors.c (and set its flag to 0 or remove the simulation branch).
// ---------------------------------------------------------------------------
#define SIM_TEMP      1
#define SIM_PRESSURE  1
#define SIM_WEIGHT    1

// ---------------------------------------------------------------------------
// Shot timing
// ---------------------------------------------------------------------------
#define SAMPLE_PERIOD_MS  200      // 200 ms between samples = 5 Hz
#define SHOT_DURATION_MS  30000    // 30 s shot
#define SHOT_SAMPLES      (SHOT_DURATION_MS / SAMPLE_PERIOD_MS)   // = 150

// How many readings rows to send in one HTTP request. Sending all 150 at once
// would need a bigger JSON buffer; 50 keeps each request small.
#define READINGS_BATCH_SIZE 50

// ---------------------------------------------------------------------------
// BOOT button (starts another shot)
// On ESP32 dev boards the BOOT button connects GPIO0 to ground when pressed,
// so the pin reads 0 ("active low") while pressed.
// ---------------------------------------------------------------------------
#define BUTTON_GPIO        0
#define BUTTON_DEBOUNCE_MS 50
