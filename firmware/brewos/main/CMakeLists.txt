idf_component_register(
    SRCS "brewos_main.c" "wifi.c" "sensors.c" "supabase.c"
    INCLUDE_DIRS "."
    PRIV_REQUIRES
        nvs_flash
        esp_wifi
        esp_netif
        esp_event
        esp_http_client
        mbedtls
        esp_driver_gpio
        esp_timer
)
