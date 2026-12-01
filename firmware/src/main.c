/*
 * wi-sense CSI node — one firmware for every board, role switched at runtime.
 *
 * Roles (set over USB serial, persisted in NVS):
 *   OFF  radio stopped, board is silent
 *   TX   broadcasts small ESP-NOW frames at RATE Hz on channel CH
 *   RX   promiscuous receiver, prints CSI of frames sent by our TX boards
 *   TRX  both at once (every board is a transmitter and a receiver)
 *
 * Serial protocol (921600 8N1, one command per line):
 *   ROLE OFF|TX|RX|TRX
 *   CH <1..13>
 *   RATE <1..200>          transmit rate in packets/s (keep it low: shared band)
 *   FILTER OURS|ALL        RX: only frames carrying our magic (default) or every frame
 *   STATUS
 *   REBOOT
 *
 * Output lines:
 *   CSI_DATA,...           ESP32-CSI-Tool compatible column layout
 *   STATUS,mac=..,role=..,ch=..,rate=..,filter=..,fw=..
 *   STATS,role=..,tx=..,txfail=..,qdrop=..   (every second)
 *   PEER,<mac>,rx=..,csi=..,lost=..,rssi=..   (every second, one per heard TX)
 *   OK <cmd> / ERR <reason>
 *
 * Own code written during the hackathon (MIT). CSI column layout follows
 * ESP32-CSI-Tool (MIT, https://github.com/StevenMHernandez/ESP32-CSI-Tool).
 */
#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include <stdlib.h>
#include <ctype.h>
#include <inttypes.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "esp_system.h"
#include "esp_mac.h"
#include "esp_wifi.h"
#include "esp_now.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_log.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "driver/uart.h"
#include "esp_idf_version.h"
#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 3, 0)
#include "driver/uart_vfs.h"
#define UART_USE_DRIVER() uart_vfs_dev_use_driver(UART_NUM_0)
#else
#include "esp_vfs_dev.h"
#define UART_USE_DRIVER() esp_vfs_dev_uart_use_driver(UART_NUM_0)
#endif

#define FW_VERSION "1.0"
#define UART_PORT UART_NUM_0
#define SERIAL_BAUD 921600
#define MAX_PEERS 8
#define CSI_MAX_LEN 384
#define CSI_QUEUE_LEN 24

typedef enum { ROLE_OFF = 0, ROLE_TX, ROLE_RX, ROLE_TRX } role_t;
static const char *ROLE_NAMES[] = {"OFF", "TX", "RX", "TRX"};

/* payload carried by every frame we transmit */
typedef struct __attribute__((packed)) {
    char magic[4]; /* "WSNS" */
    uint32_t seq;
    uint16_t rate;
} wsns_payload_t;
static const char MAGIC[4] = {'W', 'S', 'N', 'S'};

typedef struct {
    wifi_pkt_rx_ctrl_t rx_ctrl;
    uint8_t mac[6];
    uint16_t len;
    int8_t buf[CSI_MAX_LEN];
} csi_item_t;

typedef struct {
    uint8_t mac[6];
    bool used;
    bool have_seq;
    uint32_t last_seq;
    uint32_t rx, csi, lost;
    int8_t rssi;
} peer_t;

static struct {
    role_t role;
    uint8_t channel;
    uint16_t rate;
    bool filter_all;
} cfg = {ROLE_OFF, 11, 50, false};

static role_t active_role = ROLE_OFF;
static bool wifi_running = false;
static bool espnow_running = false;
static volatile bool tx_enabled = false;
static TaskHandle_t tx_task_handle;
static QueueHandle_t csi_queue;
static peer_t peers[MAX_PEERS];
static portMUX_TYPE peers_lock = portMUX_INITIALIZER_UNLOCKED;
static volatile uint32_t stat_tx, stat_txfail, stat_qdrop;
static uint8_t own_mac[6];

/* ---------- output ---------- */

static void out(const char *s, size_t len) { uart_write_bytes(UART_PORT, s, len); }

static void outf(const char *fmt, ...) {
    char line[256];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(line, sizeof(line) - 1, fmt, ap);
    va_end(ap);
    if (n < 0) return;
    if (n > (int)sizeof(line) - 2) n = sizeof(line) - 2;
    line[n++] = '\n';
    out(line, n);
}

static void print_status(void) {
    outf("STATUS,mac=" MACSTR ",role=%s,ch=%u,rate=%u,filter=%s,fw=" FW_VERSION, MAC2STR(own_mac),
         ROLE_NAMES[active_role], cfg.channel, cfg.rate, cfg.filter_all ? "ALL" : "OURS");
}

/* ---------- NVS ---------- */

static void cfg_save(void) {
    nvs_handle_t h;
    if (nvs_open("wsns", NVS_READWRITE, &h) != ESP_OK) return;
    nvs_set_u8(h, "role", cfg.role);
    nvs_set_u8(h, "ch", cfg.channel);
    nvs_set_u16(h, "rate", cfg.rate);
    nvs_set_u8(h, "fall", cfg.filter_all);
    nvs_commit(h);
    nvs_close(h);
}

static void cfg_load(void) {
    nvs_handle_t h;
    if (nvs_open("wsns", NVS_READONLY, &h) != ESP_OK) return;
    uint8_t u8;
    uint16_t u16;
    if (nvs_get_u8(h, "role", &u8) == ESP_OK && u8 <= ROLE_TRX) cfg.role = u8;
    if (nvs_get_u8(h, "ch", &u8) == ESP_OK && u8 >= 1 && u8 <= 13) cfg.channel = u8;
    if (nvs_get_u16(h, "rate", &u16) == ESP_OK && u16 >= 1 && u16 <= 200) cfg.rate = u16;
    if (nvs_get_u8(h, "fall", &u8) == ESP_OK) cfg.filter_all = u8;
    nvs_close(h);
}

/* ---------- peers (our transmitters, learned from the magic) ---------- */

static peer_t *peer_find(const uint8_t *mac) {
    for (int i = 0; i < MAX_PEERS; i++)
        if (peers[i].used && memcmp(peers[i].mac, mac, 6) == 0) return &peers[i];
    return NULL;
}

static peer_t *peer_add(const uint8_t *mac) {
    for (int i = 0; i < MAX_PEERS; i++) {
        if (!peers[i].used) {
            memset(&peers[i], 0, sizeof(peer_t));
            memcpy(peers[i].mac, mac, 6);
            peers[i].used = true;
            return &peers[i];
        }
    }
    return NULL;
}

/* ---------- RX path ---------- */

/* Promiscuous callback: spot ESP-NOW frames that carry our magic and learn the sender. */
static void promisc_cb(void *buf, wifi_promiscuous_pkt_type_t type) {
    if (type != WIFI_PKT_MGMT) return;
    const wifi_promiscuous_pkt_t *pkt = (const wifi_promiscuous_pkt_t *)buf;
    int len = pkt->rx_ctrl.sig_len;
    const uint8_t *p = pkt->payload;
    if (len < 24 + 10 || (p[0] & 0xFC) != 0xD0) return; /* action frame only */
    const uint8_t *src = p + 10;
    /* search the magic in the vendor-specific body (offset differs by ESP-NOW version) */
    int end = len - (int)sizeof(wsns_payload_t);
    if (end > 24 + 48) end = 24 + 48;
    for (int i = 24; i <= end; i++) {
        if (memcmp(p + i, MAGIC, 4) == 0) {
            wsns_payload_t pl;
            memcpy(&pl, p + i, sizeof(pl));
            taskENTER_CRITICAL(&peers_lock);
            peer_t *peer = peer_find(src);
            if (!peer) peer = peer_add(src);
            if (peer) {
                if (peer->have_seq && pl.seq > peer->last_seq + 1 && pl.seq - peer->last_seq < 10000)
                    peer->lost += pl.seq - peer->last_seq - 1;
                peer->last_seq = pl.seq;
                peer->have_seq = true;
                peer->rx++;
                peer->rssi = pkt->rx_ctrl.rssi;
            }
            taskEXIT_CRITICAL(&peers_lock);
            return;
        }
    }
}

static void csi_cb(void *ctx, wifi_csi_info_t *info) {
    if (!info || !info->buf) return;
    if (!cfg.filter_all) {
        taskENTER_CRITICAL(&peers_lock);
        peer_t *peer = peer_find(info->mac);
        if (peer) peer->csi++;
        taskEXIT_CRITICAL(&peers_lock);
        if (!peer) return;
    }
    csi_item_t item;
    item.rx_ctrl = info->rx_ctrl;
    memcpy(item.mac, info->mac, 6);
    item.len = info->len > CSI_MAX_LEN ? CSI_MAX_LEN : info->len;
    memcpy(item.buf, info->buf, item.len);
    if (xQueueSend(csi_queue, &item, 0) != pdTRUE) stat_qdrop++;
}

/* Formats queued CSI into ESP32-CSI-Tool style lines. Runs outside the WiFi task. */
static void csi_print_task(void *arg) {
    static csi_item_t item;
    static char line[CSI_MAX_LEN * 5 + 320];
    while (1) {
        if (xQueueReceive(csi_queue, &item, portMAX_DELAY) != pdTRUE) continue;
        const wifi_pkt_rx_ctrl_t *c = &item.rx_ctrl;
        int n = snprintf(line, sizeof(line),
                         "CSI_DATA,%s," MACSTR ",%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%" PRIu32
                         ",%d,%d,%d,0,%.3f,%u,[",
                         ROLE_NAMES[active_role], MAC2STR(item.mac), c->rssi, c->rate, c->sig_mode, c->mcs,
                         c->cwb, c->smoothing, c->not_sounding, c->aggregation, c->stbc, c->fec_coding, c->sgi,
                         c->noise_floor, c->ampdu_cnt, c->channel, c->secondary_channel, (uint32_t)c->timestamp,
                         c->ant, c->sig_len, c->rx_state, esp_timer_get_time() / 1e6, item.len);
        for (int i = 0; i < item.len && n < (int)sizeof(line) - 8; i++)
            n += snprintf(line + n, sizeof(line) - n, i ? " %d" : "%d", item.buf[i]);
        line[n++] = ']';
        line[n++] = '\n';
        out(line, n);
    }
}

/* ---------- TX path ---------- */

static void tx_task(void *arg) {
    wsns_payload_t pl;
    memcpy(pl.magic, MAGIC, 4);
    pl.seq = 0;
    static const uint8_t bcast[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
    TickType_t last = xTaskGetTickCount();
    while (1) {
        if (!tx_enabled) {
            ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
            last = xTaskGetTickCount();
            continue;
        }
        pl.seq++;
        pl.rate = cfg.rate;
        if (esp_now_send(bcast, (const uint8_t *)&pl, sizeof(pl)) == ESP_OK)
            stat_tx++;
        else
            stat_txfail++;
        TickType_t period = pdMS_TO_TICKS(1000 / cfg.rate);
        if (period < 1) period = 1;
        vTaskDelayUntil(&last, period);
    }
}

/* ---------- role switching ---------- */

static void radio_stop(void) {
    tx_enabled = false;
    if (espnow_running) {
        esp_now_deinit();
        espnow_running = false;
    }
    if (wifi_running) {
        esp_wifi_set_csi(false);
        esp_wifi_set_promiscuous(false);
        esp_wifi_stop();
        wifi_running = false;
    }
    taskENTER_CRITICAL(&peers_lock);
    memset(peers, 0, sizeof(peers));
    taskEXIT_CRITICAL(&peers_lock);
}

static esp_err_t apply_role(role_t role) {
    radio_stop();
    active_role = ROLE_OFF;
    if (role == ROLE_OFF) return ESP_OK;

    ESP_ERROR_CHECK(esp_wifi_start());
    wifi_running = true;
    esp_wifi_set_ps(WIFI_PS_NONE);
    esp_wifi_set_channel(cfg.channel, WIFI_SECOND_CHAN_NONE);

    if (role == ROLE_RX || role == ROLE_TRX) {
        wifi_promiscuous_filter_t filt = {.filter_mask = cfg.filter_all ? WIFI_PROMIS_FILTER_MASK_ALL
                                                                        : WIFI_PROMIS_FILTER_MASK_MGMT};
        esp_wifi_set_promiscuous_filter(&filt);
        esp_wifi_set_promiscuous_rx_cb(promisc_cb);
        esp_wifi_set_promiscuous(true);
        wifi_csi_config_t csi = {
            .lltf_en = true,
            .htltf_en = true,
            .stbc_htltf2_en = true,
            .ltf_merge_en = true,
            .channel_filter_en = false,
            .manu_scale = false,
            .shift = 0,
        };
        esp_wifi_set_csi_config(&csi);
        esp_wifi_set_csi_rx_cb(csi_cb, NULL);
        esp_wifi_set_csi(true);
        esp_wifi_set_channel(cfg.channel, WIFI_SECOND_CHAN_NONE);
    }
    if (role == ROLE_TX || role == ROLE_TRX) {
        /* Default ESP-NOW rate is 1 Mbps 802.11b (DSSS): no OFDM training field, so receivers get
         * no CSI. 6 Mbps legacy OFDM yields the 64-subcarrier L-LTF (128-byte CSI). */
        esp_wifi_config_espnow_rate(WIFI_IF_STA, WIFI_PHY_RATE_6M);
        ESP_ERROR_CHECK(esp_now_init());
        espnow_running = true;
        esp_now_peer_info_t peer = {0};
        memset(peer.peer_addr, 0xff, 6);
        peer.channel = 0; /* current channel */
        peer.ifidx = WIFI_IF_STA;
        peer.encrypt = false;
        esp_now_add_peer(&peer);
        tx_enabled = true;
        xTaskNotifyGive(tx_task_handle);
    }
    active_role = role;
    return ESP_OK;
}

/* ---------- commands ---------- */

static void handle_command(char *line) {
    for (char *p = line; *p; p++) *p = toupper((unsigned char)*p);
    char *cmd = strtok(line, " \t");
    char *arg = strtok(NULL, " \t");
    if (!cmd) return;

    if (!strcmp(cmd, "STATUS")) {
        print_status();
    } else if (!strcmp(cmd, "ROLE") && arg) {
        int r = -1;
        for (int i = 0; i <= ROLE_TRX; i++)
            if (!strcmp(arg, ROLE_NAMES[i])) r = i;
        if (r < 0) {
            outf("ERR unknown role %s", arg);
            return;
        }
        cfg.role = r;
        cfg_save();
        apply_role(cfg.role);
        outf("OK ROLE %s", ROLE_NAMES[r]);
        print_status();
    } else if (!strcmp(cmd, "CH") && arg) {
        int ch = atoi(arg);
        if (ch < 1 || ch > 13) {
            outf("ERR channel 1..13");
            return;
        }
        cfg.channel = ch;
        cfg_save();
        if (wifi_running) esp_wifi_set_channel(cfg.channel, WIFI_SECOND_CHAN_NONE);
        outf("OK CH %d", ch);
        print_status();
    } else if (!strcmp(cmd, "RATE") && arg) {
        int r = atoi(arg);
        if (r < 1 || r > 200) {
            outf("ERR rate 1..200");
            return;
        }
        cfg.rate = r;
        cfg_save();
        outf("OK RATE %d", r);
        print_status();
    } else if (!strcmp(cmd, "FILTER") && arg) {
        cfg.filter_all = !strcmp(arg, "ALL");
        cfg_save();
        apply_role(cfg.role);
        outf("OK FILTER %s", cfg.filter_all ? "ALL" : "OURS");
        print_status();
    } else if (!strcmp(cmd, "REBOOT")) {
        outf("OK REBOOT");
        vTaskDelay(pdMS_TO_TICKS(50));
        esp_restart();
    } else {
        outf("ERR unknown command %s", cmd);
    }
}

static void cmd_task(void *arg) {
    char line[96];
    int n = 0;
    uint8_t c;
    while (1) {
        if (uart_read_bytes(UART_PORT, &c, 1, portMAX_DELAY) != 1) continue;
        if (c == '\r' || c == '\n') {
            if (n > 0) {
                line[n] = 0;
                handle_command(line);
                n = 0;
            }
        } else if (n < (int)sizeof(line) - 1) {
            line[n++] = c;
        }
    }
}

static void stats_task(void *arg) {
    while (1) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        uint32_t tx = stat_tx, txf = stat_txfail, qd = stat_qdrop;
        stat_tx = stat_txfail = stat_qdrop = 0;
        outf("STATS,role=%s,ch=%u,tx=%" PRIu32 ",txfail=%" PRIu32 ",qdrop=%" PRIu32, ROLE_NAMES[active_role],
             cfg.channel, tx, txf, qd);
        peer_t snap[MAX_PEERS];
        taskENTER_CRITICAL(&peers_lock);
        memcpy(snap, peers, sizeof(peers));
        for (int i = 0; i < MAX_PEERS; i++) peers[i].rx = peers[i].csi = peers[i].lost = 0;
        taskEXIT_CRITICAL(&peers_lock);
        for (int i = 0; i < MAX_PEERS; i++)
            if (snap[i].used)
                outf("PEER," MACSTR ",rx=%" PRIu32 ",csi=%" PRIu32 ",lost=%" PRIu32 ",rssi=%d", MAC2STR(snap[i].mac),
                     snap[i].rx, snap[i].csi, snap[i].lost, snap[i].rssi);
    }
}

void app_main(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    uart_driver_install(UART_PORT, 1024, 16384, 0, NULL, 0);
    /* boot ROM + bootloader talk at 115200; switch to 921600 for the CSI stream */
    uart_set_baudrate(UART_PORT, SERIAL_BAUD);
    UART_USE_DRIVER();
    esp_log_level_set("*", ESP_LOG_WARN);

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    wifi_init_config_t wcfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&wcfg));
    esp_wifi_set_storage(WIFI_STORAGE_RAM);
    esp_wifi_set_mode(WIFI_MODE_STA);
    esp_read_mac(own_mac, ESP_MAC_WIFI_STA);

    csi_queue = xQueueCreate(CSI_QUEUE_LEN, sizeof(csi_item_t));
    xTaskCreate(csi_print_task, "csi_print", 4096, NULL, 4, NULL);
    xTaskCreate(tx_task, "tx", 3072, NULL, 5, &tx_task_handle);
    xTaskCreate(cmd_task, "cmd", 4096, NULL, 6, NULL);
    xTaskCreate(stats_task, "stats", 4096, NULL, 3, NULL);

    cfg_load();
    apply_role(cfg.role);
    outf("BOOT wi-sense node fw=" FW_VERSION);
    print_status();
}
