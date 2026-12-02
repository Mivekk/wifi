# EXP-01: podsumowanie

Sesje: `2026-12-02_0226_EXP-01_tordanych`. Seria: zapisana na żywo (stats.csv).
Commit: a9f6647 (z niezatwierdzonymi zmianami) · packet rate 50 · margines 10 s.

## Czułość na pozycję

| Pozycja | typ | wykryte wejście | alarm trwa przy staniu (od +5 s) | opóźnienie mediana / maks. (s) | nieoceniane: alarm trwał przed wejściem |
|---|---|---|---|---|---|
| P1 | stand | — | — | — | 3/3 |
| P2 | stand | — | — | — | 3/3 |
| P3 | stand | — | — | — | 3/3 |

Przedziały: 95% Wilsona. Opóźnienie liczone od etykiety wejścia; przy `source=key` zawiera czas reakcji osoby przy laptopie.

## Fałszywe alarmy (pusta strefa)

| Warunek | czas pustej strefy | alarmy (włączenia) | na godzinę | górna granica 95% przy 0 | czas z alarmem |
|---|---|---|---|---|---|
| zakłócenie: brak | 3.5 min | 1 | 17.3 | — | 94% |

Alarmy liczymy jako włączenia (CLEAR → INTRUSION). Alarm, który się nie wyłącza, daje mało włączeń, dlatego podajemy też czas z alarmem.

> **Uwaga: alarm trwał przez dużą część pustej strefy (brak: 94%).** Wyniki czułości są wtedy niewiarygodne: próby z alarmem już przed wejściem nie są liczone (kolumna „nieoceniane”).

## Separowalność wyniku obecności (niezależnie od progu)

Pusta strefa: 2077 ticków, średnia 2.16.

| Pozycja | ticki zajęte | średnia | d' | AUC |
|---|---|---|---|---|
| P1 | 343 | 6.36 | 5.69 | 1.00 |
| P2 | 419 | 4.95 | 3.78 | 1.00 |
| P3 | 380 | 7.76 | 7.58 | 1.00 |

## Przemiatanie czasu potwierdzenia (`confirmS`, offline na zapisanej serii)

| confirmS | wejście (wszystkie) | stanie (`stand`) | `pass` z alarmem | fałszywe alarmy / h | opóźnienie mediana (s) |
|---|---|---|---|---|---|
| 1 s | — | — | — | 17.3 | — |
| 2 s | — | — | — | 17.3 | — |
| 3 s | — | — | — | 17.3 | — |
| 5 s | — | — | — | 17.3 | — |

## Dawka zakłócenia i jakość toru danych

| Warunek | czas | obce ramki (firmware) / s | efektywny packet rate | straty / s | maks. przerwa (ms) |
|---|---|---|---|---|---|
| bez zakłócenia | 9.7 min | 0.0 | 49.9 | 1.08 | 87 |

Obce ramki: przyrost licznika `CSI_FOREIGN_DROPPED` z firmware odbiornika. Brak linii licznika = zero obcych ramek (firmware drukuje go tylko przy przyroście).

## Dryf pustej strefy (pierwsza vs druga połowa czasu pustej strefy)

| Sesja | wynik obecności 1. / 2. połowa | RSSI 1. / 2. połowa (dBm) | alarmy 1. / 2. połowa |
|---|---|---|---|
| 2026-12-02_0226_EXP-01_tordanych | 1.97 / 2.34 | -72.5 / -72.9 | 1 / 0 |

## Różnica żywo / odtwarzanie (decyzja, od końca pierwszej kalibracji w sesji)

| Sesja | ticki | różne (clock: host) | różne (clock: esp) |
|---|---|---|---|
| 2026-12-02_0226_EXP-01_tordanych | 5776 | 0 (0.00%) | 0 (0.00%) |

`clock: host` musi dać 0: to ten sam potok na tych samych ramkach i czasach, więc sprawdza samo nagrywanie. `clock: esp` pokazuje, ile zmienia zegar odbiornika zamiast zegara hosta.

## Procenty z kalibracji (`p_present`, `p_moving`)

Brak: etap kalibracji „z osobą” (Z7) nie jest wdrożony, więc nie liczymy Briera, log-straty ani AUC dla procentów.

## Przebieg

![2026-12-02_0226_EXP-01_tordanych](timeline-2026-12-02_0226_EXP-01_tordanych.svg)
