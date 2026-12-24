// supabase.c - talk to the Supabase REST API (PostgREST).
//
// Every table is available at  <SUPABASE_URL>/rest/v1/<table>
//   POST a JSON object or array -> insert row(s)
// Headers we send:
//   apikey: <publishable key>    identifies the project (the ONLY auth header;
//                                we deliberately do not send Authorization)
//   Content-Type: application/json
//   Prefer: return=representation  -> reply contains the inserted row(s)
//   Prefer: return=minimal         -> reply is empty (less data to download)
// A successful insert answers with HTTP status 201 Created.

#include <string.h>
#include <math.h>
#include "esp_http_client.h"
#include "esp_crt_bundle.h"   // built-in list of trusted root certificates
#include "esp_log.h"
#include "cJSON.h"
#include "config.h"
#include "secrets.h"
#include "supabase.h"

static const char *TAG = "supabase";

// ---------------------------------------------------------------------------
// Collecting the response body
// esp_http_client hands us the reply in pieces through an event callback.
// We copy the pieces into this struct's buffer.
// ---------------------------------------------------------------------------
typedef struct {
    char buf[1024];
    int  len;
} response_t;

static esp_err_t http_event_handler(esp_http_client_event_t *evt)
{
    response_t *resp = (response_t *)evt->user_data;
    if (evt->event_id == HTTP_EVENT_ON_DATA && resp != NULL) {
        int space = (int)sizeof(resp->buf) - 1 - resp->len;   // keep 1 byte for '\0'
        int n = evt->data_len < space ? evt->data_len : space;
        if (n > 0) {
            memcpy(resp->buf + resp->len, evt->data, n);
            resp->len += n;
            resp->buf[resp->len] = '\0';
        }
    }
    return ESP_OK;
}

// POST `body` to /rest/v1/<table>. Returns the HTTP status code, or -1 if the
// request could not be sent at all (no network, TLS failure...).
// If `resp` is not NULL the response body is stored in it.
static int supabase_post(const char *table, const char *body,
                         const char *prefer, response_t *resp)
{
    char url[160];
    snprintf(url, sizeof(url), "%s/rest/v1/%s", SUPABASE_URL, table);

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
        // HTTPS certificate check: verify Supabase's certificate against the
        // root certificates bundled into the firmware. TLS verification stays ON.
        .crt_bundle_attach = esp_crt_bundle_attach,
    };
    esp_http_client_handle_t client = esp_http_client_init(&cfg);
    if (client == NULL) {
        ESP_LOGE(TAG, "esp_http_client_init failed");
        return -1;
    }

    esp_http_client_set_header(client, "apikey", SUPABASE_KEY);
    esp_http_client_set_header(client, "Content-Type", "application/json");
    esp_http_client_set_header(client, "Prefer", prefer);
    esp_http_client_set_post_field(client, body, strlen(body));

    esp_err_t err = esp_http_client_perform(client);   // send + wait for reply
    // Read the status even if perform() returned an error: for an HTTP 401
    // the client returns ESP_ERR_NOT_SUPPORTED (it has no login to retry
    // with), but the server's status code and reply are still valid.
    int status = esp_http_client_get_status_code(client);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "POST %s: %s", table, esp_err_to_name(err));
    }
    if (status <= 0) {
        status = -1;   // nothing came back at all (no network, TLS failure...)
    }
    esp_http_client_cleanup(client);
    return status;
}

// Add a number to a JSON object, or null if the value is NAN (no sensor).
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
    // Body: {"bean":"SIMULATED","notes":"simulated"}
    cJSON *shot = cJSON_CreateObject();
    cJSON_AddStringToObject(shot, "bean", "SIMULATED");
    cJSON_AddStringToObject(shot, "notes", "simulated");
    char *body = cJSON_PrintUnformatted(shot);
    cJSON_Delete(shot);

    static response_t resp;   // static: 1 KB is too big for the task stack
    int status = supabase_post("shots", body, "return=representation", &resp);
    cJSON_free(body);

    ESP_LOGI(TAG, "POST shots -> HTTP %d", status);
    if (status != 201) {
        // Print Supabase's explanation (e.g. unknown column, permission denied).
        ESP_LOGE(TAG, "Supabase said: %s", resp.buf);
        return -1;
    }

    // The reply is an array with the inserted row: [{"id":12,"created_at":...}]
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

        // Build a JSON ARRAY of rows: one HTTP request inserts all of them.
        // [{"shot_id":12,"t_ms":0,"temp_c":93.1,"pressure_bar":0,"weight_g":0}, ...]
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

        static response_t resp;   // only filled if Supabase reports an error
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
