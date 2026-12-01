"""Parser linii CSI_DATA z ESP32-CSI-Tool (https://github.com/StevenMHernandez/ESP32-CSI-Tool, MIT).

Format linii (patrz _components/csi_component.h w ESP32-CSI-Tool):
    CSI_DATA,<role>,<mac>,<rssi>,<rate>,<sig_mode>,<mcs>,<bandwidth>,<smoothing>,
    <not_sounding>,<aggregation>,<stbc>,<fec_coding>,<sgi>,<noise_floor>,<ampdu_cnt>,
    <channel>,<secondary_channel>,<local_timestamp>,<ant>,<sig_len>,<rx_state>,
    <real_time_set>,<real_timestamp>,<len>,[<i0> <q0> <i1> <q1> ...]
"""
from __future__ import annotations

import math
from dataclasses import dataclass

N_META_FIELDS = 25  # od "CSI_DATA" do "len" włącznie
LLTF_VALUES = 128   # 64 podnośne x (imag, real) - tryb "only LLTF"


@dataclass(frozen=True)
class CsiPacket:
    role: str
    mac: str
    rssi: int
    channel: int
    noise_floor: int
    esp_timestamp_us: int
    raw: tuple[int, ...]

    def amplitudes(self) -> list[float]:
        """Amplituda na podnośną. Bufor ESP32 to pary (imag, real); amplituda nie zależy od kolejności."""
        r = self.raw
        return [math.hypot(r[i], r[i + 1]) for i in range(0, len(r) - 1, 2)]


def parse_line(line: str) -> CsiPacket | None:
    """Zwraca CsiPacket albo None, jeśli linia nie jest poprawną linią CSI_DATA.

    Linie uszkodzone (np. urwane na starcie płytki) są odrzucane, nie rzucają wyjątku.
    """
    start = line.find("CSI_DATA,")
    if start < 0:
        return None
    line = line[start:].strip()
    lb, rb = line.find(",["), line.rfind("]")
    if lb < 0 or rb < lb:
        return None
    meta = line[:lb].split(",")
    if len(meta) != N_META_FIELDS:
        return None
    try:
        raw = tuple(int(v) for v in line[lb + 2:rb].split())
        return CsiPacket(
            role=meta[1], mac=meta[2], rssi=int(meta[3]), noise_floor=int(meta[14]),
            channel=int(meta[16]), esp_timestamp_us=int(meta[18]), raw=raw,
        )
    except ValueError:
        return None
