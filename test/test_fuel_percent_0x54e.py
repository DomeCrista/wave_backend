import unittest

from backend.ingest.dbc_decoder import DbcRawDecoder


class Frame:
    def __init__(self, can_id, data, age_ms=0):
        self.can_id, self.data, self.age_ms, self.observed = can_id, data, age_ms, True


class FuelPercent0x54ETests(unittest.TestCase):
    def decode(self, hex_data):
        result = DbcRawDecoder().decode([Frame(0x54E, bytes.fromhex(hex_data))])
        return [m for m in result.measurements if m.signal_name == "FILTERED_FUEL_LEVEL"]

    def test_seventh_byte_is_percentage(self):
        # boot 5947697942259516551, uptime 16846 ms: vehicle reports 40 %.
        (m,) = self.decode("0000000000002800")
        self.assertEqual((m.can_id, m.value, m.unit), (0x54E, 40.0, "%"))

    def test_invalid_marker_is_out_of_range(self):
        (m,) = self.decode("000000000000ff00")
        self.assertEqual(m.value, 255.0)
        self.assertNotIn(m.quality, (1, 2))


if __name__ == "__main__":
    unittest.main()
