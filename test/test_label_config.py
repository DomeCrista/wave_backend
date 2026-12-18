import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend.core import label_config
from backend.ingest.dbc_decoder import DbcRawDecoder, RAW_CAN_IDS
from backend.ingest.human_friendly import build_dbc_catalog

ROOT = Path(__file__).resolve().parents[1]


class LabelConfigTest(unittest.TestCase):
    def test_uncollected_labels_reload_and_invalid_edits_keep_last_good(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'uncollected.json'
            data={'version':1,'dbc':{'0x072:ADC2_Req_Status':'Richiesta ADC2'}}
            path.write_text(json.dumps(data),encoding='utf-8')
            with patch.object(label_config,'UNCOLLECTED_LABEL_CONFIG_PATH',path):
                decoder=DbcRawDecoder()
                def row():
                    return next(r for r in build_dbc_catalog(decoder) if r['can_id']==0x072 and r['signal_name']=='ADC2_Req_Status')
                self.assertEqual('Richiesta ADC2',row()['label'])
                self.assertFalse(row()['collected'])
                data['dbc']['0x072:ADC2_Req_Status']='Nuovo nome ADC2'
                path.write_text(json.dumps(data),encoding='utf-8')
                expected=row()
                self.assertEqual('Nuovo nome ADC2',expected['label'])
                path.write_text('{',encoding='utf-8')
                with self.assertLogs('backend.core.label_config',level='ERROR'):
                    self.assertEqual(expected,row())
                path.write_text(json.dumps({'version':1,'dbc':{}}),encoding='utf-8')
                self.assertNotEqual(expected['label'],row()['label'])

    def test_repository_configs_partition_catalog_and_apply_custom_names(self):
        labels=label_config.load_labels()
        decoder=DbcRawDecoder()
        fallback={**labels,'dbc':{}}
        collected=[r for r in build_dbc_catalog(decoder,fallback) if r['can_id'] in RAW_CAN_IDS]
        self.assertEqual({(r['can_id'],r['signal_name']) for r in collected},set(labels['dbc']))
        configured={(r['can_id'],r['signal_name']):r for r in build_dbc_catalog(decoder,labels)}
        self.assertEqual(set(configured)-set(labels['dbc']),set(labels['dbc_uncollected']))
        self.assertFalse(set(labels['dbc']) & set(labels['dbc_uncollected']))
        for key,row in configured.items():
            self.assertEqual(key[0] in RAW_CAN_IDS,row['collected'])
            self.assertEqual(labels['dbc' if row['collected'] else 'dbc_uncollected'][key],row['label'])
        invalid=json.loads((ROOT/'config/frontend-labels.json').read_text(encoding='utf-8'))
        invalid['dbc']['0x2F5:ANGLE']='x'*513
        with self.assertRaises(ValueError):label_config._validate(invalid)

    def test_live_edits_change_only_labels_and_keep_custom_keys_distinct(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'labels.json'
            data = json.loads((ROOT/'config/frontend-labels.json').read_text(encoding='utf-8'))
            path.write_text(json.dumps(data),encoding='utf-8')
            decoder = DbcRawDecoder()
            with patch.object(label_config,'LABEL_CONFIG_PATH',path):
                original = {(s['can_id'],s['signal_name']):s for s in build_dbc_catalog(decoder)}
                data['dbc']['0x2F5:ANGLE']='Sterzo personalizzato'
                data['dbc']['0x612:INFO_NIV_CARB']='Livello serbatoio'
                data['semantic']['5']='Acceleratore personalizzato'
                path.write_text(json.dumps(data),encoding='utf-8')
                updated = {(s['can_id'],s['signal_name']):s for s in build_dbc_catalog(decoder)}
                self.assertEqual('Sterzo personalizzato',updated[(0x2F5,'ANGLE')]['label'])
                self.assertEqual('Livello serbatoio',updated[(0x612,'INFO_NIV_CARB')]['label'])
                self.assertEqual(original[(0x305,'ANGLE')],updated[(0x305,'ANGLE')])
                for key,value in original[(0x2F5,'ANGLE')].items():
                    if key!='label':self.assertEqual(value,updated[(0x2F5,'ANGLE')][key])
                self.assertEqual('Acceleratore personalizzato',label_config.frontend_labels()['semantic_labels']['5'])

    def test_bad_edit_missing_file_and_duplicates_keep_last_valid_until_repaired(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'labels.json'
            source=(ROOT/'config/frontend-labels.json').read_text(encoding='utf-8')
            with patch.object(label_config,'LABEL_CONFIG_PATH',path):
                path.write_text(source,encoding='utf-8'); expected=label_config.load_labels()
                invalid=json.loads(source);invalid['dbc']['0x2F5:ANGLE']=''
                for bad in ('{','{"version":1,"version":1}',json.dumps(invalid)):
                    path.write_text(bad,encoding='utf-8')
                    with self.assertLogs('backend.core.label_config',level='ERROR'):
                        self.assertEqual(expected,label_config.load_labels())
                path.unlink()
                with self.assertLogs('backend.core.label_config',level='ERROR'):
                    self.assertEqual(expected,label_config.load_labels())
                data=json.loads(source);data['widgets']['rpm']='Nuovo regime'
                path.write_text(json.dumps(data),encoding='utf-8')
                self.assertEqual('Nuovo regime',label_config.load_labels()['widgets']['rpm'])

    def test_first_invalid_load_fails_explicitly_and_malformed_schema_is_rejected(self):
        data=json.loads((ROOT/'config/frontend-labels.json').read_text(encoding='utf-8'))
        for key,value in [('version',True),('semantic',{}),('dbc',{'757:ANGLE':'Nome'}),('widgets',{})]:
            changed={**data,key:value}
            with self.assertRaises(ValueError):label_config._validate(changed)
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(label_config,'LABEL_CONFIG_PATH',Path(directory)/'missing.json'):
                with self.assertLogs('backend.core.label_config',level='ERROR'):
                    with self.assertRaisesRegex(ValueError,'No valid display label configuration'):
                        label_config.load_labels()


if __name__=='__main__':unittest.main()
