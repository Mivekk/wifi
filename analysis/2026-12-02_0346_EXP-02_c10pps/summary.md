# EXP-02: podsumowanie

Sesje: `2026-12-02_0346_EXP-02_c10pps`. Seria: zapisana na żywo (stats.csv).
Commit: a9f6647 (z niezatwierdzonymi zmianami) · packet rate 50 · margines 10 s.

## Czułość na pozycję

| Pozycja | typ | wykryte wejście | alarm trwa przy staniu (od +5 s) | opóźnienie mediana / maks. (s) | nieoceniane: alarm trwał przed wejściem |
|---|---|---|---|---|---|
| P1 | stand | 3/3 (44–100%) | 3/3 (44–100%) | 1.8 / 2.0 | 0/3 |
| P2 | stand | 3/3 (44–100%) | 3/3 (44–100%) | 0.5 / 1.2 | 0/3 |
| P3 | stand | 3/3 (44–100%) | 3/3 (44–100%) | 1.3 / 1.5 | 0/3 |

Przedziały: 95% Wilsona. Opóźnienie liczone od etykiety wejścia; przy `source=key` zawiera czas reakcji osoby przy laptopie.

## Fałszywe alarmy (pusta strefa)

| Warunek | czas pustej strefy | alarmy (włączenia) | na godzinę | górna granica 95% przy 0 | czas z alarmem |
|---|---|---|---|---|---|
| zakłócenie: brak | 3.8 min | 0 | 0.0 | 47.8 | 0% |
| zakłócenie: esp32-10pps | 4.1 min | 0 | 0.0 | 44.0 | 0% |

Alarmy liczymy jako włączenia (CLEAR → INTRUSION). Alarm, który się nie wyłącza, daje mało włączeń, dlatego podajemy też czas z alarmem.

## Separowalność wyniku obecności (niezależnie od progu)

Pusta strefa: 4662 ticków, średnia 0.39.

| Pozycja | ticki zajęte | średnia | d' | AUC |
|---|---|---|---|---|
| P1 | 362 | 1.56 | 7.44 | 1.00 |
| P2 | 414 | 1.13 | 4.67 | 0.96 |
| P3 | 408 | 1.93 | 9.80 | 1.00 |

## Przemiatanie czasu potwierdzenia (`confirmS`, offline na zapisanej serii)

| confirmS | wejście (wszystkie) | stanie (`stand`) | `pass` z alarmem | fałszywe alarmy / h | opóźnienie mediana (s) |
|---|---|---|---|---|---|
| 1 s | 9/9 (70–100%) | 9/9 (70–100%) | — | 0.0 | 1.3 |
| 2 s | 9/9 (70–100%) | 9/9 (70–100%) | — | 0.0 | 2.3 |
| 3 s | 9/9 (70–100%) | 9/9 (70–100%) | — | 0.0 | 3.3 |
| 5 s | 9/9 (70–100%) | 9/9 (70–100%) | — | 0.0 | 5.3 |

## Dawka zakłócenia i jakość toru danych

| Warunek | czas | obce ramki (firmware) / s | efektywny packet rate | straty / s | maks. przerwa (ms) |
|---|---|---|---|---|---|
| bez zakłócenia | 3.8 min | 0.0 | 49.7 | 1.73 | 541 |
| esp32-10pps | 10.2 min | 10.2 | 50.4 | 1.44 | 257 |

Obce ramki: przyrost licznika `CSI_FOREIGN_DROPPED` z firmware odbiornika. Brak linii licznika = zero obcych ramek (firmware drukuje go tylko przy przyroście).

## Dryf pustej strefy (pierwsza vs druga połowa czasu pustej strefy)

| Sesja | wynik obecności 1. / 2. połowa | RSSI 1. / 2. połowa (dBm) | alarmy 1. / 2. połowa |
|---|---|---|---|
| 2026-12-02_0346_EXP-02_c10pps | 0.38 / 0.41 | -70.6 / -70.2 | 0 / 0 |

## Różnica żywo / odtwarzanie (decyzja, od końca pierwszej kalibracji w sesji)

| Sesja | ticki | różne (clock: host) | różne (clock: esp) |
|---|---|---|---|
| 2026-12-02_0346_EXP-02_c10pps | 8598 | 0 (0.00%) | 0 (0.00%) |

`clock: host` musi dać 0: to ten sam potok na tych samych ramkach i czasach, więc sprawdza samo nagrywanie. `clock: esp` pokazuje, ile zmienia zegar odbiornika zamiast zegara hosta.

## Procenty z kalibracji (`p_present`, `p_moving`)

Brak: etap kalibracji „z osobą” (Z7) nie jest wdrożony, więc nie liczymy Briera, log-straty ani AUC dla procentów.

## Przebieg

![2026-12-02_0346_EXP-02_c10pps](timeline-2026-12-02_0346_EXP-02_c10pps.svg)
