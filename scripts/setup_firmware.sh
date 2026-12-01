#!/usr/bin/env bash
# Pobiera ESP32-CSI-Tool (MIT) i generuje sdkconfig.defaults dla odbiornika (active_ap)
# i nadajnika (active_sta) z firmware/config.env - zamiast ręcznego idf.py menuconfig.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CSI_TOOL_DIR="${CSI_TOOL_DIR:-$HOME/ESP32-CSI-Tool}"
# shellcheck disable=SC1091
source "$REPO_ROOT/firmware/config.env"

if [ ! -d "$CSI_TOOL_DIR" ]; then
    git clone https://github.com/StevenMHernandez/ESP32-CSI-Tool.git "$CSI_TOOL_DIR"
fi

common() {
cat <<CFG
# --- wygenerowane przez scripts/setup_firmware.sh z firmware/config.env - NIE EDYTUJ ---
CONFIG_ESP_WIFI_SSID="$WISENSE_SSID"
CONFIG_ESP_WIFI_PASSWORD="$WISENSE_PASSWORD"
CONFIG_WIFI_CHANNEL=$WISENSE_CHANNEL
# Component config > Wi-Fi > WiFi CSI (wymagane, domyślnie wyłączone)
CONFIG_ESP32_WIFI_CSI_ENABLED=y
# Component config > FreeRTOS > Tick rate = 1000 Hz
CONFIG_FREERTOS_HZ=1000
# Serial flasher config > monitor baud rate
CONFIG_ESPTOOLPY_MONITOR_BAUD_OTHER=y
CONFIG_ESPTOOLPY_MONITOR_BAUD_OTHER_VAL=$WISENSE_BAUD
# Common ESP32-related > Channel for console output = Custom UART0, baud
CONFIG_ESP_CONSOLE_UART_CUSTOM=y
CONFIG_ESP_CONSOLE_UART_CUSTOM_NUM_0=y
CONFIG_ESP_CONSOLE_UART_BAUDRATE=$WISENSE_BAUD
CFG
}

write_role() { # $1=katalog projektu, $2=blok specyficzny dla roli
    local dir="$CSI_TOOL_DIR/$1"
    { common; printf '%s\n' "$2"; } > "$dir/sdkconfig.defaults"
    # sdkconfig.defaults działa tylko, gdy nie ma wygenerowanego sdkconfig
    rm -f "$dir/sdkconfig" "$dir/sdkconfig.old"
    rm -rf "$dir/build"
    echo "OK: $dir/sdkconfig.defaults"
}

write_role active_ap "CONFIG_SHOULD_COLLECT_CSI=y
CONFIG_SHOULD_COLLECT_ONLY_LLTF=y
CONFIG_SEND_CSI_TO_SERIAL=y"

write_role active_sta "CONFIG_PACKET_RATE=$WISENSE_TX_RATE
# nadajnik NIE zbiera CSI - tylko wysyła pakiety
# CONFIG_SHOULD_COLLECT_CSI is not set"

echo "Dalej: ./scripts/flash.sh ap /dev/ttyUSB0   oraz   ./scripts/flash.sh sta /dev/ttyUSB1"
