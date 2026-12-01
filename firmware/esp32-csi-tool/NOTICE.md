# ESP32-CSI-Tool: kopia z naszymi zmianami

Źródło: [StevenMHernandez/ESP32-CSI-Tool](https://github.com/StevenMHernandez/ESP32-CSI-Tool), commit
`cce5b1a055fae5b01b30d1d39c5cfa1e0c656696`, licencja MIT (plik `LICENSE` w tym katalogu, © 2020 Steven M. Hernandez).
Skopiowane: `_components/`, `active_ap/` (odbiornik), `active_sta/` (nadajnik), `README.md`, `LICENSE`.

## Nasze zmiany (2026-12-01)

Powód: audyt jakości danych (`docs/experiments.md`). Nadajnik w domyślnym HT40 mieszał ramki HT40 (MCS 0–7)
z ponowieniami legacy 6 Mbit/s, a proporcja zmieniała się z jakością łącza i z pozycją osoby (inny profil CSI,
RSSI wyższe o ~5 dB, więcej szumu). Do tego HT40 zajmował kanały 9–13, co jest problemem fair play.

- `active_ap/main/main.cc`:
  - soft-AP tylko w 20 MHz (`esp_wifi_set_bandwidth(WIFI_IF_AP, WIFI_BW_HT20)`);
  - bez prędkości 11b dla ramek zarządzających (beacony 6 Mbit/s zamiast 1 Mbit/s);
  - gniazdo UDP 2223, które odbiera i odrzuca pakiety nadajnika: bez niego lwIP odpowiadał na każdy ICMP port-unreachable,
    czyli ~50 zbędnych ramek/s w eterze;
  - filtr MAC nadajników: lista `CSI_TX_MACS` (do 4 adresów, pusta = bez filtra), od trzeciej płytki dwa nadajniki;
  - wypis `AP_CONFIG,bandwidth=...,reset_reason=...` po starcie.
- `active_sta/main/main.cc`:
  - stacja tylko w 20 MHz;
  - stała prędkość nadawania `WIFI_PHY_RATE_6M` (`esp_wifi_internal_set_fix_rate`, API wewnętrzne ESP-IDF v4.3),
    ustawiana po starcie i po każdym połączeniu;
  - 15 s tolerancji braku beaconów;
  - wypis `STA_CONFIG,...` (wynik ustawienia prędkości, moc TX, powód resetu).
- `_components/csi_component.h` (2026-12-01, wieczór): zwarta linia `CSIX` (tylko używane pola i surowe CSI jako hex,
  ~310 B zamiast ~600 B) zamiast `CSI_DATA`, żeby przy 200 ramkach/s UART 921600 bd nie był wąskim gardłem
  (stary format: `CSI_COMPACT_HEX 0`);
- `_components/csi_component.h`:
  - ramki spoza listy nadajników (`csi_tx_mac_filter[]`, `CSI_MAX_TX = 4`) są tylko liczone (`CSI_FOREIGN_DROPPED,n` co 1 s),
    żeby obce ESP32 na kanale nie zapchały UART;
  - `fputs` zamiast `printf(linia)`, bo linia nie może być traktowana jako format;
  - zerowa inicjalizacja `wifi_csi_config_t`, bo pole `shift` było niezainicjalizowane.
- `_components/sockets_component.h`:
  - wysyłanie `data`, nie `&data` (wcześniej szły 2 bajty wskaźnika);
  - stała siatka nadawania `vTaskDelayUntil` (20 ticków = 50,00 Hz); stara pętla odejmowała opóźnienie w sekundach od okresu w ms;
  - sprawdzanie połączenia co 100 ms zamiast 1 s.

Konfiguracja (`firmware/sdkconfig.*`): `CONFIG_ESP32_WIFI_AMPDU_TX_ENABLED=n` na nadajniku (wymagane przez stałą prędkość),
`CONFIG_ESP32_WIFI_AMPDU_RX_ENABLED=n` na odbiorniku, `CONFIG_ESP32_REDUCE_PHY_TX_POWER=n` (bez obniżania mocy po brownout).

Po zmianie odbiornik raportuje `secondary_channel = 0`, więc bufor LLTF ma inną kolejność: obsługuje to
`dashboard/lib/csi/parse.ts`.
