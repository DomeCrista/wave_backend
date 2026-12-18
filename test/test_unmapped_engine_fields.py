import hashlib
from pathlib import Path
import tempfile
import unittest

from tools.analyze_unmapped_engine_fields import analyze, correlation, summarize


HEADER='Time Stamp,ID,Extended,Dir,Bus,LEN,D1,D2,D3,D4,D5,D6,D7,D8\n'


class UnmappedEngineFieldsTest(unittest.TestCase):
    def test_counter_statistics_distinguish_small_decreases_from_rollover(self):
        locations=[{'csv_line':i+2,'timestamp_raw':i} for i in range(3)]
        rollover=summarize([250,254,2],locations,255)
        self.assertEqual([(4,2)],rollover['modulo_steps'])
        oscillating=summarize([50,51,50],locations,255)
        self.assertEqual(1,oscillating['increases']);self.assertEqual(1,oscillating['decreases'])
        self.assertIn((255,1),oscillating['modulo_steps'])
        self.assertIsNone(correlation([1,1],[2,3]))
        self.assertAlmostEqual(1,correlation([1,2,3],[2,4,6]))

    def test_capture_audit_covers_all_residual_bits_and_compares_same_frame(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'capture.csv'
            path.write_text(HEADER+
                '1,00000208,false,Rx,0,8,1F,40,32,00,00,32,32,32\n'+
                '2,00000348,false,Rx,0,8,02,32,33,32,01,37,70,80\n'+
                '3,00000208,false,Rx,0,8,1F,40,33,02,20,33,33,33\n'+
                '4,00000348,false,Rx,0,8,00,32,33,32,01,03,71,00\n'+
                '5,00000208,false,Rx,0,7,00,00,00,00,00,00,00,00\n'+
                '6,00000208,false,Tx,0,8,00,00,00,00,00,00,00,00\n',encoding='utf-8')
            before=hashlib.sha256(path.read_bytes()).digest()
            result=analyze(path)
            self.assertEqual(before,hashlib.sha256(path.read_bytes()).digest())
            engine=result['results']['208'];states=result['results']['348']
            self.assertEqual(2,engine['frames']);self.assertEqual(1,engine['invalid_dlc'])
            self.assertEqual(1,engine['comparisons']['D7_vs_D8_raw']['equal_fraction'])
            self.assertEqual(10,len(states['per_bit']))
            self.assertEqual({1:1,0:1},states['per_bit']['D8.bit7']['counts'])
            self.assertEqual(1,states['state_context']['D6.bits7_4']['3']['known_states']['P134_Com_stEng'][7])
            self.assertEqual(1,states['state_context']['D6.bits7_4']['3']['examples'][0]['nearby_engine']['row_gap'])


if __name__=='__main__':unittest.main()
