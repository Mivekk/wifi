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
  5. kalibracja pustej strefy tylko na żądanie (przycisk: 5 s na odejście, potem 15 s pomiaru, razem z detektorem
     obecności). Jakość jest sprawdzana: jeśli powolna zmienność przekracza 1,6× biały szum (pusta strefa ~1,2×),
     UI ostrzega, że ktoś się ruszał. Ostrzeżenie pojawia się też po restarcie odbiornika i po przerwie w danych > 10 s;
     próg = max(mediana + 8·MAD, 1,5·mediana) osobno dla kanałów,
     wynik = max(wartość / próg), alarm po 2 blokach powyżej progu, gaśnie po 1 s poniżej 0,8.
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
    ani strony nadajnika od odbiornika. Każdy punkt nauczony kliknięciem na mapie (5 s na dojście, 3 s stania)
    łamie tę symetrię i wyostrza rozkład. Miejsce wskazujemy dopiero przy pewności ≥ 15%,
  - **krzywa uczenia**: przy każdym nowym punkcie zapisujemy, gdzie model widział osobę, zanim go poznał
    (błąd w odległościach nadajnik–odbiornik), widoczna pod mapą.
- **Czarna skrzynka**: serwer trzyma ostatnie 5 min surowych linii CSI i zdarzeń (kalibracja, nauka punktów,
  włączenia/wyłączenia obecności i alarmu). `POST /api/dump` zapisuje je do `data/dumps/` (poza gitem).
- `pnpm eval <plik>` (`scripts/evaluate.ts`): odtwarza zrzut czarnej skrzynki lub surowy zrzut z portu
  (pierwsze 10 s = kalibracja, reszta = pusta strefa) przez warianty detektora ruchu i detektor obecności;
  wypisuje wyniki i fałszywe alarmy/min.
- `components/dashboard`: wykresy ruchu i obecności (30 s), mapa strefy, wodospad CSI (52 podnośne × 10 s),
  profil kanału (teraz vs. kalibracja).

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
