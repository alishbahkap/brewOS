// brewos_main.c - brewOS espresso shot logger, main program.
//
// What it does:
//   1. Connect to WiFi.
//   2. Record one (simulated) 30 s shot: a sample every 200 ms -> 150 samples.
//   3. Upload: one row to "shots", then the 150 readings to "readings".
//   4. Wait. Each press of the BOOT button records and uploads another shot.
//      (No automatic loop, so we never flood the database.)

#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"
#include "nvs_flash.h"
#include "esp_log.h"

// secrets.h is gitignored. Give a clear message if it hasn't been created.
#if !__has_include("secrets.h")
#error "main/secrets.h is missing: copy main/secrets.example.h to main/secrets.h and fill it in"
#endif
#include "secrets.h"

#include "config.h"
#include "sensors.h"
#include "supabase.h"
#include "wifi.h"

static const char *TAG = "brewos";

// The shot is recorded into RAM first and uploaded after it ends, so slow
// network requests can't disturb the 5 Hz sampling. 150 x 32 bytes = ~5 KB.
// "static" puts it in global memory instead of the (small) task stack.
static reading_t s_readings[SHOT_SAMPLES];

// Record one shot into s_readings.
static void record_shot(void)
{
    ESP_LOGI(TAG, "shot started (%d samples, every %d ms)", SHOT_SAMPLES, SAMPLE_PERIOD_MS);

    // vTaskDelayUntil() wakes us at fixed intervals measured from
    // last_wake, so small delays in our own code don't add up over 30 s.
    TickType_t last_wake = xTaskGetTickCount();

    for (int i = 0; i < SHOT_SAMPLES; i++) {
        int t_ms = i * SAMPLE_PERIOD_MS;
        s_readings[i].t_ms         = t_ms;
        s_readings[i].temp_c       = read_temp_c(t_ms);
        s_readings[i].pressure_bar = read_pressure_bar(t_ms);
        s_readings[i].weight_g     = read_weight_g(t_ms);

        // Log once per second so the serial monitor isn't flooded.
        if (i % 5 == 0) {
            ESP_LOGI(TAG, "t=%5d ms  temp=%.2f C  pressure=%.2f bar  weight=%.2f g",
                     t_ms, s_readings[i].temp_c, s_readings[i].pressure_bar,
                     s_readings[i].weight_g);
        }
        vTaskDelayUntil(&last_wake, pdMS_TO_TICKS(SAMPLE_PERIOD_MS));
    }
    ESP_LOGI(TAG, "shot finished");
}

// Upload the shot that is in s_readings.
static void upload_shot(void)
{
    wifi_wait_connected();   // in case WiFi dropped during the shot

    long long shot_id = supabase_create_shot();
    if (shot_id < 0) {
        ESP_LOGE(TAG, "could not create shot row; readings not uploaded");
        return;
    }
    ESP_LOGI(TAG, "created shot id %lld", shot_id);

    if (supabase_upload_readings(shot_id, s_readings, SHOT_SAMPLES)) {
        ESP_LOGI(TAG, "shot %lld uploaded: %d readings", shot_id, SHOT_SAMPLES);
    } else {
        ESP_LOGE(TAG, "shot %lld: some readings failed to upload", shot_id);
    }
}

// Block until the BOOT button is pressed and released.
// Debouncing: a mechanical button "bounces" (flickers between 0 and 1) for a
// few ms. We only accept a press if the pin is still low BUTTON_DEBOUNCE_MS
// after we first saw it go low.
static void wait_for_button(void)
{
    while (true) {
        if (gpio_get_level(BUTTON_GPIO) == 0) {
            vTaskDelay(pdMS_TO_TICKS(BUTTON_DEBOUNCE_MS));
            if (gpio_get_level(BUTTON_GPIO) == 0) {
                // Real press. Wait for release so one press = one shot.
                while (gpio_get_level(BUTTON_GPIO) == 0) {
                    vTaskDelay(pdMS_TO_TICKS(10));
                }
                return;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(10));   // poll 100 times a second
    }
}

void app_main(void)
{
    // Safety check: a secret key gives full database access and must never
    // be on a device. Refuse to run with one.
    if (strncmp(SUPABASE_KEY, "sb_secret_", 10) == 0) {
        ESP_LOGE(TAG, "SUPABASE_KEY is a SECRET key. Use the publishable key (sb_publishable_...). Stopping.");
        return;
    }

    // NVS (non-volatile storage) must be initialised before WiFi: the WiFi
    // driver keeps calibration data in it. If the NVS partition is full or
    // from an older format, erase it and try again.
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);

    // BOOT button: input with the internal pull-up resistor, so the pin reads
    // 1 when not pressed and 0 when the button shorts it to ground.
    gpio_config_t btn = {
        .pin_bit_mask = 1ULL << BUTTON_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,   // we poll it, no interrupt needed
    };
    ESP_ERROR_CHECK(gpio_config(&btn));

    wifi_connect();

    // One shot right after boot...
    record_shot();
    upload_shot();

    // ...then one more per button press.
    while (true) {
        ESP_LOGI(TAG, "press BOOT to record another shot");
        wait_for_button();
        record_shot();
        upload_shot();
    }
}
