#!/usr/bin/env bash
# Kompiluje i (opcjonalnie) wgrywa firmware ESP32-CSI-Tool z naszą konfiguracją.
# Użycie: [RATE=N] ./build_flash.sh ap|sta [PORT]
#   ap  - odbiornik (active_ap), zbiera CSI i wysyła po USB
#   sta - nadajnik (active_sta), wysyła pakiety do odbiornika
#   RATE - pakietów/s nadajnika (tylko sta); bez niej wartość z sdkconfig.sta (50, ta sama we wszystkich
#          sesjach pomiarowych, docs/wyniki-eksperymentow.md). Dashboard musi mieć tę samą wartość w CSI_RATE (.env.local).
#          Płytka C jako generator zakłóceń: RATE=10 albo RATE=50 ./build_flash.sh sta PORT
#          (jej MAC nie może być na liście CSI_TX_MACS odbiornika).
# Wymaga ESP-IDF v4.3 w ~/esp-idf-v4.3 i pliku sdkconfig.secrets z hasłem sieci łącza (wzór: sdkconfig.secrets.example).
set -euo pipefail

ROLE=${1:?podaj rolę: ap albo sta}
PORT=${2:-}
HERE=$(cd "$(dirname "$0")" && pwd)
# Firmware z ESP32-CSI-Tool (MIT) skopiowany do repo z naszymi zmianami: firmware/esp32-csi-tool/ (patrz README).
CSI_TOOL=${CSI_TOOL:-$HERE/esp32-csi-tool}

case "$ROLE" in
  ap)  PROJECT=active_ap ;;
  sta) PROJECT=active_sta ;;
  *)   echo "nieznana rola: $ROLE" >&2; exit 1 ;;
esac

# Hasło sieci łącza jest poza repozytorium; obie płytki muszą być zbudowane z tym samym plikiem.
SECRETS="$HERE/sdkconfig.secrets"
if [[ ! -f "$SECRETS" ]]; then
  echo "brak $SECRETS: skopiuj sdkconfig.secrets.example i wpisz hasło (to samo dla ap i sta)" >&2
  exit 1
fi

set +u  # skrypty ESP-IDF używają nieustawionych zmiennych
source "$HOME/.espressif/python_env/idf4.3_py3.9_env/bin/activate"
source "$HOME/esp-idf-v4.3/export.sh" >/dev/null
set -u

cd "$CSI_TOOL/$PROJECT"
# sdkconfig generujemy zawsze od zera z plików w repo, żeby konfiguracja była powtarzalna.
rm -f sdkconfig
export SDKCONFIG_DEFAULTS="$HERE/sdkconfig.common;$SECRETS;$HERE/sdkconfig.$ROLE"
RATE=${RATE:-}
if [[ -n "$RATE" ]]; then
  [[ "$ROLE" == sta ]] || { echo "RATE dotyczy tylko nadajnika (sta)" >&2; exit 1; }
  [[ "$RATE" =~ ^[1-9][0-9]*$ ]] || { echo "RATE musi być dodatnią liczbą całkowitą" >&2; exit 1; }
  # Późniejszy plik w SDKCONFIG_DEFAULTS nadpisuje wcześniejsze, więc ten idzie na koniec.
  RATE_FILE=$(mktemp "${TMPDIR:-/tmp}/sdkconfig.rate.XXXXXX")
  trap 'rm -f "$RATE_FILE"' EXIT
  echo "CONFIG_PACKET_RATE=$RATE" > "$RATE_FILE"
  SDKCONFIG_DEFAULTS="$SDKCONFIG_DEFAULTS;$RATE_FILE"
  echo "PACKET_RATE=$RATE (nadpisane zmienną RATE)"
fi
idf.py reconfigure build

if [[ -n "$PORT" ]]; then
  idf.py -p "$PORT" -b 460800 flash
fi
