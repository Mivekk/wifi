# Praca z AI

## Podsumowanie

- **Narzędzie:** Claude Code w aplikacji desktop Claude (zakładka Code), model **Claude Opus 5.5** (`claude-opus-5-5`).
  Korzystaliśmy też z subagentów, wbudowanej przeglądarki do sprawdzania UI i osobnego worktree dla równoległej funkcji.
- **Cały zespół (4 osoby):** ok. **1,21 mld tokenów** i **ok. 460 USD** według cennika API (tabela niżej).
- **Laptop z płytkami (Mivekk), z którego pochodzi kod na `main`:** kilkanaście sesji od 2026-12-01 12:04, część z nich
  to kontynuacje po wyczerpaniu kontekstu. **3 411 wywołań modelu**, z czego 1 574 (46%) przez subagentów,
  **1,06 mld tokenów** (98% odczytanych z cache) i **365 USD**. 24 z 25 commitów na `main` sprzed 2026-12-02 07:00
  ma dopisek `Co-Authored-By: Claude Opus 5.5`.
- **Najwięcej dało AI** przy szerokim researchu i audycie z niezależną weryfikacją, przy firmware i przy narzędziach
  pomiarowych. **Najbardziej zawiodło** przy metrykach (dwa razy zawyżone wyniki) i przy sprzątaniu po sobie.

## Jak pracowaliśmy

- **Zasady oceniania jako stały kontekst.** [`CLAUDE.md`](../CLAUDE.md) zawiera warunki konieczne, punktację, zasady
  licencji i fair play. Dzięki temu AI samo pilnowało niskiego packet rate, odrzucało projekty bez licencji i dopisywało
  eksperymenty do dziennika.
- **Subagenci do researchu.** Kilka niezależnych wątków naraz: przegląd algorytmów open source, kierunki badań
  na nagraniu z etykietami, analiza kodu RuView.
- **Niezależny weryfikator.** Wnioski z audytu danych i przeglądu kodu sprawdzał osobny agent, który nie widział
  rozumowania autora. Do raportu trafiało tylko to, co weryfikacja potwierdziła.
- **Sprawdzanie na sprzęcie i w przeglądarce.** Polecenia na płytkach (esptool, odczyt portu), podgląd dashboardu
  we wbudowanej przeglądarce i odtwarzanie nagrań przez prawdziwy silnik.
- **Ślad w repozytorium.** Dopisek co-autora w commitach, dziennik eksperymentów pisany na bieżąco, ten plik.

## Zużycie tokenów i koszt

### Cały zespół

Stan na 2026-12-02, ok. 07:15–07:25. Pozostałe osoby podały liczby ze swoich podsumowań zużycia.

| Osoba | Wejście poza cache | Wyjście | Zapis do cache | Odczyt z cache | Razem tokenów | Koszt wg cennika API |
|---|---:|---:|---:|---:|---:|---:|
| Mivekk (laptop z płytkami) | 7 168 | 3 864 656 | 12 827 098 | 1 041 450 396 | 1 058 149 318 | 365,10 USD |
| janek | 830 | 656 238 | 2 124 513 | 87 018 498 | 89 800 079 | ok. 44 USD |
| Montas | — | — | — | — | ok. 45 mln | ok. 35 USD |
| NUREK | 336 | 261 900 | 825 171 | 17 624 006 | 18 711 413 | ok. 13–15 USD¹ |
| **Razem** | | | | | **ok. 1,21 mld** | **ok. 460 USD** |

¹ NUREK podał tylko tokeny. Koszt to szacunek przy cenach Claude Opus 5.5: 13 USD, gdy cały zapis do cache ma
TTL 5 min, albo 15 USD przy TTL 1 h. Tą samą metodą liczby janka dają 41–48 USD, zgodnie z jego ok. 44 USD.

### Laptop z płytkami (szczegóły)

Zakres: wszystkie sesje Claude Code w tym projekcie, razem z subagentami.

| Rodzaj | Tokeny | Cena za 1 mln (Opus 5.5) | Koszt |
|---|---:|---:|---:|
| Wejście poza cache | 7 168 | 4 USD | 0,03 USD |
| Wyjście | 3 864 656 | 20 USD | 77,29 USD |
| Zapis do cache, TTL 5 min | 7 710 564 | 5 USD | 38,55 USD |
| Zapis do cache, TTL 1 h | 5 116 534 | 8 USD | 40,93 USD |
| Odczyt z cache | 1 041 450 396 | 0,20 USD | 208,29 USD |
| **Razem** | **1 058 149 318** | | **365,10 USD** |

Według dni (UTC): 2026-12-01 ok. 282 USD, 2026-12-02 do rana ok. 83 USD.

**Metoda.** Zapisy sesji Claude Code (`~/.claude/projects/-home-mivekk-wifi*/**/*.jsonl`, razem z plikami subagentów).
Bierzemy wpisy `type=assistant` z polem `message.usage` i usuwamy duplikaty po parze (`message.id`, `requestId`),
bo sesje kontynuowane kopiują wcześniejsze wiadomości. Sumujemy `input_tokens`, `output_tokens`,
`cache_read_input_tokens` i `cache_creation_input_tokens`, a zapis do cache dzielimy według
`cache_creation.ephemeral_5m/1h_input_tokens`. To koszt według publicznego cennika API. Faktyczny koszt zależy
od planu, z którego korzysta zespół.

## Gdzie AI pomogło

1. **Środowisko i pierwsze CSI w ok. pół godziny.** AI zainstalowało ESP-IDF v4.3 na Pythonie 3.9 z `uv`, bo na
   Ubuntu 24.04 nie było sudo ani deadsnakes. Rozwiązało dwa konflikty zależności (`setuptools<70`,
   `Flask-Compress<1.15`), wybrało kanał 13 po skanie sieci i wgrało obie płytki. Polecenia są w README (sekcja 3.1).
2. **Audyt jakości danych, który zmienił firmware.** Subagenci przeanalizowali surowe nagrania, a niezależna
   weryfikacja potwierdziła mieszankę trybów PHY (HT40 i 28% ramek legacy, z udziałem zależnym od pozycji osoby).
   Patch firmware był sprawdzony z nagłówkami ESP-IDF v4.3 przed wgraniem. Po wgraniu: 100% ramek w jednym trybie,
   SNR z ok. 29 do ok. 43 dB, szum ramki z 4–24% do 2,5–3,8% ([experiments.md](experiments.md), „Firmware: 20 MHz
   i stała prędkość nadawania”).
3. **Przegląd kodu z weryfikacją.** 30 znalezisk, z czego 29 potwierdzili niezależni weryfikatorzy. Poprawki objęły
   m.in. fałszywy „spokój” w UI przy utracie danych, wiszącą kalibrację bez danych i serwer dostępny poza localhost
   ([experiments.md](experiments.md), „Przegląd kodu”).
4. **Research algorytmów z odsiewem licencji.** Subagent przejrzał esp-csi, rejestr komponentów ESP i GitHub.
   Odrzucił projekty bez licencji i binarne, a esp-radar (Apache-2.0) i RuView Radar Lite (MIT) przeniósł z opisem
   zmian w nagłówkach. ESPectre (GPL-3.0) działa w osobnym procesie, tylko lokalnie, żeby kod GPL nie trafił do repo.
5. **Badanie z odłożoną walidacją.** Synteza sześciu kierunków badań: parametry wybierane na rundzie 1 według reguły
   zapisanej przed uruchomieniem, runda 2 tylko jako sprawdzian. Gdy runda 2 wskazała inny wariant, wyboru nie
   zmieniliśmy, żeby nie dopasować się do danych testowych.
6. **Narzędzia pomiarowe.** Nagrywanie sesji z etykietami, odtwarzanie offline zgodne z decyzjami na żywo co do
   ticka (np. 6439/6439), przedziały Wilsona, d', AUC i raporty `pnpm analyze` dla każdej sesji.
7. **Alternatywa w jednej sesji.** Na polecenie „stwórz alternatywne rozwiązanie, nie patrząc na to, co jest”
   powstał w ok. godzinę projekt z RuView: 3 subagenci przeanalizowali kod RuView, a efektem był firmware z beaconami
   HMAC i ochroną przed powtórzeniem ramek, symulator i bramka. Działał tylko na symulatorze i nie wszedł do
   zgłoszenia, ale pokazał, jak szybko da się sprawdzić inny kierunek.
8. **Crosscheck punktacji (2026-12-02).** AI sprawdziło repozytorium według kryteriów oceny. Wykryło brak głównego
   README i licencji, sprzeczność packet rate w dokumentacji i hasło sieci w repo, a liczby z tego pliku policzyło
   z zapisów sesji.

## Gdzie AI zawiodło

1. **Zawyżona metryka „wykrytych dojść”.** Zestaw testowy liczył alarm trwający jeszcze z wcześniejszego ruchu.
   Raportowane 67–83%, uczciwie 5/12 i 4/12 ([experiments.md](experiments.md), „Korekta: »wykryte dojścia« były zawyżone”).
2. **Analizator, który nie widział zablokowanego alarmu.** W sesji EXP-01 (02:26) pokazał 9/9 wykrytych wejść,
   bo liczył tylko włączenia alarmu, a alarm świecił bez przerwy przez 94% czasu. Od tej pory analizator liczy
   „czas z alarmem” i oznacza próby nieoceniane ([wyniki-eksperymentow.md](wyniki-eksperymentow.md)).
3. **Twierdzenia bez pokrycia w pierwszej wersji audytu.** Weryfikacja nie odtworzyła m.in. „35 ramek z zerowymi
   podnośnymi” (znalazła 0), poprawiła liczbę zaszumionych podnośnych z 15 na 17 i stratę radiową z 0% na ok. 0,1%.
   Cztery przyczyny były podane jak fakty, choć to hipotezy ([experiments.md](experiments.md), „Korekty do
   wcześniejszych twierdzeń”).
4. **Dokumenty odsyłające do plików, których nie ma.** AI wpisało do dokumentacji ścieżki do swojego tymczasowego
   katalogu roboczego (`/tmp/claude-1000/...`: patche, skrypt weryfikacji). Poprawione 2026-12-02.
5. **Brak sprzątania po sobie.** Symulator z porzuconej alternatywy i kontener Docker z serwerem RuView działały
   ok. 10 godzin po zakończeniu sesji. Symulator zużywał ok. 21% CPU laptopa, na którym dashboard czytał port
   szeregowy. Proces, kontener i katalog alternatywy usunęliśmy 2026-12-02. Zainstalowane dla niej ESP-IDF v5.4.5
   (`~/esp/esp-idf-v5.4.5`) nadal jest na dysku.
6. **Sprzeczna dokumentacja po zmianie decyzji.** Po przejściu z 200 na 50 pakietów/s README i `sdkconfig.sta` nadal
   podawały 200, choć wszystkie pomiary szły na 50. Poprawione 2026-12-02.
7. **Hasło sieci łącza w repozytorium.** Przy konfiguracji firmware AI wpisało hasło soft-AP do zatwierdzanego pliku
   `firmware/sdkconfig.common`. Od 2026-12-02 hasło jest w lokalnym `sdkconfig.secrets` poza gitem. W historii
   zostaje, więc pełna poprawka wymaga zmiany hasła i ponownego wgrania obu płytek.
8. **Wyczerpany kontekst.** Dwie długie sesje skończyły kontekst i były kontynuowane ze streszczenia. Szczegóły
   wcześniejszych ustaleń trzeba było potem odtwarzać z dziennika eksperymentów.
9. **Widok 3D: ciężka grafika i mylące zrzuty.** Szczegóły w dzienniku niżej. Pierwsze wersje cięły się na laptopie
   zespołu, zrzuty z ukrytego panelu przeglądarki pokazywały stare klatki, a AI dwa razy zrobiło więcej UI, niż było trzeba.

## Wnioski

1. **Research i audyt z niezależną weryfikacją to największy zysk.** Kilka wątków naraz, każdy sprawdzony osobno,
   w kilkadziesiąt minut. Pierwsze wersje twierdzeń bywają jednak błędne (punkt 3 wyżej), więc weryfikator jest
   konieczny, a nie opcjonalny.
2. **Kod ewaluacji pisany przez AI trzeba sprawdzać na surowych danych.** Oba zawyżone wyniki wyszły dopiero przy
   patrzeniu na przebieg sesji. Dlatego decyzję odtwarzamy z nagrania co do ticka, a analizator raportuje też
   „czas z alarmem”.
3. **AI robi więcej, niż trzeba.** Przy UI na demo trzeba prosić o minimum albo zaczynać od najprostszej wersji.
4. **AI nie sprząta po sobie.** Przed oddaniem trzeba przejrzeć dokumentację pod kątem lokalnych ścieżek
   i sprawdzić procesy (`ps`, `docker ps`) po porzuconych eksperymentach.
5. **Kontekst projektu w `CLAUDE.md` działa.** AI samo pilnowało fair play, licencji i dziennika eksperymentów,
   bez przypominania w każdej sesji.
6. **Koszt to głównie skala, a nie cena tokena.** Na laptopie z płytkami 98% tokenów to tani odczyt z cache. Mimo to
   przez ok. 20 godzin cały zespół zużył ok. 1,21 mld tokenów, czyli ok. 460 USD według cennika API. Ok. 80% kosztu
   przypada na laptop, z którego pochodzi kod na `main`.

## Dziennik szczegółowy

| Data | Narzędzie | Zadanie | Pomogło | Zawiodło / uwagi |
|---|---|---|---|---|
| 2026-12-02 | Claude Code (Opus 5.5) + wbudowana przeglądarka aplikacji desktop | Alternatywny dashboard 3D (`/3d`, three.js): kule TX/RX, 52 nici podnośnych w strefie Fresnela (drgania = ruch, wybrzuszenie = obecność), niebieski „sieciowy” model człowieka w miejscu estymaty z lustrami, symulacja `/3d?sim` | Model człowieka wygenerowany proceduralnie (zero plików i licencji modeli); sprawdzenie na nagranej sesji EXP-01 odtworzonej przez prawdziwy silnik (osobna kopia podglądu, bo dwa `next dev` w jednym katalogu się blokują) i na scenariuszu syntetycznym; pomiary kosztu klatki na laptopie zespołu | Pierwsze wersje cięły się w przeglądarce użytkownika: AI wybrało ciężki post-processing (poświata UnrealBloom, MSAA 4× na buforze HalfFloat, bufor ×2 na HiDPI) bez pomiaru na docelowym sprzęcie; poprawione po dwóch zgłoszeniach (render wprost na płótno, budżet pikseli, adaptacja jakości, licznik fps). Fałszywe tropy przy weryfikacji: ucięta sylwetka wynikała z ukrytego panelu przeglądarki (stoi `requestAnimationFrame`), a pomiar z `readPixels` po każdej klatce zawyżał czas ~5× |
| 2026-12-02 | Claude Code (Opus 5.5) + wbudowana przeglądarka aplikacji desktop | Przejazd kolejowy w widoku 3D: tor, droga, dwie półrogatki po skosie z płytkami TX/RX na słupkach; mapa strefy obrócona wzdłuż przekątnej łącza, rogatki opuszczone przy alercie pociągu (`decision.armed`) | Wymiary typowego przejazdu i ruch prawostronny (która półrogatka zamyka który pas) bez dopytywania; sprawdzenie na tej samej nagranej sesji EXP-01 (po kalibracji „przejazd wolny”, po wejściu P1 „obiekt na przejeździe”) | Przy wyborze ujęcia kamery AI porównywało złe obrazy: zrzut ukrytego panelu przeglądarki pokazywał poprzednią klatkę, więc kolejne ujęcia były opisane cudzymi zrzutami; wyszło dopiero po odczycie pozycji kamery i odczekaniu przed zrzutem |
| 2026-12-02 | Claude Code (Opus 5.5) + wbudowana przeglądarka aplikacji desktop | Uproszczenie widoku 3D na prośbę zespołu: sylwetka za przełącznikiem, łącze jako jedna płaska linia w kolorze stanu zamiast wiązki 52 nici, elipsoidy, paczek i fal; alert u góry (sygnalizator przejazdowy, znak ostrzegawczy, podpis), gdy linia jest czerwona | Jedna funkcja stanu łącza dla linii i alertu, więc nie mogą się rozjechać; usunięcie ~500 linii efektów zamiast ich wyłączania | Wcześniejsze efekty (nici, fale) AI dodało z własnej inicjatywy i okazały się dla zespołu za ciężkie wizualnie: prośba o „płaską, jednolitą” linię je cofnęła |
| 2026-12-02 | Claude Code (Opus 5.5) | Odchudzenie alertu: same migające lampy i napis „WYKRYTO PRZEKROCZENIE”, bez karty, znaku i szczegółów | Szybka zmiana w jednym komponencie | AI znów zrobiło więcej, niż trzeba (karta z ramką, znak A-30, powód i miejsce) — zespół wolał samą grafikę świateł; wniosek: przy UI na demo pytać o minimum albo zaczynać od najprostszej wersji |
| 2026-12-02 | Claude Code (Opus 5.5) | Crosscheck kryteriów „Kod, dokumentacja, licencje” i „Praca z AI”, potem poprawki: główne README, LICENSE, pełna lista licencji (z zależnościami pośrednimi), hasło sieci poza repo, packet rate w dokumentacji, ten plik, usunięcie porzuconej alternatywy z RuView | Audyt licencji całego drzewa (`pnpm licenses list`, `pnpm why`), polecenia instalacji ESP-IDF odtworzone z zapisu sesji zamiast z pamięci, zmiana w `build_flash.sh` sprawdzona buildem obu ról | Liczby tokenów sprzed tej sesji były zaniżone (wcześniej podawaliśmy tylko „kontekst sesji ~460 tys. tokenów”); po porzuconej alternatywie trzeba było zatrzymać procesy i kontener |
