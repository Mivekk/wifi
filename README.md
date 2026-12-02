# wi-sense: wykrywanie blokady przejazdu kolejowego z Wi-Fi CSI (ESP32)

Prototyp czujnika strefy zbudowany na hackathonie Wi-Fi sensing (obszar: security / intrusion). Dwie płytki ESP32
tworzą łącze Wi-Fi nad strefą przejazdu, a zmiany CSI (Channel State Information) między nimi pokazują, czy w strefie
ktoś jest, także gdy stoi nieruchomo. Trzecia płytka w testach odporności udaje obcy nadajnik na naszym kanale.

**Na skróty:** [wyniki](docs/wyniki-eksperymentow.md) · [dziennik eksperymentów (R&D)](docs/experiments.md) ·
[praca z AI](docs/ai-usage.md) · [szczegóły dashboardu](dashboard/README.md) · [kontekst biznesowy](business_context.md)

Stan na 2026-12-02: system działa na żywo na płytkach. Wyniki pochodzą z jednego miejsca i małych prób (sekcja 4).

## 1. Problem i pomysł

**Problem.** Kierowcy i piesi wjeżdżają na przejazd kolejowy w trakcie zamykania rogatek albo zatrzymują się na torach.
Jedna z rozważanych odpowiedzi to obowiązkowe zwalnianie każdego pociągu przed każdym przejazdem, także wtedy, gdy
przejazd jest pusty. Status tej propozycji traktujemy jako założenie, a nie fakt ([business_context.md](business_context.md)).

**Pomysł.** Wykrywać faktyczną obecność człowieka albo pojazdu w strefie przejazdu po zamknięciu rogatek i alarmować
tylko wtedy. W docelowym systemie alarm razem z obrazem z kamery trafia do dyspozytora i maszynisty, a decyzję
podejmuje człowiek. Wi-Fi sensing działa w ciemności i nie analizuje obrazu na co dzień.

**Związek z bezpieczeństwem.** To kontrola przestrzeni: wykrycie intruza w strefie chronionej, także osoby stojącej
bez ruchu. Czujnik nie może dać się zmylić obcym nadajnikiem. Odbiornik bierze CSI tylko z ramek naszego nadajnika
(filtr MAC w firmware), obce ramki tylko liczy jako miarę zakłócenia, a brak ramek dashboard pokazuje jako „brak
danych”, a nie jako „pusto”.

**Co powstało na hackathonie:**

- zmodyfikowany firmware [ESP32-CSI-Tool](firmware/esp32-csi-tool/NOTICE.md): kanał 20 MHz, stała prędkość nadawania,
  filtr nadajników, zwarte linie CSI;
- silnik CSI w Node.js: detektory ruchu, obecności (także stania w bezruchu) i tempa zmian CSI, mapa strefy oraz decyzja
  CZYSTO / INTRUZ / ŚLEPY / ROZBROJONY uzbrajana alertem pociągu;
- dashboard na żywo (wykresy, mapa strefy, kalibracja) i pełnoekranowy widok 3D przejazdu kolejowego (`/3d`);
- nagrywanie sesji pomiarowych z etykietami, odtwarzanie offline tym samym kodem i automatyczna analiza wyników.

## 2. Architektura i rola płytek

```
płytka A (nadajnik) ── Wi-Fi: kanał 13, 20 MHz, 50 pkt/s ──► płytka B (odbiornik) ── USB 921600 bd ──► laptop (dashboard/)
płytka C (obcy nadajnik, tylko testy) ── 10 pkt/s, ten sam kanał ──► płytka B: ramki odrzucone i policzone
```

| Płytka | Firmware | Rola | MAC |
|---|---|---|---|
| A | `active_sta` | Nadajnik. Wysyła 50 pakietów/s do odbiornika, stała prędkość 6 Mbit/s, kanał 20 MHz. Zasilanie z USB. | `1C:8F:57:3B:5F:B8` |
| B | `active_ap` | Odbiornik. Tworzy sieć łącza (soft-AP), liczy CSI dla każdej ramki od A i wysyła je przez USB do laptopa. Ramki innych nadawców tylko liczy (`CSI_FOREIGN_DROPPED`). | `B0:3F:D3:70:AD:40` |
| C | `active_sta` z `RATE=10` | Generator zakłóceń w testach odporności (EXP-02): obce ESP32 na naszym kanale, ok. 2 m od odbiornika, poza strefą. Jego MAC nie jest na liście nadajników odbiornika. | `48:9D:31:2F:BC:C8` |

**Setup sprzętowy.** A i B stoją naprzeciwko siebie po obu stronach strefy. W scenariuszu przejazdu wiszą na słupkach
rogatek (tak pokazuje widok 3D). Odbiornik jest podłączony bezpośrednio do portu laptopa, bo dock USB dwa razy zerwał
połączenie ([docs/experiments.md](docs/experiments.md), 2026-12-01). Pozycje testowe: P1 środek linii A–B, P2 ok. 0,5 m
przed nadajnikiem, P3 ok. 0,5 m przed odbiornikiem.

Trzy płytki w układzie „V” (dwa łącza) sprawdziliśmy i odrzuciliśmy (sekcja 5). Trzecia płytka służy więc do mierzenia
odporności, a nie do detekcji.

**Przepływ danych** (kod w `dashboard/lib/csi/`, opis w [dashboard/README.md](dashboard/README.md)):

1. `engine.ts` czyta port szeregowy, `parse.ts` dekoduje linie CSI (52 użyteczne podnośne), `filter.ts` odrzuca obcych nadawców.
2. `pipeline.ts` przepuszcza ramki przez detektory:
   - ruch (`detector.ts`): PCA kształtu kanału, zmienność RSSI i oczyszczona faza;
   - obecność (`presence.ts`): odchyłka profilu kanału od kalibracji pustej strefy;
   - tempo zmian CSI (`activity.ts`);
   - mapa strefy (`localize.ts`, `track.ts`).
3. `decision.ts`: INTRUZ, gdy ruch albo obecność trwają ≥ 1 s; powrót do CZYSTO po 3 s ciszy; ŚLEPY bez kalibracji;
   ROZBROJONY bez alertu pociągu.
4. Wyniki idą do przeglądarki przez Server-Sent Events (`/api/csi`), 10 paczek/s.
5. `session.ts` nagrywa surowe linie, etykiety i stan co 100 ms. `pnpm analyze` odtwarza nagranie tym samym potokiem
   (`replay.ts`) i liczy metryki.

**Fair play.** 50 pakietów/s (pomiar w sekcji 5 pokazał, że więcej nic nie daje), kanał 20 MHz zamiast 40 MHz
(wcześniej łącze zajmowało kanały 9–13), odbiornik nie odpowiada na pakiety nadajnika komunikatami ICMP (ok. 50 ramek/s
mniej w eterze). Jedyna sieć, którą uruchamiamy, to soft-AP odbiornika ESP32.

## 3. Uruchomienie

Sprawdzone na Ubuntu 24.04. Potrzebne: 3 × ESP32, kable USB z liniami danych, użytkownik w grupie `dialout`.

### 3.1 ESP-IDF v4.3 (raz)

ESP-IDF v4.3 nie działa z Pythonem 3.12 z Ubuntu 24.04, więc środowisko budujemy na Pythonie 3.9 z [uv](https://github.com/astral-sh/uv).
To są polecenia, którymi zainstalowaliśmy środowisko na laptopie zespołu (oficjalny opis:
[ESP-IDF v4.3, Get Started](https://docs.espressif.com/projects/esp-idf/en/v4.3/esp32/get-started/index.html)).

```bash
uv python install 3.9
git clone -b v4.3 --recursive --shallow-submodules --depth 1 https://github.com/espressif/esp-idf.git ~/esp-idf-v4.3
cd ~/esp-idf-v4.3
uv venv --seed -p "$(uv python find 3.9)" ~/.espressif/python_env/idf4.3_py3.9_env
~/.espressif/python_env/idf4.3_py3.9_env/bin/python tools/idf_tools.py install
~/.espressif/python_env/idf4.3_py3.9_env/bin/python tools/idf_tools.py install cmake ninja
~/.espressif/python_env/idf4.3_py3.9_env/bin/python tools/idf_tools.py install-python-env
# pkg_resources i gdbgui w starym IDF (szczegóły: docs/experiments.md, „Setup odbiornika”)
~/.espressif/python_env/idf4.3_py3.9_env/bin/python -m pip install "setuptools<70" "Flask-Compress<1.15"
```

### 3.2 Firmware: budowanie i wgranie

```bash
cp firmware/sdkconfig.secrets.example firmware/sdkconfig.secrets   # wpisz hasło sieci łącza, to samo dla obu płytek
./firmware/build_flash.sh ap /dev/ttyUSB0       # odbiornik B
./firmware/build_flash.sh sta /dev/ttyUSB1      # nadajnik A (50 pkt/s z firmware/sdkconfig.sta)
RATE=10 ./firmware/build_flash.sh sta /dev/ttyUSB2   # płytka C, tylko do testów odporności
```

- `build_flash.sh` generuje `sdkconfig` za każdym razem od zera z `firmware/sdkconfig.common`, `sdkconfig.secrets`
  i `sdkconfig.<rola>`. Bez portu tylko buduje.
- Kanał i nazwa sieci są w `firmware/sdkconfig.common`, packet rate w `firmware/sdkconfig.sta`. Obie płytki muszą
  mieć ten sam kanał, nazwę sieci i hasło.
- Odbiornik przyjmuje CSI tylko od nadajników z listy `CSI_TX_MACS` w `firmware/esp32-csi-tool/active_ap/main/main.cc`.
  Przy innych płytkach wpisz tam MAC swojego nadajnika (odczyt: `esptool.py -p PORT read_mac`) i zbuduj odbiornik ponownie.
- Zmiany względem oryginalnego ESP32-CSI-Tool i ich powody: [firmware/esp32-csi-tool/NOTICE.md](firmware/esp32-csi-tool/NOTICE.md).

### 3.3 Dashboard: zbieranie CSI, przetwarzanie i UI

Utwórz `dashboard/.env.local` z MAC-iem swojego nadajnika i jego packet rate:

```
CSI_TX_MAC=1C:8F:57:3B:5F:B8
CSI_RATE=50
```

```bash
cd dashboard
nvm use          # Node 22 (Tailwind 4 nie działa na Node 20.15)
pnpm install
pnpm dev         # http://localhost:3000, widok 3D: http://localhost:3000/3d
```

Inne zmienne: `CSI_PORT` (domyślnie `/dev/ttyUSB0`) i `CSI_BAUD` (domyślnie `921600`). Serwer nasłuchuje tylko na
`127.0.0.1`.

### 3.4 Obsługa

1. Odejdź od strefy i kliknij **Kalibruj pustą strefę** (5 s na odejście, potem 30 s pomiaru). Kalibrację rób tuż
   przed pokazem: przez pierwsze 4 minuty po kalibracji nie było ani jednego fałszywego alarmu (EXP-03).
2. Włącz **Alert pociągu** (przycisk w panelu sesji albo klawisz `A`). Bez alertu decyzja to ROZBROJONY, z alertem
   CZYSTO albo INTRUZ.
3. Opcjonalnie **Naucz mapę**: trasa 5 punktów poprawia lokalizację na mapie strefy.

### 3.5 Pomiary i analiza

- Panel **Sesja pomiarowa**: Start sesji → kalibracja → próby z etykietami z klawiatury (`T`, `E`, `S`, `X`, `N`, …)
  → Zatrzymaj sesję. Nagrania trafiają do `data/sessions/` (poza repozytorium ze względu na rozmiar).
- `pnpm analyze ../data/sessions/<sesja>` zapisuje `analysis/<sesja>/summary.md`, `trials.csv` i wykres przebiegu SVG.
  Raporty wszystkich sesji z 2026-12-02 są w [analysis/](analysis/).
- `pnpm eval`, `pnpm compare`, `pnpm synth` i `pnpm activity` (warianty detektorów, porównanie algorytmów, test toru
  danych, tempo zmian CSI) opisuje [dashboard/README.md](dashboard/README.md).

**Bez płytek.** W repozytorium jest przykładowe nagranie czarnej skrzynki (10 min, 2026-12-01). Można je odtworzyć
przez detektory:

```bash
unzip data/dumps/czarna-skrzynka-2026-12-01_20-24.zip -d /tmp/wi-sense
cd dashboard && pnpm eval /tmp/wi-sense/2026-12-01T19-24-25-599Z.log
```

Wynik to tabela wariantów detektorów ruchu i obecności. `pnpm eval` traktuje pierwsze 30 s jako kalibrację, a resztę
jako pustą strefę. To nagranie nie ma etykiet prób, więc sprawdza działanie potoku, a nie skuteczność.

## 4. Wyniki

Pełne wyniki z opisem przebiegu sesji, także nieudanych: [docs/wyniki-eksperymentow.md](docs/wyniki-eksperymentow.md).
Próby wykonywał człowiek w roli obiektu na przejeździe. Podajemy zliczenia z 95% przedziałem Wilsona, bo próby są małe.

| Metryka | Wynik | Sesja |
|---|---|---|
| Wykrycie wejścia do strefy | 9/9 (95%: 70–100%) bez zakłóceń i 9/9 z obcym ESP32 na kanale | EXP-01, EXP-02 |
| Czas reakcji (wejście → INTRUZ) | mediana 1,9 s (P1), 3,7 s (P2), 2,0 s (P3) | EXP-01 |
| Utrzymanie alarmu przy stojącej osobie | P1 i P3: 100% czasu; P2 (przy nadajniku): średnio 70%, najgorzej 26% | EXP-01 |
| Fałszywe alarmy w pustej strefie | 3 w 10 min (18/h, 95%: 4–53/h), wszystkie po 4. minucie od kalibracji | EXP-03 |
| Wygaszenie alarmu po wyjściu | ok. 8 s (ruch ok. 4 s ciszy + decyzja 3 s) | EXP-01 |
| Tor danych | 49,6–50,4 pkt/s, straty ok. 1,5 ramki/s | sesje na 50 pkt/s |
| Odtworzenie a decyzje na żywo | 100% ticków zgodnych (np. 6439/6439) | wszystkie z kalibracją w nagraniu |

**Odporność:**

| Zakłócenie | Wynik |
|---|---|
| Obce ESP32 na naszym kanale, 10 pkt/s, 2 m od odbiornika (EXP-02) | 0 fałszywych alarmów w 4,1 min, 9/9 wejść, czas reakcji 0,5–1,8 s. Do odbiornika docierało 10,2 obcej ramki/s, firmware je odrzucał, a nasze łącze nie traciło ramek. |
| Drgania podpory nadajnika (EXP-05) | bez wpływu (1 epizod, 35 s) |
| Drgania podpory odbiornika (EXP-05) | nie zagłuszają stojącej osoby (6/6), detektor ruchu na nie nie reaguje; czy same wywołują fałszywą obecność, jest nierozstrzygnięte |
| Źródło okresowe (wentylator) | tylko syntetycznie: rozpoznane w 100% okien po 6–7 s, 0 fałszywych wskazań na 112 min prawdziwych nagrań |
| Niezmierzone | zakłócenie 50 pkt/s, hotspot telefonu, inne osoby w tle |

**Ograniczenia.** Jedno miejsce, 3 próby na pozycję, progi stroiliśmy na tych samych sesjach. Słaby punkt to osoba
stojąca tuż przy nadajniku (P2). Po trwałej zmianie otoczenia (przesunięty przedmiot albo płytka) alarm się blokuje
i trzeba ponownie skalibrować. Miejsc z dala od linii łącza nie zmierzyliśmy.

## 5. R&D: decyzje, odrzucone alternatywy i nieudane eksperymenty

Dziennik z hipotezami, setupem i wnioskami każdego kroku: [docs/experiments.md](docs/experiments.md).

| Decyzja | Dlaczego | Odrzucone / nieudane |
|---|---|---|
| Kanał 20 MHz i stała prędkość 6 Mbit/s na nadajniku | Audyt danych: w domyślnym HT40 ramki HT40 mieszały się z ponowieniami 6 Mbit/s (28,5%). Proporcja zależała od pozycji osoby, a każdy typ ramki ma inny profil CSI i RSSI wyższe o ok. 5 dB. HT40 zajmował też kanały 9–13. | domyślna konfiguracja ESP32-CSI-Tool |
| Filtr nadajników w firmware odbiornika | Obce ESP32 nie zapycha UART i nie miesza się z pomiarem; liczba obcych ramek to dawka zakłócenia w testach. | filtr tylko na laptopie |
| 50 pakietów/s | Pomiar przez decymację: między 25 a 50 ramek/s nie ma różnicy. Przy 200 pkt/s pilot 01 tracił ok. 18% ramek. | 200 pkt/s |
| Jedno łącze, płytki naprzeciwko siebie | Układ V z trzema płytkami miał martwy środek strefy, a operator przy odbiorniku włączał obecność na obu łączach (1,6–1,7 progu). | układ V (gałąź `algorytmy-3-plytki`) |
| Własne detektory zamiast gotowych | Porównanie na tych samych nagraniach z esp-radar, ESPectre, RuView Radar Lite, WiDetect i odchyleniem RSSI: żaden nie był wyraźnie lepszy, a czulsze miały 7–8% czasu ponad progiem w ciszy (nasz 0%). | gotowe algorytmy; głosowanie „którykolwiek” (13% w ciszy) |
| Oczyszczona faza jako trzeci kanał ruchu | AUC dojście/cisza 0,83 i 0,92 wobec 0,68 i 0,76 z samej amplitudy na 2 z 3 nagrań. | faza w odciskach mapy (pogorszyła lokalizację: mediana błędu 0,35 → 0,67 długości łącza) |
| Filtr bayesowski pozycji na mapie | Przy staniu 0 przeskoków/min zamiast 8,6; koniec łącza wskazany dobrze w 81% okien zamiast 62%. | mapa bez filtra w czasie |
| Tempo zmian CSI (model CARM) | Odróżnia przejście od ruchu w miejscu w 74–85% okien z ruchem i rozpoznaje źródła okresowe. | prawdziwego wentylatora jeszcze nie nagraliśmy |

**Nieudane eksperymenty i błędy, z których wyciągnęliśmy wnioski:**

- EXP-01 (02:26): alarm zablokował się na 94% czasu pustej strefy po trwałej zmianie otoczenia. Od tej sesji po
  kalibracji sprawdzamy, czy jest CZYSTO, a analizator liczy „czas z alarmem” i próby nieoceniane.
- Metryka „wykrytych dojść” była zawyżona: zamiast 67–83% uczciwie 5/12 i 4/12, bo liczyła alarm trwający jeszcze
  z wcześniejszego ruchu.
- Jedno łącze jest lustrzane: nie odróżnia strony lewej od prawej ani końca przy nadajniku od końca przy odbiorniku.
  Mapa pokazuje wtedy obie możliwości.
- Kolejność podnośnych w buforze CSI była inna niż w dokumentacji ESP-IDF. Po poprawce wskaźnik ruchu w spoczynku spadł z ok. 0,20 do 0,075.

## 6. Praca z AI

Kod, firmware, analizy i dokumentację pisaliśmy z Claude Code (model Claude Opus 5.5). 24 z 25 commitów na `main`
sprzed tej wersji README ma dopisek `Co-Authored-By: Claude`. Cały zespół (4 osoby) zużył ok. 1,21 mld tokenów,
czyli ok. 460 USD według cennika API. Większość przypada na laptop z płytkami: ponad 3,4 tys. wywołań modelu (prawie
połowa przez subagentów), ok. 1,06 mld tokenów, w 98% odczytanych z cache, i ok. 365 USD. AI najbardziej pomogło przy audycie danych i firmware, przeglądzie kodu z niezależną weryfikacją
i porównaniu algorytmów. Zawiodło m.in. przy metrykach: dwa razy liczyło je tak, że zawyżały wynik. Oba błędy wyszły
przy sprawdzaniu. Przykłady, liczby, metoda liczenia i wnioski: [docs/ai-usage.md](docs/ai-usage.md).

## 7. Zależności i licencje

**Licencja projektu: [MIT](LICENSE).** Obejmuje nasz kod, dokumentację, raporty w `analysis/` i nagranie w `data/`.
Skopiowany kod osób trzecich zachowuje swoją licencję (niżej).

### Dashboard: zależności uruchomieniowe (`dashboard/package.json`)

| Pakiet | Do czego | Licencja |
|---|---|---|
| [Next.js](https://github.com/vercel/next.js) | serwer i UI | MIT |
| [React, React DOM](https://github.com/facebook/react) | UI | MIT |
| [Base UI](https://github.com/mui/base-ui) | komponenty przycisku, plakietki i przełącznika | MIT |
| [shadcn](https://github.com/shadcn-ui/ui) | szablony komponentów i `shadcn/tailwind.css` | MIT |
| [cn](https://github.com/shadcn-ui/cn) | łączenie klas Tailwind | MIT |
| [class-variance-authority](https://github.com/joe-bell/cva) | warianty komponentów | Apache-2.0 |
| [tw-animate-css](https://github.com/Wombosvideo/tw-animate-css) | animacje CSS | MIT |
| [lucide-react](https://github.com/lucide-icons/lucide) | ikony | ISC |
| [next-themes](https://github.com/pacocoursey/next-themes) | ciemny motyw | MIT |
| [node-serialport](https://github.com/serialport/node-serialport) | odczyt portu szeregowego odbiornika | MIT |
| [three.js](https://github.com/mrdoob/three.js) | widok 3D | MIT |
| [Geist, Geist Mono](https://github.com/vercel/geist-font) (przez `next/font/google`) | fonty | OFL-1.1 |

### Dashboard: narzędzia deweloperskie

| Pakiet | Licencja |
|---|---|
| [TypeScript](https://github.com/microsoft/TypeScript) | Apache-2.0 |
| [ESLint](https://github.com/eslint/eslint), [eslint-config-next](https://github.com/vercel/next.js) | MIT |
| [Prettier](https://github.com/prettier/prettier), [prettier-plugin-tailwindcss](https://github.com/tailwindlabs/prettier-plugin-tailwindcss) | MIT |
| [Tailwind CSS, @tailwindcss/postcss](https://github.com/tailwindlabs/tailwindcss) | MIT |
| [tsx](https://github.com/privatenumber/tsx) (skrypty `pnpm eval/compare/analyze/…`) | MIT |
| [@types/node, @types/react, @types/react-dom, @types/three](https://github.com/DefinitelyTyped/DefinitelyTyped) | MIT |

**Zależności pośrednie.** `pnpm licenses list` w `dashboard/` daje 506 pakietów. Prawie wszystkie mają licencje
permisywne: MIT, Apache-2.0, ISC, BSD, BlueOak-1.0.0, 0BSD, CC0-1.0, Python-2.0. Wyjątki sprawdziliśmy:

- `@img/sharp-libvips-*` (LGPL-3.0-or-later) to opcjonalna zależność Next.js do optymalizacji obrazów. Nie używamy
  `next/image`, nie modyfikujemy jej i nie linkujemy statycznie.
- `lightningcss` (MPL-2.0) używa Tailwind CSS 4 tylko przy budowaniu.
- `axe-core` (MPL-2.0) to zależność `eslint-plugin-jsx-a11y`, tylko w lintowaniu.
- `caniuse-lite` (CC-BY-4.0) to dane o przeglądarkach, z których Next.js korzysta przy budowaniu.

### Firmware i narzędzia

| Składnik | Jak użyty | Licencja |
|---|---|---|
| [ESP32-CSI-Tool](https://github.com/StevenMHernandez/ESP32-CSI-Tool) | skopiowany z naszymi zmianami do `firmware/esp32-csi-tool/` (commit `cce5b1a`, zmiany w [NOTICE.md](firmware/esp32-csi-tool/NOTICE.md), tekst licencji obok) | MIT |
| [ESP-IDF v4.3](https://github.com/espressif/esp-idf) | framework i toolchain do budowania firmware | Apache-2.0 |
| [esptool](https://github.com/espressif/esptool) | wgrywanie firmware (część ESP-IDF); nie linkujemy go ani nie rozpowszechniamy | GPL-2.0-or-later |

### Algorytmy porównawcze i publikacje

Pełna tabela ze źródłami i wersjami: [dashboard/README.md](dashboard/README.md), sekcja „Algorytmy porównawcze”.

- esp-radar z [espressif/esp-csi](https://github.com/espressif/esp-csi) (Apache-2.0) i
  [RuView Radar Lite](https://github.com/x1958075990h-pixel/RuView_Radar_Lite) (MIT): przeniesione do TypeScript na
  potrzeby porównania (`pnpm compare`), z opisem zmian w nagłówkach i tekstami licencji obok plików w
  `dashboard/lib/csi/algorithms/`.
- [ESPectre](https://github.com/francescopace/espectre) (GPL-3.0): uruchamiany tylko lokalnie, w osobnym procesie,
  jako punkt odniesienia w porównaniu offline. Jego kodu nie ma w repozytorium ani w demie.
- WiDetect, CARM, PADS i odchylenie RSSI: publikacje bez kodu, implementacje własne.

Nie używamy gotowych modeli ML ani zewnętrznych zbiorów danych. Wszystkie nagrania zebraliśmy sami. Model człowieka
w widoku 3D jest generowany w kodzie.

## 8. Struktura repozytorium

| Ścieżka | Zawartość |
|---|---|
| `firmware/` | ESP32-CSI-Tool z naszymi zmianami, konfiguracja `sdkconfig.*`, `build_flash.sh` |
| `dashboard/` | Next.js: silnik CSI (`lib/csi/`), UI (`components/`, `app/`), skrypty analizy (`scripts/`) |
| `docs/` | dziennik eksperymentów, wyniki, praca z AI, historyczna propozycja zmian firmware |
| `analysis/` | raporty `pnpm analyze` z sesji pomiarowych 2026-12-02 |
| `data/dumps/` | przykładowe nagranie czarnej skrzynki (pozostałe nagrania są poza repozytorium) |
| `business_context.md` | problem, propozycja wartości, interesariusze |
| `CLAUDE.md` | zasady hackathonu jako stały kontekst dla Claude Code (sekcja 6) |

## 9. Gałęzie

| Gałąź | Co zawiera |
|---|---|
| `main` | wersja zgłoszona do oceny |
| `algorytmy-3-plytki` | układ V z trzema płytkami, porównanie algorytmów na żywo i ESPectre w kaflu „Ruch”; odrzucone, a historia jest w `main` |
| `feat/csi-node-manager` | alternatywa z zespołu: jeden firmware ESP-NOW z rolami przełączanymi przez USB i manager płytek; niezmergowana |
| `nurek-test` | wczesny szkielet instrukcji i skryptów testu łącza; niezmergowana |
| `rnd-sesje` | pierwsza wersja nagrywania sesji, zastąpiona przez kod w `main` |
| `csi-dashboard`, `dashboard-3d` | zmergowane do `main` |
