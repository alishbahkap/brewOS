#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"
#include "nvs_flash.h"
#include "esp_log.h"

#if !__has_include("secrets.h")
#error "main/secrets.h is missing: copy main/secrets.example.h to main/secrets.h and fill it in"
#endif
#include "secrets.h"

#include "config.h"
#include "sensors.h"
#include "supabase.h"
#include "wifi.h"

static const char *TAG = "brewos";

// One shot's samples, kept in RAM until upload.
static reading_t s_readings[SHOT_SAMPLES];

static void record_shot(void)
{
    ESP_LOGI(TAG, "shot started (%d samples, every %d ms)", SHOT_SAMPLES, SAMPLE_PERIOD_MS);

    TickType_t last_wake = xTaskGetTickCount();

    for (int i = 0; i < SHOT_SAMPLES; i++) {
        int t_ms = i * SAMPLE_PERIOD_MS;
        s_readings[i].t_ms         = t_ms;
        s_readings[i].temp_c       = read_temp_c(t_ms);
        s_readings[i].pressure_bar = read_pressure_bar(t_ms);
        s_readings[i].weight_g     = read_weight_g(t_ms);

        if (i % 5 == 0) {
            ESP_LOGI(TAG, "t=%5d ms  temp=%.2f C  pressure=%.2f bar  weight=%.2f g",
                     t_ms, s_readings[i].temp_c, s_readings[i].pressure_bar,
                     s_readings[i].weight_g);
        }
        // DelayUntil keeps a fixed sample rate regardless of loop time.
        vTaskDelayUntil(&last_wake, pdMS_TO_TICKS(SAMPLE_PERIOD_MS));
    }
    ESP_LOGI(TAG, "shot finished");
}

static void upload_shot(void)
{
    wifi_wait_connected();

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

static void wait_for_button(void)
{
    while (true) {
        if (gpio_get_level(BUTTON_GPIO) == 0) {
            vTaskDelay(pdMS_TO_TICKS(BUTTON_DEBOUNCE_MS));
            if (gpio_get_level(BUTTON_GPIO) == 0) {
                while (gpio_get_level(BUTTON_GPIO) == 0) {
                    vTaskDelay(pdMS_TO_TICKS(10));
                }
                return;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}

void app_main(void)
{
    // Refuse to run with a secret key: it would bypass all database rules.
    if (strncmp(SUPABASE_KEY, "sb_secret_", 10) == 0) {
        ESP_LOGE(TAG, "SUPABASE_KEY is a SECRET key. Use the publishable key (sb_publishable_...). Stopping.");
        return;
    }

    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);

    gpio_config_t btn = {
        .pin_bit_mask = 1ULL << BUTTON_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&btn));

    wifi_connect();

    record_shot();
    upload_shot();

    while (true) {
        ESP_LOGI(TAG, "press BOOT to record another shot");
        wait_for_button();
        record_shot();
        upload_shot();
    }
}
