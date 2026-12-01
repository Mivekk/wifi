# WiFi Sensing Hackathon — kontekst projektu

Jestem na hackathonie. Temat: **Wi-Fi sensing (CSI z ESP32)** w obszarze **security / intrusion**. Mamy **trzy płytki ESP32**.
Każda decyzja techniczna ma maksymalizować punkty wg zasad oceniania poniżej.

## Warunki konieczne (bez nich projekt nie jest oceniany)
- Projekt dotyczy bezpieczeństwa / ochrony / kontroli przestrzeni na podstawie sygnału WiFi (np. wykrycie intruza, obecność w strefie, liczenie osób, domownik vs gość, upadek, otwarcie drzwi, przestawienie przedmiotu, ochrona czujnika przed oszukaniem/spoofingiem).
- **Musi używać CSI z ESP32.** Sprzęt, metody i narzędzia dowolne.
- Kod w **publicznym repozytorium GitHub** najpóźniej w chwili prezentacji.
- Kod powstaje **w trakcie hackathonu**. Wyjątek: ogólnodostępne biblioteki, ESP32-CSI-Tool i inne projekty open source — **wymienione w README**.

## Punktacja (100 + do 50 bonusu)
Każde kryterium jury ocenia 0–5; punkty = średnia / 5 × waga.

| Kryterium | Waga | Na 4–5 trzeba |
|---|---|---|
| Pomysł i oryginalność | 35 | Ciekawe, nieoczywiste podejście/zastosowanie — nie odtwarzać gotowego przykładu |
| Odporność na zakłócenia | 20 | Działa mimo zakłóceń jury (dodatkowe ESP32 na naszym kanale, ruch sieciowy, inne osoby, zmiany otoczenia); odporność **zmierzona i opisana** |
| Skuteczność działania | 15 | Wykrywa niezawodnie i szybko; podajemy **zmierzone wyniki** (trafność, liczba fałszywych alarmów, opóźnienie) |
| Kod, dokumentacja, licencje | 15 | Czytelny kod, README, pełny opis zależności z linkami i licencjami |
| Prezentacja | 10 | Jasny problem → rozwiązanie → wyniki → wnioski, w czasie |
| Praca z AI | 5 | Konkretne przykłady, gdzie AI pomogło i gdzie zawiodło, przybliżone zużycie tokenów/koszt, wnioski |
| **Bonus: demo** | do 30 | Live demo 30 (jury po demo włącza zakłócenia i prosi o powtórzenie); nagranie bez montażu tylko 10 |
| **Bonus: R&D** | do 20 | Dlaczego to podejście, odrzucone alternatywy, nieudane eksperymenty i wnioski, pomiary/porównania (np. ułożenie płytek, metody filtrowania) |

Remis: decyduje „Pomysł”, potem „Odporność”.

### Konsekwencje dla pracy
- **Celujemy w live demo** — bez demo odporność max 2/5, z nagraniem max 3/5. Przygotować też nagranie jako backup (nagrane w trakcie hackathonu, bez montażu).
- System od początku projektować pod odporność na zakłócenia (inne nadajniki na tym samym kanale, ruch sieciowy, ludzie w tle). Mieć gotowe skrypty pomiarowe i wyniki.
- Logować eksperymenty na bieżąco (także nieudane) — to materiał do bonusu R&D. Prowadzić `docs/experiments.md` (data, hipoteza, setup płytek, wynik, wniosek).
- Prowadzić na bieżąco `docs/ai-usage.md`: narzędzia, do czego, gdzie pomogło, gdzie zawiodło/wprowadziło w błąd, szacunek tokenów/kosztu.

## Licencje (wpływają na „Kod, dokumentacja i licencje”)
Każda biblioteka, model i zbiór danych → w README z **linkiem i licencją** (licencje modeli/datasetów sprawdzać osobno).
- 🟢 MIT, BSD, Apache 2.0, ISC — preferowane, bez wpływu.
- 🟡 GPL, LGPL, MPL, AGPL — dozwolone przy spełnieniu warunków, ale **max 4/5**. Unikać, jeśli jest zielona alternatywa.
- 🔴 brak licencji, niekomercyjne (CC BY-NC), „tylko do badań”, kod bez źródła — **max 2/5**. Nie używać.

Przed dodaniem zależności sprawdź jej licencję i dopisz do README.

## Fair play (kary: ostrzeżenie, potem −10 pkt)
- **Packet rate możliwie niski** — pasmo 2,4 GHz współdzielone, kanał może dzielić kilka zespołów.
- Nie uruchamiać hotspotów / dodatkowych AP bez zgody organizatorów (nasze ESP32 OK).
- Laptopy i telefony łączyć w 5 GHz.
- Celowe zakłócanie innych zespołów = dyskwalifikacja.

## Wymagana zawartość README
1. Problem i pomysł (powiązanie z security).
2. Architektura i rola każdej z 3 płytek ESP32, setup sprzętowy.
3. Instrukcja uruchomienia (flash, zbieranie CSI, przetwarzanie, UI).
4. Wyniki: trafność, fałszywe alarmy, opóźnienie, testy odporności.
5. R&D: wybory, alternatywy, nieudane eksperymenty.
6. Praca z AI (narzędzia, przykłady sukcesów/porażek, tokeny/koszt, wnioski).
7. Zależności, modele, datasety — link + licencja; licencja własnego kodu (np. MIT).

## Prezentacja (proponowany układ)
Problem i pomysł → Jak działa → Demo → Wyniki i odporność → R&D → Praca z AI.
