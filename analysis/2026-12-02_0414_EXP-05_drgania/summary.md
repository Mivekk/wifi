# EXP-05: podsumowanie

Sesje: `2026-12-02_0414_EXP-05_drgania`. Seria: zapisana na żywo (stats.csv).
Commit: a9f6647 (z niezatwierdzonymi zmianami) · packet rate 50 · margines 10 s.

## Czułość na pozycję

| Pozycja | typ | wykryte wejście | alarm trwa przy staniu (od +5 s) | opóźnienie mediana / maks. (s) | nieoceniane: alarm trwał przed wejściem |
|---|---|---|---|---|---|
| P1 | stand | — | — | — | 2/2 |
| P2 | stand | 1/1 (21–100%) | 1/1 (21–100%) | 1.3 / 1.3 | 1/2 |
| P3 | stand | — | — | — | 2/2 |

Przedziały: 95% Wilsona. Opóźnienie liczone od etykiety wejścia; przy `source=key` zawiera czas reakcji osoby przy laptopie.

## Fałszywe alarmy (pusta strefa)

| Warunek | czas pustej strefy | alarmy (włączenia) | na godzinę | górna granica 95% przy 0 | czas z alarmem |
|---|---|---|---|---|---|
| zakłócenie: brak | 6.2 min | 1 | 9.7 | — | 59% |
| zakłócenie: drgania-nadajnik | 0.6 min | 0 | 0.0 | 304.1 | 0% |
| zakłócenie: drgania-odbiornik | 1.1 min | 1 | 57.1 | — | 96% |

Alarmy liczymy jako włączenia (CLEAR → INTRUSION). Alarm, który się nie wyłącza, daje mało włączeń, dlatego podajemy też czas z alarmem.

> **Uwaga: alarm trwał przez dużą część pustej strefy (brak: 59%, drgania-odbiornik: 96%).** Wyniki czułości są wtedy niewiarygodne: próby z alarmem już przed wejściem nie są liczone (kolumna „nieoceniane”).

## Separowalność wyniku obecności (niezależnie od progu)

Pusta strefa: 4603 ticków, średnia 0.96.

| Pozycja | ticki zajęte | średnia | d' | AUC |
|---|---|---|---|---|
| P1 | 261 | 2.75 | 3.67 | 0.99 |
| P2 | 306 | 2.54 | 3.24 | 0.95 |
| P3 | 270 | 2.88 | 3.95 | 0.99 |

## Przemiatanie czasu potwierdzenia (`confirmS`, offline na zapisanej serii)

| confirmS | wejście (wszystkie) | stanie (`stand`) | `pass` z alarmem | fałszywe alarmy / h | opóźnienie mediana (s) |
|---|---|---|---|---|---|
| 1 s | 1/1 (21–100%) | 1/1 (21–100%) | — | 9.7 | 1.3 |
| 2 s | 5/5 (57–100%) | 5/5 (57–100%) | — | 9.7 | 2.3 |
| 3 s | 5/5 (57–100%) | 5/5 (57–100%) | — | 9.7 | 3.3 |
| 5 s | 5/5 (57–100%) | 5/5 (57–100%) | — | 9.7 | 5.3 |

## Dawka zakłócenia i jakość toru danych

| Warunek | czas | obce ramki (firmware) / s | efektywny packet rate | straty / s | maks. przerwa (ms) |
|---|---|---|---|---|---|
| bez zakłócenia | 6.6 min | 0.0 | 49.6 | 2.08 | 1700 |
| drgania-nadajnik | 0.6 min | 0.0 | 50.0 | 0.87 | 70 |
| drgania-odbiornik | 4.9 min | 0.0 | 49.6 | 1.83 | 1339 |

Obce ramki: przyrost licznika `CSI_FOREIGN_DROPPED` z firmware odbiornika. Brak linii licznika = zero obcych ramek (firmware drukuje go tylko przy przyroście).

## Dryf pustej strefy (pierwsza vs druga połowa czasu pustej strefy)

| Sesja | wynik obecności 1. / 2. połowa | RSSI 1. / 2. połowa (dBm) | alarmy 1. / 2. połowa |
|---|---|---|---|
| 2026-12-02_0414_EXP-05_drgania | 1.05 / 0.87 | -67.4 / -69.1 | 1 / 1 |

## Różnica żywo / odtwarzanie (decyzja, od końca pierwszej kalibracji w sesji)

| Sesja | ticki | różne (clock: host) | różne (clock: esp) |
|---|---|---|---|
| 2026-12-02_0414_EXP-05_drgania | 7381 | 0 (0.00%) | 0 (0.00%) |

`clock: host` musi dać 0: to ten sam potok na tych samych ramkach i czasach, więc sprawdza samo nagrywanie. `clock: esp` pokazuje, ile zmienia zegar odbiornika zamiast zegara hosta.

## Procenty z kalibracji (`p_present`, `p_moving`)

Brak: etap kalibracji „z osobą” (Z7) nie jest wdrożony, więc nie liczymy Briera, log-straty ani AUC dla procentów.

## Przebieg

![2026-12-02_0414_EXP-05_drgania](timeline-2026-12-02_0414_EXP-05_drgania.svg)
