#!/usr/bin/env bash
# Liczy sieci na kanałach 2.4 GHz (1-13) i wskazuje najmniej obciążone. Linux (nmcli).
# Uwaga: sąsiednie kanały nakładają się - liczymy też sąsiadów +-2 z mniejszą wagą.
set -euo pipefail
command -v nmcli >/dev/null || { echo "Brak nmcli. Windows: netsh wlan show networks mode=bssid" >&2; exit 1; }
nmcli -g CHAN,SIGNAL dev wifi list --rescan yes 2>/dev/null | awk -F: '
  $1>=1 && $1<=13 { n[$1]++; sig[$1]+=$2 }
  END {
    print "kanał  sieci  suma_sygnału  obciążenie(z nakładaniem)";
    best=-1;
    for (c=1;c<=13;c++) {
      load=0;
      for (d=c-4; d<=c+4; d++) if (d>=1 && d<=13) { w=1-(d>c?d-c:c-d)/5; load+=n[d]*w }
      printf "%5d  %5d  %12d  %.1f\n", c, n[c], sig[c], load;
      if (c==1||c==6||c==11) { if (best<0 || load<bl) { best=c; bl=load } }
    }
    printf "\nNajspokojniejszy z kanałów 1/6/11: %d  -> ustaw WISENSE_CHANNEL w firmware/config.env\n", best;
  }'
