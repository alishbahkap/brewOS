// sensors.h - one function per sensor.
//
// Each function takes the time since the shot started (t_ms) and returns the
// value in real units, or NAN if that sensor is not available.
// Real sensors will ignore t_ms; the simulation uses it to shape the curve.
#pragma once

double read_temp_c(int t_ms);        // brew water temperature, degrees C
double read_pressure_bar(int t_ms);  // brew pressure, bar
double read_weight_g(int t_ms);      // espresso weight in the cup, grams
