# EXP-03: podsumowanie

Sesje: `2026-12-02_0304_EXP-03_pusto15`. Seria: zapisana na żywo (stats.csv).
Commit: a9f6647 (z niezatwierdzonymi zmianami) · packet rate 50 · margines 10 s.

> Analiza przycięta do 10 min od końca pierwszej kalibracji w sesji (`--until-min`).

## Czułość na pozycję

| Pozycja | typ | wykryte wejście | alarm trwa przy staniu (od +5 s) | opóźnienie mediana / maks. (s) | nieoceniane: alarm trwał przed wejściem |
|---|---|---|---|---|---|

Przedziały: 95% Wilsona. Opóźnienie liczone od etykiety wejścia; przy `source=key` zawiera czas reakcji osoby przy laptopie.

## Fałszywe alarmy (pusta strefa)

| Warunek | czas pustej strefy | alarmy (włączenia) | na godzinę | górna granica 95% przy 0 | czas z alarmem |
|---|---|---|---|---|---|
| zakłócenie: brak | 10.0 min | 3 | 18.0 | — | 5% |

Alarmy liczymy jako włączenia (CLEAR → INTRUSION). Alarm, który się nie wyłącza, daje mało włączeń, dlatego podajemy też czas z alarmem.

## Separowalność wyniku obecności (niezależnie od progu)

Pusta strefa: 5942 ticków, średnia 0.39.

| Pozycja | ticki zajęte | średnia | d' | AUC |
|---|---|---|---|---|

## Przemiatanie czasu potwierdzenia (`confirmS`, offline na zapisanej serii)

| confirmS | wejście (wszystkie) | stanie (`stand`) | `pass` z alarmem | fałszywe alarmy / h | opóźnienie mediana (s) |
|---|---|---|---|---|---|
| 1 s | — | — | — | 18.0 | — |
| 2 s | — | — | — | 12.0 | — |
| 3 s | — | — | — | 12.0 | — |
| 5 s | — | — | — | 12.0 | — |

## Dawka zakłócenia i jakość toru danych

| Warunek | czas | obce ramki (firmware) / s | efektywny packet rate | straty / s | maks. przerwa (ms) |
|---|---|---|---|---|---|
| bez zakłócenia | 10.2 min | 0.0 | 49.9 | 0.82 | 1260 |

Obce ramki: przyrost licznika `CSI_FOREIGN_DROPPED` z firmware odbiornika. Brak linii licznika = zero obcych ramek (firmware drukuje go tylko przy przyroście).

## Dryf pustej strefy (pierwsza vs druga połowa czasu pustej strefy)

| Sesja | wynik obecności 1. / 2. połowa | RSSI 1. / 2. połowa (dBm) | alarmy 1. / 2. połowa |
|---|---|---|---|
| 2026-12-02_0304_EXP-03_pusto15 | 0.36 / 0.42 | -72.5 / -72.8 | 1 / 2 |

## Różnica żywo / odtwarzanie (decyzja, od końca pierwszej kalibracji w sesji)

| Sesja | ticki | różne (clock: host) | różne (clock: esp) |
|---|---|---|---|
| 2026-12-02_0304_EXP-03_pusto15 | 8255 | 0 (0.00%) | 0 (0.00%) |

`clock: host` musi dać 0: to ten sam potok na tych samych ramkach i czasach, więc sprawdza samo nagrywanie. `clock: esp` pokazuje, ile zmienia zegar odbiornika zamiast zegara hosta.

## Procenty z kalibracji (`p_present`, `p_moving`)

Brak: etap kalibracji „z osobą” (Z7) nie jest wdrożony, więc nie liczymy Briera, log-straty ani AUC dla procentów.

## Przebieg

![2026-12-02_0304_EXP-03_pusto15](timeline-2026-12-02_0304_EXP-03_pusto15.svg)
