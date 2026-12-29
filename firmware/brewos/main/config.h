#pragma once

// 1 = simulated curve; 0 = no sensor yet, uploaded as null.
#define SIM_TEMP      1
#define SIM_PRESSURE  1
#define SIM_WEIGHT    1

#define SAMPLE_PERIOD_MS  200
#define SHOT_DURATION_MS  30000
#define SHOT_SAMPLES      (SHOT_DURATION_MS / SAMPLE_PERIOD_MS)

// Readings per POST, to keep each request body small.
#define READINGS_BATCH_SIZE 50

// GPIO0 is the dev board's BOOT button.
#define BUTTON_GPIO        0
#define BUTTON_DEBOUNCE_MS 50
