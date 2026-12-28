# Source files of the "main" component and the ESP-IDF components it uses.
# The top-level CMakeLists.txt sets MINIMAL_BUILD, so only components listed
# here (and their own dependencies) get compiled.
idf_component_register(
    SRCS "brewos_main.c" "wifi.c" "sensors.c" "supabase.c"
    INCLUDE_DIRS "."
    PRIV_REQUIRES
        nvs_flash         # non-volatile storage, needed by WiFi
        esp_wifi          # WiFi driver
        esp_netif         # network interface (IP addresses)
        esp_event         # event loop for WiFi/IP events
        esp_http_client   # HTTPS requests to Supabase
        mbedtls           # TLS + esp_crt_bundle (trusted root certificates)
        esp_driver_gpio   # BOOT button
        esp_timer         # esp_timer_get_time(), for when the sign-in expires
)
# cJSON is not built into ESP-IDF v6 any more; it comes from the component
# registry via idf_component.yml (downloaded into managed_components/).
