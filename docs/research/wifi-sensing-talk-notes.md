# Notatki: "WiFi sensing: theory, practice, challenges and limits"

- Źródło: https://youtu.be/sUDf-XT1f2M (~45 min, wykład na warsztacie o systemach wearable)
- Prelegent: grupa z NTU Singapur — autorzy Atheros CSI Tool, Splicer, SWAN (prawdopodobnie Mo Li; nazwisko nie pada w napisach)
- Surowa transkrypcja: [wifi-sensing-talk-transcript.md](wifi-sensing-talk-transcript.md)
- Uwaga: sprzęt z wykładu to karty Atheros/Intel (wiele anten, 56/114 podnośnych). ESP32 ma inne ograniczenia — patrz sekcja "Co to znaczy dla nas".

## Teza
RF sensing: nadajemy sygnał, odbieramy go po odbiciach od otoczenia. Zmiana otoczenia (ruch człowieka) zmienia parametry kanału, więc z parametrów da się wnioskować o otoczeniu. Zalety: bezkontaktowe, bez noszonego urządzenia, duży zasięg, działa na **niewspółpracujący obiekt** (intruz) — wprost argument security.

## Teoria (00:41–17:19)
- **Multipath**: sygnał idzie wieloma ścieżkami (LOS + odbicia). Na odbiorniku suma kopii, każda z tłumieniem α_i i opóźnieniem τ_i.
- Dla jednej częstotliwości suma = sinusoida tej samej częstotliwości z wypadkową amplitudą i fazą. Dla pasma: inne (α, θ) na każdej podnośnej, bo inna długość fali.
- **CSI** = H(f) = Y(f)/X(f), odpowiedź częstotliwościowa kanału na każdej podnośnej OFDM. Istnieje z powodów komunikacyjnych (OFDM, 802.11n/ac/ax), ale jest dużo bogatsza niż RSSI.
- **RSSI (stare podejście, ~20 lat)**: RADAR (Microsoft), LANDMARC (RFID). Zgrubna moc sumaryczna — mało informacji.
- **CIR / power delay profile** = IFFT(CSI). Pokazuje ile ścieżek i z jakim opóźnieniem (długością). CSI ↔ CIR przez FFT/IFFT.
- **AoA**: wiele anten, różnica drogi Δ między antenami daje kąt przyjścia. Więcej anten = lepsza rozdzielczość.
- Ruchomy człowiek zmienia konkretną ścieżkę w czasie, więc zmienia CSI. Wyodrębnienie tej ścieżki pozwala śledzić odbijający obiekt.

## Dwa podejścia (17:19–18:25)
1. **Model fizyczny**: estymacja AoA, ToF, AoD, Doppler, ścieżki i ich dynamika.
2. **ML**: mapowanie zmian CSI na ruch/lokalizację/aktywność.

Przykłady: detekcja upadku w pokoju (alarm po upadku), pisanie w powietrzu (śledzenie trajektorii dłoni z odbić, potem gotowy CNN do pisma — plug-and-play przez zmianę zbioru treningowego, bez nowych danych CSI). Inne z literatury: przez ścianę (MIT), gesty (UW), oddech i tętno, emocje, sen, poza ciała.

## Ograniczenia (21:15–23:26)
- **Różnorodność częstotliwościowa**: pasmo 20/40 MHz ogranicza rozdzielczość odległości/ścieżek.
- **Różnorodność przestrzenna**: mało anten (max 3 na typowej karcie) ogranicza rozdzielczość AoA. Limit to tory radiowe (ADC, baseband), nie same anteny.

## Ich rozwiązania
- **Splicer (MobiCom'15)**: sklejanie CSI z wielu kanałów (2,4 GHz: 80 MHz łącznie, 5 GHz: ~200 MHz). Amplituda skleja się łatwo. **Faza to "totalny bałagan"**: losowy offset na pakiet + systematyczny błąd. Źródła błędu fazy:
  - **CFO** (carrier frequency offset) — przesunięcie fazy,
  - **detektor pakietu / SFO / STO** — liniowy w częstotliwości dryf fazy,
  - ADC, łańcuch odbiorczy — CSI = kanał + sprzęt.
  Po usunięciu: lokalizacja 7–8 m → ~2,3 m, z wieloma AP poniżej metra.
- **SWAN (MobiCom'18)**: przełączanie jednego toru radiowego między wieloma antenami (mikrokontroler, przełączanie w dziesiątkach µs). Szyk kołowy 9 anten: błąd AoA ~12° → <4°, widok 360° bez niejednoznaczności lewo/prawo.
- **Wspólna estymacja (mD-Track, MobiCom'19)**: AoA + ToF + AoD + Doppler razem (matched filter wielowymiarowy + iteracyjne EM). Ścieżki nierozróżnialne w jednym wymiarze rozdzielają się w innym — super-rozdzielczość ponad limit sprzętu. Lepsze niż MUSIC 1D i SpotFi (MUSIC 2D). Rozróżnia ruch ciała / dłoni / palca.

## Narzędzia CSI (38:22–koniec)
- **Atheros CSI Tool** (NTU): sterownik ath9k, Ubuntu + OpenWrt, 802.11n, 10-bit kwantyzacja, wszystkie 56 (20 MHz) / 114 (40 MHz) podnośnych. >2000 użytkowników, >30 publikacji.
- **Intel 5300 CSI Tool** (UW, Wetherall): 8-bit, tylko 30 grup podnośnych, jedna karta.
- 10 bit = większa czułość; wygląda na "mniej stabilne" niż 5300, ale to wyższa czułość na małe zmiany, nie szum.

## Co to znaczy dla nas (ESP32, security)
- **ESP32 = 1 antena, 1 tor radiowy, 20 MHz (HT20) na 2,4 GHz, CSI int8.** Spatial diversity z wykładu niedostępna na jednej płytce — **nasze 3 płytki to rozproszone "anteny"/linki**. Różne pary TX→RX = różne ścieżki przez pokój, czyli przestrzenna różnorodność tanim kosztem (analogia do SWAN, ale przez geometrię a nie przełącznik).
- **AoA/ToF w praktyce nierealne na ESP32** (1 antena, 20 MHz ≈ 15 m rozdzielczości odległości). Lepiej: cechy statystyczne zmienności CSI (wariancja amplitudy po podnośnych, korelacja w czasie, energia Dopplera) + prosty klasyfikator/próg.
- **Faza surowa bezużyteczna** bez sanityzacji. Minimum: odwinięcie fazy (unwrap) + usunięcie dopasowania liniowego po indeksie podnośnej (zabija CFO-offset i STO-nachylenie). Alternatywa odporna: **iloraz/różnica CSI między podnośnymi** albo sama amplituda. Warto zmierzyć oba warianty — materiał do R&D.
- **Splicer (skakanie po kanałach) — odrzucić**: wymaga dużo pakietów na wielu kanałach, a fair play wymaga niskiego packet rate i jednego kanału. Dobry punkt do sekcji "odrzucone alternatywy".
- **Odporność na zakłócenia jury**: CSI liczone tylko z pakietów od naszych płytek (filtr po MAC nadawcy), obce ESP32 na kanale nie dają nam CSI, tylko zajmują medium (spadek rate'u, nie fałszywe dane). Zmienność od ludzi w tle = właściwy problem; geometria 3 linków pomaga lokalizować strefę.
- **Antyspoofing (pomysł)**: CSI jest unikalne dla pozycji i ścieżki fizycznej nadajnika. Fałszywy nadajnik z podrobionym MAC ma inny "odcisk kanału" (multipath) — można wykrywać spoofing. Pasuje do kryterium oryginalności.
- Cytować w R&D: RSSI vs CSI (dlaczego CSI), model fizyczny vs ML (dlaczego wybór), sanityzacja fazy.
