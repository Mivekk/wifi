# Notatki: Multipath Triangulation (MonoLoco)

- Źródło: https://youtu.be/ZICe02rX4ps (~18 min, prezentacja konferencyjna)
- Praca: University of Virginia, pierwsza autorka Elahe Soltanaghaei (nieobecna, prezentuje współautor, obecnie w Amazonie). Prawdopodobnie *"Multipath Triangulation: Decimeter-level WiFi Localization and Orientation with a Single Unaided Receiver"*, MobiSys 2018 — tytuł i konferencja nie padają w napisach, do weryfikacji.
- Surowa transkrypcja: [multipath-triangulation-transcript.md](multipath-triangulation-transcript.md)

## Problem: "unaided localization"
Ustalić pozycję **i orientację** innego urządzenia jednostronnie: tylko podsłuchując jego pakiety (nawet 1), bez współpracy nadajnika ani innych węzłów. Nie musi to być AP: dowolny węzeł, który słyszy ruch w domu, może zlokalizować wszystkie nadajniki.

## Stan wiedzy, który odrzucają
- **Triangulacja (SpotFi, ArrayTrack)**: usuwa multipath, izoluje ścieżkę LOS, kąty z wielu odbiorników. Dokładność decymetrowa, ale potrzeba ~5–6 odbiorników.
- **Trilateracja (Chronos, ToneTrack)**: skakanie po kanałach emuluje szerokie pasmo, daje ToF. Wymaga koordynacji z nadajnikiem (hopping + synchronizacja zegarów, dwukierunkowo jak RTT).

## Pomysł: multipath jako informacja, nie szum
- Każda odbita ścieżka to niezależny pomiar pozycji celu. LOS + 1 odbicie = **trójkąt wielościeżkowy**.
- Mierzą **AoA** (kąt przyjścia) i **AoD** (kąt wyjścia) obu ścieżek. Kąty wyznaczają kształt trójkąta, ale nie skalę.
- Skalę daje **względny ToF**: różnica długości ścieżek (np. "odbicie o 1 m dłuższe niż LOS"). Absolutny ToF i synchronizacja zegarów niepotrzebne.
- Geometria: "angle–relative side–angle" zamiast klasycznego ASA.
- Niewiadome: pozycja celu (x1, y1), orientacja α, punkt odbicia (x2, y2). 4 równania geometryczne, w tym jedno z Δt.

## 3D multipath resolution
- 3×3 MIMO × 30 podnośnych = **270 wartości CSI** na pakiet. Każda to suma wszystkich ścieżek.
- Model: przesunięcie fazy między antenami RX zależy od AoA, między antenami TX od AoD, między podnośnymi od ToF.
- Duży układ równań nieliniowych, solver. Zwykle 5–7 ścieżek. AoA i AoD dokładniejsze o 5–10° niż state of the art (pomiar w komorze bezechowej).

## Implementacja i wyniki
- Intel 5300, 802.11n, 40 MHz, 5 GHz. Rozdzielczość samego ToF ~7,5 m, a mimo to działa.
- Liniowy szyk 3 anten, rozstaw 2,7 cm (jak w zwykłym AP).
- 4 środowiska: komora bezechowa, dom, 2 biura, duża zagracona hala (do 16×25 m).
- Mediana błędu pozycji ~0,5 m, najgorsze środowisko ~1,3 m. Orientacja ≤ ~10°.
- ~80 cm mediany z 7 pakietów, dalej malejące zyski.
- Twierdzą, że to pierwszy system Wi-Fi z decymetrową pozycją i orientacją z jednego odbiornika, jednej częstotliwości, bez koordynacji.

## Co to znaczy dla nas (ESP32, security)
- **Wprost nie do powtórzenia na ESP32**: 1 antena, brak AoA/AoD, brak MIMO. 270 wartości CSI vs nasze ~52 podnośne × 1 link.
- **Idea przenośna**: odbicia niosą informację o geometrii nadajnika. Ten sam nadajnik w tym samym miejscu daje stabilny profil multipath, a inne miejsce daje inny. Mocny argument teoretyczny dla **antyspoofingu przez odcisk kanału**: atakujący z podrobionym MAC nie odtworzy multipath z miejsca prawdziwej płytki.
- **Odporność na obce ESP32 jury**: odbiornik "słyszy" wszystkie nadajniki na kanale. Zamiast tylko je ignorować (filtr MAC), możemy je wykrywać i oznaczać jako obce urządzenia w strefie — funkcja security, nie tylko odporność.
- **Względne zamiast absolutnych pomiarów**: ESP32 ma losowy offset fazy na pakiet (CFO/STO), więc tak jak oni używają względnego ToF zamiast absolutnego, my powinniśmy używać cech względnych (różnice/ilorazy między podnośnymi, zmiany w czasie względem baseline'u).
- Do R&D: lokalizacja nadajnika na ESP32 rozważona i odrzucona (brak anten), z odwołaniem do tej pracy.
