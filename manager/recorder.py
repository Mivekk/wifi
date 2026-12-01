"""Rolling on-disk recording of everything the boards print.

File format (text, one record per line):
    <host_epoch_ms>,<source>,<payload>
  source  = MAC of the board that printed the line, or HOST for app events
  payload = the original board line (CSI_DATA,..., STATS,..., PEER,..., STATUS,...)
            or for HOST: EVT,<json>  (role changes, user marks, start/stop)

Files rotate at `max_file_bytes`; when the directory exceeds `max_total_bytes`
the oldest finished files are deleted.
"""
from __future__ import annotations

import json
import logging
import time
from datetime import datetime
from pathlib import Path

log = logging.getLogger("recorder")

HEADER = "# wi-sense recording v1 | <host_epoch_ms>,<board_mac|HOST>,<line> | CSI_DATA lines use ESP32-CSI-Tool columns\n"


class Recorder:
    def __init__(self, directory: Path, max_file_bytes: int = 20 * 1024 * 1024,
                 max_total_bytes: int = 2 * 1024 ** 3):
        self.dir = directory
        self.dir.mkdir(parents=True, exist_ok=True)
        self.max_file = max_file_bytes
        self.max_total = max_total_bytes
        self.enabled = False
        self._f = None
        self._path: Path | None = None
        self._cur_bytes = 0
        self._closed_bytes = 0  # bytes in finished files
        self._last_flush = 0.0
        self.deleted_files = 0

    # ---------- public ----------
    def start(self) -> None:
        if self.enabled:
            return
        self.enabled = True
        self._open_new()

    def stop(self) -> None:
        self.enabled = False
        self._close()

    def write(self, source: str, line: str, t: float) -> None:
        if not self.enabled:
            return
        rec = f"{int(t * 1000)},{source},{line}\n"
        if self._cur_bytes + len(rec) > self.max_file:
            self._close()
            self._open_new()
        self._f.write(rec)
        self._cur_bytes += len(rec)  # ascii only -> chars == bytes
        if self._closed_bytes + self._cur_bytes > self.max_total:
            self._prune()
        if t - self._last_flush > 1.0:
            self._f.flush()
            self._last_flush = t

    def event(self, kind: str, **data) -> None:
        t = time.time()
        self.write("HOST", "EVT," + json.dumps({"kind": kind, **data}, separators=(",", ":")), t)

    def files(self) -> list[dict]:
        out = []
        for p in sorted(self.dir.glob("csi_*.csv")):
            st = p.stat()
            out.append({"name": p.name, "bytes": st.st_size, "mtime": st.st_mtime,
                        "active": p == self._path})
        return out

    def state(self) -> dict:
        return {
            "enabled": self.enabled,
            "file": self._path.name if self._path else None,
            "file_bytes": self._cur_bytes,
            "total_bytes": self._closed_bytes + self._cur_bytes,
            "max_file_bytes": self.max_file,
            "max_total_bytes": self.max_total,
            "deleted_files": self.deleted_files,
        }

    # ---------- internals ----------
    def _finished_files(self) -> list[Path]:
        return sorted((p for p in self.dir.glob("csi_*.csv") if p != self._path),
                      key=lambda p: (p.stat().st_mtime, p.name))

    def _open_new(self) -> None:
        stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
        path = self.dir / f"csi_{stamp}.csv"
        i = 1
        while path.exists():
            path = self.dir / f"csi_{stamp}_{i}.csv"
            i += 1
        self._closed_bytes = sum(p.stat().st_size for p in self._finished_files())
        self._path = path
        self._f = open(path, "w", encoding="ascii", errors="replace", newline="\n", buffering=1 << 16)
        self._f.write(HEADER)
        self._cur_bytes = len(HEADER)
        log.info("recording to %s", path)
        self._prune()

    def _close(self) -> None:
        if self._f:
            self._f.close()
            self._closed_bytes += self._cur_bytes
            self._f = None
            self._path = None
            self._cur_bytes = 0

    def _prune(self) -> None:
        files = self._finished_files()
        while files and self._closed_bytes + self._cur_bytes > self.max_total:
            p = files.pop(0)
            try:
                size = p.stat().st_size
                p.unlink()
                self._closed_bytes -= size
                self.deleted_files += 1
                log.info("deleted old recording %s (%d B)", p.name, size)
            except OSError as e:
                log.warning("cannot delete %s: %s", p, e)
                break
