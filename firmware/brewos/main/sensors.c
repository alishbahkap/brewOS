#include <math.h>
#include "esp_random.h"
#include "config.h"
#include "sensors.h"

// Simulated readings until real sensors are wired; NAN = no sensor.

static double noise(double amount)
{
    double r = (double)esp_random() / 4294967295.0;
    return (r * 2.0 - 1.0) * amount;
}

static double round2(double x)
{
    return round(x * 100.0) / 100.0;
}

double read_temp_c(int t_ms)
{
#if SIM_TEMP
    (void)t_ms;
    return round2(93.0 + noise(0.3));
#else
    return NAN;
#endif
}

double read_pressure_bar(int t_ms)
{
#if SIM_PRESSURE
    double t = t_ms / 1000.0;
    double p;
    // Ramp to 9 bar over 6 s, hold, then ease off over the last 5 s.
    if (t < 6.0) {
        p = 9.0 * (t / 6.0);
    } else if (t < 25.0) {
        p = 9.0;
    } else {
        double f = (t - 25.0) / 5.0;
        p = 9.0 - 5.0 * (1.0 - cos(f * M_PI)) / 2.0;
    }
    p += noise(0.15);
    if (p < 0.0) p = 0.0;
    return round2(p);
#else
    (void)t_ms;
    return NAN;
#endif
}

double read_weight_g(int t_ms)
{
#if SIM_WEIGHT
    double t = t_ms / 1000.0;
    // Nothing in the cup for 8 s, then linear to 36 g at 30 s.
    if (t < 8.0) {
        return 0.0;
    }
    double w = 36.0 * (t - 8.0) / (30.0 - 8.0) + noise(0.2);
    if (w < 0.0) w = 0.0;
    return round2(w);
#else
    (void)t_ms;
    return NAN;
#endif
}
