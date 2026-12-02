# Dziennik eksperymentów

## 2026-12-01 — Setup odbiornika (active_ap)
- **Cel:** uruchomić ESP32-CSI-Tool zgodnie z instrukcją organizatorów.
- **Środowisko:** Ubuntu 24.04, ESP-IDF v4.3, Python 3.9.25 (z `uv`, bo brak sudo/deadsnakes).
- **Wybór kanału:** skan `nmcli dev wifi list` — kanały 1, 6 i 11 zatłoczone (wiele AP i hotspotów).
  Wybrany kanał **13** (najdalej od kanału 1, tylko częściowo nakłada się na 11).
  `ESP_70AD41` na kanale 1 to była nasza płytka z fabrycznym firmware, nie obcy nadajnik.
- **Konfiguracja:** `firmware/sdkconfig.*` — CSI włączone, UART 921600, FreeRTOS 1000 Hz, nadajnik 50 pkt/s.
- **Problemy przy instalacji (bez sudo):**
  - venv z `uv` nie ma setuptools → brak `pkg_resources`, `export.sh` się wywala. Fix: `pip install "setuptools<70"`.
  - Nowy Flask-Compress zależy od `backports.zstd`, którego stary `pkg_resources` nie rozpoznaje → IDF zgłasza niespełnione `gdbgui`. Fix: `pip install "Flask-Compress<1.15"`.
  - `export.sh` nie działa pod `set -u` w skrypcie bash.
  - CMake 3.28 z systemu działał bez poprawki mbedtls z p. 4.4 instrukcji (IDF używa własnego cmake z idf_tools).
- **Wynik:** odbiornik startuje, SoftAP `MIVEKK_CSI` na kanale 13, wypisuje nagłówek CSV CSI. Bez nadajnika 0 linii `CSI_DATA` w 8 s (oczekiwane).

## 2026-12-01 — Pierwszy odbiór CSI (para AP + STA)
- **Setup:** odbiornik `active_ap` na `/dev/ttyUSB0` (port laptopa), nadajnik `active_sta` (MAC 1C:8F:57:3B:5F:B8) na `/dev/ttyUSB1` przez HP Thunderbolt Dock G4, płytki obok siebie na biurku.
- **Wynik:** 603 linie `CSI_DATA` w 12 s ≈ **50,2 pkt/s**, czyli tyle, ile ustawiony packet rate (brak strat na serialu przy 921600 baud). RSSI ≈ −68 dBm, noise floor −95 dBm, kanał 13, ramki LLTF, 128 wartości (64 podnośne × I/Q).
- **Problem:** dock Thunderbolt dwukrotnie rozłączył się sam (`USB3 tunnel creation failed`), razem z płytką. Flashowanie przez dock wykonane przy 115200 baud (48 s). Wniosek: odbiornik trzymać w porcie laptopa, nie w docku, bo zrywanie seriala w trakcie demo byłoby krytyczne.

## 2026-12-01 — Kolejność podnośnych w buforze CSI (błąd w założeniu)
- **Hipoteza:** wg dokumentacji ESP-IDF bufor LLTF ma kolejność 0..31, -32..-1 (DC na 0, pasmo ochronne na 27..37).
- **Pomiar:** średnia amplituda per indeks ze 100 ramek → zera na indeksach **2..5 i 59..63**, a nie 27..37. Pierwsze 2 pary to śmieci.
- **Wniosek:** u nas bufor jest ułożony jako -32..31 (AP raportuje `secondary_channel=2`, czyli „below”). Użyteczne podnośne: 6..31 i 33..58.
  Przy złym mapowaniu wycinaliśmy 10 dobrych podnośnych i liczyliśmy 10 zerowych, co psuło normalizację.
- **Efekt poprawki:** wskaźnik ruchu w spoczynku spadł z ~0,20 do ~0,075, więc separacja spoczynek/ruch jest lepsza.
- **Do sprawdzenia:** `secondary_channel=2` sugeruje, że softAP działa w trybie HT40 (kanały 9–13). Ze względu na fair play warto wymusić HT20 w firmware.

## 2026-12-01 — Słaba detekcja, zwłaszcza przy nadajniku (detektor v2)
- **Obserwacja:** ruch blisko nadajnika prawie nie zmienia wskaźnika v1 (std znormalizowanej amplitudy w oknie 1 s).
- **Pomiar (20 s spoczynku, surowy zrzut z portu):**
  - Szum w spoczynku jest prawie biały: odchylenie podnośnej 0,0555, z czego 0,0531 to szum z ramki na ramkę.
    Wskaźnik v1 mierzył więc głównie szum, a słaby sygnał (np. ruch obok nadajnika) w nim ginął.
  - **Mieszanka typów ramek** od nadajnika: 96% HT40 (`sig_mode=1`, 40 MHz, MCS 1–3), 4% legacy 20 MHz.
    Legacy ma RSSI wyższe o ~6 dB i inny profil (śr. |Δ| 0,031, max 0,111). Proporcja zmienia się w czasie:
    chwilę później na żywo 18 HT40/s vs 31 legacy/s. Odrzucanie jednego typu wyrzucałoby więc większość danych.
  - **Nadajnik nadaje w HT40, czyli zajmuje kanały 9–13.** Ze względu na fair play do zmiany w firmware (HT20 + stała prędkość).
- **Zmiany w detektorze v2** (`dashboard/lib/csi/detector.ts`):
  1. odejmowanie średniego profilu i RSSI osobno dla każdego typu ramki,
  2. uśrednianie bloków po 5 ramek (10 Hz), bo ruch człowieka jest wolny, a szum biały,
  3. cecha = energia 2 składowych głównych (PCA) okna 2 s: ruch zmienia podnośne w skorelowany sposób, szum nie,
  4. drugi kanał: zmienność RSSI (normalizacja amplitudy usuwa zmiany mocy, np. od ciała przy antenie),
  5. próg = max(mediana + 8·MAD, 1,5·mediana) z kalibracji, alarm z histerezą (2 bloki wejście, 1 s wyjście).
- **Narzędzia:** test z instrukcjami w dashboardzie (nagranie z etykietami do `data/recordings/*.jsonl`)
  i `pnpm eval <nagranie>`, który odtwarza nagranie przez warianty detektora (ten sam kod co na żywo).
- **Wstępny wynik** (próbne nagranie bez celowego ruchu, sprawdzenie mechaniki): mediana wyniku w spoczynku
  v1 0,50 · PCA+RSSI bez odejmowania profilu typu 0,59 · z odejmowaniem 0,36.
  Wniosek: przełączanie typów ramek zawyżało szczególnie kanał RSSI (6 dB różnicy między typami).
- **Hipoteza fizyczna do sprawdzenia:** strefa Fresnela jest najwęższa przy samych płytkach, więc ruch obok nadajnika
  (poza linią nadajnik–odbiornik) słabo zmienia kanał. Do tego przy płytkach blisko siebie dominuje ścieżka bezpośrednia.
- **Następny krok:** pełny test z ruchem przy rozstawionych płytkach (2–4 m), porównanie wariantów z `pnpm eval`.

## 2026-12-01 — Obecność (statyka) i mapa strefy
- **Cel:** wykryć obiekt/osobę, która stoi nieruchomo między płytkami (detektor ruchu jej nie widzi),
  i pokazać z lotu ptaka, gdzie mniej więcej jest: bliżej nadajnika/odbiornika, po lewej/prawej.
- **Ograniczenie fizyczne:** jedno łącze nie lokalizuje wprost. W wolnej przestrzeni pozycje symetryczne względem linii
  nadajnik–odbiornik i względem jej środka dają te same długości ścieżek, a pasmo 20 MHz rozróżnia opóźnienia dopiero
  co ~15 m. **Wybór:** odciski w znanych punktach (kliknięcie na mapie, 5 s dojścia, 3 s stania) i ważenie 1/d⁴.
  Pomieszczenie (ściany, meble, charakterystyki anten) łamie symetrię, więc odciski da się rozróżnić.
  **Odrzucone:** lokalizacja z opóźnienia ścieżek (za małe pasmo) i z samego spadku RSSI (symetryczny,
  nie odróżnia strony nadajnika od odbiornika ani lewej od prawej).
- **Detektor:** profil z 1 s vs. profil pustej strefy (osobno dla typów ramek), odchyłki w jednostkach szumu z kalibracji (RMS z-score),
  drugi kanał to zmiana RSSI. Typy ramek z < 25 ramkami w kalibracji pomijamy (zbyt zaszumiony profil odniesienia).
- **Pomiar progu** (20 s spoczynku, `pnpm eval`): przy marginesie ×2 wynik w pustej strefie doszedł do 0,99 progu już 10 s
  po kalibracji (RSSI 0,99, kształt 0,89). Przy ×3 maksimum to 0,66, więc **wybrany margines ×3**.
- **Test syntetyczny** (prawdziwe ramki ze spoczynku + symulowana „osoba”: +25% amplitudy na 15 podnośnych i −2 dB
  albo −20% na 15 innych): obecność wykryta (wynik 1,75 i 1,54), pozycja dokładnie w nauczonych punktach,
  a bez „osoby” obecność gaśnie (0,26). **Jeszcze nie sprawdzone na prawdziwej osobie.**
- **Zmiana UI:** sekcja „Test detekcji” usunięta na prośbę użytkownika (kod został w historii, commit 15e182d).
  `pnpm eval` działa teraz na surowych zrzutach z portu, co przyda się do pomiarów fałszywych alarmów pod zakłóceniami.

## 2026-12-01 — Obecność v2: osoba stojąca nieruchomo „znika”
- **Obserwacja (użytkownik):** obecność często gaśnie, choć ktoś nadal stoi w strefie.
- **Hipotezy:** (1) nieruchoma osoba zmienia profil słabo, wynik krąży wokół progu i spada pod 0,8 → wyjście po 1 s;
  (2) RMS z 52 podnośnych rozmywa zmianę w szumie; (3) próg i szum liczone w próbie nie widzą dryfu.
- **Pomiar 1 (DCT, 20 s spoczynku):** kształt kanału ma 99% energii w 7 pierwszych współczynnikach DCT, szum jest
  rozłożony szerzej (w blokach 5 ramek 1,77× więcej energii w 12 pierwszych niż średnio) → obcięcie do 8 współczynników
  daje ~3,5× SNR (po energii). **Wybrane:** 8 współczynników.
- **Pomiar 2 (pierwsza wersja v2, próg w próbie):** pusta strefa miała obecność przez 79% czasu, bo kanał kształtu
  stał na 1,0–1,3 progu tuż po kalibracji i rósł z czasem. Przyczyna: szum i próg liczone względem profilu z tych samych
  danych (w próbie) nie zawierają dryfu kanału. **Poprawka:** kalibracja krzyżowa (połowa względem profilu drugiej połowy)
  → kształt w spoczynku 0,55–0,87 progu.
- **Pomiar 3:** kanał RSSI dochodził w spoczynku do 1,03 progu przez skoki o 1 dB (kwantyzacja) → próg mocy ≥ 2 dB
  (ciało na linii tłumi zwykle 3–10 dB).
- **Dodane:** kanał mikroruchu (PCA w oknie 6 s), kanał odcisku (bieżący profil dużo bliżej nauczonego punktu niż pustej
  strefy), doganianie dryfu przy pustej strefie (~30 s), histereza: wejście po 1 s > 1, wyjście po 3 s < 0,75
  (niżej nie: pusta strefa poza kalibracją ma medianę ~0,7 progu), kalibracja 15 s.
- **Wyniki** (`pnpm eval` na 20 s spoczynku, kalibracja 10 s): obecność w pustej strefie 0% czasu, mediana 0,66 progu,
  kwantyl 0,99 0,86 (v1: 0,55 / 0,99 przy marginesie ×2).
- **Test syntetyczny** (prawdziwe ramki ze spoczynku + symulowana osoba): silna statyka 100% czasu, słaba statyka
  (7% na 15 podnośnych) 86%, a po nauczeniu punktu 100% (kanał odcisku 6,4× próg). Pusta strefa 0%.
  **Porażka:** samo kołysanie ±2–3% bez zmiany profilu jest poniżej progu mikroruchu (0,58), czyli na poziomie pustej strefy.
- **Narzędzie:** czarna skrzynka (ostatnie 5 min CSI i zdarzeń, `POST /api/dump`) do analizy przypadków, gdy detekcja zawodzi.
- **Do sprawdzenia na prawdziwej osobie:** czułość mikroruchu, dryf w dłuższym czasie, wpływ ludzi poza strefą.

## 2026-12-01 — Ciągły podgląd pozycji, który uczy się z każdym punktem
- **Prośba:** mapa ma cały czas pokazywać, gdzie płytki „widzą” obiekt, i poprawiać się z każdą kalibracją.
- **Wybór:** zamiast kropki z ważenia 1/d⁴ rozkład prawdopodobieństwa na siatce 25×25 z procesu gaussowskiego
  (każdy z 8 współczynników DCT odchyłki = GP nad mapą, jądro RBF o skali 0,15 mapy). Założenie wstępne pochodzi
  z fizyki łącza: wariancja odchyłki duża przy linii nadajnik–odbiornik, pas najszerszy w połowie drogi.
  Bez punktów daje to symetryczny pas (zmierzona asymetria lewo–prawo: 0), co uczciwie pokazuje ograniczenie
  jednego łącza. Punkty łamią symetrię. **Odrzucone:** kropka bez rozkładu, bo przy symetrycznym rozkładzie skacze
  między lustrzanymi miejscami. Miejsce wskazujemy dopiero przy pewności ≥ 15% masy rozkładu w promieniu 0,12.
- **Krzywa uczenia:** przed dodaniem każdego punktu zapisujemy błąd przewidywania jego pozycji przez obecny model.
- **Test syntetyczny** (prawdziwe ramki ze spoczynku + „pomieszczenie”, w którym wpływ osoby zmienia się płynnie
  z pozycją i jest inny po lewej i po prawej): średni błąd w 4 nienauczonych miejscach względem odległości płytek
  wynosi 57% bez punktów, 18% po 3 punktach i 8% po 7. Krzywa uczenia: 49% → 26% → 35% → 73% → 28% → 18% → 16%
  (skok przy pierwszym punkcie w nowym rejonie mapy). Pusta strefa: brak obecności (0,54 progu).
  **Nie sprawdzone na prawdziwej osobie**: syntetyczne pomieszczenie zakłada gładką zmianę odcisku z pozycją.

## 2026-12-01 — Płytki ustawione krzyżowo (po przekątnej strefy)
- **Setup:** odbiornik w prawym górnym rogu strefy, nadajnik w lewym dolnym; łącze biegnie po przekątnej.
- **Zmiana:** geometria mapy (`dashboard/lib/csi/zone.ts`) uogólniona na dowolny kierunek łącza: położenie liczone jako rzut
  na linię nadajnik–odbiornik i odległość od niej. Pas czułości skaluje się z długością łącza (√L).
  „Lewo” i „prawo” nadal patrząc od nadajnika w stronę odbiornika (lewo = strona lewego górnego rogu).
- **Uwaga:** po przestawieniu płytek odciski i kalibracja z poprzedniego ustawienia są nieważne (nowe łącze = nowy kanał).

## 2026-12-01 — Obecność „nie działa”: winna kalibracja, nie detektor
- **Obserwacja (użytkownik):** ruch działa w miarę dobrze, obecność i pozycja źle.
- **Analiza czarnej skrzynki** (5 min, `POST /api/dump`): alarm ruchu włączał się wielokrotnie, a **obecność ani razu**.
  Odtworzenie tego samego zapisu z kalibracją na jego pierwszych 15 s dało odwrotnie: obecność i ruch cały czas.
  Wniosek: progi zależą od tego, co działo się podczas kalibracji. Kalibracja automatyczna przy starcie serwera
  wypadła przy przestawianiu płytek, a operator przy laptopie siedzi tuż przy odbiorniku.
- **Restarty odbiornika:** dwa w trakcie testu (zegar ESP32 się cofnął). Skok profilu przy pierwszym 0,126
  (90% zwykłych zmian w 3 s: 0,089), przy drugim 0,016. Restart nie zawsze zmienia profil, ale może.
- **Miara jakości kalibracji:** stosunek wariancji bloków 5 ramek do białego szumu z różnic kolejnych ramek.
  Spoczynek 1,24, okna z ruchem 1,80 / 2,99 / 5,30, niezależnie od ustawienia płytek i RSSI (bezwzględny poziom cechy ruchu
  odróżniał tylko silny ruch, a rozrzut p95/mediana wcale: 1,21 vs 1,28–1,50). **Próg ostrzeżenia: 1,6.**
- **Zmiany:** brak kalibracji automatycznej; przycisk z odliczaniem (5 s na odejście + 15 s pomiaru, sygnały dźwiękowe);
  ostrzeżenia po kalibracji z ruchem, po restarcie odbiornika i po przerwie w danych > 10 s.
- **Pierwsza kalibracja nową ścieżką** (na żywo, strefa w nieznanym stanie): ostrzeżenie 12,0× → potwierdza diagnozę.

## 2026-12-01 — Nagranie z etykietami, badanie wariantów, przegląd kodu i audyt jakości danych
- **Nagranie z etykietami** (9,4 min, czarna skrzynka): kalibracja, 30 s pustej strefy, 2 rundy × 6 punktów
  (5 s dojścia = ruch, 5 s stania = obecność w znanym miejscu), ~25 s pustej strefy na końcu. Runda 1 do strojenia,
  runda 2 do sprawdzenia. Zestaw testowy odtwarza nagranie przez detektory tak jak silnik na żywo.
- **Fizyka ustawienia** (z przebiegu sekunda po sekundzie): środek przekątnej, czyli linia nadajnik–odbiornik, prawie
  nic nie zmienia (RSSI bez zmian), a lewa krawędź (0,07; 0,55) daje −5 dB w obu rundach → dominuje odbicie,
  nie ścieżka bezpośrednia. „Pusta strefa” w hali nie jest cicha: tło daje wskaźniki ~1 progu.
- **Wyniki przed → po wdrożeniu (runda 2, dane nieużyte do strojenia):** ruch: alarm w pustej strefie 55% → 0%,
  wykryte dojścia 67% → 83%; obecność: fałszywa w pustej strefie 78% → 0%, AUC stanie vs pusto 0,36 → 0,88,
  wykryta pod koniec stania 67% → 67%; lokalizacja: mediana błędu 40% długości łącza bez zmian.
- **Wdrożone:** ruch: minimalny próg kanału RSSI 2,8 dB (było 0,3 dB), alarm gaśnie po 4 s poniżej 0,8 progu;
  obecność: decydują kształt, moc i nowy kanał MCS (wzrost trybu transmisji nadajnika ponad kalibrację),
  mikroruch i odciski tylko jako podgląd, doganianie dryfu bramkowane histerezą z samych kanałów CSI.
- **Odchylenia od syntezy (świadome):** synteza wybrała dla ruchu same ramki HT40; nie wdrożone, bo po planowanej
  zmianie firmware na stałą prędkość 6 Mbit/s ramek HT40 nie będzie. Wybrany wariant „wszystkie typy + 2,8 dB + 4 s”
  był najlepszy w rundzie 1 w swoim kierunku badań. Dla obecności wariant bez kanału odcisków (w rundzie 1 przegrał
  o 0,07 J, ale jako jedyny miał 0 fałszywych wykryć z odcisków; przegląd kodu potwierdził błąd bramkowania odcisków).

### Dziennik badań (synteza sześciu kierunków, każdy zweryfikowany niezależnie)
## Synteza wyników badań (2026-12-01, nagranie 9,4 min, wybór na rundzie 1, runda 2 = walidacja)

**Protokół.** Jedno nagranie: kalibracja 15 s, 2 okresy pustej strefy, 12×(dojście 5 s + stanie 5 s). Parametry wybierane wyłącznie na rundzie 1 (6 punktów + pusta #0), z regułą zapisaną przed uruchomieniem. Lokalizacja: leave-one-out po 6 odciskach rundy 1. Runda 2 tylko jako sprawdzian. Kopie detektorów z ustawieniami repo dają identyczne metryki jak kod repo (equiv.ts).

**Ruch: diagnoza.** Kanał RSSI (std w 2 s) powodował wszystkie fałszywe alarmy w pustej strefie: tło hali do 2,3 dB, chodzenie do 3,3 dB, a próg z kalibracji był niestabilny (maksimum różni się o 54% między połowami kalibracji). Kanał PCA kształtu w pustej strefie dochodzi do 0,9–1,2 progu. Ramki legacy20 nie są wygładzane przez PHY (2,6× większa wariancja szumu), a ich udział skacze od 0 do 80% przez rate control.

**Ruch: siatka 24 wariantów (runda 1, J1).** Bazowy 0,215. RSSI z progiem minimalnym 2,8 dB + podtrzymanie 4 s: 1,231. Tylko HT40: 1,154. Bez RSSI: 0,84–1,0. HT40 + podtrzymanie 40 bloków: 1,334, ale przy HT40 blok trwa 0,2 s, więc to 8 s, a holdOn 0,41–0,52 łamie limit ≤0,262. Poprawka na czas (20 bloków = 4 s) dała HT40 + RSSI 2,8 dB: **J1 1,238, AUC 0,647, 0 alarmów w pustej #0**. Runda 2: J -0,629 → **0,41**, alarm w pustej #1 0,545 → 0,363, 4,8 → 2,4 zdarzeń/min, wykrycia 0,667 → 0,833.

**Ruch: odrzucone.** Okno 4 s (przy HT40 dałoby 8 s; w samodzielnym teście nie uogólniało się). Mediana bloku zamiast średniej (remis J1, niższe AUC; zostaje jako opcjonalne utwardzenie na zakłócenia). DCT, wybielanie, filtry pasmowe, liczba składowych PCA (bez zysku). Hampel (tłumi prawdziwy ruch). Adaptacyjny próg CFAR (uczy się ruchu użytkownika). Wymaganie zgody kanałów (min, średnia geometryczna). Kanały łącza: strata pakietów, noise floor, AGC. Uwaga post hoc: sam próg RSSI 2,8 dB + 4 s na wszystkich typach ramek miał na rundzie 2 J 1,34, czyli lepiej niż kombinacja. Nie zmieniamy wyboru, bo zdecydowałaby o tym runda 2.

**Obecność: diagnoza.** Kanał mikroruchu był najwyższy w pustej strefie i nie odróżniał stojącego człowieka od pustej hali. Kanał odcisku pasuje do dryfu kanału: przy odciskach rundy 1 wczytanych od razu po kalibracji daje 17% fałszywej obecności w pustej #0 (test „strict”, tylko dane rundy 1). Nowa cecha: MCS wybierane przez rate control nadajnika. W kalibracji i obu pustych okresach wynosi dokładnie 1,0, a przy osobie poza linią TX–RX rośnie do 1,6–1,8, powtarzalnie w obu rundach.

**Obecność: kandydaci (runda 1, J1 / J1_strict).** Bazowy 1,626 / 1,209. Bez mikroruchu 1,735 / 1,319. Bez mikroruchu + kanał MCS 2,142 / 1,760. Bez mikroruchu i bez odcisków + MCS 1,687 / 1,687 (jedyny z 0 fałszywych alarmów). Bez mikroruchu i bez odcisków 0,620. Wybór: **bez mikroruchu + MCS, a kanał MCS nie blokuje adaptacji dryfu**. Na rundzie 1 wersje z blokowaniem i bez niego są identyczne; wybraliśmy a priori, bo MCS nie mówi nic o skażeniu profilu CSI. Waga MCS w lokalizacji 0,5 z LOO: mediana 0,43 → 0,362. Runda 2: J -0,36 → **0,78**, AUC 0,359 → 0,64, stanie wykryte 6/6, fałszywa obecność w pustej #1 0,775 → 0,68, lokalizacja 0,402 → **0,352** długości łącza.

**Obecność: odrzucone.** Wersja „natywna”, w której MCS blokuje adaptację: post hoc na rundzie 2 detektor zawiesza się w stanie ON (100% pustej #1). Okno profilu 5 s + anchorRatio 0,35 (też zawieszenie). Różnicowe odciski. Odciski pustej strefy. Kanały strata pakietów, odstęp RSSI HT40 vs legacy, oddech 0,15–0,5 Hz. Automat zajętości. Strojenie progów, okien i adaptacji (zyski tylko przez latchowanie dojścia albo zależność od czasu od kalibracji). kNN i hiperparametry GP (żaden lepszy od zgadywania środka mapy, 0,36).

**Do decyzji zespołu.** Wyrzucić odciski z decyzji o obecności (zostają do lokalizacji). Przegrał regułę o 0,073 J1_strict, ale post hoc na rundzie 2 ma J 1,72 i 0% fałszywej obecności. Trzeba to potwierdzić na nowym nagraniu z pustą strefą po nauce punktów.

**Ograniczenie fizyczne.** Środek i prawy dolny róg są niewidoczne dla każdej cechy. Lokalizacja z jednym łączem jest lustrzana względem linii TX–RX. Dalej: trzecia płytka jako drugi odbiornik na prostopadłej osi, krótsze łącza na wysokości tułowia, pomiar ułożeń tym samym harnessem.

### Przegląd kodu
30 znalezisk, 29 potwierdzonych przez niezależnych weryfikatorów. Najważniejsze: progi ruchu różniły się 2–3×
między kalibracjami (rozrzut z ~6 niezależnych okien), kontrola kalibracji nie łapała ciągłego ruchu, obecność mogła
„zawisnąć”, fałszywy „spokój” w UI przy utracie danych, kalibracja bez danych wisiała. Poprawione: UI, blokady
kalibracji/uczenia, przerwanie kalibracji bez danych, licznik wyjścia z alarmu, reset po przerwie w danych,
walidacja pustych pól w parserze, MAC nadajnika w konfiguracji, serwer tylko na localhost, minimalna długość odcisku.
Do zrobienia: progi ruchu z nienakładających się okien, kontrola kalibracji względem poprzedniej dobrej kalibracji.

### Audyt jakości danych
## Raport jakości danych CSI (2026-12-01): audyt z niezależną weryfikacją

Raport obejmuje tylko twierdzenia, które druga weryfikacja potwierdziła [P] albo potwierdziła częściowo [CZ]. Nic w /home/mivekk/wifi, ~/ESP32-CSI-Tool ani ~/esp-idf-v4.3 nie zostało zmienione.

### 1. Podsumowanie: czy dane są „najwyższej jakości”?
**Nie są, ale da się to naprawić.** Surowy CSI jest czysty: nie ma przesterowań, znaczniki czasu są monotoniczne, parser nie przepuszcza śmieci. Jakość obniżają trzy rzeczy. Dwie z nich da się usunąć bez nowego sprzętu.

- **Tor szeregowy po stronie hosta [CZ].** W bieżących zrzutach jest około 1 przerwy na minutę, trwającej 0,3–1,9 s. Zawsze towarzyszą jej śmieciowe fragmenty linii (5–13 KB, powtórzone 64‑bajtowe pakiety USB). Dostarczalność spada z czasem: 99,9% → 99,1% → 98,1%. Utrata przez radio to około 0,1%, czyli prawie cała strata powstaje na hoście. Prawdopodobna przyczyna to przestoje pętli zdarzeń w `next dev`: RSS rośnie z 635 do ok. 1270 MB w 17 min, a bufor tty mieści tylko ~200 ms danych. Powiązanie przestojów z przerwami pochodzi z próbkowania na żywo i nie da się go odtworzyć offline. Dashboard liczy tylko 5–8 odrzuceń, choć realnie śmieciowych linii jest 429–849 na 10 min.
- **Mieszanka trybów PHY [P].** Domyślnie łącze działa w HT40, więc zajmuje kanały 9–13 (problem fair play). Ramki to HT40 MCS0–7 (71,5%) przeplatane legacy 6 Mbit/s 20 MHz (28,5%). Typ ramki zmienia się 13,7 razy na sekundę, a udział legacy waha się od 0 do 53% w oknach 30 s. Udział zależy od RSSI (r = 0,85) i od pozycji osoby: przy kalibracji 0,49, przy „hold/go” ~0,6–0,65. Ramki legacy mają RSSI wyższe o +5 dB i są głośniejsze: biały szum 0,130 wobec 0,077–0,084. Przy słabszym łączu (~-68 dBm) około połowy ramek to legacy.
- **Zaszumione podnośne przy dolnej krawędzi [P].** 17 z 52 podnośnych (pary bufora 6..20 oraz 57, 58) niesie 74–83% mocy szumu, a ten szum jest skorelowany: górna wartość własna to ~10% wariancji, przy 1,9% dla szumu niezależnego. Bez nich szum na ramkę spada z 0,077 do 0,048 (HT40) i z 0,130 do 0,066 (legacy). Przyczyna, czyli bliskość LO w HT40‑below albo nakładanie na kanał 11, to hipoteza.

**Kluczowe liczby z nagrania etykietowanego (562,7 s, 27 443 ramek z TX):**
- Odbiór 48,77 fps, utrata 2,7% (1,97% bez 4,17 s przerwy na przestawienie płytki).
- 260 przerw >40 ms, 12 >100 ms.
- RSSI -65 ± 5 dBm, szum tła -95 dBm, SNR mediana 29 dB.
- 0 wartości przesterowanych, maksymalne |v| = 119.
- 0 uszkodzonych linii.
- Przy punkcie (0,07; 0,55), gdzie osoba zasłania LOS, odbiór spada do 37–42 fps [P].

W nowszym ustawieniu płytek (RSSI ok. -61 dBm, SNR 34 dB) jest ~95–99% HT40, a strata radiowa wynosi ~0,1% [P].

**Wpływ na detekcję:**
- Mieszanka typów przesuwa podłogę szumu cechy PCA o +42% (wszystkie podnośne) albo +65% (czyste). To wynik emulacji, którego weryfikacja nie odtworzyła.
- Próg skalibrowany przy 53% legacy jest więc za wysoki dla okresów bogatych w HT40, co daje przeoczenia. W odwrotnej sytuacji pojawiają się fałszywe alarmy.
- Statyczny test obecności poprawia się z AUC 0,643 do 0,683, gdy używa się tylko czystych podnośnych.

### 2. Lista działań według priorytetu
1. **Czytanie portu szeregowego poza głównym wątkiem Next.js [CZ].**
   - Gdzie: `dashboard/lib/csi/engine.ts connect()`. Albo worker_threads z przesyłaniem linii paczkami, albo osobny proces‑most, który przekazuje dane przez gniazdo UNIX.
   - Na demo uruchomić `next build && next start` zamiast `next dev` i zrestartować serwer tuż przed pokazem.
   - Efekt: znikają przerwy 0,3–1,9 s, czyli opóźnione alarmy i okna sklejone przez skok czasu.
   - Ryzyko: niskie. Nie wymaga flashowania.
2. **Firmware: HT20 na obu płytkach, stała szybkość 6 Mbit/s na nadajniku, TX A‑MPDU wyłączone, razem z poprawką parse.ts [P].**
   - Kolejność: flash STA i AP, wdrożenie parse.ts, rekalibracja. Wszystko w jednym kroku.
   - Efekt: jeden typ ramki i jedna moc TX, zniknie offset RSSI 5 dB i dryf bazy kalibracji. Łącze zajmie 20 MHz (2462–2482 MHz), co rozwiązuje kwestię fair play. Prawdopodobnie zmniejszy się też szum na krawędzi pasma (do sprawdzenia).
   - Ryzyko: `esp_wifi_internal_set_fix_rate` to API wewnętrzne. Na przypiętym v4.3 działa, a wynik wywołania jest wypisywany. Ramka 6M trwa 136 µs zamiast ~60 µs, w zamian daje ok. 5 dB marginesu SINR. Fallback to 12M albo MCS0_LGI. **Nie wolno ustawiać 6M, jeśli AP zostaje w HT40.** Bez nowego parse.ts po zmianie dashboard po cichu czytałby zera z pasma ochronnego.
   - Weryfikacja: pierwszy zrzut po flashu przepuścić przez `verify_capture.py`. Oczekiwane: rate=11, sig_mode=0, cwb=0, secondary_channel=0, zera na indeksie 0 i 27..37, okres 20,000 ms.
   - Wymaga flashowania (obie płytki).
3. **Do czasu reflasha: tylko czyste podnośne w cechach detekcji [P].**
   - Pary 21..31 i 33..56 (35 podnośnych), albo wagi 1/σ z kalibracji. Wszystkie 52 zostają do wizualizacji.
   - Gdzie: `lib/csi/detector.ts` (wejście PCA), `lib/csi/presence.ts` (DCT/kształt).
   - Efekt: podłoga szumu PCA niższa o ~40%, AUC obecności z 0,643 do 0,683.
   - Ryzyko: niskie, trzeba rekalibrować. Nie wymaga flashowania.
4. **Monitorowanie mieszanki ramek do czasu reflasha [P].** W dashboardzie śledzić udział legacy i RSSI względem kalibracji. Przy zmianie udziału o ponad ~0,2 ostrzec albo rekalibrować. Pomogą też osobne progi lub wagi dla każdego typu ramki. Nie wymaga flashowania.
5. **Filtr MAC w `_wifi_csi_cb` [P]** (część patcha). Obce ramki są tylko liczone, a co sekundę wypisywana jest linia `CSI_FOREIGN_DROPPED,n`. Ta liczba jest kumulatywna i pojawia się dopiero przy naszej ramce. Efekt: odporność na test jury „dodatkowe ESP32 na naszym kanale”, bo linia ~470 B zajmuje ~5,1 ms UART w zadaniu Wi‑Fi, a limit to ~196 linii/s. Wymaga flashowania AP.
6. **Gniazdo UDP 2223 na AP, które odbiera i odrzuca pakiety [P]** (część patcha). Dziś lwIP odpowiada na każdy pakiet ICMP port‑unreachable, czyli ~50 dodatkowych ramek/s w eterze. Efekt: o połowę mniej naszych ramek danych (fair play, mniej rywalizacji o kanał). Wymaga flashowania AP.
7. **`CONFIG_ESP32_REDUCE_PHY_TX_POWER=n` i zasilanie płytek z bezpośredniego portu USB, nie przez dock [P].** Po resecie brownout moc TX spada po cichu do 13 dBm, a firmware wypisze teraz przyczynę resetu. Związek z obserwowanym spadkiem RSSI o 7–10 dB jest niepotwierdzony. Wymaga flashowania. Ryzyko: płytka ze słabym zasilaniem może wpadać w brownout ponownie, więc trzeba naprawić zasilanie.
8. **Statystyki zdrowia łącza w Tick i UI [CZ].**
   - Liczyć każdą nieparsowalną linię (nie tylko te z `CSI_DATA`), serie śmieci oraz ramki utracone według `local_timestamp`: round(dt/20 ms) − 1, gdy dt > 45 ms.
   - Gdzie: `engine.ts onLine()/flush()`. Wyniki wpisywać do experiments.md jako zmierzoną odporność toru danych.
   - Nie wymaga flashowania.
9. **Ustawienie płytek: RSSI na poziomie -62 dBm lub lepszym, strefa chroniona poza bliskim polem łącza [P].** Przy -58..-61 dBm jest ≤5% legacy i strata <1%.
10. **Okna detektora liczone w czasie, nie w liczbie ramek, albo flaga dla okien z <80% oczekiwanych ramek [P].** Przy 37 fps okno 100 ramek trwa 2,7 s zamiast 2,0 s. Nie wymaga flashowania.
11. **Nowy zestaw etykietowany z naprawdę pustą strefą [CZ].** Operator ma być poza strefą Fresnela, z dala od obu anten, a każdy segment pusty trwać ≥30 s. Różny stan łącza w „empty” i „hold” jest potwierdzony. AUC dla ruchu (0,43–0,62) i obecność operatora przy odbiorniku nie zostały zweryfikowane. Dopiero na takim zestawie da się zmierzyć trafność, fałszywe alarmy i opóźnienie.
12. **Pętla TX na `vTaskDelayUntil` [P]** (część patcha). Obecny kod odejmuje opóźnienie w sekundach od okresu w ms, a `sendto(&data)` wysyła 2 bajty wskaźnika. Po zmianie siatka TX ma dokładnie 20,000 ms, więc utratę i jitter da się liczyć z samego `local_timestamp`. Do tego odpytywanie połączenia co 100 ms zamiast 1 s oraz `esp_wifi_set_inactive_time(STA, 15)`. Wymaga flashowania STA.
13. **Opcjonalnie (R&D): numer sekwencji i CRC32 na końcu każdej linii [P co do API; ani zbudowane, ani nie testowane].** Dopisywane po `]`, czyli `,seq,foreign,crc32`, liczone przez `esp_rom_crc32_le`. Parser weryfikuje CRC, więc sklejone linie odpadają (dziś przechodzi 0,53% sklejeń). Dodatkowo oddziela to utratę szeregową od radiowej. Wymaga flashowania AP i jednoczesnej zmiany parse.ts, bo obecny parser wymaga, żeby `]` było ostatnim znakiem.
14. **Opcjonalnie: sterownik UART z buforem TX zamiast busy‑wait [P co do API].** `uart_driver_install(UART_NUM_0, 256, 8192, 0, NULL, 0)` i `esp_vfs_dev_uart_use_driver`. Nie zwiększa przepustowości. Wymaga flashowania.

### 3. Co jest dobre i czego nie ruszać
- **Skalowanie CSI.** Auto‑skala (`manu_scale=0`) zostaje: 0 przesterowań, szum kwantyzacji to <10–15% szumu białego [P]. Ręczna skala grozi przesterowaniem przy niewielkim zysku. Jedyna zmiana to wyzerowanie pola `shift` (`= {}`), co jest w patchu.
- **Normalizacja amplitudy na ramkę.** Zostaje, bo skala skacze z CV 24–31%, a amplituda CSI nie śledzi RSSI [P].
- **Parser.** Jego rygor (26 pól, 128 wartości, odrzucanie sklejeń) i pomijanie pierwszego słowa (84 -64 4 0) są poprawne. Na 71–85 tys. przyjętych ramek nie ma ani jednego naruszenia niezmienników [P].
- **Czas.** Dashboard używa `local_timestamp`, nie `real_timestamp`, którego rozdzielczość to 1–10 ms. Nie ma duplikatów ani cofnięć czasu, a kontrola restartu odbiornika działa [P].
- **UART i USB.** Baud 921600 zostaje: obciążenie 25%, a mostek to CP2102 (~1 Mbaud max) [P]. Firmware nie gubi linii po stronie ESP32 [CZ]. Callback ma p99 1,1 ms, więc nie ma zaległości RX [P].
- **Obecne ustawienie płytek.** RSSI ok. -61 dBm i SNR 34 dB to dobre łącze [P].
- **Obce ramki.** Są rzadkie: 6,7 na minutę, głównie zapytania probe. Filtr MAC na hoście działa [P].

### Korekty do wcześniejszych twierdzeń
- Nie odtworzono metryki „35 ramek z zerowymi podnośnymi”: znaleziono 0 takich ramek.
- Zaszumionych podnośnych jest 17 (pary 6..20 i 57, 58), a nie 15.
- Strata radiowa w nowych zrzutach to ~0,1%, nie 0%.
- Zrzuty 14-44 i 14-53 nakładają się na ~72 s, więc przerwa 1429 ms jest policzona w obu.
- Przyczyny pozostają hipotezami: „legacy = ostatnie retransmisje”, „zakłócenia na paśmie 40 MHz”, „CP2102 powtarza pakiety” i „brownout = spadek RSSI”.

### Patche (zweryfikowane)
Pliki leżały w tymczasowym katalogu roboczym asystenta AI i się nie zachowały. Zastosowana wersja jest w
`firmware/esp32-csi-tool/` (commit `f666c4d`, opis zmian w `NOTICE.md`):
- `firmware_patch.diff` (stosować przez `patch -p1` w ~/ESP32-CSI-Tool)
- `sdkconfig_patch.diff` i `parse_ts_companion.diff` (stosować przez `patch -p1` w /home/mivekk/wifi)

Wszystkie trzy pliki ponownie sprawdziłem `--dry-run`: aplikują się czysto. Firmware buduje się na ESP-IDF v4.3 dla obu ról bez ostrzeżeń. Ten build to kopia robocza, nic nie zostało sflashowane. Nazwy API, sygnatury, jednostki i kolejność wywołań sprawdziłem w nagłówkach v4.3.

## 2026-12-01 — Firmware: 20 MHz i stała prędkość nadawania (wgrane)
- **Zmiana:** ESP32-CSI-Tool skopiowany do `firmware/esp32-csi-tool/` (MIT, opis w `NOTICE.md`), patch z audytu:
  oba ESP32 w 20 MHz, nadajnik na stałej prędkości 6 Mbit/s (bez A-MPDU), filtr MAC nadajnika w odbiorniku,
  gniazdo UDP 2223 na odbiorniku (koniec ~50 ramek/s ICMP), stała siatka nadawania 20 ms, poprawki `&data` i formatu.
  Parser obsługuje nowy układ bufora LLTF (`secondary_channel = 0`: 0..31, −32..−1; podnośna +1 interpolowana).
- **Weryfikacja po wgraniu** (40 s surowego zapisu, `verify_capture.py` z audytu):
  - logi startowe: `STA_CONFIG,fix_rate=0x0b,err=ESP_OK` (także po połączeniu), moc TX 20 dBm, `AP_CONFIG,bandwidth=HT20`;
  - **100% ramek w jednym trybie** (legacy, 6 Mbit/s, 20 MHz, `secondary_channel = 0`); było: HT40 MCS 0–7 + 28% legacy;
  - zera dokładnie na indeksach 27–37 (pasmo ochronne), okres nadawania dokładnie 20,000 ms;
  - RSSI −54…−51 dBm (p5–p95), szum tła −96 dBm → SNR ~43 dB (było −64…−75 dBm, SNR ~29 dB);
  - szum ramki na podnośnej 2,5% (górna połowa pasma) / 3,8% (dolna krawędź); było 4–6% (HT40) i 17–24% (legacy);
  - **8,8% ramek to ponowienia** (~0,85 ms po oryginale, nadajnik nie dostał potwierdzenia): CSI poprawne, ale dashboard
    je pomija (`filter.ts`, odstęp < 5 ms) i liczy osobno, żeby próbkowanie było równą siatką; unikalnych ramek 99,3%.
- **Na żywo w dashboardzie:** 49–51 unikalnych ramek/s, ponowienia 0–6/s, 0 uszkodzonych linii, 0 obcych ramek.
- **Konsekwencja:** kanał obecności MCS przestaje działać (stała prędkość), a progi detektorów były strojone na danych
  ze starego firmware. **Do zrobienia:** nowe nagranie z etykietami (ten sam protokół) i ponowna ocena/strojenie.

## 2026-12-01 — Ocena na nowym firmware (drugie nagranie z etykietami)
- **Nagranie:** ~10 min, ten sam protokół (2 rundy × 6 punktów), firmware 20 MHz + 6 Mbit/s. Dwie kalibracje
  (do oceny użyta ostatnia przed punktami, jak na żywo); między kalibracją a pierwszym punktem 2,5 min bez etykiety.
- **Wyniki obecnych detektorów** (bez strojenia na tych danych):

| | Stary firmware (nagranie 1) | Nowy firmware (nagranie 2) |
|---|---|---|
| Ruch: wykryte dojścia (runda 1 / 2) | 67% / 83% | **83% / 83%** |
| Obecność: wykryta pod koniec stania (r1 / r2) | 67% / 67% | **83% / 83%** |
| Obecność: AUC stanie vs pusto (r1 / r2) | 0,98 / 0,88 | **0,93 / 0,99** |
| Lokalizacja: mediana błędu (r2, długości łącza) | 0,40 | **0,35** |

- **Uwaga o etykietach „pusto”:** w nagraniu 2 odcinki „pusto” z protokołu zawierały ruch samego użytkownika
  (powrót do laptopa ~10 s po kalibracji, RSSI −70…−72 dBm zamiast −68; wyjście ze strefy przez pierwsze ~8 s
  po ostatnim punkcie). Liczone na nich „fałszywe alarmy” (ruch 51% / 32%, obecność 11% / 16%) to w dużej części
  prawdziwy ruch. Na odcinkach naprawdę cichych (8 s po kalibracji, 16 s na końcu po wyjściu) alarm ruchu 0% / 6%
  (końcówka 4-sekundowego podtrzymania po wyjściu), obecność 0% / 0%; najwyższe wyniki w ciszy 0,77 (ruch) i 0,88 (obecność).
- **Wniosek:** nowy firmware poprawił obecność i ruch bez zmiany progów; dalsze strojenie na tych danych nie jest
  uzasadnione. Do rzetelnego pomiaru fałszywych alarmów potrzebne jest dłuższe nagranie pustej strefy
  (operator poza zasięgiem łącza, ≥ 2 min), także z zakłóceniami (obce ESP32, ruch sieciowy) pod kryterium odporności.

## 2026-12-01 — Korekta: „wykryte dojścia” były zawyżone
- **Błąd w metryce:** zestaw testowy liczył dojście jako wykryte, gdy alarm był włączony w dowolnej chwili
  [start dojścia, koniec + 1 s]. Alarm często trwał jeszcze od nieopisanego powrotu użytkownika do laptopa
  (przy odbiorniku) i 4-sekundowego podtrzymania, więc wliczał się ruch sprzed kliknięcia.
- **Uczciwa miara** (wynik ruchu przekroczył próg w trakcie samego dojścia): nagranie 1 (stary firmware) **5 z 12**,
  nagranie 2 (nowy firmware) **4 z 12**, a nie 67–83%, jak podawaliśmy wyżej.
- **Przyczyna:** to nie próg. Obie kalibracje nagrania 2 dały prawie ten sam próg (1,03 i 1,06 cechy ruchu,
  ~2× mediana tła). 8 z 12 dojść ma szczyt 0,42–0,90 progu, a cisza po wyjściu ze strefy do 0,77, więc część dojść
  jest nie do odróżnienia od tła hali. Obniżenie progu złapałoby 2–3 dojścia więcej kosztem alarmów w ciszy.
- **Obecność i lokalizacja** liczone były na końcu stania, więc korekta ich nie dotyczy: nagranie 2 pokazuje obecność
  w 10 z 12 punktów (przegapione dwa narożniki z dala od przekątnej). Lokalizacja: prawy dolny róg pomylony
  z lewym górnym (lustro względem przekątnej, symetria jednego łącza).
- **Wniosek:** dalsza poprawa ruchu wymaga zmiany fizycznej (krótsze łącze, strefa czułości tam, gdzie ludzie chodzą,
  albo drugie łącze z trzecią płytką), a nie strojenia progów na tych danych.

## 2026-12-01 — Trzecia płytka: dwa łącza w układzie V
- **Hipoteza:** jedno łącze jest symetryczne względem własnej linii (w nagraniu 2 prawy dolny róg mylił się z lewym
  górnym) i czułe tylko w wąskim pasie wokół niej. Drugie łącze pod innym kątem powinno złamać tę symetrię
  i objąć czułością miejsca, które pierwsze łącze widzi słabo.
- **Setup:** odbiornik (active_ap) na środku górnej krawędzi strefy, przy laptopie; nadajnik 1 (`…5F:B8`) w lewym
  dolnym rogu, nadajnik 2 (trzecia płytka, `…BC:C8`) w prawym dolnym rogu, czyli łącza w literę V z odbiornikiem
  w wierzchołku. Pierwsza wersja (odbiornik w prawym górnym rogu: przekątna + prawa krawędź) została zmieniona
  na prośbę użytkownika przed pomiarami.
- **Firmware:** odbiornik przepuszcza ramki z listy MAC (`CSI_TX_MACS`, do 4 nadajników). Nadajnik 2 ma ten sam
  firmware co nadajnik 1 (20 MHz, 6 Mbit/s, 50 pkt/s); po wgraniu `STA_CONFIG,fix_rate=0x0b,err=ESP_OK`, połączenie BW20, kanał 13.
- **Weryfikacja:** 35 s surowego zapisu z odbiornika: 1753 i 1754 ramki CSI od nadajników 1 i 2 (po ~50/s).
  RSSI na żywo: nadajnik 1 −60…−62 dBm, nadajnik 2 −56…−59 dBm. UART niesie teraz ~100 linii/s z ~196 możliwych przy 921600 bd.
- **Dashboard:** każde łącze ma własny filtr ramek, detektor ruchu i detektor obecności (osobna kalibracja i odciski).
  Wynik ruchu i obecności to maksimum z działających łączy (alarm, gdy którekolwiek łącze go zgłasza). Pozycja to
  iloczyn rozkładów z łączy (`fuse()` w `lib/csi/localize.ts`). Kalibracja i nauka punktu obejmują oba łącza naraz.
  Łącze bez ramek przez 2 s wypada z fuzji, a po 10 s przerwy UI pokazuje ostrzeżenie, więc utrata nadajnika
  nie wyłącza systemu.
- **Sprawdzenie syntetyczne fuzji** (bez nauczonych punktów, sam model fizyczny łączy; osoba w prawym dolnym rogu,
  słaba zmiana na łączu 1, silna na łączu 2):

| | Szczyt rozkładu | Masa w prawym dolnym rogu | Masa w lewym górnym rogu |
|---|---|---|---|
| tylko łącze 1 | prawy górny róg | 34% | 4% |
| tylko łącze 2 | prawa strona | 32% | 1% |
| iloczyn (V) | (0,94; 0,90), prawy dolny róg przy nadajniku 2 | **51%** | **0%** |
| iloczyn (pierwsza wersja: przekątna + prawa krawędź) | prawy dolny róg | 78% | 0% |

- **Wniosek (wstępny):** drugie łącze usuwa lustrzaną pomyłkę już w samym modelu; wymaga potwierdzenia na danych.
- **Uwagi:**
  - Fair play: dwa nadajniki to razem 100 ramek/s na kanale 13 (było 50). Jeśli trzeba, każdy nadajnik może zejść
    do 25 pkt/s (`CONFIG_PACKET_RATE`), kosztem wolniejszej reakcji.
  - Długość łącza 1 zmieniła się z 1,22 (przekątna) na 0,96 boku strefy, więc błędy lokalizacji podawane
    „w długościach łącza” nie są porównywalne między układami. Dalej podajemy je w bokach strefy.
- **Do zrobienia:** nagranie z etykietami w układzie V (ten sam protokół) i porównanie z nagraniem 2: wykryte dojścia
  (było 4 z 12), obecność (10 z 12), błąd lokalizacji. Zestaw testowy i `scripts/evaluate.ts` trzeba rozszerzyć o wiele łączy.

## 2026-12-01 — Układ V na żywo: środek strefy jest martwy, operator przy odbiorniku włącza obecność
- **Dane:** zrzut czarnej skrzynki `data/dumps/2026-12-01T17-11-39-555Z.log` (10 min): kalibracja i 5 punktów
  nauczonych przez użytkownika. Odtworzenie przez detektory każdego łącza osobno (czas z zegara ESP32).
- **Wyniki w punktach** (ruch: maksimum w czasie dojścia; obecność: mediana w czasie stania; wynik 1 = próg; łącze 1 / łącze 2):

| Punkt | Ruch | Obecność | RSSI [dBm] |
|---|---|---|---|
| (0,48; 0,57) środek | 0,54 / 0,51 | 2,30 / 1,64 | −67 / −66 |
| (0,90; 0,86) przy nadajniku 2 | 0,67 / **1,68** | 2,16 / **5,65** | −68 / **−80** |
| (0,08; 0,86) przy nadajniku 1 | **1,96** / 0,63 | **7,73** / 1,74 | **−76** / −68 |
| (0,47; 0,77) dół, środek | 0,82 / 0,55 | 2,07 / 2,02 | −67 / −67 |
| (0,49; 0,17) przy odbiorniku | **1,11** / 0,51 | **4,43** / 2,15 | **−73** / −68 |
| operator przy laptopie (40 s) | 0,78 / 0,64 | 1,63 / 1,69 | −67 / −67 |
| pusto tuż po kalibracji | — | 0,54 / 0,23 | −66 / −68 |

- **Wnioski:**
  - Przy każdej płytce ciało zasłania antenę (RSSI −8…−14 dB), więc ruch i obecność są wykrywane z dużym zapasem.
  - Środek litery V (punkty 1 i 4) leży ~0,2 boku strefy od obu linii: dojście daje tyle co pusta strefa.
    Pas czułości łącza jest węższy, niż zakłada model w `zone.ts`.
  - Odbiornik jest wspólnym końcem obu łączy, a laptop stoi obok niego. Operator przy laptopie podnosi obecność
    do 1,6–1,7 progu na obu łączach, czyli prawie tyle co stanie na środku strefy. Po powrocie do laptopa
    obecność była więc włączona cały czas.
- **Eksperyment: faza CSI.** Ta sama cecha ruchu (PCA w oknie 2 s) na zespolonym CSI z usuniętym nachyleniem fazy
  i fazą wspólną (osobno dla każdej połówki pasma) zamiast samej amplitudy. Dojście na środek: 0,77 zamiast 0,54
  (łącze 1), ale operator przy laptopie też wzrósł (0,89 zamiast 0,76), a drugi punkt środkowy 0,89 zamiast 0,86.
  Brak rozdzielenia, więc **odrzucone**: to geometria, a nie cecha.
- **Jakość portu przy dwóch nadajnikach (100 linii/s):** ~1000 uszkodzonych linii w 10 min, w paczkach
  (do 24% linii w oknie 10 s). Ścisły parser je odrzuca, więc nie psują wyników. Prawdopodobna przyczyna:
  przepełnienie bufora po stronie hosta, gdy pętla zdarzeń Node jest zajęta. Do sprawdzenia.
  W zrzucie są też dwa restarty odbiornika z `reset_reason=1` (włączenie zasilania), czyli odłączenie
  albo zanik zasilania na USB, a nie awaria firmware.
- **Co dalej:** laptop i operator ≥ 2 m od odbiornika (przedłużacz USB) i płytki ustawione tak, żeby linie łączy
  przechodziły tam, gdzie ma chodzić intruz.

## 2026-12-01 — Czy więcej ramek na sekundę dałoby lepsze wyniki? (pomiar przez decymację)
- **Pytanie:** fair play każe trzymać niski packet rate. Czy to on ogranicza wykrywanie?
- **Metoda:** `pnpm compare <nagranie> --decimate N` odtwarza co N-tą ramkę każdego łącza. Okna algorytmów są
  przeskalowane do tego samego czasu (bloki ~100 ms, okna 2 s i 3 s), więc zmienia się tylko liczba ramek uśrednianych w oknie.
- **Wyniki** (wykryte dojścia: wynik ruchu > 1 w czasie dojścia; obecność: mediana ostatnich 2 s stania > 1):

| Ramek/s na łącze | Nagranie 2: dojścia (nasz / RSSI / głosowanie „którykolwiek”) | Nagranie 2: obecność (AUC) | Układ V: dojścia (nasz) | Układ V: obecność |
|---|---|---|---|---|
| 50 | 3/12 · 7/12 · 9/12 | 9/12 (0,98) | 3/5 | 5/5 |
| 25 | 3/12 · 7/12 · 9/12 | 10/12 (0,99) | 3/5 | 5/5 |
| 10 | 3/12 · 7/12 · 9/12 | 8/12 (0,98) | 1/5 | 5/5 |

- **Wniosek:**
  - Między 25 a 50 ramkami/s nie ma różnicy. Przy 10/s ruch w układzie V traci dwa dojścia z pięciu.
  - Próg wyznacza prawdziwy ruch w hali uchwycony w kalibracji, a nie szum pojedynczej ramki: biały szum jest
    10–20× poniżej progu. Więcej ramek uśrednia tylko ten szum, więc łamanie fair play (np. 200+ ramek/s)
    nic by nie dało.
  - W drugą stronę: możemy zejść do 25 ramek/s na nadajnik (razem 50 zamiast 100) bez straty.
  - WiDetect jako jedyny wyraźnie zależy od częstotliwości (autokorelacja przy opóźnieniu jednej ramki),
    ale w hali i tak nie rozróżnia dojść od ciszy.

## 2026-12-01 — Porównanie z algorytmami open source i z publikacji
- **Cel:** sprawdzić, czy gotowe algorytmy wykrywają lepiej niż nasze, na tych samych ramkach i z tą samą kalibracją.
- **Algorytmy** (`dashboard/lib/csi/algorithms/`, źródła i licencje w `dashboard/README.md`):
  - esp-radar z esp-csi (Espressif, Apache-2.0): `waveform_jitter` do ruchu i `waveform_wander` do obecności.
    Przeniesione z kodu źródłowego 0.3.0, bo nowsze wersje mają obliczenia tylko w bibliotece binarnej.
  - ESPectre MVS (GPL-3.0): oryginalny kod 2.8.0 w osobnym procesie, tylko lokalnie.
  - RuView Radar Lite (MIT).
  - WiDetect (publikacja z 2019 r.) i odchylenie RSSI.
  - Nasz pierwszy detektor ruchu (v1) jako punkt odniesienia oraz głosowanie „którykolwiek” i „co najmniej 2”.
- **Wyszukiwanie:** subagent przejrzał esp-csi, rejestr komponentów ESP i GitHub. Odrzucone:
  - projekty bez licencji (WaveSight, kittyofheaven/csi-esp32-motion-detection, thu4n/ESP32-WiFi-Sensing);
  - binarny Cardputer-ADV-CSI-Radar;
  - RuView, bo liczy wariancję surowej fazy, a jego README samo wycofuje wcześniejsze wyniki;
  - narzędzia tylko do zbierania danych.
- **Nagranie 2** (jedno łącze po przekątnej, 12 dojść, cisza 24 s):

| Ruch | Wykryte dojścia | Opóźnienie | Cisza: czas ponad progiem | AUC dojście vs cisza |
|---|---|---|---|---|
| Nasz (PCA + RSSI) | 3/12 | 0,1 s | 0% | 0,60 |
| Nasz v1 | 5/12 | 1,0 s | 0% | 0,64 |
| Odchylenie RSSI | 7/12 | 0,8 s | 0% | 0,77 |
| WiDetect | 2/12 | 0,1 s | 0% | 0,49 |
| esp-radar `waveform_jitter` | 6/12 | 1,9 s | 7% | 0,46 |
| RuView Radar Lite | 0/12 | — | 0% | 0,65 |
| ESPectre MVS | 6/12 | 1,0 s | 8% | 0,70 |
| Głosowanie: którykolwiek | 10/12 | 1,9 s | 13% | 0,68 |
| Głosowanie: co najmniej 2 | 5/12 | 0,1 s | 2% | 0,67 |

| Obecność | Wykryte stania | Cisza: czas ponad progiem | AUC stanie vs cisza |
|---|---|---|---|
| Nasza (kształt + RSSI) | 9/12 | 0% | 0,98 |
| esp-radar `waveform_wander` | 12/12 | 68% | 0,95 |

- **Układ V** (dwa łącza, 5 punktów, cisza tylko 5 s):
  - wykryte dojścia: ESPectre 4/5; nasz 3/5; odchylenie RSSI 3/5; v1, WiDetect, `waveform_jitter` i RuView po 2/5;
  - ESPectre jako jedyny wykrył dojście na dół, pośrodku (1,99 progu);
  - środka V (0,48; 0,57) nie wykrył żaden algorytm: najwyżej 0,84 progu;
  - obecność 5/5 i u nas, i w `waveform_wander`, ale operator przy odbiorniku też ją włączał (wcześniejszy wpis).
- **Wnioski:**
  - Żaden algorytm nie jest wyraźnie lepszy na obu nagraniach.
  - Wyższa czułość (ESPectre, `waveform_jitter`) idzie w parze z czasem ponad progiem w ciszy: 7–8% zamiast 0%.
    Ich progi to P95 × 1,1 i 5 × maksimum z kalibracji, a nasz mediana + 8·MAD.
  - `waveform_wander` łapie wszystkie stania, ale w hali jego próg (6,7 × średni wander z kalibracji) daje 68%
    fałszywej obecności, bo tło dryfuje, a wzorce pustej strefy są zamrożone po kalibracji.
  - WiDetect w hali nie działa: już w pustej strefie autokorelacja ma medianę 0,64 (ludzie poza strefą).
  - Do decyzji, który algorytm (albo jakie głosowanie) wybrać do demo, potrzebne jest długie nagranie pustej strefy
    (≥ 2–3 min, operator daleko od płytek), bo 5–24 s ciszy nie wystarcza do pomiaru fałszywych alarmów.

## 2026-12-01 — Powrót do jednego łącza, płytki naprzeciwko siebie
- **Decyzja:** wracamy do stanu sprzed trzeciej płytki. Układ V i porównanie algorytmów na żywo nie poprawiły
  wykrywania: środek strefy był martwy, a operator przy odbiorniku włączał obecność. Do tego dashboard się
  skomplikował.
- **Gdzie jest wersja z trzema płytkami:** gałąź `algorytmy-3-plytki`. Zawiera wiele łączy, porównanie algorytmów
  na żywo, głos większości i ESPectre w kaflu „Ruch”.
- **Jak odtworzony stan sprzed trzeciej płytki:**
  - silnik z kopii zrobionej tuż przed przeróbką na wiele łączy;
  - `zone.ts` z pełnego odczytu pliku sprzed przepisania;
  - w `localize.ts`, `presence.ts`, `dashboard.tsx`, `zone-map.tsx`, `use-csi-stream.ts` i `charts.tsx`
    cofnięte edycje z historii sesji, od najnowszej do najstarszej (prettier formatuje pliki, więc część
    fragmentów dopasowano z pominięciem spacji, przecinków i średników).
- **Co zostało:**
  - biblioteka algorytmów i `pnpm compare` jako narzędzie offline (bez sekcji na dashboardzie);
  - surowy bufor CSI w parserze (potrzebny ESPectre offline);
  - tabela szerokości strefy Fresnela;
  - firmware z filtrem kilku MAC: lista zawiera nasz nadajnik, więc z jednym nadajnikiem działa jak dawny
    filtr jednego MAC i nie trzeba go wgrywać ponownie.
- **Nowe ustawienie płytek:** odbiornik na środku górnej krawędzi strefy (przy laptopie), nadajnik na środku dolnej,
  na jednej linii, a nie po przekątnej. Długość łącza na mapie 0,86 boku strefy.

## 2026-12-01 — 200 ramek/s na naszym firmware
- **Cel:** sprawdzić najwyższą częstotliwość nadawania, którą da się odebrać (na prośbę, tymczasowo; fair play
  zaleca niski packet rate, a pomiar przez decymację nie pokazał zysku powyżej 25 ramek/s).
- **Wąskie gardło: UART.** Linia `CSI_DATA` ma ~600 B, więc przy 921600 bd mieści się ~150 linii/s. Odbiornik
  wysyła teraz zwartą linię `CSIX` (pola, których używamy, i 128 bajtów CSI jako hex, ≤ 312 B). Parser sprawdzony
  na 2000 ramkach z nagrania: identyczne ramki w obu formatach; stare nagrania nadal się czytają.
- **Nadajnik:** `CONFIG_PACKET_RATE=200` (siatka 5 ms przy FreeRTOS 1000 Hz). Dashboard: `CSI_RATE=200` skaluje
  okna detektorów, żeby trwały tyle co przy 50 ramkach/s, a odstęp ponowień w filtrze spada z 5 do 1,5 ms.
- **Pomiar (płytki w hali, RSSI −81 dBm):**
  - odbiornik wysłał 202 linie/s, obciążenie UART 69%;
  - dashboard przyjął 158 unikalnych ramek/s, pominął 60 ponowień/s, odrzucił 0 linii.
- **Wniosek:** 200 ramek/s przechodzi przez UART z zapasem. Przy słabym sygnale około jednej czwartej ramek to
  jednak ponowienia, a część się gubi. Przy 50 ramkach/s ponowień było ~9%.

## 2026-12-01 — Mapa strefy: osoba przy nadajniku czy przy odbiorniku?
- **Obserwacja (użytkownik):** osoba przy nadajniku i osoba przy odbiorniku wyglądają na mapie tak samo
  (wskaźnik ruchu działa już zadowalająco).
- **Dlaczego:** jedno łącze jest symetryczne. W wolnej przestrzeni miejsca lustrzane względem środka łącza dają
  te same długości ścieżek i to samo tłumienie (wzajemność kanału), więc końce może odróżnić tylko otoczenie
  (ściany, meble, anteny), a to trzeba nauczyć odciskami przy obu płytkach.
- **Sesja na żywo (płytki naprzeciwko, 5 punktów na linii, krzywa uczenia odczytana z silnika):** zanim model poznał
  punkt przy odbiorniku, umieścił go przy nadajniku (błąd 0,94 długości łącza), choć znał już punkt w 1/4 łącza
  od odbiornika. W tym ustawieniu odcisk końca przy odbiorniku przypominał koniec przy nadajniku.
  Nagrania z tej sesji nie ma (czarna skrzynka trzyma 10 min).
- **Pomiar na nagraniu z etykietami** (16:19, płytki po przekątnej, 2 rundy × 6 punktów, w tym oba końce;
  odciski z jednej rundy, test na oknach 3 s z drugiej, oba kierunki):
  - bez nauczonych punktów rozkład jest symetryczny (28–32% masy przy każdym końcu), średni błąd 0,52 długości łącza
    (zgadywanie środka mapy: 0,32);
  - z odciskami z drugiej rundy osoba przy nadajniku wychodzi „bliżej nadajnika” w 26 z 27 okien,
    a przy odbiorniku „bliżej odbiornika” w 38 z 39; średni błąd 0,33. Pozostałe pomyłki: środek łącza wygląda jak
    koniec przy nadajniku (runda 2), a lewa i prawa strona są lustrzane;
  - odległość odcisków (52 podnośne, z-score RMS): ten sam koniec w dwóch rundach 4,3–4,5,
    nadajnik vs odbiornik 6,4–12,7.
- **Szum odcisku w modelu:** ten sam punkt w dwóch rundach różni się średnio o 4,9 z² na współczynnik DCT (mediana
  z 6 punktów), a okna 3 s w jednej wizycie tylko o 0,1–0,5. Model zakładał wariancję 1 (szum okna), więc za bardzo
  ufał odciskom: przy powrocie w to samo miejsce komórka bez punktów potrafiła wygrać z nauczonym punktem.
  Teraz 2,5 na wizytę: pewność 46% zamiast 50% przy 54% zamiast 48% trafień w promieniu 0,12. Przegląd 1 / 2,5 / 5
  i 3–8 współczynników DCT dał różnice w granicach szumu (tylko 12 odcisków), więc bez dalszego strojenia.
- **Porównane i odrzucone:**
  - najbliższy odcisk na 52 podnośnych: końce dobrze w 74–78% okien, ale wskazuje tylko miejsca punktów;
  - faza podnośnych (po usunięciu trendu liniowego): ten sam punkt tylko w 17–20% okien;
  - RSSI i poziom szumu odbiornika: bez powtarzalnego wzoru przy końcach (np. przy nadajniku −0,2 i −4,5 dB
    w dwóch rundach).
- **Zmiany:**
  1. przycisk „Naucz mapę”: trasa 5 miejsc (przy odbiorniku, na środku, przy nadajniku, z lewej, z prawej),
     każde 5 s dojścia i 5 s stania, z instrukcją nad mapą. Drugie przejście jest testem: przed nauką każdego miejsca
     zapisujemy, gdzie model widział osobę, a pod mapą wynik „nadajnik vs odbiornik k/2”;
  2. uczciwy opis: gdy lustrzany koniec ma ≥ 70% masy końca ze szczytem, mapa pisze „przy jednej z płytek
     (nie wiadomo której)” i rysuje drugi, przerywany znacznik w lustrzanym miejscu (tak samo lewo/prawo).
     Wcześniej kropka trafiała na przypadkowy koniec;
  3. pod mapą masa rozkładu: przy nadajniku / w połowie / przy odbiorniku;
  4. czarna skrzynka zapisuje zdarzenie `learned` z przewidywaniem sprzed nauki, więc nagranie z trasą ma od razu
     etykiety do analizy offline.
- **Przy okazji:** silnik nie łączył się ponownie po nieudanym handshake WebSocket (Node zgłasza wtedy tylko „error”,
  bez „close”); teraz ponawia też po błędzie i po 15 s utknięcia w łączeniu.
- **Do sprawdzenia na żywo:** dwie trasy w obecnym ustawieniu i zrzut czarnej skrzynki. Jeśli końce nadal wychodzą
  „nie wiadomo której”, jedno łącze w tej hali ich nie odróżnia. Wtedy pomóc może tylko fizyka: inne otoczenie
  przy jednej z płytek (np. przy ścianie lub dużym przedmiocie) albo druga płytka odbierająca ramki tego samego
  nadajnika z innego miejsca. Osoba przy nadajniku zmienia wtedy oba łącza, a przy odbiorniku tylko jedno.

## 2026-12-02 — Mapa strefy: mniej „teleportacji”, filtr pozycji w czasie
- **Obserwacja (użytkownik):** kropka na mapie przeskakuje między odległymi miejscami („teleportacja”),
  także gdy osoba stoi.
- **Przyczyna:** każde okno 3 s było liczone osobno, a kropka szła za szczytem rozkładu. Jedno łącze daje rozkłady
  dwugarbne (miejsca lustrzane, podobne odciski), więc szum przerzucał szczyt między garbami.
- **Pomiar** (nagranie z etykietami 16:19, odciski z jednej rundy, test na staniu w drugiej, oba kierunki;
  skok = przesunięcie kropki o > 0,15 mapy w 0,1 s, czego człowiek nie zrobi):
  - bez filtra: 8,6 skoku/min w czasie stania, 11,4/min przy obecności, kropka „wędruje” 0,10 długości łącza/s
    w czasie stania; średni błąd 0,33, koniec łącza dobrze w 62% okien.
- **Wybór:** filtr bayesowski na siatce mapy (`dashboard/lib/csi/track.ts`). Co 0,1 s przewidywanie (człowiek
  przesuwa się o mało: rozmycie gaussowskie, plus 1% szansy na skok w dowolne miejsce) i aktualizacja wiarygodnością
  okna do potęgi β. Kropka idzie za szczytem w pobliżu poprzedniego miejsca, a do odległego szczytu przeskakuje dopiero,
  gdy ten ma 2× więcej masy.
- **Przegląd ustawień** (ta sama miara; wybór na całym nagraniu, bo jest tylko jedno z etykietami):

| Wariant | Błąd średni / mediana | Koniec łącza | Skoki/min stania | Skoki/min obecności |
|---|---|---|---|---|
| bez filtra (wcześniej) | 0,33 / 0,08 | 62% | 8,6 | 11,4 |
| bez filtra, przeskok przy 2× masie | 0,31 / 0,08 | 60% | 2,2 | 4,2 |
| β = 1/30 (dowody raz na okno) | 0,34–0,41 | 45–63% | 0–2,2 | 3,0–6,2 |
| β = 1/10, krok 1 komórka | 0,31 / 0,08 | 63% | 0 | 4,6 |
| β = 1/3, krok 1–2 | 0,30 / 0,08 | 63% | 0–1,1 | 4,3–4,8 |
| **β = 1/10, krok 2, przeskok przy 2× masie** | **0,29 / 0,06** | **81%** | **0** | **3,1** |

- **Odrzucone:**
  - zerowanie filtra, gdy obecność gaśnie: więcej skoków w czasie stania (6,5–11,9/min), bo obecność potrafi
    na chwilę zgasnąć przy stojącej osobie;
  - β = 1/30 (dowody z okna liczone raz): filtr za wolny;
  - dłuższy zasięg podobieństwa odcisków w modelu (0,2 i 0,25 mapy zamiast 0,15): bez zysku (błąd 0,31 i 0,33).
- **Wniosek:** krok 2 komórek na 0,1 s to ~0,25 mapy/s, czyli zwykły chód przy łączu 3–5 m. Dlatego filtr nadąża
  za idącą osobą, a mimo to nie przerzuca kropki między miejscami lustrzanymi. Średnia pewność spadła do 36%:
  rozkład jest szerszy, bo uczciwiej pokazuje niepewność. Pozostałe skoki przy obecności (3,1/min) to głównie
  poprawki w czasie chodu. Wynik pochodzi z jednego nagrania (12 odcisków), więc trzeba go potwierdzić trasą
  „Naucz mapę” w obecnym ustawieniu płytek.
- **Sprawdzenie w dashboardzie:** nagranie odtworzone przez lokalny serwer WebSocket w czasie rzeczywistym, punkty
  rundy 1 uczone w ich chwilach z nagrania, pozycja kropki odczytywana z mapy co 0,1 s:
  - przez 4,4 min, także w czasie chodu, ani jednego przeskoku > 0,15 mapy;
  - w staniu rundy 2 kropka przesunęła się najwyżej o 0,04 mapy;
  - koniec przy nadajniku i przy odbiorniku wskazany dobrze; środek łącza pomylony z końcem przy nadajniku,
    a prawa strona z lewą (lustro), jak w pomiarze offline.

## 2026-12-02 — Narzędzia do eksperymentów RnD-plan3 (nagrywanie sesji, decyzja, analiza)

- **Packet rate: na razie 200 pkt/s** (decyzja zespołu 2026-12-02, firmware już tak nadaje). Rozważane było 50
  (okna detektorów jak przy strojeniu, audyt nie wykazał strat jakości przy 50, mniejsze obciążenie pasma); do
  ustalenia przed pierwszym nagraniem EXP-01, potem bez zmian. `RATE=N ./build_flash.sh sta` buduje inny rate (płytka C).
- **Odbiornik: tylko nadajnik A na liście `CSI_TX_MACS`.** Płytka C (48:9D:31:2F:BC:C8) ma być obcą płytką
  w EXP-02, więc jej ramki firmware wycina i liczy (`CSI_FOREIGN_DROPPED`). Wymaga przeflashowania obu płytek A i B.
- Decyzja `INTRUSION` = ruch **albo** obecność utrzymane 1 s; zachowuje dotychczasowe `presence.present`
  (1 s / 3 s / 0,75), ale alarm zapala się też przy samym przejściu. `confirmS` przemiata `analyze.ts` offline.
- Test bez płytek: zrzut czarnej skrzynki z 2026-12-01 20:24 (`pnpm synth`) → sesja z kalibracją i 13 próbami
  z harmonogramu → `pnpm analyze`: decyzja odtworzona z `csi.log` zgadza się z zapisaną na żywo w 5339/5339 tickach.
  Liczby czułości z tej sesji nic nie znaczą (etykiety nie odpowiadają nagraniu).
- Uwaga przy pracy: sesja musi zawierać kalibrację; silnik na żywo ma historię sprzed sesji, więc różnicę
  żywo/odtwarzanie liczymy od końca pierwszej kalibracji w sesji.

## 2026-12-02 — Oczyszczona faza CSI jako cecha ruchu (offline)
- **Hipoteza:** faza jest czulsza na mały ruch niż amplituda. ESP32 i tak wysyła I/Q, więc cecha nic nie kosztuje
  w eterze ani w firmware.
- **Sanityzacja** (`sanitizePhase` w `dashboard/lib/csi/parse.ts`): w dziedzinie zespolonej, bez rozwijania fazy.
  Wspólne nachylenie z kąta sumy h[k+1]·conj(h[k]), potem offset osobno dla każdej połówki pasma.
- **Nieudana pierwsza wersja (jeden offset na ramkę):** szum ramka do ramki w pustej strefie 0,34 rad (kwantyzacja
  int8 dałaby ~0,03). Przyczyna: **połówki pasma (podnośne −26..−1 i +1..+26) mają w każdej ramce osobny offset**,
  średnio −2,25 rad, z rozrzutem 0,42 rad między ramkami. Po osobnym offsecie dla połówek: szum 0,13 rad
  ramka do ramki, std kołowe 0,09 rad w ciszy i 0,28 rad w czasie dojść (stosunek ~3, jak dla amplitudy: 0,11 → 0,33).
  Z jednym offsetem faza wykrywała 0/12 dojść na nagraniu 2.
- **Algorytm** (`dashboard/lib/csi/algorithms/phase.ts`): ten sam potok co nasz detektor amplitudy (odchyłka od
  średniej typu ramki, bloki po 5 ramek, energia 2 składowych PCA w oknie 2 s, próg mediana + 8·MAD, ta sama
  histereza), więc różnica wynika tylko z cechy. Dodatkowo wariant „nasz ruch + faza” (którykolwiek z dwóch).
- **Wyniki** (`pnpm compare`, kalibracja 15 s jak we wcześniejszych porównaniach, jedno łącze, cisza 8 s):

| Nagranie | Nasz ruch: dojścia / AUC | Faza: dojścia / AUC | Nasz + faza: dojścia / AUC | Cisza: czas ponad progiem (faza, nasz + faza) |
|---|---|---|---|---|
| 2 (16-19, 12 dojść) | 3/12 / 0,68 | 5/12 / **0,83** | **6/12** / 0,79 | 0%, 0% |
| 1 (14-18, 12 dojść) | 5/12 / 0,72 | 2/12 / 0,54 | 5/12 / 0,66 | 0%, 0% |
| Układ V (17-11, jedno łącze, 5 dojść) | 2/5 / 0,76 | 2/5 / **0,92** | 2/5 / 0,83 | 0%, 3% (z naszego) |

- **Wnioski:**
  - Faza rozdziela dojścia od ciszy lepiej niż amplituda na 2 z 3 nagrań (AUC 0,83 i 0,92 wobec 0,68 i 0,76),
    a na nagraniu 1 gorzej (0,54).
  - Połączenie „którykolwiek” nie dodało fałszywych alarmów w ciszy i na nagraniu 2 podwoiło liczbę wykrytych dojść.
  - Maksimum wyniku fazy w ciszy to tylko 0,35–0,59 progu, więc próg z kalibracji jest dla fazy zachowawczy. Nie
    stroimy go na tych nagraniach, bo cisza ma tylko 8 s.
  - Do decyzji o włączeniu do dashboardu potrzebne jest długie nagranie pustej strefy (fałszywe alarmy) i nagranie
    z obcym ESP32 na kanale. Cecha jest gotowa w `allAlgorithms`, więc wystarczy `pnpm compare`.
- **Uwaga do narzędzia:** `scripts/compare.ts` bierze teraz `CALIBRATION_MS` z `lib/csi/timing.ts` (60 s). Na tych
  nagraniach kalibracja 60 s nachodzi na pierwsze dojścia, a wyniki wszystkich algorytmów się psują (np. nasz ruch
  0/12 na nagraniu 2). Powyższe liczby są z kalibracją 15 s.
- **Wdrożone (2026-12-02):** faza to trzeci kanał detektora ruchu (`usePhase` w `DetectorOptions`, domyślnie włączony;
  wynik = max z kanałów kształt, moc, faza). Odtworzenie tych samych nagrań: dojścia 6/12, 5/12, 2/5 (bez fazy 3/12,
  5/12, 2/5), w ciszy bez zmian. `pnpm compare` pokazuje obie wersje („Nasz ruch” i „Nasz ruch bez fazy”).
  Kafel „Ruch” w dashboardzie pokazuje wynik kanału fazy.

## 2026-12-02 — Faza w obecności i na mapie strefy (offline)
- **Hipoteza:** (1) faza pomoże wykryć stojącego człowieka (mikroruch z amplitudy odrzuciliśmy), (2) profil fazy
  w punkcie to dodatkowe wymiary odcisku, więc lokalizacja na mapie będzie dokładniejsza.
- **Zmiana** (`dashboard/lib/csi/presence.ts`, opcja `phaseCoefficients: 8`): odchyłka oczyszczonej fazy od średniej
  kołowej pustej strefy, w tej samej bazie DCT co amplituda, doklejona do profilu. Szum każdego współczynnika
  wyznacza kalibracja, więc kanał kształtu, mikroruch i odciski korzystają z fazy bez osobnych progów.
- **Obecność** (`pnpm compare`, kalibracja 15 s; ostatnie 2 s każdego stania):

| Nagranie | Bez fazy: stania / AUC / cisza „obecny” | Z fazą: stania / AUC / cisza „obecny” |
|---|---|---|
| 2 (16-19) | 9/12 / 1,00 / 0% | **10/12** / 1,00 / 0% |
| 1 (14-18) | 8/12 / **0,89** / 0% | 8/12 / 0,80 / 0% |
| Układ V (17-11, jedno łącze) | 5/5 / 1,00 / 22% | 5/5 / 1,00 / **0%** |

- **Lokalizacja** (błąd przewidywania punktu tuż przed jego nauczeniem, w długościach łącza, punkty z ≥ 1 wcześniejszym):
  z fazą w odciskach mediana 0,35 → 0,67 (nagranie 2), 0,56 → 0,69 (nagranie 1), 0,71 → 0,62 (układ V).
  4 i 16 współczynników fazy dały podobne wyniki. **Nieudane:** faza w odciskach pogarsza mapę, prawdopodobnie
  dlatego, że profil fazy przy tej samej osobie w tym samym miejscu zmienia się między wizytami bardziej niż
  profil amplitudy (postawa, kilka cm obok), a model GP ma jedną wariancję odcisku (`ANCHOR_NOISE`) dla wszystkich wymiarów.
- **Wdrożone:** faza w kanale obecności tak, mapa bez fazy (`locPhase: false`). Lokalizacja nadal się trochę
  zmienia, bo faza zmienia moment wstrzymania doganiania dryfu profilu: nagranie 2 mediana 0,35 → 0,60 (średnia
  0,49 → 0,53), nagranie 1 i układ V bez zmian. Przy 11 punktach to w granicach szumu, ale do obserwacji.
- **Do zrobienia:** długie nagranie pustej strefy, bo przy 8 s ciszy fałszywej obecności nie da się wiarygodnie
  zmierzyć; ewentualnie osobna wariancja odcisku dla wymiarów fazy, zanim wrócimy do fazy na mapie.

## 2026-12-02 — Tempo zmian CSI: widmo zmian w czasie, rodzaj ruchu i źródła okresowe
- **Hipotezy:**
  1. Widmo zmian amplitudy w czasie odróżni chód od stania i pozwoli oszacować szybkość ruchu. Podstawa to model
     „CSI-prędkość” z CARM (Wang i in., MobiCom 2015): ścieżka, której długość zmienia się z prędkością v, daje
     oscylację amplitudy o częstotliwości f = v/λ (λ = 12,1 cm na kanale 13).
  2. Okresowe źródło nieludzkie (wentylator, firanka) daje w widmie wąską linię o stałej częstotliwości, a człowiek nie.
     Takie źródło da się więc rozpoznać i nie liczyć jako ruchu człowieka.
- **Setup i dane:** wszystko offline (`pnpm activity <zrzut>`, ten sam kod co w dashboardzie):
  - nagranie 2 (`data/dumps/2026-12-01T16-19-11-788Z.log`): jedno łącze po przekątnej strefy, firmware 20 MHz + 6 Mbit/s,
    50 ramek/s, 12 punktów w 2 rundach, 2 kalibracje po 15 s;
  - pomocniczo: nagranie 1 (`14-18-43`, stary firmware HT40 + legacy) i układ V (`17-11-39`, oba łącza);
  - do pomiaru fałszywych „okresowych”: wszystkie 13 zrzutów, razem 112 min.
- **Metoda** (`dashboard/lib/csi/activity.ts`, bez nowych zależności, FFT napisane od zera):
  1. Znormalizowana amplituda minus średni profil typu ramki, na równej siatce czasu z zegara ESP32 (najbliższa ramka,
     interpolacja tylko przy luce dłuższej niż 2 okresy). Okna liczone w czasie, siatka z `CSI_RATE` (50 albo 200).
  2. Co 0,25 s: PCA (3 składowe) zmian podnośnych w oknie 3 s i widmo mocy (okno Hanna).
  3. Energia ruchu w paśmie 0,3–10 Hz minus biały szum z pasma od 15 Hz do 0,9 częstotliwości Nyquista.
     Próg z kalibracji pustej strefy jak w detektorze ruchu: mediana + 8·MAD.
  4. Tempo = częstotliwość, poniżej której leży 80% nadwyżki energii nad szum. Prędkość zmiany długości ścieżki = tempo · λ.
  5. Linie: widmo okna 4 s (suma podnośnych), uśrednione z czasem 3 s. Szczyt ≥ 6× ponad sąsiedztwo (±1,5 Hz),
     stały w częstotliwości (±0,3 Hz) przez 5 s (przy ≥ 20× wystarczą 2 s), to źródło okresowe. Jego energię
     zastępujemy tłem, a „reszta” to ruch nieokresowy.
  6. Klasy: bezruch, ruch powolny (tempo < 2 Hz), ruch szybki (≥ 2 Hz) i źródło okresowe (wynik ≥ 1, reszta < 1,
     stała linia). Histereza: wejście po 0,5 s, wyjście po 2 s poniżej 0,8.
- **Odkrycie: w nagraniu 2 „dojście” z protokołu to w większości stanie.**
  - Przebieg względem kliknięcia punktu (12 punktów): w czasie „dojścia” moc zmian 0–8 Hz jest −3…+4 dB względem
    kalibracji, czyli tyle co w czasie stania.
  - Wyraźny ruch (+5…+12 dB) kończy się zwykle 1–2 s przed kliknięciem i wraca 12–14 s po nim.
  - Dashboard na żywo pokazał to samo: alarm ruchu włączał się 3–5 s przed kliknięciami.
  - Wniosek: osoba w większości stała już w punkcie, gdy zaczynało się „dojście” (np. ktoś inny klikał, gdy doszła).
    **Do potwierdzenia z zespołem.** Wcześniejsze „wykryte dojścia 3–5 z 12” mierzyły więc głównie okna stania.
    Samo przejście między punktami jest dobrze widoczne.
  - Etykiety do oceny:
    - stanie: 5 s stania (pewne przy obu wyjaśnieniach);
    - przejście: 12–18 s po kliknięciu, nie dalej niż do następnego kliknięcia. Wybrane po obejrzeniu danych (post hoc);
    - pusto: kalibracja krzyżowa (próg z jednej 15-sekundowej kalibracji, test na drugiej i odwrotnie);
    - dojście: etykieta z protokołu, tylko do porównania.
- **Wyniki na nagraniu 2** (okna 3 s co 0,25 s, odsetek okien w każdej klasie):

| Odcinek | Okien | bezruch | ruch powolny | ruch szybki | okresowe | Detektor ruchu: alarm |
|---|---|---|---|---|---|---|
| pusto (kalibracja krzyżowa) | 96 | 100% | 0% | 0% | 0% | 0% |
| stanie | 88 | 80% | 18% | 2% | 0% | 27% |
| dojście (protokół) | 88 | 73% | 11% | 16% | 0% | 31% |
| przejście | 142 | 25% | 22% | 54% | 0% | 75% |

| Ruch vs bezruch (zbalansowana trafność) | Tempo zmian | Detektor ruchu | AUC wyniku (tempo / detektor) |
|---|---|---|---|
| przejście vs stanie, runda 1 / runda 2 | 76% / 78% | 75% / 73% | 0,92 / 0,93 |
| dojście (protokół) vs stanie | 53% | 52% | 0,63 / 0,65 |
| przejście vs pusto | 88% | 87% | 0,97 / 0,96 |

  - Pusta strefa: 0% okien z ruchem, najwyższy wynik 0,64 progu. Detektor ruchu: 0% alarmu, najwyżej 0,71.
  - Opóźnienie: ruch po końcu stania wykryty w 12 z 12 przejść. Mediana o 0,2 s później niż detektor ruchu
    (od 4,5 s wcześniej do 0,8 s później).
  - Rodzaj ruchu, w oknach z ruchem: przejście to w 71% „ruch szybki”, stanie w 89% „ruch powolny” (razem 74%).
    Tempo chodu: mediana 2,9 Hz ≈ 0,36 m/s zmiany długości ścieżki (kwartyle 2,1–4,1 Hz).
  - Inne nagrania (przejście vs stanie, tempo zmian / detektor ruchu):
    - nagranie 1 (stary firmware): 68% / 70%, rodzaj ruchu 85%, tempo chodu 4,1 Hz ≈ 0,50 m/s;
    - układ V, łącze 1: 66% / 57%, rodzaj ruchu 78%;
    - układ V, łącze 2 (martwy środek strefy, wpis wyżej): 50% / 56%.
    Pusta strefa w układzie V się nie liczy: 2 z 3 kalibracji miały ruch (slowRatio 16–22 zamiast 1,8).
- **Odporność: test syntetyczny.** Prawdziwe ramki pustej strefy (kalibracja 1, puszczana tam i z powrotem, bez skoków
  na sklejeniach) plus syntetyczna ścieżka odbita od ruchomego obiektu: |H′ₖ| = |Hₖ|·|1 + a·e^{jθₖ(t)}|, nadmiarowe
  opóźnienie 15 ns. Zmiana jest liczona w chwilach prawdziwych ramek. **To nie jest nagranie prawdziwego wentylatora.**
  - Głośniejszy kanał (np. obce ESP32 na naszym kanale): biały szum dodany do ramek ciszy. Szum ×1,5 / ×2 / ×3 daje
    0% / 0% / 0% fałszywego ruchu, tak jak detektor ruchu. Bez PCA przy ×3 było 15%. W pierwszej wersji (interpolacja
    liniowa, bez PCA) szum ×2 dawał 43%, a ×3 89%.
  - Wentylator: odbicie od obudowy przez cały czas, łopatki 40 s z rozpędzaniem przez 2 s. Długość ścieżki drga ±λ/4,
    więc w widmie są linie f, 2f, 3f.

| Wentylator (a = 0,4) | Detektor ruchu: alarm | Tempo zmian: okresowe (po 8 s) | Ruch człowieka (po 8 s) | Ruch człowieka (pierwsze 8 s) | Rozpoznany po |
|---|---|---|---|---|---|
| 1 Hz | 97% | 100% | 0% | 40% | 6,2 s |
| 2,5 Hz | 63% | 100% | 0% | 65% | 6,7 s |
| 4 Hz | 0% | 100% | 0% | 65% | 6,7 s |
| 7 Hz | 0% | 100% | 0% | 60% | 6,7 s |
| 11 Hz (ponad pasmem ruchu 10 Hz) | 0% | 0% (linia 87× wykryta, wynik < 1) | 0% | 0% | — |
| 60 Hz (przy 50 ramkach/s alias przy nierównych odstępach) | 0% | 9% | 0% | 50% | 36 s |

  - Wentylator, szczegóły:
    - częstotliwość linii trafiona co do 0,01–0,02 Hz;
    - przy a = 0,2 wentylator rzadko przekracza próg (okresowe 8–9% okien, reszta to bezruch) i nigdy nie daje
      ruchu człowieka po ustaleniu linii;
    - detektor ruchu nie widzi wentylatora ≥ 4 Hz, bo bloki po 5 ramek (100 ms) tłumią szybkie zmiany.
      Tym samym słabo widzi szybkie składowe ruchu.
  - Wentylator i człowiek naraz (wentylator 4 Hz, syntetyczny człowiek, oba a = 0,4):
    - okna z człowiekiem to w 100% ruch człowieka (3 przebiegi);
    - okna z samym wentylatorem to w 91–98% „okresowe”.
  - Prawdziwe przejścia z dodanym wentylatorem: ruch człowieka w 71% okien (bez wentylatora 74%). Kolejne 25% to
    „okresowe”, czyli okna, w których bez wentylatora był bezruch.
  - Syntetyczny człowiek (losowa prędkość ścieżki 0,1–0,8 m/s): przy a = 0,4 wykryty po 2,0–2,2 s. Detektor ruchu:
    po 3,8 s w 1 z 3 przebiegów, w 2 nie wykrył. Przy a = 0,1 żaden z nich go nie widzi.
  - Prawdziwe dane, 112 min z ludźmi w hali: klasa „okresowe” w 0 z ~26,8 tys. kroków. Stabilna linia w 8 krokach
    (0,03%): 1,7–1,8 Hz (rytm kroków) i 0,8 Hz.
- **Koszt:** 0,8% jednego rdzenia przy 50 ramkach/s, 1,8% przy 200 ramkach/s (najdłuższe wywołanie ~20 ms).
- **Odrzucone i nieudane próby:**
  - Interpolacja liniowa na siatkę. Tłumi szum w wysokich częstotliwościach: biały szum w paśmie 15–22,5 Hz miał 0,66
    poziomu z pasma ruchu, więc odejmowanie szumu było niedoszacowane (szum ×2 dawał 43% fałszywego ruchu).
    Najbliższa ramka daje płaskie widmo szumu (0,94–1,02).
  - Suma widm 51 podnośnych bez PCA. Trafność taka sama, ale szum ×3 dawał 15% fałszywego ruchu.
    PCA (1, 2, 3 i 5 składowych): 74–78% w obu rundach, wybrane 3.
  - Miara energia/szum zamiast odejmowania szumu: 59% / 72%, 21% ruchu w pustej strefie.
  - Pasma bez najwolniejszych zmian (1–10 Hz i 2–12 Hz): 11% ruchu w pustej strefie. Wariant 2–12 Hz miał najlepszą
    trafność (86% / 83%), ale reguła zapisana przed porównaniem (najlepsza runda 1 przy 0% w pustej strefie
    i opóźnieniu ≤ +0,5 s) go wyklucza.
  - Okna: 1 s (73% / 69%, 14% w pustej strefie), 2 s (73% / 77%), 4 s (78% / 82%, ale +0,5 s opóźnienia).
    Wybrane 3 s: 76% / 78%, +0,2 s.
  - Samo tempo (środek ciężkości widma) jako cecha chód vs stanie: AUC 0,53. Chód dodaje energię we wszystkich pasmach
    do ~10 Hz, więc o tym, czy jest ruch, decyduje energia. Tempo pomaga dopiero w oknach z ruchem (szybki vs powolny).
  - Próg linii 4× i 5 s bez szybkiej ścieżki dla wyrazistych linii: rytm kroków (~1,7 Hz) dawał stabilną linię
    (wyrazistość 4,7–6,2×), a 4% okien „dojścia” wychodziło jako „okresowe”. Szczyty z ruchu człowieka dochodzą do 10×,
    syntetyczny wentylator, przy którym detektor ruchu alarmuje, daje 30–90×.
  - Pierwsze syntetyczne źródła (a ≤ 0,12) były niewidoczne. Normalizacja ramki usuwa wspólną część zmiany na wszystkich
    podnośnych, więc liczy się tylko kształt zmiany. Potrzebne było nadmiarowe opóźnienie ścieżki i a = 0,1–0,4.
  - Pierwsza wersja wentylatora włączała odbicie skokiem, co samo dawało szerokopasmowy impuls.
    Teraz obudowa odbija przez cały czas, a łopatki się rozpędzają.
- **Wnioski:**
  - Hipoteza 1 potwierdzona częściowo:
    - czy jest ruch: na poziomie okien trochę lepiej niż detektor ruchu (77% vs 74%), AUC równe;
    - rodzaj ruchu: tempo odróżnia przejście od ruchu w miejscu w 74–85% okien z ruchem;
    - szybkość: chód w tej strefie zmienia długość ścieżek z prędkością ~0,4–0,5 m/s;
    - gestów w miejscu nie sprawdziliśmy, bo nie ma nagrania z takimi etykietami.
  - Hipoteza 2 potwierdzona na danych syntetycznych:
    - wentylator, który wywołuje alarm detektora ruchu, rozpoznany w 100% okien po 6–7 s;
    - na 112 min prawdziwych danych 0 fałszywych „okresowych”;
    - człowiek przy działającym wentylatorze nadal widoczny;
    - przez pierwsze 6–7 s po włączeniu wentylator wygląda jak ruch.
    **Wymaga nagrania prawdziwego wentylatora** (protokół niżej).
- **Integracja w dashboardzie** (wyłącznie dopisana, detektor ruchu i jego alarm bez zmian):
  - pole `activity` w `Tick`, analizator w silniku (kalibruje się razem z pozostałymi detektorami);
  - kafel „Tempo zmian CSI” (`components/dashboard/activity.tsx`): klasa, tempo w Hz i m/s, linia okresowa
    i spektrogram ostatnich 20 s. Gdy alarm ruchu zbiega się z klasą „okresowe”, kafel podpowiada, że alarm
    najpewniej nie pochodzi od człowieka.
  - Sprawdzone na drugim serwerze (port 3137) z odtwarzaniem nagrania: prawdziwa cisza, syntetyczny wentylator 4 Hz,
    prawdziwe przejścia.
    - Przy wentylatorze: „źródło okresowe, linia 4,0 Hz, 76–92× ponad tłem”, detektor ruchu „spokój”.
    - Przy przejściach: „ruch szybki/powolny”, tempo np. 1,0 Hz ≈ 0,12 m/s.
- **Protokół nagrania z wentylatorem** (do zrobienia; `pnpm activity <zrzut> --protocol` liczy z niego wszystkie miary,
  `--rate` wykrywa się sam):
  1. Wentylator ustawiony w strefie ~1 m od linii nadajnik–odbiornik, wyłączony. Operator z laptopem ≥ 2 m od płytek.
  2. „Kalibruj pustą strefę”: 5 s na odejście, 60 s ciszy. Stoper od sygnału końca kalibracji.
  3. Harmonogram:
     - 0:00–0:30 pusto,
     - 0:30–1:30 wentylator włączony, nikogo w strefie,
     - 1:30–2:00 wentylator wyłączony, pusto,
     - 2:00–2:30 chód tam i z powrotem przez strefę, przez linię płytek,
     - 2:30–3:00 stanie nieruchomo w strefie,
     - 3:00–3:30 gesty w miejscu (machanie ręką, skłony) bez kroków,
     - 3:30–4:00 wyjście, pusto,
     - 4:00–4:30 wentylator włączony, pusto,
     - 4:30–5:00 wentylator nadal włączony i chód przez strefę,
     - 5:00–5:30 wentylator wyłączony, pusto.
  4. Od razu zrzut czarnej skrzynki (przycisk albo `POST /api/dump`; trzyma ostatnie 10 min).
  5. Firanka albo zasłona na przeciągu: ten sam harmonogram z firanką zamiast wentylatora.

## 2026-12-02 01:59 — Pilot 02: tor danych przy 50 pkt/s (sesja próbna)

- **Układ:** jedno łącze A → B, kanał 13, 50 pkt/s (po przeflashowaniu z 200), salka. Sesja
  `2026-12-02_0159_EXP-pilot-02_tordanych`, kalibracja 60 s w nagraniu, P0 ~1 min, 4 próby `stand` w P1.
  Próba 2 zakłócona (brak etykiet stania/wyjścia) → pominięta (`pnpm analyze ... --exclude-trial 2`).
- **Wynik (3 próby, za mało na wnioski):** wejście 3/3, alarm przy staniu 3/3, opóźnienie mediana 0,6 s (maks. 0,9 s,
  liczone od klawisza). 0 fałszywych alarmów w 3,6 min pustej strefy (< ~50/h przy 95%). d' obecności w P1 = 4,1,
  AUC 0,92 (pilot 01 przy 200 pkt/s: d' 2,1, AUC 0,84 — inna sesja i kalibracja, nie porównanie kontrolowane).
- **Tor danych:** efektywnie 49,8 pkt/s, straty ~1,4 ramki/s, maks. przerwa 200 ms. Przy 200 pkt/s (pilot 01):
  164 przyjęte/s, ~37/s odrzucone jako ponowienia, ~44/s „straty” (podejrzenie: poprawne ramki z jitterem wpadają
  w okno ponowień 1,5 ms; niesprawdzone).
- **Nagrywanie zwalidowane:** decyzja odtworzona z `csi.log` = zapisana na żywo w 3218/3218 tickach (zegar hosta
  i zegar ESP).
- **Uwaga do metodyki:** przy `confirmS = 5 s` pojawia się 1 „fałszywy alarm” — alarm z próby zapala się później niż
  wyjście + 5 s marginesu i trafia do pustej strefy. Przy dłuższym `confirmS` margines po wyjściu trzeba wydłużyć.

## 2026-12-02 02:26–04:27 — EXP-01, EXP-03, EXP-02, EXP-05 (sesje pomiarowe)

Pełne wyniki, opisy i wnioski każdej sesji: [`docs/wyniki-eksperymentow.md`](wyniki-eksperymentow.md), raporty
`pnpm analyze` w `analysis/<sesja>/`. W skrócie:

- **02:26 EXP-01, nieudana:** 13 s po kalibracji trwała zmiana otoczenia, alarm zablokowany do końca (94% pustej
  strefy), wszystkie próby nieoceniane. Analizator dostał kolumny „nieoceniane” i „czas z alarmem”.
- **02:43 EXP-01:** wejście 9/9 (P1, P2, P3 × 3), reakcja ~2 s, wygaszenie ~8 s. P2 traci stojącą osobę (pokrycie
  stania do 26%). Zmiana protokołu: P2 i P3 zamiast P4 i P5, 3 próby na pozycję, kalibracja 30 s.
- **03:04 EXP-03:** 3 fałszywe alarmy w 10 min (wszystkie z obecności, wynik ≤ 1,4 progu), 0 w pierwszych 4 min.
  Dryf tła 0,3 → 0,6 progu. Strojenie progu i `confirmS` offline nie usuwa alarmów bez utraty czułości.
- **03:46 EXP-02:** płytka C, 10 pkt/s na kanale 13 (10,2 obcej ramki/s): 0 fałszywych alarmów, 9/9 wejść, tor danych
  bez zmian.
- **04:14 EXP-05:** drgania nadajnika bez wpływu, drgania odbiornika nie maskują osoby (6/6). Fałszywe alarmy od drgań
  nierozstrzygnięte: osoba drgająca stała przy odbiorniku, płytka była przesunięta.
- **Analizator:** margines 10 s (ogon alarmu ~8 s), pusta strefa liczona dopiero od kalibracji w sesji, opcje
  `--exclude-trial` i `--until-min`.
