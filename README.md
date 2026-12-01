# wi-sense

Wykrywanie blokady przejazdu kolejowego (człowiek / pojazd w strefie po zamknięciu rogatek) na podstawie CSI (Channel State Information) z ESP32. Kontekst biznesowy: [business_context.md](business_context.md), opis systemu: [docs/system-overview.md](docs/system-overview.md).

> Status: infrastruktura gotowa (firmware + manager płytek + live stream + nagrywanie). Detekcja, wyniki i testy odporności — w toku.

## Architektura

```
 ESP32 (fw: firmware/)  ──USB 921600──┐
 ESP32 (fw: firmware/)  ──USB 921600──┼──►  manager/server.py  ──►  http://<laptop>:8765  (UI)
 ESP32 (fw: firmware/)  ──USB 921600──┘          │      │            ws://<laptop>:8765/ws (live CSI dla zespołu, przez ngrok)
                                                  │      └──►  data/recordings/csi_*.csv (rolling: 20 MB/plik, 2 GB łącznie)
                                                  └── REST /api/state, /api/cmd, /api/recordings
```

### Firmware (`firmware/`)

Jeden obraz na wszystkie trzy płytki; rolę ustawia się w locie przez USB (zapamiętywana w NVS):

| Rola | Co robi płytka | Nadaje w eterze? |
|---|---|---|
| `OFF` | radio wyłączone | nie |
| `TX` | rozgłasza ramki ESP-NOW (broadcast, 6 Mb/s OFDM — przy domyślnym 1 Mb/s DSSS nie ma CSI) z magią `WSNS` + numerem sekwencyjnym, `RATE` pakietów/s | tak |
| `RX` | tryb promiscuous, drukuje CSI **tylko z ramek naszych nadajników** (filtr po magii) | nie |
| `TRX` | TX + RX naraz (np. 3 płytki = 6 łączy) | tak |

Dlaczego nie gotowe `active_ap` / `active_sta` z ESP32-CSI-Tool: tam rola = osobny firmware (zmiana wymaga przeflashowania), a odbiornik musi być punktem dostępowym (dodatkowa sieć WiFi w sali). ESP-NOW broadcast nie tworzy AP, pozwala wielu odbiornikom słuchać jednego nadajnika naraz i pozwala zmieniać role z aplikacji. Format linii `CSI_DATA` zachowuje kolumny ESP32-CSI-Tool, więc istniejące parsery działają bez zmian.

Protokół szeregowy (921600 8N1, jedna komenda na linię): `ROLE OFF|TX|RX|TRX`, `CH 1..13`, `RATE 1..200`, `FILTER OURS|ALL`, `STATUS`, `REBOOT`. Płytka co sekundę drukuje `STATS,...` (wysłane, błędy TX, zgubione w kolejce) i `PEER,<mac>,rx=,csi=,lost=,rssi=` dla każdego słyszanego nadajnika — utracone pakiety liczone z numerów sekwencyjnych (metryka do testów odporności).

### Manager (`manager/`)

- wykrywa płytki na USB (CP210x / CH340), nadaje im stałe nazwy A/B/C po MAC (`manager/boards.json`),
- UI w przeglądarce: rola każdej płytki (OFF/TX/RX/TRX), wspólny kanał, packet rate, statystyki łączy, live waterfall amplitudy dla każdego łącza RX←TX, znaczniki zdarzeń (ground truth do nagrań),
- WebSocket dla zespołu — wielu klientów naraz, każdy ma własną kolejkę (wolny klient przez ngrok nie spowalnia innych),
- nagrywanie wszystkiego, co drukują płytki, + zdarzeń aplikacji; rotacja co 20 MB, najstarsze pliki kasowane po przekroczeniu 2 GB.

## Uruchomienie

### 1. Sterownik (Windows)

Płytki ESP32-DevKitC mają mostek CP2102. Jeśli w Menedżerze urządzeń jest „Code 28”, zainstaluj [CP210x Universal Windows Driver](https://www.silabs.com/developer-tools/usb-to-uart-bridge-vcp-drivers) (PPM na `silabser.inf` → Zainstaluj).

### 2. Firmware (PlatformIO, natywnie na Windows/Linux/macOS — bez WSL)

```powershell
pip install platformio
cd firmware
pio run                                   # build (pierwszy raz pobiera ESP-IDF, kilka minut)
pio run -t upload --upload-port COM5      # powtórz dla każdej płytki
```

Ten sam obraz na wszystkie płytki. Manager musi być wyłączony podczas flashowania (trzyma porty COM). Podgląd: `pio device monitor -p COM5 -b 921600`.

### 3. Manager

```powershell
pip install -r manager/requirements.txt
$env:WISENSE_TOKEN = "jakis-sekret"       # zalecane, gdy wystawiamy przez ngrok
python manager/server.py                  # http://localhost:8765
ngrok http 8765                           # zespół otwiera https://<adres>.ngrok.app/?token=jakis-sekret
```

Opcje: `--port`, `--no-record`, `--data-dir`, `--max-file-mb 20`, `--max-total-gb 2`.

### 4. Dane dla zespołu

| Endpoint | Co |
|---|---|
| `ws://host/ws` | JSON: `state` (co 1 s), `event`, `csi` = `{rx, rx_mac, tx, tx_mac, t, rssi, noise_floor, ch, ts_us, len, csi:[int8 I/Q...]}` |
| `ws://host/ws?fmt=line` | surowe linie `host_ms,rx_mac,CSI_DATA,...` (format ESP32-CSI-Tool) |
| `ws://host/ws?csi=0` | tylko stan i zdarzenia |
| `POST /api/cmd` lub wiadomość WS | `{"cmd":"roles","roles":{"A":"TX","B":"RX","C":"RX"}}`, `{"cmd":"role","board":"A","role":"OFF"}`, `{"cmd":"channel","ch":11}`, `{"cmd":"rate","rate":50}`, `{"cmd":"mark","label":"osoba wchodzi"}`, `{"cmd":"record","on":true}` |
| `GET /api/recordings`, `GET /recordings/<plik>` | lista i pobieranie nagrań |

Przez ngrok-free klienci z kodu muszą wysłać nagłówek `ngrok-skip-browser-warning: 1` (inaczej dostają stronę ostrzeżenia ngrok zamiast WebSocketa); w przeglądarce wystarczy raz kliknąć „Visit Site”.

Token (jeśli ustawiony): `?token=...` w URL, ciasteczko po pierwszym wejściu albo nagłówek `Authorization: Bearer ...`.

Format nagrania (`data/recordings/csi_*.csv`): `<host_epoch_ms>,<mac_płytki|HOST>,<linia>`; linie `HOST` to `EVT,{json}` (zmiany ról, kanału, znaczniki).

Testy: `python manager/tests/test_recorder.py`.

## Fair play

- Domyślnie 50 pakietów/s, jeden nadajnik; odbiorniki (`RX`) nie nadają nic, `OFF` wyłącza radio.
- Brak dodatkowego AP — ESP-NOW broadcast.
- Laptop łączyć w 5 GHz.

## Wyniki, odporność, R&D

Infrastruktura (kanał 11, 50 pkt/s, ~1 m): 1 TX + 2 RX = **~48 CSI/s na łącze**, straty 0–14%; 3× TRX = 6 łączy po 36–43 CSI/s, straty 10–20%. Szczegóły i nieudane eksperymenty (ESP-NOW 1 Mb/s bez CSI, baud konsoli) w dzienniku. Wyniki detekcji — do uzupełnienia — dziennik eksperymentów: [docs/experiments.md](docs/experiments.md). Praca z AI: [docs/ai-usage.md](docs/ai-usage.md).

## Zależności i licencje

| Komponent | Do czego | Licencja |
|---|---|---|
| [ESP-IDF](https://github.com/espressif/esp-idf) v5.3 (przez PlatformIO `espressif32@6.9.0`) | framework firmware, WiFi, ESP-NOW, CSI | Apache-2.0 |
| [PlatformIO Core](https://github.com/platformio/platformio-core) | build i flash | Apache-2.0 |
| [platform-espressif32](https://github.com/platformio/platform-espressif32) | integracja ESP32 z PlatformIO | Apache-2.0 |
| [ESP32-CSI-Tool](https://github.com/StevenMHernandez/ESP32-CSI-Tool) | wzór układu kolumn `CSI_DATA` (kod nie jest kopiowany) | MIT |
| [aiohttp](https://github.com/aio-libs/aiohttp) | serwer HTTP/WebSocket | Apache-2.0 |
| [pyserial](https://github.com/pyserial/pyserial) | komunikacja z płytkami | BSD-3-Clause |
| [CP210x VCP driver](https://www.silabs.com/developer-tools/usb-to-uart-bridge-vcp-drivers) | sterownik USB-UART (instalowany lokalnie, nie dystrybuowany) | licencja Silicon Labs |

Kod własny: [MIT](LICENSE).
