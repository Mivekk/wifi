# Ankieta walidacyjna — maszyniści i dyżurni ruchu

Cel: sprawdzić ilościowo, czy alert o zablokowanym przejeździe byłby użyteczny dla ludzi, którzy prowadzą pociągi i ruch.
Czas wypełnienia: ~2 min. Anonimowa (e-mail tylko opcjonalnie, za zgodą).
Formularz tworzy skrypt [`create_form.gs`](create_form.gs) (Google Apps Script).

## Pytania

1. **Kim jesteś?** — maszynista / pomocnik maszynisty · dyżurny ruchu / dyspozytor · dróżnik przejazdowy · inny pracownik kolei · nie pracuję na kolei
2. **Ile lat pracujesz w tej roli?** — < 2 · 2–5 · 6–15 · > 15
3. **Ile razy w ostatnich 12 miesiącach widziałeś(-aś) pojazd lub osobę na przejeździe, gdy zbliżał się pociąg?** — 0 · 1–2 · 3–5 · 6–10 · więcej niż 10
4. **Ile razy w tym czasie musiałeś(-aś) hamować nagle lub awaryjnie z tego powodu?** — 0 · 1–2 · 3–5 · więcej niż 5 · nie dotyczy (nie prowadzę pociągów)
5. **Na jakich przejazdach to się zdarza najczęściej?** (wielokrotny wybór) — z rogatkami (kat. A/B) · tylko sygnalizacja świetlna (kat. C) · bez zabezpieczeń, tylko znaki (kat. D) · nie wiem
6. **Jak przydatny byłby automatyczny alert „przejazd X zablokowany” ze zdjęciem z kamery, wysłany z wyprzedzeniem do maszynisty i dyżurnego?** — skala 1 (bezużyteczny) – 5 (bardzo przydatny)
7. **Z jakim wyprzedzeniem alert musiałby dotrzeć, żeby był użyteczny?** — < 10 s · 10–30 s · 30–60 s · > 60 s · nie wiem
8. **Ile fałszywych alarmów na tydzień (na Twojej trasie / odcinku) byłbyś(-abyś) w stanie zaakceptować?** — 0 · 1 · 2–3 · 4 lub więcej
9. **Którędy alert powinien docierać?** (wielokrotny wybór) — radiotelefon / GSM-R · ekran lub tablet w kabinie · aplikacja w telefonie służbowym · system dyżurnego ruchu · inne
10. **Gdyby wprowadzono obowiązkowe zwalnianie pociągów przed przejazdami, jak oceniasz ten pomysł w porównaniu z alertem „tylko gdy przejazd jest zablokowany”?** — wolę zwalnianie zawsze · wolę alert tylko przy zagrożeniu · oba razem · żadne · nie mam zdania
11. **Uwagi, historie, co by nie zadziałało?** (pole otwarte, opcjonalne)
12. **E-mail, jeśli zgadzasz się na krótki kontakt** (opcjonalne) — podanie oznacza zgodę na kontakt wyłącznie w sprawie tego projektu.

Uwagi do pytań:
- P10 celowo w trybie warunkowym — propozycja zwalniania pociągów to nasze **niezweryfikowane założenie**.
- P3/P4 dają liczby do slajdu („X% maszynistów hamowało awaryjnie w ostatnim roku”).
- P7/P8 to wymagania techniczne (budżet opóźnienia, tolerancja fałszywych alarmów) — materiał do R&D.

## Tekst posta (grupy kolejarskie, fora)

> Cześć! Jesteśmy zespołem na hackathonie i budujemy prototyp czujnika, który wykrywa auto albo człowieka uwięzionego na przejeździe kolejowym i od razu wysyła maszyniście i dyżurnemu alert ze zdjęciem z kamery — zamiast spowalniać każdy pociąg przed każdym przejazdem.
>
> Chcemy sprawdzić, czy to w ogóle ma sens z Waszej perspektywy, a nie tylko zza biurka. Jeśli prowadzicie pociągi albo ruch — 2 minuty, 12 krótkich pytań, anonimowo:
> 👉 [LINK]
>
> Wyniki (zbiorcze) wrzucimy tutaj wieczorem. Krytyka też mile widziana — szczególnie „to nie zadziała, bo…”. Dzięki!

Wersja krótka (komentarz / Messenger):

> Robimy na hackathonie czujnik wykrywający auto uwięzione na przejeździe (alert do maszynisty + zdjęcie). 2 min anonimowej ankiety dla kolejarzy: [LINK] — dzięki!

## Gdzie wrzucić

- Grupy na Facebooku dla maszynistów, dyżurnych ruchu i kolejarzy (wyszukaj „maszyniści”, „dyżurni ruchu”, „kolejarze”). **Przeczytaj regulamin grupy** — część zakazuje ankiet; wtedy napisz do admina.
- Znajomi kolejarze — wiadomość prywatna z wersją krótką (zwykle najwyższa odpowiedź).
- Fora i subreddity kolejowe.

## Uczciwość wyników

Próba z grup internetowych nie jest reprezentatywna (samoselekcja). W prezentacji podać: liczbę odpowiedzi, źródło (grupy FB), godziny zbierania, i że to sondaż, nie badanie.
