import hashlib
from pathlib import Path
import tempfile
import unittest

from tools.analyze_fuel_sources_csv import analyze


HEADER = 'Time Stamp,ID,Extended,Dir,Bus,LEN,D1,D2,D3,D4,D5,D6,D7,D8\n'


class FuelSourcesCsvTest(unittest.TestCase):
    def test_absent_candidate_differs_from_observed_zero_and_capture_is_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'capture.csv'
            path.write_text(HEADER + '1,00000588,false,Rx,0,8,FE,FF,80,00,12,51,00,06\n'
                            + '2,00000208,false,Rx,0,8,3E,80,00,00,00,00,00,00\n', encoding='utf-8')
            before = hashlib.sha256(path.read_bytes()).digest()
            result = analyze(path)
            self.assertEqual({}, result['fuel_candidates']['488']['raw_counts'])
            self.assertEqual({0: 1}, result['fuel_candidates']['588']['raw_counts'])
            self.assertEqual([2000,2000], result['rpm_range'])
            self.assertEqual(before, hashlib.sha256(path.read_bytes()).digest())

    def test_nonzero_dbc_scaling_invalid_dlc_and_unusable_directions(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'capture.csv'
            path.write_text(HEADER + '1,00000488,false,Rx,0,8,50,03,00,00,00,00,00,00\n'
                            + '2,00000588,false,Rx,0,8,FE,FF,80,02,12,51,00,06\n'
                            + '3,00000588,false,Rx,0,3,FE,FF,80,00,00,00,00,00\n'
                            + '4,00000588,false,Tx,0,8,FE,FF,80,09,12,51,00,06\n'
                            + '5,00000588,true,Rx,0,8,FE,FF,80,0A,12,51,00,06\n', encoding='utf-8')
            result = analyze(path)
            self.assertEqual({240:1}, result['fuel_candidates']['488']['physical_counts'])
            self.assertEqual({160:1}, result['fuel_candidates']['588']['physical_counts'])
            self.assertEqual(1, result['fuel_candidates']['588']['invalid_dlc'])
            self.assertEqual(2, result['ids']['588'])


if __name__ == '__main__':
    unittest.main()
