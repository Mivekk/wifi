# wi-sense — opis systemu (wersja do rozmów z branżą)

> Źródło: `business_context.md` + warunki hackathonu (`CLAUDE.md`).
> Oznaczenia: **[FAKT]**, **[ZAŁOŻENIE]** — niezweryfikowane, **[PROPOZYCJA]** — nasza decyzja projektowa, do potwierdzenia w zespole.

## 1. Jedno zdanie

**Wykrywamy sygnałem WiFi, że przejazd kolejowy jest faktycznie zablokowany, gdy zbliża się pociąg, i natychmiast wysyłamy dyspozytorowi i maszyniście alert z obrazem z kamery — zamiast spowalniać każdy pociąg przed każdym przejazdem.**

## 2. Pitch w 3 zdaniach (do wiadomości / telefonu)

1. Od początku 2026 r. do października na przejazdach było 142 wypadki i kolizje, zginęły 34 osoby, a PLK przyznaje, że mimo lepszej infrastruktury liczba się nie zmniejsza; dzisiejsze odpowiedzi — lepsze zabezpieczenia przejazdów oraz wyższe kary i kampanie — działają, zanim kierowca wjedzie, ale nie pomagają, gdy auto już stoi na torach. **[FAKT — źródła w `docs/outreach.md`]**
2. Proponujemy tani czujnik oparty na WiFi sensing (analiza zakłóceń sygnału radiowego), który wykrywa pojazd lub człowieka uwięzionego na przejeździe po zamknięciu rogatek — działa w ciemności i nie wymaga ciągłej analizy wideo.
3. Alert z obrazem z kamery trafia do dyspozytora i maszynisty, a decyzję o hamowaniu podejmuje człowiek — pociąg zwalnia tylko wtedy, gdy jest realne zagrożenie.

## 3. Jak działa — przepływ

```
 rogatki zamknięte / pociąg w zapowiedzi  ──►  system UZBROJONY
                                                     │
 WiFi (CSI) w strefie przejazdu ──► detekcja: strefa zajęta? jak długo?
                                                     │
                       zajęta dłużej niż czas na opuszczenie strefy
                                                     ▼
                ALERT: przejazd X zablokowany + typ obiektu (docelowo)
                       + zdjęcie z kamery przy przejeździe
                          │                         │
                     dyspozytor                 maszynista
                  (decyzja o ruchu)          (wczesne ostrzeżenie)
```

Kluczowe zasady:

- **Uzbrajanie tylko przy zamkniętych rogatkach / zbliżającym się pociągu.** Przy otwartych rogatkach ruch aut jest normalny i nie generuje alarmów. W realnym wdrożeniu sygnał pochodzi z istniejącej sygnalizacji przejazdowej; w PoC symulujemy go przyciskiem. **[PROPOZYCJA]**
- **Czas karencji.** Po zamknięciu rogatek pojazdy mają chwilę na opuszczenie przejazdu; alarm dopiero gdy strefa jest zajęta dłużej niż ten czas. **[PROPOZYCJA — wartość do ustalenia]**
- **WiFi wykrywa, kamera potwierdza.** Detekcja nie opiera się na obrazie (działa w ciemności, mniej problemów z prywatnością); kamera daje człowiekowi szybką weryfikację.
- **Człowiek decyduje.** System informuje, nie steruje ruchem pociągów automatycznie. **[ZAŁOŻENIE — do potwierdzenia jako decyzja projektowa]**
- **Klasyfikacja obiektu** (osobówka / TIR / człowiek / inne) — cel docelowy; w PoC wykrywamy zajętość strefy.

## 4. Co pokazujemy na hackathonie (PoC)

Makieta strefy przejazdu w sali + 3 płytki ESP32 + laptop.

| Element | Rola **[PROPOZYCJA]** |
|---|---|
| ESP32 #1 — nadajnik | Po jednej stronie „przejazdu”, wysyła pakiety z niskim packet rate (fair play). |
| ESP32 #2, #3 — odbiorniki | Po drugiej stronie; dwa łącza radiowe przecinają strefę. Zbierają CSI tylko z pakietów naszego nadajnika (filtr MAC). Dwa łącza = redundancja i zgrubna lokalizacja (która część przejazdu). |
| Laptop | Przetwarzanie CSI, logika uzbrajania i alarmu, panel „dyspozytora” z alertem i zdjęciem z kamery. |
| Przycisk / klawisz | Symulacja zamknięcia rogatek. |

Scenariusz demo: zamykamy „rogatki” → osoba (lub przedmiot) zostaje w strefie → po czasie karencji pojawia się alert ze zdjęciem. Potem to samo przy zakłóceniach jury (obce ESP32 na kanale, ruch sieciowy, ludzie w tle poza strefą).

Mierzymy: trafność, fałszywe alarmy, opóźnienie od wejścia w strefę do alertu, zachowanie przy zakłóceniach.

## 5. Czym system NIE jest

- Nie zastępuje rogatek ani sygnalizacji przejazdowej — to **dodatkowa warstwa** na istniejących przejazdach.
- Nie steruje pociągiem automatycznie.
- Nie jest certyfikowanym urządzeniem bezpieczeństwa ruchu — PoC z hackathonu. Ścieżka certyfikacji (normy kolejowe, SIL) to temat na później.
- Nie twierdzimy, że nikt tego nie robi — systemy detekcji przeszkód (radar, lidar, pętle, wideo) istnieją. Naszą tezą jest **niższy koszt**, który pozwala objąć więcej przejazdów. **[ZAŁOŻENIE — porównanie kosztów do zrobienia]**

## 6. Dla kogo

| Kto | Co zyskuje |
|---|---|
| Regulator / ministerstwo | Bezpieczeństwo bez spowalniania całej sieci |
| Zarządca infrastruktury | Utrzymane prędkości i przepustowość linii |
| Przewoźnicy pasażerscy i towarowi | Brak dodatkowych opóźnień |
| Dyspozytorzy i maszyniści | Wczesna informacja o zagrożeniu z potwierdzeniem wizualnym |
| Gminy / zarządcy dróg | Mniej wypadków na przejazdach na ich terenie |

## 7. Czego nie mówić jako faktu (dopóki nie zweryfikujemy)

- Że rząd planuje obowiązkowe zwalnianie pociągów — nie znaleźliśmy potwierdzenia. Zwalnianie do 20 km/h to był protest maszynistów (11.09.2026); rząd zapowiedział zaostrzenie kar.
- Że kolej nigdy nie wie o zablokowanym przejeździe — część przejazdów ma dróżnika lub monitoring. Do sprawdzenia: które kategorie przejazdów nie mają detekcji przeszkód.
- Że WiFi sensing jest tańszy od radaru/lidaru — brak porównania.
- Zasięg i odporność ESP32 CSI na prawdziwym przejeździe (szerokość jezdni, pogoda, przejeżdżające pojazdy) — PoC jest w sali.
- Klasyfikacja typów pojazdów — dziś to cel, nie wynik.

## 8. Pytania walidacyjne do ludzi z branży

1. Czy uwięzienie pojazdu między rogatkami to realny, częsty problem z Pana/Pani perspektywy?
2. Czy alert z obrazem z kamery, który dociera do dyspozytora / maszynisty, byłby użyteczny? Ile sekund wyprzedzenia potrzeba, żeby miał sens?
3. Co jest ważniejsze: zero przeoczeń czy mało fałszywych alarmów — i ile fałszywych alarmów to „za dużo”?
4. Kto po stronie kolei / gminy decydowałby o pilotażu takiego czujnika?
5. Czy możemy zacytować Pana/Panią (imię, stanowisko) w prezentacji?
