"""USB serial link to the wi-sense CSI nodes.

Every board runs the same firmware (../firmware). This module finds the boards,
keeps a reader thread per serial port, parses the lines they print and forwards
them to the asyncio side through a callback.
"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import serial
import serial.tools.list_ports

log = logging.getLogger("boards")

BAUD = 921600
# CP210x (ESP32-DevKitC), CH340, Espressif native USB
USB_IDS = {(0x10C4, 0xEA60), (0x1A86, 0x7523), (0x303A, 0x1001)}
ROLES = ("OFF", "TX", "RX", "TRX")

CSI_FIELDS = (
    "type", "role", "mac", "rssi", "rate", "sig_mode", "mcs", "cwb", "smoothing", "not_sounding",
    "aggregation", "stbc", "fec_coding", "sgi", "noise_floor", "ampdu_cnt", "channel",
    "secondary_channel", "local_timestamp", "ant", "sig_len", "rx_state", "real_time_set",
    "real_timestamp", "len",
)


def parse_kv(parts: list[str]) -> dict:
    out = {}
    for p in parts:
        if "=" in p:
            k, v = p.split("=", 1)
            out[k] = int(v) if v.lstrip("-").isdigit() else v
    return out


def parse_csi(line: str) -> dict | None:
    """Parse an ESP32-CSI-Tool style CSI_DATA line into a dict (csi = raw int8 list)."""
    try:
        head, raw = line.split("[", 1)
        cols = head.rstrip(",").split(",")
        if len(cols) < len(CSI_FIELDS):
            return None
        d = dict(zip(CSI_FIELDS, cols))
        csi = [int(x) for x in raw.rstrip("] \r\n").split()]
        return {
            "tx_mac": d["mac"],
            "rssi": int(d["rssi"]),
            "noise_floor": int(d["noise_floor"]),
            "ch": int(d["channel"]),
            "rate": int(d["rate"]),
            "sig_mode": int(d["sig_mode"]),
            "ts_us": int(d["local_timestamp"]),
            "len": len(csi),
            "csi": csi,
        }
    except (ValueError, KeyError):
        return None


@dataclass
class Board:
    port: str
    mac: str | None = None
    name: str | None = None
    role: str = "?"
    channel: int | None = None
    rate: int | None = None
    filter: str | None = None
    fw: str | None = None
    connected: bool = True
    last_seen: float = 0.0
    stats: dict = field(default_factory=dict)
    peers: dict = field(default_factory=dict)  # tx_mac -> {rx, csi, lost, rssi}
    csi_count: int = 0
    _peers_next: dict = field(default_factory=dict)
    _ser: serial.Serial | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock)

    @property
    def id(self) -> str:
        return self.mac or self.port

    def send(self, cmd: str) -> bool:
        with self._lock:
            if not self._ser or not self.connected:
                return False
            try:
                self._ser.write((cmd.strip() + "\n").encode())
                return True
            except serial.SerialException as e:
                log.warning("write to %s failed: %s", self.port, e)
                return False

    def public(self) -> dict:
        return {
            "id": self.id, "mac": self.mac, "name": self.name, "port": self.port, "role": self.role,
            "channel": self.channel, "rate": self.rate, "filter": self.filter, "fw": self.fw,
            "connected": self.connected, "last_seen": self.last_seen, "stats": self.stats,
            "peers": self.peers,
        }


class BoardManager:
    """Discovers boards, owns serial ports, dispatches parsed lines to `on_line`."""

    def __init__(self, loop: asyncio.AbstractEventLoop, names_file: Path,
                 on_line: Callable[[Board, str, float], None],
                 on_change: Callable[[], None]):
        self.loop = loop
        self.names_file = names_file
        self.on_line = on_line
        self.on_change = on_change
        self.boards: dict[str, Board] = {}  # port -> Board
        self.names: dict[str, str] = {}
        if names_file.exists():
            self.names = json.loads(names_file.read_text(encoding="utf-8"))

    # ---------- discovery ----------
    def scan(self) -> None:
        present = {p.device for p in serial.tools.list_ports.comports() if (p.vid, p.pid) in USB_IDS}
        for port in present:
            b = self.boards.get(port)
            if b is None or not b.connected:
                self._open(port)
        for port, b in self.boards.items():
            if b.connected and port not in present:
                self._mark_lost(b, "unplugged")

    def _open(self, port: str) -> None:
        try:
            ser = serial.Serial()
            ser.port = port
            ser.baudrate = BAUD
            ser.timeout = 0.5
            # keep EN/IO0 released so opening the port does not reset the board
            ser.dtr = False
            ser.rts = False
            ser.open()
        except serial.SerialException as e:
            log.debug("cannot open %s: %s", port, e)
            return
        b = self.boards.get(port) or Board(port=port)
        b._ser = ser
        b.connected = True
        self.boards[port] = b
        threading.Thread(target=self._reader, args=(b, ser), daemon=True, name=f"rd-{port}").start()
        b.send("STATUS")
        log.info("opened %s", port)
        self.loop.call_soon_threadsafe(self.on_change)

    def _mark_lost(self, b: Board, why: str) -> None:
        b.connected = False
        with b._lock:
            if b._ser:
                try:
                    b._ser.close()
                except Exception:
                    pass
                b._ser = None
        log.info("lost %s (%s)", b.port, why)
        self.loop.call_soon_threadsafe(self.on_change)

    def release_all(self) -> None:
        for b in self.boards.values():
            self._mark_lost(b, "shutdown")

    # ---------- reading ----------
    def _reader(self, b: Board, ser: serial.Serial) -> None:
        buf = b""
        while b.connected and b._ser is ser:
            try:
                chunk = ser.read(ser.in_waiting or 1)
            except (serial.SerialException, OSError, TypeError) as e:
                self._mark_lost(b, str(e))
                return
            if not chunk:
                continue
            buf += chunk
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                line = raw.decode("ascii", errors="replace").strip()
                if line:
                    self.loop.call_soon_threadsafe(self._handle, b, line, time.time())
            if len(buf) > 65536:  # garbage without newlines
                buf = b""

    def _handle(self, b: Board, line: str, t: float) -> None:
        b.last_seen = t
        if line.startswith("CSI_DATA"):
            b.csi_count += 1
        elif line.startswith("STATUS,"):
            kv = parse_kv(line.split(",")[1:])
            mac = kv.get("mac")
            if mac and mac != b.mac:
                b.mac = mac
                if mac not in self.names:
                    self.names[mac] = self._next_name()
                    self._save_names()
                b.name = self.names[mac]
            b.role = kv.get("role", b.role)
            b.channel = kv.get("ch", b.channel)
            b.rate = kv.get("rate", b.rate)
            b.filter = kv.get("filter", b.filter)
            b.fw = kv.get("fw", b.fw)
            self.on_change()
        elif line.startswith("STATS,"):
            b.stats = parse_kv(line.split(",")[1:])
            b.role = b.stats.get("role", b.role)
            # PEER lines follow STATS; publish the previous second's set so the UI never sees it half-filled
            b.peers, b._peers_next = b._peers_next, {}
        elif line.startswith("PEER,"):
            parts = line.split(",")
            if len(parts) > 2:
                b._peers_next[parts[1]] = parse_kv(parts[2:])
        self.on_line(b, line, t)

    # ---------- names ----------
    def _next_name(self) -> str:
        used = set(self.names.values())
        for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
            if c not in used:
                return c
        return f"node{len(used)}"

    def _save_names(self) -> None:
        self.names_file.write_text(json.dumps(self.names, indent=2), encoding="utf-8")

    def rename(self, board_id: str, name: str) -> bool:
        b = self.find(board_id)
        if not b or not b.mac:
            return False
        self.names[b.mac] = name[:24]
        b.name = self.names[b.mac]
        self._save_names()
        return True

    # ---------- lookup ----------
    def find(self, board_id: str) -> Board | None:
        for b in self.boards.values():
            if board_id in (b.mac, b.port, b.name):
                return b
        return None

    def name_of_mac(self, mac: str) -> str:
        return self.names.get(mac, mac)

    def connected(self) -> list[Board]:
        return [b for b in self.boards.values() if b.connected]
