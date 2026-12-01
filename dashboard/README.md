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
| `CSI_DATA_DIR` | `../data/recordings` | gdzie test zapisuje nagrania |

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
  5. kalibracja pustej strefy: próg = max(mediana + 8·MAD, 1,5·mediana) osobno dla kanałów,
     wynik = max(wartość / próg), alarm po 2 blokach powyżej progu, gaśnie po 1 s poniżej 0,8.
  6. kalibracja i przerwa w ramkach > 3 s (np. przestawiony nadajnik) zerują historię detektora;
     brak ramek od nadajnika UI pokazuje jako „brak danych”, a nie „spokój”.
- **Test detekcji** (karta w UI, `lib/csi/protocol.ts`): ≈2 min z instrukcjami i sygnałem dźwiękowym:
  kalibracja → ruch przy nadajniku → między płytkami → przy odbiorniku → pusta strefa.
  Pokazuje odsetek czasu z alarmem, medianę wyniku i czas reakcji dla każdego kroku,
  a surowe ramki z etykietami zapisuje do `data/recordings/<czas>.jsonl`.
- `pnpm eval <nagranie.jsonl>` (`scripts/evaluate.ts`): odtwarza nagranie przez kilka wariantów detektora
  i wypisuje tabelę (alarm %, AUC względem pustej strefy, fałszywe alarmy/min, czas reakcji).
- `components/dashboard`: wykres wskaźnika ruchu (30 s), wodospad CSI (52 podnośne × 10 s), profil kanału (teraz vs. kalibracja).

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
