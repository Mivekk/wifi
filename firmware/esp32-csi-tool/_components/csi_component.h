#ifndef ESP32_CSI_CSI_COMPONENT_H
#define ESP32_CSI_CSI_COMPONENT_H

#include "time_component.h"
#include "math.h"
#include <string.h>
#include "esp_timer.h"
#include <sstream>
#include <iostream>

char *project_type;

#define CSI_RAW 1
#define CSI_AMPLITUDE 0
#define CSI_PHASE 0

#define CSI_TYPE CSI_RAW

SemaphoreHandle_t mutex = xSemaphoreCreateMutex();

// CSIX lines (compact, hex CSI) instead of CSI_DATA (decimal): needed above ~150 frames/s at 921600 baud.
#ifndef CSI_COMPACT_HEX
#define CSI_COMPACT_HEX 1
#endif

// Optional source-MAC filter: up to CSI_MAX_TX transmitter MACs (count 0 = print every frame).
// Set by the app before csi_init(). Frames from other devices are only counted: under a flood
// (jury ESP32 on our channel) they would otherwise saturate the UART (~196 lines/s max at 921600 baud)
// and block the Wi-Fi task in printf.
#define CSI_MAX_TX 4
uint8_t csi_tx_mac_filter[CSI_MAX_TX][6] = {};
int csi_tx_mac_count = 0;
static uint32_t csi_foreign_dropped = 0;
static int64_t csi_last_stats_us = 0;

void _wifi_csi_cb(void *ctx, wifi_csi_info_t *data) {
    bool ours = csi_tx_mac_count == 0;
    for (int i = 0; i < csi_tx_mac_count && !ours; i++) ours = memcmp(data->mac, csi_tx_mac_filter[i], 6) == 0;
    if (!ours) {
        csi_foreign_dropped++;
        return;
    }
    xSemaphoreTake(mutex, portMAX_DELAY);
    int64_t now_us = esp_timer_get_time();
    if (csi_foreign_dropped && now_us - csi_last_stats_us > 1000000) {
        // Not a CSI_DATA line: the dashboard journals it as #LOG (interference indicator).
        printf("CSI_FOREIGN_DROPPED,%u\n", csi_foreign_dropped);
        csi_last_stats_us = now_us;
    }
    wifi_csi_info_t d = data[0];
#if CONFIG_SHOULD_COLLECT_ONLY_LLTF
    int data_len = 128;
#else
    int data_len = data->len;
#endif

#if CSI_COMPACT_HEX
    // Compact line for high packet rates (our change, 2026-12-01): only the fields the dashboard uses and the raw
    // CSI bytes as hex (2 chars per int8, two's complement). ~330 B instead of ~600 B per frame, so 200 frames/s
    // plus retransmissions fit into the 921600 baud UART (~92 KB/s). Format:
    // CSIX,mac,rssi,sig_mode,mcs,cwb,noise_floor,channel,secondary_channel,local_timestamp,len,hex
    static const char hex_digits[] = "0123456789abcdef";
    static char line[48 + 2 * 384];  // static: the Wi-Fi task stack is small, the mutex serializes access
    int n = snprintf(line, sizeof(line), "CSIX,%02X:%02X:%02X:%02X:%02X:%02X,%d,%d,%d,%d,%d,%d,%d,%u,%d,",
                     d.mac[0], d.mac[1], d.mac[2], d.mac[3], d.mac[4], d.mac[5],
                     (int) d.rx_ctrl.rssi, (int) d.rx_ctrl.sig_mode, (int) d.rx_ctrl.mcs, (int) d.rx_ctrl.cwb,
                     (int) d.rx_ctrl.noise_floor, (int) d.rx_ctrl.channel, (int) d.rx_ctrl.secondary_channel,
                     (unsigned) d.rx_ctrl.timestamp, data_len);
    for (int i = 0; i < data_len && n + 3 < (int) sizeof(line); i++) {
        uint8_t b = (uint8_t) data->buf[i];
        line[n++] = hex_digits[b >> 4];
        line[n++] = hex_digits[b & 0x0F];
    }
    line[n++] = '\n';
    line[n] = 0;
    fputs(line, stdout);
    fflush(stdout);
    xSemaphoreGive(mutex);
    return;
#endif

    std::stringstream ss;
    char mac[20] = {0};
    sprintf(mac, "%02X:%02X:%02X:%02X:%02X:%02X", d.mac[0], d.mac[1], d.mac[2], d.mac[3], d.mac[4], d.mac[5]);

    ss << "CSI_DATA,"
       << project_type << ","
       << mac << ","
       // https://github.com/espressif/esp-idf/blob/9d0ca60398481a44861542638cfdc1949bb6f312/components/esp_wifi/include/esp_wifi_types.h#L314
       << d.rx_ctrl.rssi << ","
       << d.rx_ctrl.rate << ","
       << d.rx_ctrl.sig_mode << ","
       << d.rx_ctrl.mcs << ","
       << d.rx_ctrl.cwb << ","
       << d.rx_ctrl.smoothing << ","
       << d.rx_ctrl.not_sounding << ","
       << d.rx_ctrl.aggregation << ","
       << d.rx_ctrl.stbc << ","
       << d.rx_ctrl.fec_coding << ","
       << d.rx_ctrl.sgi << ","
       << d.rx_ctrl.noise_floor << ","
       << d.rx_ctrl.ampdu_cnt << ","
       << d.rx_ctrl.channel << ","
       << d.rx_ctrl.secondary_channel << ","
       << d.rx_ctrl.timestamp << ","
       << d.rx_ctrl.ant << ","
       << d.rx_ctrl.sig_len << ","
       << d.rx_ctrl.rx_state << ","
       << real_time_set << ","
       << get_steady_clock_timestamp() << ","
       << data->len << ",[";

int8_t *my_ptr;
#if CSI_RAW
    my_ptr = data->buf;
    for (int i = 0; i < data_len; i++) {
        ss << (int) my_ptr[i] << " ";
    }
#endif
#if CSI_AMPLITUDE
    my_ptr = data->buf;
    for (int i = 0; i < data_len / 2; i++) {
        ss << (int) sqrt(pow(my_ptr[i * 2], 2) + pow(my_ptr[(i * 2) + 1], 2)) << " ";
    }
#endif
#if CSI_PHASE
    my_ptr = data->buf;
    for (int i = 0; i < data_len / 2; i++) {
        ss << (int) atan2(my_ptr[i*2], my_ptr[(i*2)+1]) << " ";
    }
#endif
    ss << "]\n";

    // fputs, not printf(data): the line must never be parsed as a format string.
    fputs(ss.str().c_str(), stdout);
    fflush(stdout);
    xSemaphoreGive(mutex);
}

void _print_csi_csv_header() {
    char *header_str = (char *) "type,role,mac,rssi,rate,sig_mode,mcs,bandwidth,smoothing,not_sounding,aggregation,stbc,fec_coding,sgi,noise_floor,ampdu_cnt,channel,secondary_channel,local_timestamp,ant,sig_len,rx_state,real_time_set,real_timestamp,len,CSI_DATA\n";
    outprintf(header_str);
}

void csi_init(char *type) {
    project_type = type;

#ifdef CONFIG_SHOULD_COLLECT_CSI
    ESP_ERROR_CHECK(esp_wifi_set_csi(1));

    // @See: https://github.com/espressif/esp-idf/blob/master/components/esp_wifi/include/esp_wifi_types.h#L401
    wifi_csi_config_t configuration_csi = {};  // zero-init: 'shift' was left uninitialised (7 bytes are copied to the driver)
    configuration_csi.lltf_en = 1;
    configuration_csi.htltf_en = 1;
    configuration_csi.stbc_htltf2_en = 1;
    configuration_csi.ltf_merge_en = 1;
    configuration_csi.channel_filter_en = 0;  // keep sub-carriers independent (smooth in software if needed)
    configuration_csi.manu_scale = 0;         // auto scaling; quantisation is <10% of the measured noise
    configuration_csi.shift = 0;

    ESP_ERROR_CHECK(esp_wifi_set_csi_config(&configuration_csi));
    ESP_ERROR_CHECK(esp_wifi_set_csi_rx_cb(&_wifi_csi_cb, NULL));

    _print_csi_csv_header();
#endif
}

#endif //ESP32_CSI_CSI_COMPONENT_H
