# EXP-01: podsumowanie

Sesje: `2026-12-02_0243_EXP-01_tordanych`. Seria: zapisana na żywo (stats.csv).
Commit: a9f6647 (z niezatwierdzonymi zmianami) · packet rate 50 · margines 10 s.

## Czułość na pozycję

| Pozycja | typ | wykryte wejście | alarm trwa przy staniu (od +5 s) | opóźnienie mediana / maks. (s) | nieoceniane: alarm trwał przed wejściem |
|---|---|---|---|---|---|
| P1 | stand | 3/3 (44–100%) | 3/3 (44–100%) | 1.9 / 2.0 | 0/3 |
| P2 | stand | 3/3 (44–100%) | 3/3 (44–100%) | 3.7 / 3.9 | 0/3 |
| P3 | stand | 3/3 (44–100%) | 3/3 (44–100%) | 2.0 / 2.1 | 0/3 |

Przedziały: 95% Wilsona. Opóźnienie liczone od etykiety wejścia; przy `source=key` zawiera czas reakcji osoby przy laptopie.

## Fałszywe alarmy (pusta strefa)

| Warunek | czas pustej strefy | alarmy (włączenia) | na godzinę | górna granica 95% przy 0 | czas z alarmem |
|---|---|---|---|---|---|
| zakłócenie: brak | 4.5 min | 1 | 13.4 | — | 4% |

Alarmy liczymy jako włączenia (CLEAR → INTRUSION). Alarm, który się nie wyłącza, daje mało włączeń, dlatego podajemy też czas z alarmem.

## Separowalność wyniku obecności (niezależnie od progu)

Pusta strefa: 2662 ticków, średnia 0.41.

| Pozycja | ticki zajęte | średnia | d' | AUC |
|---|---|---|---|---|
| P1 | 418 | 1.47 | 5.81 | 0.99 |
| P2 | 470 | 0.82 | 2.27 | 0.91 |
| P3 | 446 | 1.30 | 4.85 | 0.99 |

## Przemiatanie czasu potwierdzenia (`confirmS`, offline na zapisanej serii)

| confirmS | wejście (wszystkie) | stanie (`stand`) | `pass` z alarmem | fałszywe alarmy / h | opóźnienie mediana (s) |
|---|---|---|---|---|---|
| 1 s | 9/9 (70–100%) | 9/9 (70–100%) | — | 13.4 | 2.0 |
| 2 s | 9/9 (70–100%) | 9/9 (70–100%) | — | 13.4 | 3.0 |
| 3 s | 9/9 (70–100%) | 9/9 (70–100%) | — | 13.4 | 4.0 |
| 5 s | 9/9 (70–100%) | 9/9 (70–100%) | — | 13.4 | 6.0 |

## Dawka zakłócenia i jakość toru danych

| Warunek | czas | obce ramki (firmware) / s | efektywny packet rate | straty / s | maks. przerwa (ms) |
|---|---|---|---|---|---|
| bez zakłócenia | 11.4 min | 0.0 | 49.6 | 1.72 | 1125 |

Obce ramki: przyrost licznika `CSI_FOREIGN_DROPPED` z firmware odbiornika. Brak linii licznika = zero obcych ramek (firmware drukuje go tylko przy przyroście).

## Dryf pustej strefy (pierwsza vs druga połowa czasu pustej strefy)

| Sesja | wynik obecności 1. / 2. połowa | RSSI 1. / 2. połowa (dBm) | alarmy 1. / 2. połowa |
|---|---|---|---|
| 2026-12-02_0243_EXP-01_tordanych | 0.52 / 0.30 | -73.7 / -73.3 | 1 / 0 |

## Różnica żywo / odtwarzanie (decyzja, od końca pierwszej kalibracji w sesji)

| Sesja | ticki | różne (clock: host) | różne (clock: esp) |
|---|---|---|---|
| 2026-12-02_0243_EXP-01_tordanych | 6439 | 0 (0.00%) | 0 (0.00%) |

`clock: host` musi dać 0: to ten sam potok na tych samych ramkach i czasach, więc sprawdza samo nagrywanie. `clock: esp` pokazuje, ile zmienia zegar odbiornika zamiast zegara hosta.

## Procenty z kalibracji (`p_present`, `p_moving`)

Brak: etap kalibracji „z osobą” (Z7) nie jest wdrożony, więc nie liczymy Briera, log-straty ani AUC dla procentów.

## Przebieg

![2026-12-02_0243_EXP-01_tordanych](timeline-2026-12-02_0243_EXP-01_tordanych.svg)
