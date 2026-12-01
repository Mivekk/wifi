import unittest

from wisense.csi import parse_line
from wisense.fake_device import make_line


class ParseTests(unittest.TestCase):
    def test_roundtrip_fake_line(self):
        p = parse_line(make_line(1.0, moving=False))
        self.assertIsNotNone(p)
        self.assertEqual(p.role, "ACTIVE_AP")
        self.assertEqual(p.channel, 6)
        self.assertEqual(len(p.raw), 128)
        self.assertEqual(len(p.amplitudes()), 64)

    def test_prefix_noise_is_ignored(self):
        p = parse_line("I (123) junk " + make_line(1.0, moving=False))
        self.assertIsNotNone(p)

    def test_garbage_and_truncated_lines_rejected(self):
        self.assertIsNone(parse_line("ESP32 CSI Tool Settings"))
        self.assertIsNone(parse_line("CSI_DATA,ACTIVE_AP,AA:BB,-40,[1 2 3"))
        self.assertIsNone(parse_line(make_line(1.0, False)[:60] + "\n"))
        self.assertIsNone(parse_line("CSI_DATA,a,b,c,d,[1 2 ]"))


if __name__ == "__main__":
    unittest.main()
