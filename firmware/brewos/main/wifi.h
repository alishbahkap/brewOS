// wifi.h - connect to WiFi as a station (a normal client, like a phone).
#pragma once

// Start WiFi and block until we have an IP address. Keeps retrying forever.
void wifi_connect(void);

// Block until WiFi is connected (returns at once if it already is).
// Call this before each upload in case the connection dropped.
void wifi_wait_connected(void);
