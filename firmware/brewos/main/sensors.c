// sensors.c - simulated sensor readings.
//
// Only this file should change when real sensors are added.

#include <math.h>        // NAN, round()
#include "esp_random.h"  // esp_random(): hardware random number generator
#include "config.h"
#include "sensors.h"

// Random number between -amount and +amount, used as measurement "noise".
static double noise(double amount)
{
    // esp_random() returns 0 .. 4294967295. Divide to get 0.0 .. 1.0,
    // then shift and scale to -amount .. +amount.
    double r = (double)esp_random() / 4294967295.0;
    return (r * 2.0 - 1.0) * amount;
}

// Round to 2 decimal places so the uploaded JSON stays short and readable.
static double round2(double x)
{
    return round(x * 100.0) / 100.0;
}

double read_temp_c(int t_ms)
{
#if SIM_TEMP
    (void)t_ms;                       // temperature is flat, time not needed
    return round2(93.0 + noise(0.3)); // about 93 C, +/- 0.3
#else
    return NAN;                       // no sensor yet -> null in database
#endif
}

double read_pressure_bar(int t_ms)
{
#if SIM_PRESSURE
    double t = t_ms / 1000.0;   // seconds
    double p;
    if (t < 6.0) {
        // Ramp up from 0 to 9 bar over the first 6 seconds.
        p = 9.0 * (t / 6.0);
    } else if (t < 25.0) {
        // Hold about 9 bar.
        p = 9.0;
    } else {
        // Last 5 seconds: ease down. A cosine curve starts flat and drops
        // smoothly, from 9 bar at 25 s to about 4 bar at 30 s.
        double f = (t - 25.0) / 5.0;          // 0.0 .. 1.0
        p = 9.0 - 5.0 * (1.0 - cos(f * M_PI)) / 2.0;
    }
    p += noise(0.15);
    if (p < 0.0) p = 0.0;       // pressure can't go negative
    return round2(p);
#else
    (void)t_ms;
    return NAN;
#endif
}

double read_weight_g(int t_ms)
{
#if SIM_WEIGHT
    double t = t_ms / 1000.0;   // seconds
    if (t < 8.0) {
        return 0.0;             // no espresso in the cup for the first 8 s
    }
    // Rise roughly linearly from 0 g at 8 s to 36 g at 30 s.
    double w = 36.0 * (t - 8.0) / (30.0 - 8.0) + noise(0.2);
    if (w < 0.0) w = 0.0;
    return round2(w);
#else
    (void)t_ms;
    return NAN;
#endif
}
