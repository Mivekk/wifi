# Notatki: CARM — rozpoznawanie aktywności z CSI oparte na modelu

- Źródło: https://youtu.be/BRpgckJ3nUI (~17 min, prezentacja konferencyjna)
- Praca: Nanjing University + Michigan State University. Prawdopodobnie *"Understanding and Modeling of WiFi Signal Based Human Activity Recognition"* (CARM), MobiCom 2015 — tytuł i konferencja nie padają w napisach, do weryfikacji.
- Surowa transkrypcja: [carm-activity-recognition-transcript.md](carm-activity-recognition-transcript.md)

## Teza
Wcześniejsze systemy ML na statystykach CSI (np. rozkład zmian mocy) to "czarne skrzynki": uczą się wzorców konkretnego pomieszczenia, więc po zmianie multipath przestają działać. Pewnie też łapią wzorce otoczenia zamiast ludzi. Rozwiązanie: **model fizyczny** łączący prędkość ruchu z CSI, potem aktywność z prędkością. Taki model jest odporny na zmianę otoczenia.

## Model CSI–prędkość
- Sygnał na odbiorniku = suma wektorów w płaszczyźnie IQ:
  - **ścieżki statyczne** (LOS, ściany) — stały wektor,
  - **ścieżka dynamiczna** (odbicie od człowieka) — wektor obracający się, gdy zmienia się długość ścieżki.
- Suma krąży wokół składowej statycznej, więc **amplituda oscyluje**. Fazę składowej dynamicznej da się wywnioskować z samej amplitudy, bez surowej fazy.
- Zmiana długości ścieżki o **λ** daje obrót fazy o 2π, czyli 1 cykl oscylacji amplitudy. 5 GHz: λ ≈ 5–6 cm; 2,4 GHz: λ ≈ 12,5 cm.
- Liczenie cykli daje przebytą drogę (błąd < 3 cm), a droga/czas daje prędkość.
- Częstotliwość oscylacji ≈ prędkość zmiany długości ścieżki / λ. To jest efektywnie Doppler bez fazy.
- Odporność: liniowa kombinacja ścieżek nie tworzy nowych częstotliwości. Inne otoczenie zmienia amplitudy, ale nie częstotliwość wynikającą z prędkości.
- Eksperyment: 3 klastry prędkości (siadanie wolno, chód średnio, bieg szybko) niezależnie od osoby, kierunku i otoczenia.

## Model CSI–aktywność
- Aktywność = prędkość + jej zmiany w czasie. Przykład upadku: bezruch, gwałtowne przyspieszenie, bezruch w < 0,5 s. Chód: stałe pasmo energii.
- Analiza czas–częstotliwość (spektrogram prędkości), potem **HMM**: stany = wzorce prędkości, przejścia = sekwencje.

## Pipeline CARM
1. Zbieranie CSI: N×M par anten × 30 podnośnych (Intel 5300).
2. **Odszumianie PCA**: sąsiednie podnośne mają prawie tę samą λ (różnica ~0,004 cm), więc zmieniają się skorelowanie. Fazy oscylacji mogą być przesunięte o π, więc proste sumowanie je wygasza. PCA znajduje korelację i łączy strumienie — lepsze niż filtr dolnoprzepustowy.
3. **Detekcja aktywności**: wariancja sygnału po PCA (próg).
4. **Cechy**: transformata falkowa (DWT) — energia w pasmach prędkości.
5. **Klasyfikacja**: HMM per aktywność (8 aktywności: chód, bieg, siadanie, upadek, ...), wybór najlepiej pasującego modelu. >1000 próbek.

## Wyniki
- Router + laptop, real-time, UDP, **2500 próbek CSI/s**.
- 10-fold CV: **>96%** dla 8 aktywności.
- Jedna para TX–RX wykrywa ruch do **14 m**, sala ~400 m².
- **Cross-environment**: trening w labie, test w lobby, mieszkaniu, małym biurze — **>80%** bez ponownego treningu.

## Co to znaczy dla nas (ESP32, security)
- **Najbardziej przenośna z trzech prac.** Działa na samej amplitudzie, więc omija problem losowej fazy ESP32. 1 antena wystarczy (liczba strumieni mniejsza, ale ~52 podnośne).
- **PCA po podnośnych**: wprost do użycia. Obserwacja z pracy, którą warto sprawdzić u nas: pierwsza składowa może zbierać szum impulsowy/AGC, a ruch może siedzieć w 2.–kolejnych składowych (z wiedzy o artykule, nie z nagrania — zmierzyć).
- **Detekcja intruza = próg wariancji po PCA**. Prosty, szybki, mało fałszywych alarmów, jeśli baseline jest pustą salą. Dobry pierwszy detektor i baseline do porównań w R&D.
- **Uzasadnienie packet rate (fair play)**: częstotliwość oscylacji f = v_ścieżki / λ. Chód 1 m/s, odbicie zmienia ścieżkę do ~2 m/s, przy 2,4 GHz (λ ≈ 12,5 cm) daje f ≈ 16 Hz, więc Nyquist ≥ ~32 Hz. Szybki ruch/bieg 2× więcej. Wniosek: **~50–100 pakietów/s wystarczy na prędkość; sama obecność/intruz pewnie przy 10–20/s**. 2500/s z pracy byłoby rażące na współdzielonym kanale. Zmierzyć skuteczność vs packet rate i opisać w R&D — gotowy eksperyment.
- **Odporność na zmianę otoczenia (kryterium 20 pkt)**: cechy oparte na częstotliwości oscylacji (prędkości) zamiast surowych amplitud są z założenia mniej zależne od układu pokoju. Jury przestawia przedmioty, więc taki detektor powinien się trzymać. Zmierzyć: trening/kalibracja w jednym miejscu, test po przestawieniu.
- **Inni ludzie w tle**: model widzi każdy ruch. Rozróżnienie strefy wymaga geometrii 3 linków (który link reaguje), nie samego CARM.
- **Upadek** jako alternatywny scenariusz security/safety: sygnatura "bezruch, przyspieszenie, bezruch < 0,5 s" jest prosta do wykrycia nawet bez HMM.
- Licencja: brak publicznego kodu CARM w nagraniu. Implementujemy sami na podstawie opisu, w README cytujemy jako inspirację (praca naukowa, nie zależność).
