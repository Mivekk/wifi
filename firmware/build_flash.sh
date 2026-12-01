#!/usr/bin/env bash
# Kompiluje i (opcjonalnie) wgrywa firmware ESP32-CSI-Tool z naszą konfiguracją.
# Użycie: ./build_flash.sh ap|sta [PORT]
#   ap  - odbiornik (active_ap), zbiera CSI i wysyła po USB
#   sta - nadajnik (active_sta), wysyła pakiety do odbiornika
# Wymaga ESP-IDF v4.3 w ~/esp-idf-v4.3.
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

set +u  # skrypty ESP-IDF używają nieustawionych zmiennych
source "$HOME/.espressif/python_env/idf4.3_py3.9_env/bin/activate"
source "$HOME/esp-idf-v4.3/export.sh" >/dev/null
set -u

cd "$CSI_TOOL/$PROJECT"
# sdkconfig generujemy zawsze od zera z plików w repo, żeby konfiguracja była powtarzalna.
rm -f sdkconfig
export SDKCONFIG_DEFAULTS="$HERE/sdkconfig.common;$HERE/sdkconfig.$ROLE"
idf.py reconfigure build

if [[ -n "$PORT" ]]; then
  idf.py -p "$PORT" -b 460800 flash
fi
