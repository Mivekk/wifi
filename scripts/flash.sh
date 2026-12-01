#!/usr/bin/env bash
# Użycie: ./scripts/flash.sh <ap|sta> [port]
#   ap  = odbiornik (active_ap):  tworzy sieć, zbiera CSI, wysyła je przez USB
#   sta = nadajnik  (active_sta): łączy się z AP i wysyła pakiety
set -euo pipefail
ROLE="${1:-}"; PORT="${2:-}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CSI_TOOL_DIR="${CSI_TOOL_DIR:-$HOME/ESP32-CSI-Tool}"
case "$ROLE" in ap) PROJ=active_ap;; sta) PROJ=active_sta;;
    *) echo "Użycie: $0 <ap|sta> [port]" >&2; exit 2;; esac
[ -f "$CSI_TOOL_DIR/$PROJ/sdkconfig.defaults" ] || { echo "Najpierw: ./scripts/setup_firmware.sh" >&2; exit 1; }
if [ -z "$PORT" ]; then
    mapfile -t PORTS < <(ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null || true)
    [ "${#PORTS[@]}" -eq 1 ] || { echo "Podaj port (znaleziono: ${PORTS[*]:-brak}). Brak portu? Zobacz README -> Rozwiązywanie problemów." >&2; exit 1; }
    PORT="${PORTS[0]}"
fi
# shellcheck disable=SC1091
source "$REPO_ROOT/scripts/idf_env.sh"
cd "$CSI_TOOL_DIR/$PROJ"
idf.py build
# Bez "monitor" - dane czyta python -m wisense.check (idf.py monitor wymaga TTY)
idf.py -p "$PORT" -b "${FLASH_BAUD:-460800}" flash
echo "OK: wgrano $PROJ na $PORT. Sprawdź: python -m wisense.check --port $PORT   (dla ap)"
