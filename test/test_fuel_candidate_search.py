import hashlib
from pathlib import Path
import tempfile
import unittest

from backend.ingest.dbc_decoder import DbcRawDecoder
from tools.search_fuel_candidates import corr, covered_by, csv_followup_checks, csv_frames, field_values, motion_counter_check, refs, scan, starts


class FuelCandidateSearchTest(unittest.TestCase):
    def test_motorola_overlap_and_load_candidate_transition_evidence(self):
        decoder=DbcRawDecoder()
        self.assertEqual([],covered_by(decoder.messages[0x468],16,8,'little'))
        self.assertIn('P347_Alt_uSetPoint',covered_by(decoder.messages[0x468],32,8,'little'))
        entries=[{'loc':i+2,'data':bytes([0,0,v,0,0,0,0,0]),
                  'refs':refs((1000,10,30),5)} for i,v in enumerate([64,64,66,66,64])]
        checks=csv_followup_checks({0x468:entries},[])
        self.assertEqual([64,66,64],[p['raw_D3'] for p in checks['468_D3_transitions']])
        self.assertEqual([2,4,6],[p['line'] for p in checks['468_D3_transitions']])

    def test_endian_bit_extraction_and_constant_correlation(self):
        entries=[{'data':bytes([0xAB,0xCD])}]
        self.assertEqual([0xABCD],field_values(entries,0,16,'big'))
        self.assertEqual([0xCDAB],field_values(entries,0,16,'little'))
        self.assertEqual([0xA],field_values(entries,4,4,'little'))
        self.assertEqual([1],field_values(entries,0,1,'little'))
        self.assertIsNone(corr([0,0,0],[1,2,3]))

    def test_search_finds_synthetic_counter_without_assigning_units(self):
        frames={0x601:[]}
        for i in range(40):
            engine=(1000,15 if i>=20 else 0,30)
            reference=refs(engine,5 if i>=20 else 0)
            frames[0x601].append({'loc':i,'clock':i*500,'data':bytes([i if i>=20 else 0]),'refs':reference})
        result=scan(frames,DbcRawDecoder(),'boot')
        self.assertGreater(result['counter_candidate_count'],0)
        counter=next(c for c in result['counter_candidates'] if c['width']==8)
        self.assertEqual([],counter['dbc_overlap'])
        self.assertEqual(0,counter['rate_groups']['idle']['mean'])
        self.assertGreater(counter['rate_groups']['load']['mean'],0)

    def test_departure_requires_sustained_motion_and_counter_wrap_uses15bits(self):
        timeline=[{'loc':i,'clock':i*500,**refs((1000,15,30),speed)}
                  for i,speed in enumerate([0,0,0.5,2,3.5,4,5])]
        self.assertEqual(1,len(starts(timeline)))
        self.assertEqual([],starts([dict(p,speed=0) for p in timeline]))
        frames={0x50D:[]}
        for i,value in enumerate([32766,2,6]):
            frames[0x50D].append({'loc':i,'clock':i*500,'data':bytes([0])+value.to_bytes(2,'big')*2,
                                'refs':refs((1000,10,30),1)})
        result=motion_counter_check(frames)
        self.assertEqual(8,result['D2..D3']['rate_groups']['load']['mean'])

    def test_csv_alignment_has_row_bound_and_capture_stays_unchanged(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'capture.csv'
            header='Time Stamp,ID,Extended,Dir,Bus,LEN,D1,D2,D3,D4,D5,D6,D7,D8\n'
            path.write_text(header+'1,00000208,false,Rx,0,8,1F,40,3C,20,00,32,32,32\n'
                            +'2,0000030D,false,Rx,0,8,03,E8,00,00,00,00,00,00\n'
                            +'3,00000601,false,Rx,0,1,08,00,00,00,00,00,00,00\n',encoding='utf-8')
            before=hashlib.sha256(path.read_bytes()).digest()
            frames,metadata,timeline=csv_frames(path,DbcRawDecoder())
            self.assertEqual(before,hashlib.sha256(path.read_bytes()).digest())
            self.assertEqual(10,frames[0x601][0]['refs']['speed'])
            self.assertEqual('load',frames[0x601][0]['refs']['group'])
            self.assertEqual(3,metadata['rows'])


if __name__=='__main__':unittest.main()
