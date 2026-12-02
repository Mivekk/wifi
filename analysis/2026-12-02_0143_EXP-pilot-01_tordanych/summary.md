# EXP-pilot-01: podsumowanie

Sesje: `2026-12-02_0143_EXP-pilot-01_tordanych`. Seria: zapisana na żywo (stats.csv).
Commit: a9f6647 (z niezatwierdzonymi zmianami) · packet rate 200 · margines 10 s.

> Sesja `2026-12-02_0143_EXP-pilot-01_tordanych` nie ma kalibracji w nagraniu: odtworzenie nie odtworzy wyniku na żywo.

## Czułość na pozycję

| Pozycja | typ | wykryte wejście | alarm trwa przy staniu (od +5 s) | opóźnienie mediana / maks. (s) | nieoceniane: alarm trwał przed wejściem |
|---|---|---|---|---|---|
| P1 | stand | 3/3 (44–100%) | 2/3 (21–94%) | 0.1 / 0.6 | 0/3 |

Przedziały: 95% Wilsona. Opóźnienie liczone od etykiety wejścia; przy `source=key` zawiera czas reakcji osoby przy laptopie.

## Fałszywe alarmy (pusta strefa)

| Warunek | czas pustej strefy | alarmy (włączenia) | na godzinę | górna granica 95% przy 0 | czas z alarmem |
|---|---|---|---|---|---|
| zakłócenie: brak | 2.2 min | 0 | 0.0 | 81.2 | 4% |

Alarmy liczymy jako włączenia (CLEAR → INTRUSION). Alarm, który się nie wyłącza, daje mało włączeń, dlatego podajemy też czas z alarmem.

## Separowalność wyniku obecności (niezależnie od progu)

Pusta strefa: 1324 ticków, średnia 0.27.

| Pozycja | ticki zajęte | średnia | d' | AUC |
|---|---|---|---|---|
| P1 | 557 | 0.61 | 2.40 | 0.85 |

## Przemiatanie czasu potwierdzenia (`confirmS`, offline na zapisanej serii)

| confirmS | wejście (wszystkie) | stanie (`stand`) | `pass` z alarmem | fałszywe alarmy / h | opóźnienie mediana (s) |
|---|---|---|---|---|---|
| 1 s | 3/3 (44–100%) | 2/3 (21–94%) | — | 0.0 | 0.1 |
| 2 s | 3/3 (44–100%) | 2/3 (21–94%) | — | 0.0 | 1.2 |
| 3 s | 3/3 (44–100%) | 2/3 (21–94%) | — | 0.0 | 2.2 |
| 5 s | 3/3 (44–100%) | 2/3 (21–94%) | — | 0.0 | 4.2 |

## Dawka zakłócenia i jakość toru danych

| Warunek | czas | obce ramki (firmware) / s | efektywny packet rate | straty / s | maks. przerwa (ms) |
|---|---|---|---|---|---|
| bez zakłócenia | 4.6 min | 0.0 | 164.3 | 44.00 | 350 |

Obce ramki: przyrost licznika `CSI_FOREIGN_DROPPED` z firmware odbiornika. Brak linii licznika = zero obcych ramek (firmware drukuje go tylko przy przyroście).

## Dryf pustej strefy (pierwsza vs druga połowa czasu pustej strefy)

| Sesja | wynik obecności 1. / 2. połowa | RSSI 1. / 2. połowa (dBm) | alarmy 1. / 2. połowa |
|---|---|---|---|
| 2026-12-02_0143_EXP-pilot-01_tordanych | 0.20 / 0.33 | -70.2 / -70.8 | 0 / 0 |

## Różnica żywo / odtwarzanie (decyzja, od końca pierwszej kalibracji w sesji)

| Sesja | ticki | różne (clock: host) | różne (clock: esp) |
|---|---|---|---|
| 2026-12-02_0143_EXP-pilot-01_tordanych | 0 | — | — |

`clock: host` musi dać 0: to ten sam potok na tych samych ramkach i czasach, więc sprawdza samo nagrywanie. `clock: esp` pokazuje, ile zmienia zegar odbiornika zamiast zegara hosta.

## Procenty z kalibracji (`p_present`, `p_moving`)

Brak: etap kalibracji „z osobą” (Z7) nie jest wdrożony, więc nie liczymy Briera, log-straty ani AUC dla procentów.

## Przebieg

![2026-12-02_0143_EXP-pilot-01_tordanych](timeline-2026-12-02_0143_EXP-pilot-01_tordanych.svg)
