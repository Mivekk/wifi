"""Udaje odbiornik ESP32: tworzy wirtualny port szeregowy (pty) i wysyła syntetyczne linie CSI_DATA.

Pozwala rozwijać i testować kod bez płytek:
    python -m wisense.fake_device            # wypisze np. /dev/pts/7
    python -m wisense.check --port /dev/pts/7
Co 10 s przez 3 s symuluje "ruch człowieka" (większa zmienność amplitudy). Tylko Linux/macOS.
"""
from __future__ import annotations

import argparse
import math
import os
import random
import time
import tty


def make_line(t: float, moving: bool, n_sc: int = 64) -> str:
    vals = []
    for k in range(n_sc):
        base = 20 + 10 * math.sin(k / 6) if 4 < k < 60 else 0
        noise = random.gauss(0, 3.0 if moving else 0.3)
        amp = max(0.0, base + noise)
        ph = random.uniform(0, 6.28)
        vals += [int(amp * math.sin(ph)), int(amp * math.cos(ph))]
    ts = int(t * 1e6) & 0xFFFFFFFF
    meta = f"CSI_DATA,ACTIVE_AP,AA:BB:CC:00:11:22,{-45 + random.randint(-2, 2)},11,0,0,0,1,1,0,0,0,0,-95,0,6,0,{ts},0,0,0,0,{ts},384"
    return f"{meta},[{' '.join(map(str, vals))} ]\n"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--rate", type=float, default=50, help="pakiety/s")
    args = ap.parse_args()
    master, slave = os.openpty()
    tty.setraw(slave)
    print(f"Wirtualny port: {os.ttyname(slave)}  (Ctrl+C kończy)", flush=True)
    os.write(master, b"ESP32 CSI Tool Settings (fake)\n")
    t0 = time.monotonic()
    try:
        while True:
            t = time.monotonic() - t0
            os.write(master, make_line(t, moving=(t % 10) > 7).encode())
            time.sleep(1 / args.rate)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
