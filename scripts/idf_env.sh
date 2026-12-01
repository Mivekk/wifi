# Do "source"-owania. Aktywuje ESP-IDF v4.3 (odpowiednik aliasu get_idf z instrukcji, p. 4.3).
IDF_DIR="${IDF_DIR:-$HOME/esp-idf-v4.3}"
IDF_PYENV="${IDF_PYENV:-$HOME/.espressif/python_env/idf4.3_py3.9_env}"
if [ ! -f "$IDF_PYENV/bin/activate" ] || [ ! -f "$IDF_DIR/export.sh" ]; then
    echo "Brak ESP-IDF v4.3 ($IDF_DIR). Uruchom najpierw: ./scripts/setup_idf.sh" >&2
    return 1 2>/dev/null || exit 1
fi
# activate i export.sh nie działają z "set -u" (używają niezdefiniowanych zmiennych)
case $- in *u*) _wisense_nounset=1; set +u;; esac
# shellcheck disable=SC1091
source "$IDF_PYENV/bin/activate"
# shellcheck disable=SC1091
source "$IDF_DIR/export.sh" >/dev/null
[ -n "${_wisense_nounset:-}" ] && { set -u; unset _wisense_nounset; }
