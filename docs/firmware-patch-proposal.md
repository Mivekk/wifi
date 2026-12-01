# Zmiany firmware (zweryfikowane z nagłówkami ESP-IDF v4.3) — WGRANE 2026-12-01

Stan: zastosowane w `firmware/esp32-csi-tool/` (opis zmian i licencja: `firmware/esp32-csi-tool/NOTICE.md`),
wgrane na odbiornik i nadajnik 2026-12-01. Wynik weryfikacji: `docs/experiments.md` („Firmware: 20 MHz i stała prędkość”).
Poniżej oryginalna propozycja z audytu.

Zweryfikowany patch (zastosowany 2026-12-01). Pełne pliki:
  /tmp/claude-1000/-home-mivekk-wifi/4e671a94-94ef-43df-9ae8-2ed0b41d4d7e/scratchpad/audit/firmware/firmware_patch.diff      (patch -p1 w ~/ESP32-CSI-Tool)
  /tmp/claude-1000/-home-mivekk-wifi/4e671a94-94ef-43df-9ae8-2ed0b41d4d7e/scratchpad/audit/firmware/sdkconfig_patch.diff     (patch -p1 w /home/mivekk/wifi)
  /tmp/claude-1000/-home-mivekk-wifi/4e671a94-94ef-43df-9ae8-2ed0b41d4d7e/scratchpad/audit/firmware/parse_ts_companion.diff  (patch -p1 w /home/mivekk/wifi)
Dziś ponownie sprawdzone --dry-run: wszystkie trzy aplikują się czysto. Build ESP-IDF v4.3 dla obu ról bez ostrzeżeń (kopia robocza, bez flashowania).
Wdrożenie w jednym kroku: flash STA i AP, wdrożenie parse.ts, rekalibracja. NIE ustawiać stałej 6M, jeśli AP zostaje w HT40.

Najważniejsze fragmenty:
--- a/active_ap/main/main.cc  (softap_init, po set_mode/set_config, przed esp_wifi_start)
+    ESP_ERROR_CHECK_WITHOUT_ABORT(esp_wifi_set_bandwidth(WIFI_IF_AP, WIFI_BW_HT20));
+    ESP_ERROR_CHECK_WITHOUT_ABORT(esp_wifi_config_11b_rate(WIFI_IF_AP, true));   // opcjonalne: beacony 6M zamiast 1M
     ESP_ERROR_CHECK(esp_wifi_start());
+    printf("AP_CONFIG,bandwidth=%s,reset_reason=%d\n", ...);
+ void udp_sink_task(...) { socket/bind UDP 2223/recv loop }   // koniec ICMP port-unreachable
+ static const uint8_t CSI_TX_MAC[6] = {0x1C,0x8F,0x57,0x3B,0x5F,0xB8};  // memcpy do csi_tx_mac_filter przed csi_init

--- a/active_sta/main/main.cc
+#include "esp_private/wifi.h"
+#define CSI_TX_FIXED_RATE WIFI_PHY_RATE_6M        // alternatywa: WIFI_PHY_RATE_MCS0_LGI
+static void apply_fixed_rate() {
+    esp_err_t err = esp_wifi_internal_set_fix_rate(WIFI_IF_STA, true, CSI_TX_FIXED_RATE);
+    printf("STA_CONFIG,fix_rate=0x%02x,err=%s\n", (unsigned) CSI_TX_FIXED_RATE, esp_err_to_name(err));
+}
+    } else if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_CONNECTED) { apply_fixed_rate(); }
     ... station_init():
+    ESP_ERROR_CHECK_WITHOUT_ABORT(esp_wifi_set_bandwidth(WIFI_IF_STA, WIFI_BW_HT20));
     ESP_ERROR_CHECK(esp_wifi_start());
+    apply_fixed_rate();
+    ESP_ERROR_CHECK_WITHOUT_ABORT(esp_wifi_set_inactive_time(WIFI_IF_STA, 15));

--- a/_components/csi_component.h
+    if (filter set && memcmp(data->mac, csi_tx_mac_filter, 6) != 0) { csi_foreign_dropped++; return; }
+    printf("CSI_FOREIGN_DROPPED,%u\n", ...)  // co 1 s, wartość kumulatywna
-    printf(ss.str().c_str());  vTaskDelay(0);
+    fputs(ss.str().c_str(), stdout);
-    wifi_csi_config_t configuration_csi;
+    wifi_csi_config_t configuration_csi = {};  ... configuration_csi.shift = 0;  (manu_scale=0 bez zmian)

--- a/_components/sockets_component.h
-    vTaskDelay(1000 / portTICK_PERIOD_MS);          +    vTaskDelay(100 / portTICK_PERIOD_MS);
-    sendto(socket_fd, &data, ...) + lag w sekundach odejmowany od ms
+    sendto(socket_fd, data, strlen(data), ...); vTaskDelayUntil(&last_wake, pdMS_TO_TICKS(1000 / CONFIG_PACKET_RATE)); (z resynchronizacją przy zaległości)

--- a/firmware/sdkconfig.sta     +CONFIG_ESP32_WIFI_AMPDU_TX_ENABLED=n   (wymagane przez fix_rate)
--- a/firmware/sdkconfig.ap      +CONFIG_ESP32_WIFI_AMPDU_RX_ENABLED=n
--- a/firmware/sdkconfig.common  +CONFIG_ESP32_REDUCE_PHY_TX_POWER=n

--- a/dashboard/lib/csi/parse.ts  (wymagane razem z HT20)
+const USEFUL_SUBCARRIERS_HT20 = [38..63 (-26..-1), 1..26 (+1..+26)]
+wybór mapy wg secondary_channel = meta[17]: 0 -> HT20, 1/2 -> dotychczasowa (6..31, 33..58)
+amplituda +1 interpolowana z sąsiadów (indeks 1 leży w nieważnym pierwszym słowie)
Regresja: 27506/27506 identycznych amplitud na starych danych HT40; syntetyczna linia HT20 zmapowana poprawnie.

Po flashu oczekiwane: rate=11, sig_mode=0, mcs=0, cwb=0, aggregation=0, secondary_channel=0, zera na indeksach 0 i 27..37, okres TX 20,000 ms. Sprawdzić skryptem:
  /tmp/claude-1000/-home-mivekk-wifi/4e671a94-94ef-43df-9ae8-2ed0b41d4d7e/scratchpad/audit/firmware/verify_capture.py
Jeśli strata wzrośnie (porównać 5 min przed i po), fallback: WIFI_PHY_RATE_12M.
