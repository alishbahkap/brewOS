// supabase.h - upload shots and readings to Supabase over HTTPS.
#pragma once
#include <stdbool.h>

// One sample taken during a shot. NAN in a value means "no sensor" and is
// uploaded as JSON null.
typedef struct {
    int    t_ms;          // milliseconds since the shot started
    double temp_c;
    double pressure_bar;
    double weight_g;
} reading_t;

// Insert a row into the "shots" table.
// Returns the new shot id (> 0), or -1 on failure.
long long supabase_create_shot(void);

// Insert `count` readings for shot `shot_id`, in batches of
// READINGS_BATCH_SIZE rows. Returns true if every batch got HTTP 201.
bool supabase_upload_readings(long long shot_id, const reading_t *readings, int count);
