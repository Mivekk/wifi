# Praca z AI

Prowadzimy na bieżąco (kryterium „Praca z AI”): narzędzie · do czego · gdzie pomogło · gdzie zawiodło · szacunek tokenów/kosztu.

| Narzędzie | Zadanie | Pomogło | Zawiodło / wymagało poprawek |
|---|---|---|---|
| Claude Code | Szkielet repo, skrypty konfiguracji firmware, `wisense.check` | Klucze Kconfig sprawdzone względem ESP-IDF v4.3, więc `sdkconfig.defaults` zastępuje klikanie w menuconfig. Test na atrapie płytki (`fake_device`). | Pierwsza wersja `check.py` używała `serial.readline()`, które zawiesza się przy złym baudrate (strumień śmieci bez `\n`). Wyłapane dopiero testem scenariusza „zły baud”. |

Szacunek tokenów/kosztu: _(uzupełnić na koniec)_
