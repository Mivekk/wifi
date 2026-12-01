"""Test połączenia: czy odbiornik (ESP32 active_ap) wysyła CSI przez USB i czy CSI reaguje na ruch.

    python -m wisense.check                     # autowykrycie portu, 10 s
    python -m wisense.check --port /dev/ttyUSB0 --duration 30 --save data/test.csv

Kod wyjścia: 0 = OK, 1 = brak danych CSI, 2 = błąd portu.
"""
from __future__ import annotations

import argparse
import statistics
import sys
import time
from collections import Counter

import serial
from serial.tools import list_ports

from wisense.csi import CsiPacket, parse_line

# VID:PID popularnych mostków USB-UART na płytkach ESP32-DevKitC
KNOWN_BRIDGES = {0x10C4: "CP210x", 0x1A86: "CH340", 0x0403: "FTDI", 0x303A: "Espressif USB"}


def find_port() -> str | None:
    cands = [p for p in list_ports.comports() if p.vid in KNOWN_BRIDGES]
    if len(cands) == 1:
        return cands[0].device
    if len(cands) > 1:
        print("Znaleziono kilka płytek - podaj --port:", file=sys.stderr)
        for p in cands:
            print(f"  {p.device}  {KNOWN_BRIDGES[p.vid]}  {p.serial_number or ''}", file=sys.stderr)
    return None


def motion_index(window: list[CsiPacket]) -> float:
    """Średnie (po podnośnych) odchylenie standardowe amplitudy w oknie. Rośnie, gdy ktoś się rusza."""
    if len(window) < 5:
        return float("nan")
    amps = [p.amplitudes() for p in window]
    n_sc = min(len(a) for a in amps)
    stds = []
    for k in range(n_sc):
        col = [a[k] for a in amps]
        if max(col) > 0:  # pomijamy podnośne puste (guard band / DC)
            stds.append(statistics.pstdev(col))
    return statistics.fmean(stds) if stds else float("nan")


def open_port(port: str, baud: int, reset: bool) -> serial.Serial:
    s = serial.Serial()
    s.port, s.baudrate, s.timeout = port, baud, 0.5
    if not reset:  # DTR/RTS niskie -> otwarcie portu nie resetuje płytki
        s.dtr = s.rts = False
    s.open()
    if reset:
        s.dtr, s.rts = False, True
        time.sleep(0.1)
        s.rts = False
    return s


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", help="np. /dev/ttyUSB0 lub COM5 (domyślnie: autowykrycie)")
    ap.add_argument("--baud", type=int, default=921600, help="musi równać się WISENSE_BAUD w firmware/config.env")
    ap.add_argument("--duration", type=float, default=10, help="czas pomiaru [s]")
    ap.add_argument("--save", help="zapisz surowe linie CSI_DATA (z czasem komputera) do pliku")
    ap.add_argument("--reset", action="store_true", help="zresetuj płytkę po otwarciu portu (zobaczysz log startowy)")
    args = ap.parse_args(argv)

    port = args.port or find_port()
    if not port:
        print("Nie znaleziono płytki. Sprawdź kabel (musi mieć linie danych) i README -> Rozwiązywanie problemów.", file=sys.stderr)
        return 2
    try:
        ser = open_port(port, args.baud, args.reset)
    except PermissionError:
        print(f"Brak uprawnień do {port}: sudo usermod -aG dialout $USER, potem wyloguj się i zaloguj.", file=sys.stderr)
        return 2
    except (serial.SerialException, OSError) as e:
        print(f"Nie można otworzyć {port}: {e}", file=sys.stderr)
        return 2

    print(f"Port {port} @ {args.baud} baud, pomiar {args.duration:.0f} s. Pomacha ręką przy płytkach - wskaźnik ruchu powinien wzrosnąć.\n")
    out = open(args.save, "w", encoding="utf-8") if args.save else None
    ser.reset_input_buffer()
    buf = bytearray()
    first_line = True  # pierwsza linia po otwarciu portu jest zwykle urwana
    packets: list[CsiPacket] = []
    window: list[CsiPacket] = []
    other: list[str] = []
    n_lines = n_bad = n_bytes = n_nonascii = 0
    t0 = tick = time.monotonic()
    try:
        while time.monotonic() - t0 < args.duration:
            # Własne składanie linii: ser.readline() nigdy nie wraca, gdy płytka sypie śmieci bez '\n'
            chunk = ser.read(max(1, ser.in_waiting))
            n_bytes += len(chunk)
            n_nonascii += sum(1 for b in chunk if b > 126 or (b < 32 and b not in (9, 10, 13)))
            buf += chunk
            if len(buf) > 65536 and b"\n" not in buf:
                buf.clear()  # to nie są linie tekstu
            lines = []
            while (nl := buf.find(b"\n")) >= 0:
                lines.append(bytes(buf[:nl]))
                del buf[:nl + 1]
            if first_line and lines:
                lines.pop(0)
                first_line = False
            for raw_line in lines:
                text = raw_line.decode("ascii", errors="replace").strip()
                if not text:
                    continue
                n_lines += 1
                pkt = parse_line(text)
                if pkt:
                    packets.append(pkt)
                    window.append(pkt)
                    if out:
                        out.write(f"{time.time():.6f},{text}\n")
                elif "CSI_DATA" in text:
                    n_bad += 1
                elif len(other) < 8:
                    other.append(text[:120])
            now = time.monotonic()
            if now - tick >= 1.0:
                last = window[-1] if window else None
                mi = motion_index(window)
                print(f"t={now - t0:4.0f}s  pakiety/s={len(window):3d}  "
                      + (f"RSSI={last.rssi:4d} dBm  ruch={mi:5.2f}  {'#' * min(40, int(mi * 4)) if mi == mi else ''}"
                         if last else "(brak CSI)"))
                window, tick = [], now
    except serial.SerialException as e:
        print(f"Port przestał działać: {e}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        pass
    finally:
        ser.close()
        if out:
            out.close()

    elapsed = max(time.monotonic() - t0, 1e-9)
    print("\n=== Raport ===")
    print(f"bajty: {n_bytes}, linie: {n_lines}, poprawne CSI: {len(packets)}, uszkodzone CSI: {n_bad}")
    if packets:
        rssi = [p.rssi for p in packets]
        print(f"tempo: {len(packets) / elapsed:.1f} pakietów/s")
        print(f"RSSI: min {min(rssi)} / śr {statistics.fmean(rssi):.1f} / max {max(rssi)} dBm")
        print(f"kanał: {sorted({p.channel for p in packets})}, nadajniki (MAC): {dict(Counter(p.mac for p in packets))}")
        print(f"podnośne: {len(packets[-1].raw) // 2}  (oczekiwane 64 w trybie LLTF)")
    if other:
        print("inne linie z płytki (pierwsze):")
        for o in other:
            print("   |", o)

    if packets:
        rate = len(packets) / elapsed
        if rate < 5:
            print(f"\nWARN: tylko {rate:.1f} pakietów/s - nadajnik słabo połączony albo za mały packet rate.")
        print("\nPASS: odbiornik wysyła CSI.")
        return 0
    print("\nFAIL: brak linii CSI_DATA.")
    if n_bytes == 0:
        print(" - Cisza na porcie: to nie ten port, płytka wisi w resecie (wciśnij EN) albo kabel bez linii danych.")
    elif n_nonascii / max(n_bytes, 1) > 0.3:
        print(f" - Śmieci zamiast tekstu: niezgodna prędkość. Firmware vs --baud {args.baud} (WISENSE_BAUD).")
    else:
        print(" - Płytka żyje, ale nie ma CSI: (1) to na pewno odbiornik (active_ap)? (2) w firmware włączone WiFi CSI?")
        print("   (3) nadajnik włączony i ma identyczne SSID/hasło/kanał? (4) po zmianie configu: idf.py fullclean i build.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
