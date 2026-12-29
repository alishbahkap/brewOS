#pragma once

// Each returns NAN when that sensor is disabled in config.h.
double read_temp_c(int t_ms);
double read_pressure_bar(int t_ms);
double read_weight_g(int t_ms);
