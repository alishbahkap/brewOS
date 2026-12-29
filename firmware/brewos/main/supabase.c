#include <string.h>
#include <math.h>
#include "esp_http_client.h"
#include "esp_timer.h"
#include "esp_crt_bundle.h"
#include "esp_log.h"
#include "cJSON.h"
#include "config.h"
#include "secrets.h"
#include "supabase.h"

#if !defined(DEVICE_EMAIL) || !defined(DEVICE_PASSWORD)
#error "secrets.h needs DEVICE_EMAIL and DEVICE_PASSWORD (the board's Supabase user). See secrets.example.h."
#endif

static const char *TAG = "supabase";

// The board signs in as its own device user; its JWT authorises every insert.
#define TOKEN_MAX 2048
static char    s_token[TOKEN_MAX];
static int64_t s_token_expires_us;
// Sign in again this long before the token expires.
#define TOKEN_EARLY_US (5LL * 60 * 1000000)

typedef struct {
    char buf[4096];
    int  len;
} response_t;

static esp_err_t http_event_handler(esp_http_client_event_t *evt)
{
    response_t *resp = (response_t *)evt->user_data;
    if (evt->event_id == HTTP_EVENT_ON_DATA && resp != NULL) {
        int space = (int)sizeof(resp->buf) - 1 - resp->len;
        int n = evt->data_len < space ? evt->data_len : space;
        if (n > 0) {
            memcpy(resp->buf + resp->len, evt->data, n);
            resp->len += n;
            resp->buf[resp->len] = '\0';
        }
    }
    return ESP_OK;
}

static int http_post(const char *url, const char *what, const char *body,
                     const char *prefer, const char *bearer, response_t *resp)
{
    if (resp) {
        resp->len = 0;
        resp->buf[0] = '\0';
    }

    esp_http_client_config_t cfg = {
        .url = url,
        .method = HTTP_METHOD_POST,
        .timeout_ms = 15000,
        .event_handler = http_event_handler,
        .user_data = resp,
        .buffer_size_tx = TOKEN_MAX + 1024,  // room for the long Authorization header
        .buffer_size = 2048,
        .crt_bundle_attach = esp_crt_bundle_attach,
    };
    esp_http_client_handle_t client = esp_http_client_init(&cfg);
    if (client == NULL) {
        ESP_LOGE(TAG, "esp_http_client_init failed");
        return -1;
    }

    static char auth_header[TOKEN_MAX + 8];
    // Publishable key goes in apikey only, never as the Bearer.
    esp_http_client_set_header(client, "apikey", SUPABASE_KEY);
    esp_http_client_set_header(client, "Content-Type", "application/json");
    if (prefer) {
        esp_http_client_set_header(client, "Prefer", prefer);
    }
    if (bearer) {
        snprintf(auth_header, sizeof(auth_header), "Bearer %s", bearer);
        esp_http_client_set_header(client, "Authorization", auth_header);
    }
    esp_http_client_set_post_field(client, body, strlen(body));

    esp_err_t err = esp_http_client_perform(client);
    int status = esp_http_client_get_status_code(client);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "POST %s: %s", what, esp_err_to_name(err));
    }
    if (status <= 0) {
        status = -1;
    }
    esp_http_client_cleanup(client);
    return status;
}

static bool sign_in(void)
{
    s_token[0] = '\0';

    char url[160];
    snprintf(url, sizeof(url), "%s/auth/v1/token?grant_type=password", SUPABASE_URL);

    cJSON *login = cJSON_CreateObject();
    cJSON_AddStringToObject(login, "email", DEVICE_EMAIL);
    cJSON_AddStringToObject(login, "password", DEVICE_PASSWORD);
    char *body = cJSON_PrintUnformatted(login);
    cJSON_Delete(login);

    static response_t resp;
    int status = http_post(url, "sign-in", body, NULL, NULL, &resp);
    // Wipe the password and token copies from RAM once used.
    memset(body, 0, strlen(body));
    cJSON_free(body);

    ESP_LOGI(TAG, "sign in as device user -> HTTP %d", status);
    cJSON *root = cJSON_Parse(resp.buf);
    if (status != 200) {
        cJSON *msg = root ? cJSON_GetObjectItem(root, "msg") : NULL;
        if (!cJSON_IsString(msg) && root) msg = cJSON_GetObjectItem(root, "error_description");
        ESP_LOGE(TAG, "sign-in failed: %s", cJSON_IsString(msg) ? msg->valuestring : "(no details)");
        cJSON_Delete(root);
        return false;
    }

    cJSON *token = cJSON_GetObjectItem(root, "access_token");
    cJSON *expires_in = cJSON_GetObjectItem(root, "expires_in");
    bool ok = cJSON_IsString(token) && strlen(token->valuestring) < sizeof(s_token);
    if (ok) {
        strcpy(s_token, token->valuestring);
        int64_t seconds = cJSON_IsNumber(expires_in) ? (int64_t)expires_in->valuedouble : 3600;
        s_token_expires_us = esp_timer_get_time() + seconds * 1000000;
    } else {
        ESP_LOGE(TAG, "sign-in reply had no usable access_token");
    }
    memset(resp.buf, 0, sizeof(resp.buf));
    cJSON_Delete(root);
    return ok;
}

static bool ensure_signed_in(void)
{
    if (s_token[0] != '\0' && esp_timer_get_time() < s_token_expires_us - TOKEN_EARLY_US) {
        return true;
    }
    return sign_in();
}

static int supabase_post(const char *table, const char *body,
                         const char *prefer, response_t *resp)
{
    char url[160];
    snprintf(url, sizeof(url), "%s/rest/v1/%s", SUPABASE_URL, table);

    if (!ensure_signed_in()) {
        if (resp) snprintf(resp->buf, sizeof(resp->buf), "(not sent: device sign-in failed)");
        return -1;
    }
    int status = http_post(url, table, body, prefer, s_token, resp);
    // Token revoked or expired early: sign in once more and retry.
    if (status == 401) {
        ESP_LOGW(TAG, "POST %s: token rejected, signing in again", table);
        s_token[0] = '\0';
        if (!sign_in()) return 401;
        status = http_post(url, table, body, prefer, s_token, resp);
    }
    return status;
}

// NAN means "no sensor", sent as JSON null.
static void add_number_or_null(cJSON *obj, const char *name, double value)
{
    if (isnan(value)) {
        cJSON_AddNullToObject(obj, name);
    } else {
        cJSON_AddNumberToObject(obj, name, value);
    }
}

long long supabase_create_shot(void)
{
    cJSON *shot = cJSON_CreateObject();
    // TODO: send the drink name once the board knows it.
    cJSON_AddStringToObject(shot, "bean", "SIMULATED");
    cJSON_AddStringToObject(shot, "notes", "SIMULATED");
    char *body = cJSON_PrintUnformatted(shot);
    cJSON_Delete(shot);

    static response_t resp;
    int status = supabase_post("shots", body, "return=representation", &resp);
    cJSON_free(body);

    ESP_LOGI(TAG, "POST shots -> HTTP %d", status);
    if (status != 201) {
        ESP_LOGE(TAG, "Supabase said: %s", resp.buf);
        return -1;
    }

    long long id = -1;
    cJSON *root = cJSON_Parse(resp.buf);
    cJSON *row = cJSON_IsArray(root) ? cJSON_GetArrayItem(root, 0) : NULL;
    cJSON *id_item = row ? cJSON_GetObjectItem(row, "id") : NULL;
    if (cJSON_IsNumber(id_item)) {
        id = (long long)id_item->valuedouble;
    } else {
        ESP_LOGE(TAG, "could not find id in reply: %s", resp.buf);
    }
    cJSON_Delete(root);
    return id;
}

bool supabase_upload_readings(long long shot_id, const reading_t *readings, int count)
{
    bool all_ok = true;

    for (int start = 0; start < count; start += READINGS_BATCH_SIZE) {
        int end = start + READINGS_BATCH_SIZE;
        if (end > count) end = count;

        cJSON *rows = cJSON_CreateArray();
        for (int i = start; i < end; i++) {
            cJSON *r = cJSON_CreateObject();
            cJSON_AddNumberToObject(r, "shot_id", (double)shot_id);
            cJSON_AddNumberToObject(r, "t_ms", readings[i].t_ms);
            add_number_or_null(r, "temp_c",       readings[i].temp_c);
            add_number_or_null(r, "pressure_bar", readings[i].pressure_bar);
            add_number_or_null(r, "weight_g",     readings[i].weight_g);
            cJSON_AddItemToArray(rows, r);
        }
        char *body = cJSON_PrintUnformatted(rows);
        cJSON_Delete(rows);

        static response_t resp;
        int status = supabase_post("readings", body, "return=minimal", &resp);
        cJSON_free(body);

        ESP_LOGI(TAG, "POST readings %d-%d -> HTTP %d", start, end - 1, status);
        if (status != 201) {
            ESP_LOGE(TAG, "Supabase said: %s", resp.buf);
            all_ok = false;
        }
    }
    return all_ok;
}
