# Business context — wi-sense

> Dokument referencyjny: co robimy, po co i dla kogo. Czytać przed każdą pracą nad projektem.
> Oznaczenia: **[FAKT]** — potwierdzone, **[ZAŁOŻENIE]** — nasza wiedza, niezweryfikowana, **[OTWARTE]** — decyzja do podjęcia.

## 1. Problem

Kierowcy (i piesi) wjeżdżają na przejazdy kolejowe w trakcie zamykania rogatek lub już po ich zamknięciu. Pojazd zostaje uwięziony między rogatkami albo zatrzymuje się na torach. Seria wypadków w ostatnim czasie spowodowała, że temat bezpieczeństwa na przejazdach jest w Polsce bardzo nagłośniony (presja medialna i polityczna).

### Proponowana odpowiedź rządu — [ZAŁOŻENIE]

Według naszej wiedzy (niezweryfikowane) rząd rozważa obowiązkowe **zwalnianie pociągów przed przejazdami** do określonej prędkości.

- Może to ograniczyć skutki wypadków (krótsza droga hamowania, mniejsza energia zderzenia).
- Koszt: znaczne wydłużenie czasów przejazdu na całej sieci.
  - **Pociągi pasażerskie** — i tak notorycznie opóźnione, będą jeszcze wolniejsze.
  - **Pociągi towarowe** — opóźnienia przenoszą się na logistykę i gospodarkę (łańcuchy dostaw, przepustowość linii, infrastruktura ogólnopolska).
- Rozwiązanie „dla wszystkich, zawsze": pociąg zwalnia nawet wtedy, gdy przejazd jest pusty — czyli w zdecydowanej większości przypadków niepotrzebnie.

**Do weryfikacji:** treść i status propozycji (projekt rozporządzenia? zapowiedź?), progi prędkości, kategorie przejazdów, których dotyczy, harmonogram.

**Weryfikacja 2026-12-01:** nie znaleźliśmy rządowej propozycji obowiązkowego zwalniania pociągów. Zwalnianie do 20 km/h przed przejazdami to protest Związku Zawodowego Maszynistów (11.09.2026) po katastrofie z 9.09.2026; minister infrastruktury zapowiedział w odpowiedzi pilne zaostrzenie kar dla kierowców. Fakty i źródła: `docs/outreach.md`.

## 2. Nasza propozycja

**Wykrywać faktyczną blokadę przejazdu i reagować tylko wtedy, gdy ona istnieje** — zamiast spowalniać każdy pociąg przed każdym przejazdem.

### Jak to działa (koncepcja)

1. **Sensory WiFi sensing** — nadajniki i odbiorniki WiFi rozmieszczone przy przejeździe. Analiza zmian sygnału radiowego (np. CSI — Channel State Information) pozwala wykryć obecność i ruch obiektów w strefie przejazdu.
2. **Silnik obliczeniowy** — klasyfikuje, czy przejazd jest zablokowany i czym:
   - samochody osobowe,
   - ciężarówki / TIR-y,
   - ludzie,
   - inne obiekty (zwierzęta, maszyny rolnicze, ładunek na torach itp.).
3. **Alarm + weryfikacja wizualna** — w momencie wykrycia blokady do odbiorców trafia:
   - informacja, że na przejeździe trzeba sprawdzić sytuację (alert, typ obiektu, lokalizacja przejazdu),
   - **surowy obraz z kamery** przy przejeździe.
4. **Odbiorcy alarmu:**
   - **dyspozytor ruchu** — decyzja o dalszych działaniach (zatrzymanie / ograniczenie ruchu),
   - **pociąg (maszynista)** — wiedza o zagrożeniu na wyprzedzeniu, możliwość hamowania.

Człowiek (dyspozytor, maszynista) podejmuje decyzję na podstawie obrazu — system wykrywa i informuje, nie steruje ruchem automatycznie. **[ZAŁOŻENIE — do potwierdzenia jako decyzja projektowa]**

### Dlaczego WiFi sensing

- Tańszy sprzęt niż radar/lidar (potencjalnie powszechnie dostępne moduły).
- Działa w ciemności, nie zależy od oświetlenia (w przeciwieństwie do samej analizy wideo).
- Mniejsze problemy z prywatnością niż ciągła analiza obrazu — kamera służy do weryfikacji, nie do detekcji.
- **[OTWARTE]** odporność na warunki atmosferyczne (deszcz, śnieg, mgła), zakłócenia od przejeżdżających pojazdów, rozróżnianie klas obiektów — do zbadania w PoC.

## 3. Propozycja wartości

| Dla kogo | Wartość |
|---|---|
| Państwo / regulator | Realna poprawa bezpieczeństwa bez paraliżowania kolei |
| Zarządca infrastruktury | Utrzymanie prędkości rozkładowych i przepustowości linii |
| Przewoźnicy pasażerscy | Brak dodatkowych opóźnień, punktualność |
| Przewoźnicy towarowi | Brak spowolnień, przewidywalność dostaw |
| Dyspozytorzy i maszyniści | Wczesna informacja o zagrożeniu z potwierdzeniem wizualnym |
| Użytkownicy dróg | Mniej wypadków śmiertelnych na przejazdach |

**Główny argument:** zwalniamy pociąg tylko wtedy, gdy przejazd faktycznie jest zablokowany, a nie zawsze.

## 4. Interesariusze — [ZAŁOŻENIE, do zweryfikowania]

- **Zarządca infrastruktury kolejowej** (PKP PLK) — właściciel przejazdów i systemów sterowania ruchem; prawdopodobny klient / decydent.
- **Regulator bezpieczeństwa** (UTK) — dopuszczenia, certyfikacja.
- **Ministerstwo Infrastruktury** — autor regulacji dot. prędkości przed przejazdami.
- **Dyspozytorzy ruchu** — główni użytkownicy alertów.
- **Maszyniści i przewoźnicy** (pasażerscy i towarowi) — odbiorcy alertów, beneficjenci braku spowolnień.
- **Zarządcy dróg / samorządy** — współodpowiedzialność za przejazdy.

## 5. Otwarte kwestie

### Techniczne
- **[OTWARTE] Gdzie liczymy?** Mikrokontroler przy przejeździe (edge), chmura, czy hybryda (detekcja na edge, klasyfikacja / archiwum w chmurze). Kryteria: opóźnienie, niezawodność przy braku łączności, koszt, zasilanie.
- **Budżet czasowy** — alert musi dotrzeć do maszynisty na tyle wcześnie, żeby zdążył wyhamować. Droga hamowania przy dużych prędkościach to setki metrów do ponad kilometra — wymaga wyliczenia czasu: detekcja + klasyfikacja + transmisja + reakcja człowieka.
- **Kanał komunikacji do pociągu** — radiołączność kolejowa, GSM-R, ETCS, osobny terminal/aplikacja w kabinie? Integracja z istniejącymi systemami.
- **Fałszywe alarmy vs przeoczenia** — przeoczenie = zagrożenie życia; za dużo fałszywych alarmów = ignorowanie systemu i spowolnienia.
- **Infrastruktura przy przejeździe** — zasilanie, łączność, montaż, odporność na wandalizm i warunki pogodowe.
- **Których przejazdów dotyczy** — kategorie przejazdów (z rogatkami / bez), priorytetyzacja wdrożenia.

### Regulacyjne i biznesowe
- Status i treść propozycji rządowej (pkt 1).
- Wymogi certyfikacji dla urządzeń związanych z bezpieczeństwem ruchu kolejowego (normy kolejowe, poziomy SIL) — wpływ na koszt i czas wdrożenia.
- RODO — obraz z kamery (osoby, tablice rejestracyjne): przechowywanie, dostęp.
- Konkurencja / istniejące rozwiązania: systemy detekcji przeszkód na przejazdach (radar, lidar, pętle indukcyjne, wideo) — co już działa w Polsce i Europie, czym się wyróżniamy (koszt, skala wdrożenia).
- Model biznesowy: sprzedaż sprzętu, abonament (SaaS), utrzymanie.

## 6. Słownik

- **WiFi sensing** — wykrywanie obecności/ruchu obiektów na podstawie zmian w propagacji sygnału WiFi między nadajnikiem a odbiornikiem.
- **CSI (Channel State Information)** — szczegółowe dane o kanale radiowym (amplituda, faza na podnośnych), podstawa większości metod WiFi sensing.
- **Dyspozytor ruchu** — osoba nadzorująca ruch pociągów na danym obszarze.
- **Przejazd kolejowy (kategorie)** — w Polsce przejazdy dzielą się na kategorie wg sposobu zabezpieczenia (rogatki, sygnalizacja, brak zabezpieczeń). **[do zweryfikowania szczegóły]**
- **Edge** — obliczenia wykonywane lokalnie, przy przejeździe, zamiast w chmurze.
