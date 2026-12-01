# wi-sense — wykrywanie blokady przejazdu kolejowego z użyciem Wi-Fi CSI (ESP32)

> Hackathon Wi-Fi Sensing · obszar: security / intrusion · sprzęt: 3× ESP32-DevKitC

**Status:** szkielet łącza gotowy (firmware → USB → test połączenia). Skrypty i `wisense.check` przetestowane na symulatorze płytki;
**instalacja ESP-IDF i build obu firmware'ów sprawdzone na Ubuntu 24.04; wgranie i odbiór CSI na prawdziwych płytkach jeszcze niesprawdzone** (zgłoś, co nie zadziała). Detekcja blokady i UI są w budowie.
Sekcje oznaczone _(TBD)_ uzupełnimy wynikami z pomiarów.

## 1. Problem i pomysł

Kierowcy wjeżdżają na przejazd kolejowy w trakcie zamykania rogatek lub zatrzymują się na torach. Odpowiedzią może być
obowiązkowe zwalnianie *każdego* pociągu przed *każdym* przejazdem. Proponujemy reagować **tylko wtedy, gdy przejazd
jest faktycznie zablokowany**: czujniki Wi-Fi CSI wykrywają obecność w strefie (działają w nocy, bez analizy wideo),
a dyspozytor dostaje alert i obraz z kamery do weryfikacji. Pełny kontekst: [business_context.md](business_context.md).

Wyzwania, które projektujemy od początku: ruchome rogatki i ciężkie pojazdy zakłócają sygnał (trzeba je odfiltrować),
zakłócenia od innych nadajników na kanale, praca w ciemności / przy awarii oświetlenia.

## 2. Architektura i role płytek

```
 ┌──────────────┐   pakiety Wi-Fi (kanał N, ~50/s)   ┌──────────────┐  USB/UART  ┌────────┐
 │ ESP32 #1 TX  │ ─────────────────────────────────► │ ESP32 #2 RX  │ ─────────► │ laptop │
 │ active_sta   │         strefa przejazdu           │ active_ap    │  CSI_DATA  │ Python │
 └──────────────┘                                    └──────────────┘            └────────┘
```

| Płytka | Projekt (ESP32-CSI-Tool) | Rola |
|---|---|---|
| #1 | `active_sta` | **Nadajnik.** Łączy się z odbiornikiem i wysyła pakiety. Zasilanie z powerbanka. |
| #2 | `active_ap` | **Odbiornik.** Tworzy sieć, zbiera CSI, wysyła linie `CSI_DATA` przez USB. |
| #3 | _(TBD)_ | Zapasowa; planowo druga trasa pomiarowa albo źródło zakłóceń do testów odporności. |

Nie przesuwaj płytek w trakcie pomiaru — nawet niewielka zmiana położenia zmienia CSI.

## 3. Uruchomienie (od zera do danych CSI)

Instrukcja organizatorów ([instruction/](instruction/)) jest pierwowzorem; skrypty w `scripts/` automatyzują jej kroki.
Linux / WSL2 Ubuntu. (Windows: p. 3.8 i *Rozwiązywanie problemów*.) Wszystkie komendy z katalogu repozytorium.

### 3.1 Uprawnienia do portu (raz)
```bash
sudo usermod -aG dialout $USER     # potem WYLOGUJ SIĘ i zaloguj ponownie
```

### 3.2 ESP-IDF v4.3 + Python 3.9 (raz, pobiera toolchain — potrzebne łącze i kilka GB miejsca)
```bash
./scripts/setup_idf.sh
```
Wykonuje p. 4.1–4.4 instrukcji (apt, Python 3.9 z deadsnakes, `esp-idf` v4.3, poprawka CMake ≥ 4). Wymaga `sudo`.

### 3.3 Konfiguracja sieci
Wybierz najmniej obciążony kanał i wpisz go w [firmware/config.env](firmware/config.env):
```bash
./scripts/channel_scan.sh          # tabela kanałów 2.4 GHz + podpowiedź
$EDITOR firmware/config.env        # WISENSE_CHANNEL, SSID (unikalny!), hasło (>= 8 znaków), WISENSE_TX_RATE
```
Fair play: packet rate trzymaj nisko (domyślnie 50/s), laptop i telefon łącz w 5 GHz.

### 3.4 Pobranie ESP32-CSI-Tool i wygenerowanie konfiguracji
```bash
./scripts/setup_firmware.sh
```
Klonuje `~/ESP32-CSI-Tool` i zapisuje `sdkconfig.defaults` dla obu projektów. Zastępuje to ręczne `idf.py menuconfig`
(SSID/hasło/kanał, packet rate, WiFi CSI, tick 1000 Hz, UART 921600). **Obie płytki dostają te same SSID, hasło i kanał.**
Po każdej zmianie `config.env` uruchom skrypt ponownie i wgraj obie płytki od nowa.

### 3.5 Wgranie firmware
Podłącz płytki kablami micro-USB **z liniami danych**. Sprawdź porty: `ls /dev/ttyUSB*` (podłączaj po jednej, żeby wiedzieć która jest która).
```bash
./scripts/flash.sh ap  /dev/ttyUSB0    # odbiornik
./scripts/flash.sh sta /dev/ttyUSB1    # nadajnik
```
Jeśli „Failed to connect to ESP32" lub „Timed out waiting for packet header": wgraj wolniej
(`FLASH_BAUD=115200 ./scripts/flash.sh ap /dev/ttyUSB0`), a jeśli nie pomaga — przytrzymaj przycisk **BOOT** podczas wgrywania albo zmień kabel.
(U nas na pierwszej płytce wystarczyło 115200.) Tuż po `usermod -aG dialout` bez ponownego logowania: `sg dialout -c "./scripts/flash.sh ap /dev/ttyUSB0"`.
Nadajnik (#1) odłącz od laptopa i zasil z powerbanka; odbiornik (#2) zostaje w USB.

### 3.6 Test połączenia
```bash
sudo apt install -y python3-serial     # pyserial; albo: python3-venv + pip install -r requirements.txt
python3 -m wisense.check --port /dev/ttyUSB0 --duration 15
```
Oczekiwany wynik — około 50 pakietów/s, jedno MAC nadajnika, 64 podnośne, **`PASS`**. Co sekundę widać wskaźnik ruchu:
**pomachaj ręką między płytkami — słupek `ruch` powinien wyraźnie wzrosnąć** (to minimalny dowód, że CSI „widzi" człowieka).
Opcje: `--save data/test.csv` zapisuje surowe linie z czasem komputera, `--reset` resetuje płytkę (zobaczysz log startowy).

Przy `FAIL` skrypt podpowiada przyczynę (cisza / zły baud / brak CSI).

### 3.7 Test bez płytek
```bash
python -m wisense.fake_device                 # wypisze np. /dev/pts/7
python -m wisense.check --port /dev/pts/7     # w drugim terminalu
python3 -m unittest discover tests
```

### 3.8 Windows (bez WSL)
Flashowanie: Flash Download Tool albo `esptool` (instrukcja organizatorów, p. 7.3–7.4; adresy: `0x1000` bootloader,
`0x8000` partition table, `0x10000` aplikacja). Test: `python -m wisense.check --port COM5`.
W WSL2 płytki trzeba udostępnić przez `usbipd` (instrukcja, p. 7.2).

## 4. Rozwiązywanie problemów

| Objaw | Rozwiązanie |
|---|---|
| Brak `/dev/ttyUSB*` | Kabel bez linii danych (najczęstsza przyczyna) → inny kabel. Sprawdź `dmesg \| tail` po podłączeniu. WSL: `usbipd attach`. |
| `Permission denied` na porcie | Krok 3.1 i ponowne logowanie. |
| `check`: **cisza** (0 bajtów) | Zły port, płytka w resecie (przycisk EN), kabel. |
| `check`: **śmieci** zamiast tekstu | Niezgodny baud: `WISENSE_BAUD` w firmware = `--baud` w check (domyślnie 921600). Wgraj ponownie po zmianie. |
| `check`: tekst jest, **brak `CSI_DATA`** | To musi być odbiornik (`ap`). Sprawdź, że nadajnik działa i ma identyczne SSID/hasło/kanał. Potem `idf.py fullclean` w `~/ESP32-CSI-Tool/active_ap` i `flash.sh` ponownie. |
| `setup_idf.sh`: `No module named pip` / `pkg_resources cannot be imported` | Skrypt już to obsługuje (`ensurepip` + `setuptools<81`). Ręcznie: `python3.9 -m ensurepip --user`, potem `python3.9 ~/esp-idf-v4.3/tools/idf_tools.py install-python-env` i `~/.espressif/python_env/idf4.3_py3.9_env/bin/python -m pip install "setuptools<81"`. |
| `idf.py: command not found` | Użyj `flash.sh` (sam aktywuje środowisko) lub `source scripts/idf_env.sh`. |
| `Compatibility with CMake < 3.5 has been removed` | `setup_idf.sh` to naprawia; ręcznie: instrukcja p. 4.4 + `idf.py fullclean`. |
| Mało pakietów/s | Odległość/przeszkody między płytkami, zajęty kanał (`channel_scan.sh`), nadajnik poza zasięgiem AP. |

## 5. Wyniki _(TBD)_
Trafność, liczba fałszywych alarmów, opóźnienie, testy odporności (dodatkowy nadajnik na kanale, ruch sieciowy, ludzie w tle, ruch rogatek).
Metodologia i surowe dane: [docs/experiments.md](docs/experiments.md).

## 6. R&D _(TBD)_
Wybory, odrzucone alternatywy i nieudane eksperymenty: [docs/experiments.md](docs/experiments.md).

## 7. Praca z AI
Narzędzia, sukcesy i porażki, szacunek tokenów: [docs/ai-usage.md](docs/ai-usage.md).

## 8. Zależności i licencje

| Składnik | Użycie | Licencja |
|---|---|---|
| [ESP32-CSI-Tool](https://github.com/StevenMHernandez/ESP32-CSI-Tool) | firmware `active_ap` / `active_sta` (klonowany, nie kopiowany do repo) | MIT |
| [ESP-IDF v4.3](https://github.com/espressif/esp-idf) | toolchain i SDK | Apache-2.0 |
| [pyserial](https://github.com/pyserial/pyserial) | odczyt portu szeregowego | BSD-3-Clause |
| [Python](https://www.python.org/) 3.9 (deadsnakes PPA) / 3.x | środowisko ESP-IDF / nasze skrypty | PSF |
| Espressif Flash Download Tool _(opcjonalnie, Windows)_ | wgrywanie firmware | freeware Espressif, nie dystrybuowany w repo |

Nasz kod: [MIT](LICENSE). Kod w tym repozytorium powstał w trakcie hackathonu.
