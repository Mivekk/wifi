# Dziennik eksperymentów

## 2026-12-01 — Setup odbiornika (active_ap)
- **Cel:** uruchomić ESP32-CSI-Tool zgodnie z instrukcją organizatorów.
- **Środowisko:** Ubuntu 24.04, ESP-IDF v4.3, Python 3.9.25 (z `uv`, bo brak sudo/deadsnakes).
- **Wybór kanału:** skan `nmcli dev wifi list` — kanały 1, 6 i 11 zatłoczone (wiele AP i hotspotów).
  Wybrany kanał **13** (najdalej od kanału 1, tylko częściowo nakłada się na 11).
  `ESP_70AD41` na kanale 1 to była nasza płytka z fabrycznym firmware, nie obcy nadajnik.
- **Konfiguracja:** `firmware/sdkconfig.*` — CSI włączone, UART 921600, FreeRTOS 1000 Hz, nadajnik 50 pkt/s.
- **Problemy przy instalacji (bez sudo):**
  - venv z `uv` nie ma setuptools → brak `pkg_resources`, `export.sh` się wywala. Fix: `pip install "setuptools<70"`.
  - Nowy Flask-Compress zależy od `backports.zstd`, którego stary `pkg_resources` nie rozpoznaje → IDF zgłasza niespełnione `gdbgui`. Fix: `pip install "Flask-Compress<1.15"`.
  - `export.sh` nie działa pod `set -u` w skrypcie bash.
  - CMake 3.28 z systemu działał bez poprawki mbedtls z p. 4.4 instrukcji (IDF używa własnego cmake z idf_tools).
- **Wynik:** odbiornik startuje, SoftAP `MIVEKK_CSI` na kanale 13, wypisuje nagłówek CSV CSI. Bez nadajnika 0 linii `CSI_DATA` w 8 s (oczekiwane).

## 2026-12-01 — Pierwszy odbiór CSI (para AP + STA)
- **Setup:** odbiornik `active_ap` na `/dev/ttyUSB0` (port laptopa), nadajnik `active_sta` (MAC 1C:8F:57:3B:5F:B8) na `/dev/ttyUSB1` przez HP Thunderbolt Dock G4, płytki obok siebie na biurku.
- **Wynik:** 603 linie `CSI_DATA` w 12 s ≈ **50,2 pkt/s**, czyli tyle, ile ustawiony packet rate (brak strat na serialu przy 921600 baud). RSSI ≈ −68 dBm, noise floor −95 dBm, kanał 13, ramki LLTF, 128 wartości (64 podnośne × I/Q).
- **Problem:** dock Thunderbolt dwukrotnie rozłączył się sam (`USB3 tunnel creation failed`), razem z płytką. Flashowanie przez dock wykonane przy 115200 baud (48 s). Wniosek: odbiornik trzymać w porcie laptopa, nie w docku, bo zrywanie seriala w trakcie demo byłoby krytyczne.

## 2026-12-01 — Kolejność podnośnych w buforze CSI (błąd w założeniu)
- **Hipoteza:** wg dokumentacji ESP-IDF bufor LLTF ma kolejność 0..31, -32..-1 (DC na 0, pasmo ochronne na 27..37).
- **Pomiar:** średnia amplituda per indeks ze 100 ramek → zera na indeksach **2..5 i 59..63**, a nie 27..37. Pierwsze 2 pary to śmieci.
- **Wniosek:** u nas bufor jest ułożony jako -32..31 (AP raportuje `secondary_channel=2`, czyli „below”). Użyteczne podnośne: 6..31 i 33..58.
  Przy złym mapowaniu wycinaliśmy 10 dobrych podnośnych i liczyliśmy 10 zerowych, co psuło normalizację.
- **Efekt poprawki:** wskaźnik ruchu w spoczynku spadł z ~0,20 do ~0,075, więc separacja spoczynek/ruch jest lepsza.
- **Do sprawdzenia:** `secondary_channel=2` sugeruje, że softAP działa w trybie HT40 (kanały 9–13). Ze względu na fair play warto wymusić HT20 w firmware.

## 2026-12-01 — Słaba detekcja, zwłaszcza przy nadajniku (detektor v2)
- **Obserwacja:** ruch blisko nadajnika prawie nie zmienia wskaźnika v1 (std znormalizowanej amplitudy w oknie 1 s).
- **Pomiar (20 s spoczynku, surowy zrzut z portu):**
  - Szum w spoczynku jest prawie biały: odchylenie podnośnej 0,0555, z czego 0,0531 to szum z ramki na ramkę.
    Wskaźnik v1 mierzył więc głównie szum, a słaby sygnał (np. ruch obok nadajnika) w nim ginął.
  - **Mieszanka typów ramek** od nadajnika: 96% HT40 (`sig_mode=1`, 40 MHz, MCS 1–3), 4% legacy 20 MHz.
    Legacy ma RSSI wyższe o ~6 dB i inny profil (śr. |Δ| 0,031, max 0,111). Proporcja zmienia się w czasie:
    chwilę później na żywo 18 HT40/s vs 31 legacy/s. Odrzucanie jednego typu wyrzucałoby więc większość danych.
  - **Nadajnik nadaje w HT40, czyli zajmuje kanały 9–13.** Ze względu na fair play do zmiany w firmware (HT20 + stała prędkość).
- **Zmiany w detektorze v2** (`dashboard/lib/csi/detector.ts`):
  1. odejmowanie średniego profilu i RSSI osobno dla każdego typu ramki,
  2. uśrednianie bloków po 5 ramek (10 Hz), bo ruch człowieka jest wolny, a szum biały,
  3. cecha = energia 2 składowych głównych (PCA) okna 2 s: ruch zmienia podnośne w skorelowany sposób, szum nie,
  4. drugi kanał: zmienność RSSI (normalizacja amplitudy usuwa zmiany mocy, np. od ciała przy antenie),
  5. próg = max(mediana + 8·MAD, 1,5·mediana) z kalibracji, alarm z histerezą (2 bloki wejście, 1 s wyjście).
- **Narzędzia:** test z instrukcjami w dashboardzie (nagranie z etykietami do `data/recordings/*.jsonl`)
  i `pnpm eval <nagranie>`, który odtwarza nagranie przez warianty detektora (ten sam kod co na żywo).
- **Wstępny wynik** (próbne nagranie bez celowego ruchu, sprawdzenie mechaniki): mediana wyniku w spoczynku
  v1 0,50 · PCA+RSSI bez odejmowania profilu typu 0,59 · z odejmowaniem 0,36.
  Wniosek: przełączanie typów ramek zawyżało szczególnie kanał RSSI (6 dB różnicy między typami).
- **Hipoteza fizyczna do sprawdzenia:** strefa Fresnela jest najwęższa przy samych płytkach, więc ruch obok nadajnika
  (poza linią nadajnik–odbiornik) słabo zmienia kanał. Do tego przy płytkach blisko siebie dominuje ścieżka bezpośrednia.
- **Następny krok:** pełny test z ruchem przy rozstawionych płytkach (2–4 m), porównanie wariantów z `pnpm eval`.
