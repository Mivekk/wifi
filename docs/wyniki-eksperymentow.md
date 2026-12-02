# Wyniki eksperymentów (2026-12-02)

Sesje nagrane 2 grudnia 2026 r. między 01:43 a 04:27, według planu R&D (wersja 3: jedno łącze TX → RX). Dokument
zbiera **zmierzone** wyniki każdej sesji, krótki opis przebiegu i wnioski, także z sesji nieudanych.

- Pełne raporty z `pnpm analyze` (tabele, `trials.csv`, wykres przebiegu SVG) są w `analysis/<sesja>/`.
- Surowe nagrania (`data/sessions/`) są poza repozytorium ze względu na rozmiar.
- Dziennik prób z hipotezami jest w `docs/experiments.md`.

## Wspólny układ

| | |
|---|---|
| Płytki | A: nadajnik `active_sta` (1C:8F:57:3B:5F:B8) → B: odbiornik `active_ap` (USB do laptopa); C: generator zakłóceń (48:9D:31:2F:BC:C8, tylko EXP-02) |
| Kanał | 13 (HT20); na kanale 11 kilkanaście silnych sieci budynku (skany `scan-*.txt` w sesjach) |
| Packet rate | 50 pkt/s (pilot 01: 200 pkt/s) |
| Kalibracja pustej strefy | 30 s (piloty: 60 s), zawsze po starcie sesji, czyli w nagraniu |
| Decyzja | INTRUZ, gdy ruch albo obecność trwają ≥ 1 s (`confirmS`); powrót do CZYSTO po 3 s ciszy |
| Miejsce | poza główną salą (pole `place` w `meta.json`: `poza-sala`) |
| Kod | commit `a9f6647` z niezatwierdzonymi zmianami (analizator i stała kalibracji) |
| Pozycje | P0 pusta strefa, P1 środek linii A–B, P2 ok. 0,5 m przed nadajnikiem, P3 ok. 0,5 m przed odbiornikiem |

Rolę obiektu na przejeździe gra człowiek. Próby `stand` przebiegają tak: 20 s pusto, wejście, stanie ok. 15–30 s,
wyjście. Etykiety ustawia osoba przy laptopie klawiszami, więc czas reakcji zawiera też jej opóźnienie. Wyniki
podajemy jako zliczenia z 95% przedziałem Wilsona.

### Definicje metryk

| Metryka | Definicja |
|---|---|
| Wykryte wejście | decyzja INTRUZ w którejkolwiek chwili między wejściem a wyjściem |
| Pokrycie stania | odsetek czasu od 5 s po zatrzymaniu do wyjścia, w którym trwa alarm (czy system „trzyma” stojący obiekt) |
| Czas reakcji | od klawisza „wszedł” do pierwszej decyzji INTRUZ |
| Wygaszenie | od klawisza „wyszedł” do decyzji CZYSTO |
| Fałszywy alarm | włączenie alarmu (CZYSTO → INTRUZ) w pustej strefie: poza [wejście − 10 s, wyjście + 10 s] każdej próby i dopiero po kalibracji w sesji |
| Czas z alarmem | odsetek czasu pustej strefy z alarmem; wyłapuje alarm zablokowany na stałe, który daje tylko jedno włączenie |
| Próba nieoceniana | alarm trwał już tuż przed wejściem, więc próba nie sprawdza wykrycia |

Nagranie jest wiarygodne: decyzja odtworzona z surowego `csi.log` tym samym kodem zgadza się z decyzją zapisaną
na żywo w 100% ticków w każdej sesji z kalibracją w nagraniu (np. EXP-01: 6439/6439). Tę zgodność sprawdza za każdym
razem `pnpm analyze`.

## Podsumowanie

| Sesja | Co badaliśmy | Wynik | Status |
|---|---|---|---|
| [pilot 01](#pilot-01--tor-danych-przy-200-pkts) | tor danych przy 200 pkt/s | 164 pkt/s przyjęte, ~44/s strat | test narzędzi; argument za 50 pkt/s |
| [pilot 02](#pilot-02--tor-danych-przy-50-pkts) | tor danych przy 50 pkt/s | 49,8 pkt/s, straty 1,4/s, wykrycie 2/2 | udany |
| [EXP-01 (02:26)](#exp-01-0226--nieudana-zablokowany-alarm) | czułość P1–P3 | alarm zablokowany przez 94% pustej strefy | nieudany, wniosek o metodzie |
| [EXP-01 (02:43)](#exp-01-0243--czułość-na-pozycjach-p1p3) | czułość P1–P3 | 9/9 wejść; P2 słabe przy staniu (pokrycie 26–100%) | udany |
| [EXP-03](#exp-03--fałszywe-alarmy-i-dryf-pustej-strefy) | fałszywe alarmy, dryf | 3 alarmy / 10 min; 0 w pierwszych 4 min | udany pomiar, wynik częściowo negatywny |
| [EXP-02](#exp-02--zakłócenie-esp32-na-naszym-kanale-10-pkts) | zakłócenie ESP32 10 pkt/s | 0 fałszywych alarmów, 9/9 wejść | udany |
| [EXP-05](#exp-05--drgania) | drgania płytek | drgania nie maskują osoby (6/6), ruch na nie nie reaguje; fałszywe alarmy nierozstrzygnięte | częściowo udany |

---

## Pilot 01 — tor danych przy 200 pkt/s

`2026-12-02_0143_EXP-pilot-01_tordanych` · 4,6 min · 3 próby `stand` w P1 · [raport](../analysis/2026-12-02_0143_EXP-pilot-01_tordanych/summary.md)

**Cel:** sprawdzić nagrywanie sesji i tor danych na płytkach przy firmware nadającym 200 pkt/s.

**Wynik:**

| | |
|---|---|
| Efektywny packet rate | 164 pkt/s z 200 |
| Ramki odrzucone jako ponowienia | ~37/s |
| Liczone jako zgubione | ~44/s |
| Wykryte wejście | 3/3, alarm przy staniu 2/3 |
| Fałszywe alarmy | 0 w 2,2 min |

**Co poszło nie tak:** w nagraniu nie ma kalibracji, bo silnik był skalibrowany przed startem sesji. Dlatego nie
dało się sprawdzić zgodności odtworzenia z nagraniem na żywo. Od tej sesji kalibrujemy zawsze po starcie sesji.

**Wniosek:** przy 200 pkt/s ok. 18% ramek nie dociera do detektorów. 164 przyjęte i 37 odrzuconych daje ok. 200, więc
ramki docierają, ale najpewniej poprawne ramki z nierównym odstępem wpadają w okno ponowień (1,5 ms). Tego nie
sprawdziliśmy. Razem z zasadą fair play (packet rate możliwie niski) to argument, żeby zostać przy 50 pkt/s.

## Pilot 02 — tor danych przy 50 pkt/s

`2026-12-02_0159_EXP-pilot-02_tordanych` · 6,7 min · P0 ~1 min + 4 próby `stand` w P1 · [raport](../analysis/2026-12-02_0159_EXP-pilot-02_tordanych/summary.md)

**Cel:** powtórzyć pilot po przeflashowaniu nadajnika na 50 pkt/s, tym razem z kalibracją w nagraniu.

**Wynik:**

| | |
|---|---|
| Efektywny packet rate | 49,8 pkt/s, straty ~1,4 ramki/s, maks. przerwa 200 ms |
| Wykryte wejście | 2/2 ocenianych prób, alarm przy staniu 2/2. Jedna próba nieoceniana: alarm trwał tuż przed wejściem |
| Czas reakcji | mediana 0,8 s |
| Fałszywe alarmy | 0 w 3,1 min (95%: < 59/h) |
| Separowalność obecności w P1 | d' 4,1, AUC 0,92 |
| Dryf | brak (wynik obecności 0,25 → 0,23) |
| Odtworzenie a nagranie na żywo | 3218/3218 ticków zgodnych |

Próba 2 była zakłócona (brak etykiet stania i wyjścia), więc ją pominęliśmy (`--exclude-trial 2`).

**Wniosek:** przy 50 pkt/s straty spadają z ~44 do ~1,4 ramki/s. Nagrywanie i odtwarzanie są zgodne co do ticka.

## EXP-01 (02:26) — nieudana: zablokowany alarm

`2026-12-02_0226_EXP-01_tordanych` · 10,4 min · 9 prób `stand` (P1, P2, P3 × 3, przeplatane) · [raport](../analysis/2026-12-02_0226_EXP-01_tordanych/summary.md)

**Cel:** czułość na pozycjach P1, P2 i P3. Plan zakładał P4 i P5 (rogi), zespół wybrał P2 i P3.

**Co się stało:**
- W 13. sekundzie po kalibracji, jeszcze przed pierwszą próbą, detektor ruchu wykrył ruch. Profil kanału zmienił się
  na stałe: wynik obecności wzrósł z ok. 0,4 do ok. 2.
- Alarm świecił bez przerwy do końca sesji, przez 94% czasu pustej strefy.
- Wszystkie 9 prób jest nieocenianych. Wcześniejsza wersja analizatora pokazała tu 9/9, bo liczyła tylko włączenia
  alarmu, a nie czas z alarmem. Po tej sesji analizator dostał kolumny „nieoceniane” i „czas z alarmem”.

**Przyczyna:**
- Najpewniej trwała zmiana otoczenia: przesunięty przedmiot albo płytka, ktoś stojący na stałe w pobliżu. RSSI po
  sesji było o 5–6 dB niższe niż w kalibracji.
- Detektor obecności dopasowuje profil pustej strefy do zmian otoczenia tylko wtedy, gdy uważa, że strefa jest pusta.
  Po trwałej zmianie uważa, że ktoś jest, więc przestaje się dopasowywać, a alarm się blokuje.

**Wnioski:**
1. Sygnał rozróżniał osobę od tła nawet tutaj (wynik obecności: pusto ~2,2, osoba 5–8). Detektor działał, zawiódł
   punkt odniesienia.
2. Procedura: po kalibracji sprawdzić, czy jest CZYSTO, zanim zaczną się próby.
3. Do zrobienia: ostrzeżenie „alarm trwa > 60 s bez próby, możliwa zmiana otoczenia, skalibruj ponownie”.

## EXP-01 (02:43) — czułość na pozycjach P1–P3

`2026-12-02_0243_EXP-01_tordanych` · 11,9 min · P0 ~1,6 min + 9 prób `stand` (P1, P2, P3 × 3, przeplatane) · [raport](../analysis/2026-12-02_0243_EXP-01_tordanych/summary.md)

**Cel:** powtórka EXP-01 z kalibracją sprawdzoną przed próbami.

**Wynik:**

| Pozycja | Wykryte wejście | Pokrycie stania (śr. / najgorsza) | Czas reakcji (mediana / maks.) | Wygaszenie (mediana) |
|---|---|---|---|---|
| P1 | 3/3 (44–100%) | 100% / 100% | 1,9 / 2,0 s | 8,3 s |
| P2 | 3/3 (44–100%) | **70% / 26%** | 3,7 / 3,9 s | 7,9 s (1 próba; w 2 alarm zgasł przed wyjściem) |
| P3 | 3/3 (44–100%) | 100% / 100% | 2,0 / 2,1 s | 8,4 s |

Pozostałe pomiary:

| | |
|---|---|
| Fałszywe alarmy | 1 włączenie (10 s alarmu z obecności w próbie P0) w 4,5 min pustej strefy; 4% czasu z alarmem |
| Separowalność obecności (d' / AUC) | P1 0,88 / 0,92, P2 0,18 / 0,85, P3 0,69 / 0,92 |
| Tor danych | 49,6 pkt/s, straty 1,7/s; jedna przerwa 1,1 s |
| Odtworzenie a nagranie na żywo | 6439/6439 ticków zgodnych |
| Czas potwierdzenia 1–5 s | bez wpływu na wykrycie (9/9); czas reakcji rośnie o tyle samo |

**Wnioski:**
1. **Wejście wykrywa zawsze detektor ruchu**, w ok. 2 s.
2. **P2 (przed nadajnikiem) to słaby punkt.** Stojąca osoba daje tam wynik obecności pod progiem. W próbie 6 alarm
   zgasł 12 s przed wyjściem, czyli system „zgubił” osobę stojącą w strefie. W scenariuszu przejazdu to obiekt
   zatrzymany przy jednej z płytek.
3. **Ogon alarmu po wyjściu trwa ok. 8 s** (ruch ~4 s ciszy + decyzja 3 s). Margines analizy podnieśliśmy przez to
   z 5 do 10 s.

## EXP-03 — fałszywe alarmy i dryf pustej strefy

`2026-12-02_0304_EXP-03_pusto15` · plan 15 min pustej strefy; analiza **10 min** po kalibracji (`--until-min 10`), bo końcówka była zakłócona · [raport](../analysis/2026-12-02_0304_EXP-03_pusto15/summary.md)

**Cel:** ile razy alarm włącza się sam w pustej strefie i czy profil pustej strefy dryfuje.

**Wynik:**

| Okno po kalibracji | Fałszywe alarmy | Na godzinę (95%) | Czas z alarmem | Czasy trwania |
|---|---|---|---|---|
| 10 min | **3** | 18 (4–53) | 5% | 10 s, 17 s, 5 s |
| 12 min | 4 | 20 (5–51) | 10% | + 43 s |

| Minuta po kalibracji | 0–4 | 4–6 | 6–9 | 9–12 |
|---|---|---|---|---|
| średni wynik obecności | 0,25–0,38 | 0,53 | 0,28–0,38 | 0,56–0,65 |
| RSSI | −72,6 dBm | −73,0 dBm | −72,8 dBm | −73,7 dBm |
| fałszywe alarmy | 0 | 2 | 0 | 2 |

- **Przyczyna alarmów:** wszystkie włączył detektor obecności (kanał „kształt”), przy wyniku tylko 1,13–1,39
  progu. Detektor ruchu ani razu nie przekroczył progu.
- **Tor danych:** w trakcie alarmów przerwy między ramkami nie przekraczały 47 ms, więc alarmów nie wywołały dziury
  w danych. Obcych ramek nie było.

**Strojenie offline** (pusta strefa z EXP-03, czułość z EXP-01 02:43):

| Czas potw. | Próg obecności | Fałszywe / 10 min | Wejścia | Pokrycie stania P1 / P2 / P3 | Czas reakcji |
|---|---|---|---|---|---|
| 1 s (obecny) | ×1,0 | 3 | 9/9 | 100 / 70 / 100% | 2,0 s |
| 2 s | ×1,0 | 2 | 9/9 | 100 / 70 / 100% | 3,0 s |
| 1 s | ×1,4 | 1 | 9/9 | 78 / 48 / 100% | 2,0 s |
| 5 s | ×1,2 | 1 | 8/9 | 67 / 50 / 100% | 6,1 s |

Żadne ustawienie nie daje zera fałszywych alarmów bez utraty osoby stojącej w P1 albo P2.

**Wnioski:**
1. **Kalibracja jest świeża ok. 4 minuty.** Przed demo kalibrujemy tuż przed pokazem.
2. **Przyczyną jest dryf profilu, nie próg.** Dryf w 10 minut podnosi tło do ok. 0,6 progu. To mniej niż osoba w P1
   i P3 (1,1–2,1), ale tyle, ile daje osoba stojąca w P2 (0,6–0,8).
3. **Do zrobienia:** szybsze doganianie dryfu przez profil pustej strefy albo okresowa ponowna kalibracja przy pustej
   strefie.
4. **Ograniczenie:** to tylko 3 zdarzenia, więc przedział jest szeroki. Na wiarygodną częstość potrzeba ≥ 30 min
   pustej strefy.

## EXP-02 — zakłócenie: ESP32 na naszym kanale, 10 pkt/s

`2026-12-02_0346_EXP-02_c10pps` · 15,2 min · P0 + 9 prób `stand` (P1, P2, P3 × 3) z zakłóceniem, potem P0 bez zakłócenia · [raport](../analysis/2026-12-02_0346_EXP-02_c10pps/summary.md)

**Cel:** czy obce ESP32 nadające na naszym kanale wywołuje fałszywe alarmy albo psuje wykrywanie. To ten test, który
zrobi jury.

**Przebieg:**
1. Kalibracja przy wyłączonej płytce C.
2. Płytka C (ok. 2 m od odbiornika, poza strefą) włączona na ok. 10 min: P0 przez 1,6 min i 9 prób.
3. Płytka C wyłączona, ponowna kalibracja i P0 bez zakłócenia (1,6 min).

W próbie 7 przypadkowo wyłączono uzbrojenie na 7 s. Te sekundy pominęliśmy przy pokryciu stania.

**Wynik:**

| Odcinek pustej strefy | Czas | Fałszywe alarmy | Obce ramki / s | Packet rate | Straty / s |
|---|---|---|---|---|---|
| bez zakłócenia | 3,8 min | 0 | 0–0,1 | 49,6–50,0 | 1,3–1,8 |
| **z płytką C 10 pkt/s** | **4,1 min** | **0** (95%: < 44/h) | **10,2** | **50,4** | **1,5** |

| Pozycja | Wykryte wejście | Pokrycie stania (śr. / najgorsza) | Czas reakcji (mediana) | Bez zakłócenia (EXP-01 02:43) |
|---|---|---|---|---|
| P1 | 3/3 | 100% / 100% | 1,8 s | 3/3, 100%, 1,9 s |
| P2 | 3/3 | 78% / 34% | 0,5 s | 3/3, 70% / 26%, 3,7 s |
| P3 | 3/3 | 100% / 100% | 1,3 s | 3/3, 100%, 2,0 s |

Wygaszenie alarmu po wyjściu: 8–10 s, tak jak bez zakłócenia.

**Wnioski:**
1. **Zakłócenie nie zmieniło ani fałszywych alarmów, ani czułości.** Płytka C dotarła do odbiornika (10,2 obcej
   ramki/s), ale firmware odbiornika wycina obce ramki, a nasze łącze nie straciło ramek.
2. **Słabość P2 zostaje** (próba 6: pokrycie 34%), więc wynika z położenia przy nadajniku, a nie z zakłócenia.
3. **Jedna kalibracja wystarczyła na ok. 11 min bez fałszywego alarmu.** To lepiej niż w EXP-03, ale to inna
   sesja i krótki czas pustej strefy.
4. **Nie zmierzyliśmy** zakłócenia 50 pkt/s ani hotspotu telefonu.

## EXP-05 — drgania

`2026-12-02_0414_EXP-05_drgania` · 13,2 min · P0 z drganiami nadajnika i odbiornika, potem 6 prób `stand` (P1, P2, P3 × 2) z drganiami odbiornika · [raport](../analysis/2026-12-02_0414_EXP-05_drgania/summary.md)

**Cel:** czy drgania (np. przejeżdżający pociąg) wywołują fałszywe alarmy albo zagłuszają obiekt w strefie.

**Przebieg:**
1. Kalibracja, potem w P0 35 s drgań podpory nadajnika i 34 s drgań podpory odbiornika.
2. Między epizodami osoba przeszła między płytkami i lekko przesunęła płytkę. Alarm się zablokował, tak jak w EXP-01
   02:26, więc była potrzebna ponowna kalibracja.
3. Potem już tylko drgania odbiornika, bo na nadajnik miały mniejszy wpływ. Drgania trwały od ok. 10 s przed wejściem
   do ok. 10–20 s po wyjściu.

**Wynik:**

| Okno | Alarm | Detektor ruchu (maks., próg 1) | Wynik obecności (śr. / maks.) |
|---|---|---|---|
| P0, bez drgań | 0% | 0,59 | 0,37 / 0,58 |
| P0, drgania nadajnika (35 s) | **0%** | 0,88 | 0,47 / 0,68 |
| P0, drgania odbiornika | nieoceniane: alarm był już zablokowany | — | — |
| drgania odbiornika, pusto przed wejściem (6 × 4–6 s) | 0% (poza przeniesionym alarmem z poprzedniej próby) | ≤ 0,98 | 0,56–0,81 |
| drgania odbiornika, pusto po wyjściu (+10 s) | 70–100% | ≤ 0,71 | 0,90–1,37 |

| | |
|---|---|
| Osoba stojąca przy drganiach odbiornika | pokrycie stania 100% we wszystkich 6 próbach (P1, P2, P3) |
| Wygaszenie po wyłączeniu drgań | 3–9 s w 3 próbach, 41 s w jednej; w ostatniej alarm nie zgasł do końca sesji (> 29 s) |

W raporcie z `pnpm analyze` 5 z 6 prób jest „nieocenianych”: alarm zapalał się 1–2 s przed klawiszem „wszedł”, gdy
osoba podchodziła do strefy, albo przechodził z poprzedniej próby. Pokrycie stania w tabeli liczyliśmy niezależnie
od tego.

**Wnioski:**
1. **Drgania nadajnika nie wpływają na wynik** (1 epizod).
2. **Drgania odbiornika nie zagłuszają osoby** (6/6) i ani razu nie uruchomiły detektora ruchu, więc nie wyglądają
   jak ruch człowieka.
3. **Nierozstrzygnięte: czy same drgania odbiornika wywołują fałszywy alarm obecności.** Po wyjściu osoby alarm
   często trzymał się, dopóki trwały drgania, ale naraz działały trzy przyczyny: osoba wywołująca drgania stała przy
   odbiorniku (ciało przy antenie samo podnosi wynik), płytka była już raz przesunięta, a po ok. 8 min od kalibracji
   doszedł dryf (RSSI −67,8 → −69,9 dBm).
4. **Wniosek o metodzie, na powtórkę:** telefon na wibracjach położony przy odbiorniku przed kalibracją, włączany
   zdalnie z odległości ≥ 3 m, 3 epizody po 30 s w ciągu 4 min od kalibracji, nikt nie podchodzi do płytek.

---

## Wnioski ogólne

| Kryterium | Co mamy | Czego brakuje |
|---|---|---|
| Skuteczność | wejście 9/9 w EXP-01 i 9/9 w EXP-02, czas reakcji ~2 s; stanie pewne w P1 i P3 | ewaluacja końcowa na nowych nagraniach w miejscu demo (≥ 20 prób, ≥ 30 min pustej strefy); progi stroiliśmy na tych samych sesjach |
| Fałszywe alarmy | 3 / 10 min (EXP-03); 0 w pierwszych 4 min po kalibracji | dłuższy pomiar; poprawka doganiania dryfu |
| Odporność | ESP32 10 pkt/s na naszym kanale: bez wpływu; drgania nadajnika: bez wpływu; drgania odbiornika nie maskują osoby | 50 pkt/s, hotspot telefonu, inne osoby w tle, czysty test fałszywych alarmów przy drganiach |
| Słabe punkty | P2 (przed nadajnikiem): utrata stojącej osoby; blokada alarmu po trwałej zmianie otoczenia | martwe pola z dala od łącza (P4, P5) nie zmierzone |

Liczby pochodzą z jednego miejsca (poza główną salą) i z małych prób (3 próby na pozycję). Wynik 3/3 to przedział
44–100%, więc podajemy zliczenia, a nie procenty.
