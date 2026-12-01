# Dziennik eksperymentów

Format: data · hipoteza · setup płytek · wynik · wniosek.

## 2026-12-01 — wybór firmware: ESP-NOW broadcast zamiast active_ap/active_sta

- **Hipoteza:** jeden firmware z rolą przełączaną w locie (OFF/TX/RX/TRX) przyspieszy eksperymenty z ułożeniem płytek (bez przeflashowywania) i pozwoli 1 nadajnikowi obsłużyć 2 odbiorniki naraz.
- **Alternatywa odrzucona:** ESP32-CSI-Tool `active_ap` + `active_sta` (instrukcja organizatorów) — rola = osobny obraz, odbiornik jest AP (dodatkowa sieć w sali, problem fair play), każdy odbiornik wymaga własnego nadajnika lub połączenia STA. ESP-IDF v4.3 + Python 3.9 + WSL = długa instalacja.
- **Setup:** 3× ESP32-DevKitC, ten sam obraz, ESP-IDF 5.3 przez PlatformIO natywnie na Windows.
- **Wynik (kanał 11, 50 pkt/s, płytki ~1 m od siebie na biurku, pomiar 5 s przez managera):**

  | Układ | CSI/s na łącze | Utracone pakiety (z numerów sekw.) | RSSI |
  |---|---|---|---|
  | A=TX, B=RX, C=RX | 47.8 / 48.0 | 0–7 / 50 na s | −47…−54 dBm |
  | A,B,C = TRX (6 łączy) | 36–43 | 5–11 / 50 na s | −49…−56 dBm |
  | A=TX, B=RX, C=OFF | 47.8 | — | — |

- **Wniosek:** 1 TX + 2 RX daje ~48 Hz CSI na łącze. TRX daje 6 łączy, ale 3× więcej ramek w eterze (150 pkt/s) i 10–20% strat przez kolizje między naszymi nadajnikami — używać tylko z niższym `RATE`.

## 2026-12-01 — ESP-NOW 1 Mb/s nie daje CSI (nieudany eksperyment)

- **Hipoteza:** CSI z każdej ramki ESP-NOW odebranej w trybie promiscuous.
- **Wynik:** odbiorniki słyszały 50/50 ramek/s bez strat, ale callback CSI nie odpalił ani razu (`csi=0`).
- **Przyczyna:** domyślna prędkość ESP-NOW to 1 Mb/s 802.11b (DSSS) — brak pola treningowego OFDM (L-LTF), z którego liczone jest CSI.
- **Poprawka:** `esp_wifi_config_espnow_rate(WIFI_IF_STA, WIFI_PHY_RATE_6M)` — 6 Mb/s OFDM, 64 podnośne L-LTF (128 B CSI), tak jak w nagraniu zespołu (`rate=11`).
- **Koszt:** przy 6 Mb/s pojawiły się straty 0–14% (przy 1 Mb/s było 0%) — OFDM jest mniej odporny niż DSSS. Do zbadania: wpływ na odporność przy zakłóceniach jury, ewentualnie wyższa moc TX albo MCS0 HT (więcej podnośnych).

## 2026-12-01 — prędkość konsoli 921600

- `CONFIG_ESP_CONSOLE_UART_BAUDRATE` w `sdkconfig.defaults` jest ignorowane, dopóki nie wybierze się `CONSOLE_UART_CUSTOM` — płytka gadała na 115200, a manager słuchał na 921600 (same śmieci).
- Poprawka: `uart_set_baudrate(UART_NUM_0, 921600)` w `app_main`; bootloader zostaje na 115200. 115200 nie wystarcza: 2 odbiorniki × 48 linii/s × ~600 B ≈ 230 kbit/s na płytkę.

