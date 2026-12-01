#!/usr/bin/env bash
# Instalacja ESP-IDF v4.3 + Python 3.9 (instrukcja, p. 4.1-4.4). Ubuntu / WSL2 Ubuntu. Wymaga sudo.
set -euo pipefail
IDF_DIR="${IDF_DIR:-$HOME/esp-idf-v4.3}"

sudo apt update
sudo apt install -y git wget flex bison gperf cmake ninja-build ccache \
    libffi-dev libssl-dev dfu-util libusb-1.0-0 software-properties-common

if ! command -v python3.9 >/dev/null; then
    sudo add-apt-repository -y ppa:deadsnakes/ppa
    sudo apt update
    sudo apt install -y python3.9 python3.9-venv python3.9-dev python3.9-distutils
fi

if [ ! -d "$IDF_DIR" ]; then
    git clone -b v4.3 --recursive https://github.com/espressif/esp-idf.git "$IDF_DIR"
fi
cd "$IDF_DIR"
# Nie używamy ./install.sh - mógłby wybrać zły Python (instrukcja, p. 4.2)
python3.9 tools/idf_tools.py install
# python3.9 z deadsnakes nie ma pip -> idf_tools.py pada na "No module named pip"
python3.9 -m pip --version >/dev/null 2>&1 || python3.9 -m ensurepip --user
python3.9 tools/idf_tools.py install-python-env
# nowy setuptools (>=81) nie ma pkg_resources, którego wymaga ESP-IDF v4.3 -> idf.py odmawia pracy
"$HOME/.espressif/python_env/idf4.3_py3.9_env/bin/python" -m pip install "setuptools<81"

# p. 4.4: CMake >= 4 nie akceptuje starego cmake_minimum_required w mbedtls
CMAKE_MAJOR="$(cmake --version | head -1 | sed -E 's/[^0-9]*([0-9]+).*/\1/')"
if [ "$CMAKE_MAJOR" -ge 4 ]; then
    sed -i '1s/.*/cmake_minimum_required(VERSION 3.5)/' components/mbedtls/mbedtls/CMakeLists.txt
fi

# Dostęp do /dev/ttyUSB* bez sudo (wymaga ponownego logowania)
if ! id -nG | grep -qw dialout; then
    sudo usermod -aG dialout "$USER"
    echo ">>> Dodano $USER do grupy dialout. WYLOGUJ SIĘ i zaloguj ponownie, zanim wgrasz firmware."
fi
echo "OK: ESP-IDF v4.3 zainstalowany w $IDF_DIR"
