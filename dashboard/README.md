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
    łamie tę symetrię i wyostrza rozkład. Miejsce wskazujemy dopiero przy pewności ≥ 15%,
  - **krzywa uczenia**: przy każdym nowym punkcie zapisujemy, gdzie model widział osobę, zanim go poznał
    (błąd w odległościach nadajnik–odbiornik), widoczna pod mapą.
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

### Algorytmy porównawcze (źródła i licencje)

| Algorytm | Źródło | Licencja oryginału | Jak użyty |
|---|---|---|---|
| esp-radar: `waveform_jitter` (ruch), `waveform_wander` (obecność) | [espressif/esp-csi](https://github.com/espressif/esp-csi), components/esp-radar 0.3.0 (commit cc30738) i examples/esp-radar/console_test | Apache-2.0 ([tekst](lib/csi/algorithms/esp-radar.LICENSE)) | przeniesiony do TypeScript, zmiany opisane w nagłówku `lib/csi/algorithms/esp-radar.ts` |
| RuView Radar Lite | [x1958075990h-pixel/RuView_Radar_Lite](https://github.com/x1958075990h-pixel/RuView_Radar_Lite) (app.py) | MIT ([tekst](lib/csi/algorithms/ruview-lite.LICENSE)) | przeniesiony do TypeScript |
| ESPectre: MVS | [francescopace/espectre](https://github.com/francescopace/espectre), tag 2.8.0, micro-espectre/src | GPL-3.0-only | tylko lokalnie, do testów: oryginalny kod w osobnym procesie (`vendor/espectre/`, nie w repozytorium) |
| WiDetect (autokorelacja mocy CSI) | Zhang i in., *WiDetect: Robust Motion Detection with a Statistical Electromagnetic Model*, ACM IMWUT 3(3), 2019, [doi:10.1145/3351280](https://doi.org/10.1145/3351280) | publikacja, bez kodu | własna implementacja |
| Tempo zmian CSI (model CSI-prędkość, PCA + widmo zmian; `lib/csi/activity.ts`) | Wang i in., *Understanding and Modeling of WiFi Signal Based Human Activity Recognition* (CARM), MobiCom 2015, [doi:10.1145/2789168.2790093](https://doi.org/10.1145/2789168.2790093) | publikacja, bez kodu | własna implementacja (także FFT), bez nowych zależności |
| Odchylenie RSSI | klasyczna metoda (np. Youssef i in., *Challenges: Device-free Passive Localization for Wireless Environments*, MobiCom 2007) | publikacja, bez kodu | własna implementacja |
