# CSI Sensing — dashboard

Minimalistyczny dashboard (Next.js + shadcn/ui, ciemny motyw) pokazujący na żywo CSI z odbiornika ESP32 (`active_ap`).

## Uruchomienie

```bash
nvm use            # Node 22 (Tailwind 4 wymaga require(esm), Node 20.15 nie działa)
pnpm install
pnpm dev           # http://localhost:3000
```

Zmienne środowiskowe (opcjonalne):

| Zmienna | Domyślnie | Opis |
|---|---|---|
| `CSI_PORT` | `/dev/ttyUSB0` | port szeregowy odbiornika |
| `CSI_BAUD` | `921600` | prędkość UART (jak w `firmware/sdkconfig.common`) |
| `CSI_TX_MAC` | — | MAC nadajnika; bez niej serwer blokuje się na pierwszym nadawcy, od którego przyjdzie 20 ramek |

## Widok 3D (`/3d`)

Pełnoekranowa, czarna wizualizacja tych samych wyników: http://localhost:3000/3d (link „Widok 3D” w nagłówku
klasycznego widoku). Nie ma w niej nowych detektorów, rysuje paczki `Tick` z `/api/csi` (`components/dashboard-3d/`).

- **Przejazd kolejowy**: tor jednotorowy (szyny, podkłady) przecina drogę dwupasową, a na skos stoją dwie półrogatki
  z ramionami w biało-czerwone pasy, sygnalizatorami i krzyżami św. Andrzeja (`components/dashboard-3d/crossing.ts`,
  wymiary w `layout.ts`: jezdnia 6 m, rogatki 4 m od osi toru). Płytki ESP32 wiszą na słupkach rogatek na wysokości
  1,3 m, więc łącze (~10,4 m) przecina przejazd po przekątnej, nad torem i obiema jezdniami. Mapa strefy z
  `lib/csi/zone.ts` jest bez jednostek, więc scena kładzie ją na podłodze wzdłuż tej przekątnej w skali łącza.
  Ramiona są opuszczone i światła migają, gdy system jest uzbrojony (alert pociągu, `decision.armed`); bez alertu
  ramiona się podnoszą. To typowy przejazd, a nie pomiar konkretnego miejsca.
- **Łącze**: jedna płaska linia między płytkami, która tylko zmienia kolor (`linkState` w `state.ts`): zielona =
  przejazd wolny, bursztynowa = detektor coś widzi, a decyzja czeka na potwierdzenie (1 s), czerwona = ktoś między
  rogatkami (decyzja INTRUSION), biała = brak alertu pociągu, szara = brak danych albo kalibracja.
- **Alert**: gdy linia jest czerwona, u góry ekranu pojawia się sygnalizator przejazdowy z dwiema lampami migającymi
  na przemian, znak ostrzegawczy i podpis „Wykryto kogoś między rogatkami” z powodem (ruch albo obecność)
  i opisem miejsca.
- **Człowiek** (przełącznik „sylwetka” w HUD, zapamiętany w przeglądarce): niebieski „sieciowy” model (proceduralny,
  bez plików z zewnątrz, więc bez licencji modelu) pojawia się,
  gdy działa detektor obecności albo ruchu, w miejscu estymaty z lokalizacji (tej samej co na mapie 2D), z pewnością
  w podpisie. Gdy model nie odróżnia miejsc lustrzanych (`estimate.ambiguous`), stoją tam przezroczyste sylwetki
  „albo tu?”. Sylwetka idzie, gdy estymata się przesuwa, a przy alarmie ruchu bez przesunięcia drepcze w miejscu.
- **Podłoga**: kropki to rozkład pozycji (25 × 25); przy pustej strefie szary, blady podgląd modelu.
- **HUD**: stan decyzji (`decision`: przejazd wolny / obiekt na przejeździe / brak alertu pociągu), opis pozycji,
  wyniki ruchu i obecności względem progu, tempo zmian CSI; kalibracja i nauka mapy jak w widoku 2D. Mysz: obrót
  i zoom, dwuklik wraca do widoku startowego; po 8 s bez ruchu kamera powoli się kołysze.
- **Wydajność**: scena rysuje się wprost na płótno, bez post-processingu. Pierwsze wersje (poświata UnrealBloom
  i MSAA 4× na buforze HalfFloat, bufor ×2 na ekranie HiDPI) cięły się w przeglądarce zespołu, a poświata była za mocna.
  Pomiar na laptopie zespołu (Intel Iris Xe): cała klatka z logiką i etykietami ~2 ms przy 1024×768. Rozdzielczość
  płótna ogranicza budżet pikseli (2 mln), krawędzie wygładza MSAA płótna, a gdy średnia klatka z 1 s przekracza
  24 ms, scena sama zmniejsza rozdzielczość. Przeglądarka bez akceleracji GPU (SwiftShader, llvmpipe) dostaje od razu
  najniższy poziom i ostrzeżenie w HUD; tam też widać licznik fps. `/3d?q=1` … `/3d?q=3` wymusza poziom (3 = najlżejszy).
- **Symulacja**: `/3d?sim` (albo `/3d?sim=14`: od 14. sekundy) odgrywa 44-sekundowy scenariusz syntetyczny bez płytek
  (wejście na przejazd, stanie na linii łącza, stanie przy nadajniku z lustrem przy odbiorniku, zejście) z plakietką
  „symulacja”. Służy tylko do podglądu sceny, to nie są pomiary.

## Jak to działa

- `lib/csi/engine.ts`: jeden proces czyta port szeregowy (`serialport`) i:
  - **odrzuca ramki od obcych nadajników** (`lib/csi/filter.ts`, filtr po MAC; licznik widoczny w UI),
  - przepuszcza ramki przez detektor, rozsyła dane do przeglądarek (Server-Sent Events, `app/api/csi`, 10 paczek/s),
  - po zerwaniu portu (np. przez dock USB) łączy się ponownie co 2 s.
- `lib/csi/detector.ts`: detektor ruchu, czysta logika bez I/O (ten sam kod na żywo i w `pnpm eval`):
  1. amplituda / średnia ramki (usuwa skoki AGC) minus średni profil danego typu ramki (HT40 i legacy20 się różnią),
  2. uśrednianie bloków po 5 ramek: szum CSI w spoczynku jest prawie biały, a ruch człowieka wolny,
  3. kanał **kształtu**: energia 2 składowych głównych (PCA) okna 2 s, bo ruch zmienia podnośne w skorelowany sposób,
  4. kanał **mocy**: zmienność RSSI w oknie 2 s,
  5. kalibracja pustej strefy tylko na żądanie (przycisk: 5 s na odejście, potem 60 s pomiaru, `lib/csi/timing.ts`, razem z detektorem
     obecności). Jakość jest sprawdzana: jeśli najwyższa wartość cechy ruchu w kalibracji przekracza 3,5× jej medianę,
     UI ostrzega, że ktoś przeszedł przez strefę. Ostrzeżenie pojawia się też po restarcie odbiornika i po przerwie
     w danych > 10 s; próg = max(mediana + 8·MAD, 1,5·mediana) osobno dla kanałów (RSSI co najmniej 2,8 dB),
     wynik = max(wartość / próg), alarm po 2 blokach powyżej progu, gaśnie po 4 s poniżej 0,8.
  6. kalibracja i przerwa w ramkach > 3 s (np. przestawiony nadajnik) zerują historię detektora;
     brak ramek od nadajnika UI pokazuje jako „brak danych”, a nie „spokój”.
- `lib/csi/presence.ts`: detektor **obecności** (także nieruchomej osoby lub przedmiotu) i lokalizacja:
  - profil ramki minus profil pustej strefy (osobno dla typu ramki), zrzutowany na 8 pierwszych współczynników DCT
    po podnośnych: kształt kanału jest gładki w częstotliwości, a szum nie (~3,5× lepszy SNR po energii),
  - cztery kanały, wynik = największy: **kształt** (odchyłka z 3 s w jednostkach szumu), **moc** (zmiana RSSI,
    próg ≥ 2 dB), **mikroruch** (energia PCA zmian w 6 s: stojący człowiek się kołysze i oddycha),
    **odcisk** (bieżący profil dużo bliżej nauczonego punktu niż pustej strefy),
  - kalibracja krzyżowa: szum i progi liczone poza próbą (połowa kalibracji względem profilu drugiej połowy),
    więc uwzględniają dryf kanału; gdy nikogo nie ma, profil odniesienia powoli dogania dryf (~30 s),
  - obecność włącza się po 1 s powyżej progu, gaśnie po 3 s poniżej 0,75 progu,
  - **mapa z lotu ptaka** (`lib/csi/localize.ts`, `lib/csi/zone.ts`): cały czas pokazuje rozkład
    prawdopodobieństwa pozycji na siatce 25×25. Każdy współczynnik odchyłki to proces gaussowski nad mapą:
    bez nauczonych punktów założenie wynika tylko z fizyki łącza (czułość największa przy linii, najszerszy pas
    w połowie drogi), więc rozkład jest symetrycznym pasem. Jedno łącze nie odróżnia lewej strony od prawej
    ani strony nadajnika od odbiornika. Każdy punkt nauczony kliknięciem na mapie (5 s na dojście, 5 s stania)
    łamie tę symetrię i wyostrza rozkład. Szum odcisku to zmierzona zmienność między wizytami w tym samym miejscu
    (wariancja 2,5 z² na współczynnik). Miejsce wskazujemy dopiero przy pewności ≥ 15%,
  - **filtr w czasie** (`lib/csi/track.ts`): rozkład z każdego okna 3 s trafia co 0,1 s do filtra bayesowskiego
    na siatce: człowiek przesuwa się o ~2 komórki na krok, z 1% szansy na skok w dowolne miejsce. Kropka przeskakuje
    do odległego szczytu dopiero, gdy ten ma 2× więcej masy. Na nagraniu z etykietami przy staniu 0 przeskoków/min
    (bez filtra 8,6), średni błąd 0,29 długości łącza (0,33), koniec łącza dobrze w 81% okien (62%),
  - **„Naucz mapę”**: trasa 5 miejsc (przy odbiorniku, na środku, przy nadajniku, z lewej, z prawej) z instrukcją
    nad mapą. Bez odcisków przy obu płytkach końce łącza są nie do odróżnienia. Drugie przejście trasy jest testem:
    pod mapą widać, gdzie model widział osobę przed nauką każdego miejsca, i wynik „nadajnik vs odbiornik”,
  - **niejednoznaczność**: gdy lustrzany koniec łącza (albo druga strona linii) ma ≥ 70% masy części ze szczytem,
    opis brzmi „przy jednej z płytek (nie wiadomo której)” („z boku linii (lewo albo prawo)”), a mapa rysuje
    przerywany znacznik w lustrzanym miejscu. Pod mapą: masa rozkładu przy nadajniku, w połowie i przy odbiorniku,
  - **krzywa uczenia**: przy każdym nowym punkcie zapisujemy, gdzie model widział osobę, zanim go poznał
    (błąd w odległościach nadajnik–odbiornik), widoczna pod mapą i w czarnej skrzynce (zdarzenie `learned`).
- `lib/csi/activity.ts`: **tempo zmian CSI**, czyli widmo zmian amplitudy w czasie (model „CSI-prędkość” z CARM:
  ścieżka zmieniająca długość z prędkością v daje oscylację f = v/λ, λ = 12,1 cm):
  - co 0,25 s: PCA (3 składowe) zmian podnośnych w oknie 3 s na równej siatce czasu z zegara ESP32 (okna w czasie,
    siatka z `CSI_RATE`), widmo mocy, energia 0,3–10 Hz minus biały szum z pasma ≥ 15 Hz, próg z tej samej kalibracji,
  - klasy: bezruch, ruch powolny (tempo < 2 Hz, np. poprawianie się w miejscu), ruch szybki (np. chód), **źródło
    okresowe**: wąska linia widma stała w częstotliwości przez 5 s (wentylator, firanka); jej energię odejmujemy,
    więc człowiek przy działającym wentylatorze nadal jest widoczny,
  - tempo w Hz i jako prędkość zmiany długości ścieżki (m/s); kafel „Tempo zmian CSI” ze spektrogramem 20 s.
    Alarm ruchu (detector.ts) się nie zmienia, a kafel podpowiada, gdy alarm zbiega się ze źródłem okresowym,
  - nagranie 2: przejście vs stanie 77% okien (detektor ruchu 74%), pusta strefa 0%, chód ~0,36 m/s (2,9 Hz);
    syntetyczny wentylator, przy którym detektor ruchu alarmuje, rozpoznany w 100% okien po 6–7 s, 0 fałszywych
    „okresowych” na 112 min prawdziwych nagrań. Szczegóły, nieudane próby i protokół nagrania wentylatora:
    `docs/experiments.md` (2026-12-02),
  - `pnpm activity <zrzut> [--synthetic] [--variants] [--protocol] [--tx MAC] [--rate N]` (`scripts/activity.ts`):
    macierz pomyłek, trafność, opóźnienie i pusta strefa (kalibracja krzyżowa) na nagraniu z etykietami, test
    syntetyczny (wentylator, człowiek, głośniejszy kanał) i nagranie według protokołu z wentylatorem.
- **Czarna skrzynka**: serwer trzyma ostatnie 10 min surowych linii CSI i zdarzeń (kalibracja, nauka punktów,
  włączenia/wyłączenia obecności i alarmu). `POST /api/dump` zapisuje je do `data/dumps/` (poza gitem).
- `pnpm eval <plik>` (`scripts/evaluate.ts`): odtwarza zrzut czarnej skrzynki lub surowy zrzut z portu
  (pierwsze 10 s = kalibracja, reszta = pusta strefa) przez warianty detektora ruchu i detektor obecności;
  wypisuje wyniki i fałszywe alarmy/min.
- **Porównanie algorytmów offline** (`lib/csi/algorithms/`, `scripts/compare.ts`): nasze detektory i algorytmy
  z innych projektów i publikacji na tych samych ramkach nagrania. Każdy kalibruje się sam na odcinku kalibracji
  i podaje wynik względem własnego progu (1 = próg); do tego głosowanie „którykolwiek”, „co najmniej 2”
  i „większość”. `pnpm compare <zrzut> [--quiet-after-cal S] [--quiet-end A:B] [--points] [--decimate N] [--tx MAC]`
  liczy na nagraniu z etykietami wykryte dojścia i stania, fałszywe alarmy w ciszy, opóźnienie i AUC
  (`--decimate`: co N-ta ramka). ESPectre (GPL-3.0) działa jako oryginalny kod w osobnym procesie Pythona
  z lokalnego katalogu `vendor/espectre/` (w `.gitignore`, poza repozytorium); bez niego jest pomijany.
  Dashboard tych algorytmów nie pokazuje. Wersja z porównaniem na żywo, trzema płytkami i ESPectre w kaflu „Ruch”
  jest na gałęzi `algorytmy-3-plytki`.
- `components/dashboard`: wykresy ruchu i obecności (30 s), mapa strefy, tabela szerokości strefy Fresnela,
  wodospad CSI (52 podnośne × 10 s), profil kanału (teraz vs. kalibracja).

## Sesje pomiarowe i analiza (EXP-01…03, ewaluacja końcowa)

Packet rate jest jeden dla wszystkich eksperymentów: **200 pkt/s** (`firmware/sdkconfig.sta`, `CSI_RATE=200`
w `.env.local`; okna detektorów są skalowane do tej wartości). Inny rate: `RATE=10 ./firmware/build_flash.sh sta PORT` (np. płytka C jako generator zakłóceń
10 i 50 pkt/s). Odbiornik ma na liście `CSI_TX_MACS` tylko nadajnik A, więc ramki płytki C są wycinane w firmware
i liczone w `CSI_FOREIGN_DROPPED` (dawka zakłócenia, kolumna `foreign_dropped`). Ustaw też `CSI_TX_MAC` (nadajnik A).

1. Panel „Sesja pomiarowa”: EXP, etykieta, miejsce → **Start sesji**, potem **Skan kanałów**.
2. **Kalibruj pustą strefę** już w trakcie sesji (kalibracja musi być w nagraniu, inaczej odtworzenie nie zgodzi się
   z wynikiem na żywo). Etykiety prób: `T` próba, `E` wszedł, `S` stoi, `X` wyszedł, `N` koniec próby (numer +1),
   `O` obca osoba obok, `I` zakłócenie start/stop, `L` światło, `A` alert pociągu (uzbrojenie). Pozycja (P0–P5)
   i typ próby (`stand`/`pass`) z list w panelu.
3. **Zatrzymaj sesję** (csi.log jest kompresowany), drugi skan kanałów zrób przed zatrzymaniem.
4. `pnpm analyze ../data/sessions/<sesja> [...]` → `analysis/<EXP>/summary.md`, `trials.csv`, `timeline-*.svg`.

Pliki sesji (`data/sessions/`, poza gitem): `csi.log.gz` (czas hosta + surowa linia, znaczniki `#TICK`
i `#EVENT`), `events.csv` (etykiety i przejścia stanu), `stats.csv` (co 100 ms: decyzja, wyniki, rate, straty,
obce ramki), `meta.json` (commit, konfiguracja, progi z kalibracji, skany), `scan-<n>.txt`.

API (nasłuch tylko na 127.0.0.1): `POST /api/session` `{action:"start",exp,label,meta}` / `{action:"stop"}`,
`GET /api/session`, `POST /api/label` `{type, position?, trial?, trial_type?, source?, interference?, lighting?, note?}`
(typy w `lib/csi/labels.ts`), `POST /api/scan` (nmcli).

Kod: `lib/csi/pipeline.ts` (jeden potok detektorów dla silnika i odtwarzania), `decision.ts` (CLEAR / INTRUSION /
BLIND / DISARMED: ruch albo obecność utrzymane przez `confirmS` = 1 s, wyjście po 3 s ciszy), `linkstats.ts`
(efektywny rate, straty z zegara ESP), `session.ts` (nagrywanie), `replay.ts` (odtworzenie z zegarem hosta albo
ESP), `stats.ts` (Wilson, d', AUC), `scripts/analyze.ts`. `pnpm synth <zrzut.log>` odgrywa zrzut czarnej skrzynki
przez prawdziwy silnik z etykietami z harmonogramu: test toru danych bez płytek (na zrzucie z 2026-12-01 różnica
decyzji żywo/odtwarzanie = 0 na 5339 tickach).

Jeszcze niezrobione: procenty z kalibracji (`anomaly`, `p_present`, `p_moving` — kolumny puste) i runner protokołów.

## Zależności

| Pakiet | Licencja |
|---|---|
| [Next.js](https://github.com/vercel/next.js) | MIT |
| [React](https://github.com/facebook/react) | MIT |
| [shadcn/ui](https://github.com/shadcn-ui/ui) | MIT |
| [Base UI](https://github.com/mui/base-ui) | MIT |
| [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) | MIT |
| [lucide-react](https://github.com/lucide-icons/lucide) | ISC |
| [next-themes](https://github.com/pacocoursey/next-themes) | MIT |
| [node-serialport](https://github.com/serialport/node-serialport) | MIT |
| [tsx](https://github.com/privatenumber/tsx) (dev, `pnpm eval`) | MIT |
| [three.js](https://github.com/mrdoob/three.js) (widok 3D: scena, OrbitControls, etykiety CSS2D) | MIT |
| [@types/three](https://github.com/DefinitelyTyped/DefinitelyTyped) (dev) | MIT |

### Algorytmy porównawcze (źródła i licencje)

| Algorytm | Źródło | Licencja oryginału | Jak użyty |
|---|---|---|---|
| esp-radar: `waveform_jitter` (ruch), `waveform_wander` (obecność) | [espressif/esp-csi](https://github.com/espressif/esp-csi), components/esp-radar 0.3.0 (commit cc30738) i examples/esp-radar/console_test | Apache-2.0 ([tekst](lib/csi/algorithms/esp-radar.LICENSE)) | przeniesiony do TypeScript, zmiany opisane w nagłówku `lib/csi/algorithms/esp-radar.ts` |
| RuView Radar Lite | [x1958075990h-pixel/RuView_Radar_Lite](https://github.com/x1958075990h-pixel/RuView_Radar_Lite) (app.py) | MIT ([tekst](lib/csi/algorithms/ruview-lite.LICENSE)) | przeniesiony do TypeScript |
| ESPectre: MVS | [francescopace/espectre](https://github.com/francescopace/espectre), tag 2.8.0, micro-espectre/src | GPL-3.0-only | tylko lokalnie, do testów: oryginalny kod w osobnym procesie (`vendor/espectre/`, nie w repozytorium) |
| WiDetect (autokorelacja mocy CSI) | Zhang i in., *WiDetect: Robust Motion Detection with a Statistical Electromagnetic Model*, ACM IMWUT 3(3), 2019, [doi:10.1145/3351280](https://doi.org/10.1145/3351280) | publikacja, bez kodu | własna implementacja |
| Tempo zmian CSI (model CSI-prędkość, PCA + widmo zmian; `lib/csi/activity.ts`) | Wang i in., *Understanding and Modeling of WiFi Signal Based Human Activity Recognition* (CARM), MobiCom 2015, [doi:10.1145/2789168.2790093](https://doi.org/10.1145/2789168.2790093) | publikacja, bez kodu | własna implementacja (także FFT), bez nowych zależności |
| Odchylenie RSSI | klasyczna metoda (np. Youssef i in., *Challenges: Device-free Passive Localization for Wireless Environments*, MobiCom 2007) | publikacja, bez kodu | własna implementacja |
| Faza oczyszczona (PCA) | liniowa sanityzacja fazy: Qian i in., *PADS: Passive Detection of Moving Targets with Dynamic Speed using PHY Layer Information*, ICPADS 2014; osobny offset połówek pasma ESP32 to nasz pomiar (`docs/experiments.md`) | publikacja, bez kodu | własna implementacja (`lib/csi/parse.ts` `sanitizePhase`, `lib/csi/algorithms/phase.ts`) |
