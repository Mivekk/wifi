"""Run: python -m pytest manager/tests  (or python manager/tests/test_recorder.py)"""
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from boards import parse_csi  # noqa: E402
from recorder import Recorder  # noqa: E402

LINE = ("CSI_DATA,RX,1C:8F:57:3B:5F:B8,-67,11,0,0,0,0,0,0,0,0,0,-96,0,13,0,3465434330,0,84,0,0,7760.56,128,"
        "[" + " ".join(str((i % 40) - 20) for i in range(128)) + "]")


def test_parse_csi():
    d = parse_csi(LINE)
    assert d["tx_mac"] == "1C:8F:57:3B:5F:B8" and d["rssi"] == -67 and d["ch"] == 13 and d["len"] == 128


def test_rotation_and_total_cap():
    with tempfile.TemporaryDirectory() as tmp:
        r = Recorder(Path(tmp), max_file_bytes=10_000, max_total_bytes=50_000)
        r.start()
        t = time.time()
        for i in range(2000):  # ~1.2 MB of lines
            r.write("AA:BB:CC:DD:EE:FF", LINE, t + i * 0.02)
        r.stop()
        files = list(Path(tmp).glob("csi_*.csv"))
        sizes = [f.stat().st_size for f in files]
        assert max(sizes) <= 10_000, sizes
        assert sum(sizes) <= 50_000, sum(sizes)
        assert r.deleted_files > 0


if __name__ == "__main__":
    test_parse_csi()
    test_rotation_and_total_cap()
    print("ok")
