import csv
import tempfile
import unittest
from pathlib import Path

from tools.analyze_boot_driving import HEADER, write_can


class BootDrivingExportTest(unittest.TestCase):
    def test_exact_repeat_removed_but_distinct_acquisitions_and_payloads_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'capture.csv'
            frames = [(2000, 0x123, False, 1, b'\x01'),
                      (1000, 0x123, False, 1, b'\x01'),
                      (2000, 0x123, False, 1, b'\x01'),
                      (2000, 0x123, False, 1, b'\x02')]
            result = write_can(path, frames)
            self.assertEqual(result['rows'], 3)
            with path.open(newline='') as stream:
                reader = csv.DictReader(stream)
                self.assertEqual(reader.fieldnames, HEADER)
                rows = list(reader)
            self.assertEqual([r['Time Stamp'] for r in rows], ['1000', '2000', '2000'])
            self.assertEqual([r['D1'] for r in rows], ['01', '01', '02'])

    def test_extended_and_zero_length_and_byte_padding(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'capture.csv'
            write_can(path, [(123456789, 0x1fffffff, True, 0, b''),
                             (123456790, 0x7ff, False, 2, b'\x00\xff')])
            with path.open(newline='') as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual(rows[0]['ID'], '1FFFFFFF')
            self.assertEqual(rows[0]['Extended'], 'true')
            self.assertEqual(rows[0]['LEN'], '0')
            self.assertEqual(rows[1]['D2'], 'FF')
            self.assertEqual(rows[1]['D3'], '00')
            self.assertEqual(rows[1]['Dir'], 'Rx')

    def test_invalid_frames_rejected_without_creating_csv(self):
        with tempfile.TemporaryDirectory() as folder:
            for frame in [(-1, 1, False, 1, b'\x01'), (1, 0x800, False, 1, b'\x01'),
                          (1, 1, False, 2, b'\x01'), (1, 1, False, 9, b'123456789')]:
                path = Path(folder)/'invalid.csv'
                with self.assertRaises(ValueError):
                    write_can(path, [frame])
                self.assertFalse(path.exists())


if __name__ == '__main__':
    unittest.main()
