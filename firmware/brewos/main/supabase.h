#pragma once
#include <stdbool.h>

typedef struct {
    int    t_ms;
    double temp_c;
    double pressure_bar;
    double weight_g;
} reading_t;

// Returns the new shot id, or -1.
long long supabase_create_shot(void);

bool supabase_upload_readings(long long shot_id, const reading_t *readings, int count);
