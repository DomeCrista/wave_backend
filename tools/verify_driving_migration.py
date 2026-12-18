"""DEPRECATED (ADR-0090): Driving v2 tool. Verify additive migration on a consistent temporary copy; source is read-only."""
import argparse
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from backend.core.storage import TelemetryStorage


def fingerprint(c,tables):
    result={}
    for table in tables:
        digest=hashlib.sha256();count=0
        # Deterministic ordering over complete row values; no assumptions about rowid.
        cols=len(c.execute('PRAGMA table_info("'+table+'")').fetchall())
        order=','.join(str(i+1) for i in range(cols))
        for row in c.execute('SELECT * FROM "'+table+'" ORDER BY '+order):
            digest.update(repr(tuple(row)).encode());count+=1
        result[table]={'rows':count,'sha256':digest.hexdigest()}
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--source',type=Path,required=True)
    args=p.parse_args()
    with tempfile.TemporaryDirectory(prefix='wave-driving-migration-') as tmp:
        target=Path(tmp)/'copy.sqlite3'
        with closing(sqlite3.connect(args.source.resolve().as_uri()+'?mode=ro',uri=True)) as source,closing(sqlite3.connect(target)) as copy:
            source.backup(copy)
            old=copy.execute('PRAGMA user_version').fetchone()[0]
            tables=[r[0] for r in copy.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
            before=fingerprint(copy,tables)
        storage=TelemetryStorage(target)
        try:
            after=fingerprint(storage.connection,tables)
            assert before==after,'historical rows changed'
            assert storage.connection.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
            assert not storage.connection.execute('PRAGMA foreign_key_check').fetchall()
            print(json.dumps({'from_schema':old,'to_schema':6,'original_tables':before,
                'preserved':True,'backup_created':storage.migration_backup_path is not None,
                'source_access':'read-only SQLite backup; only temporary copy migrated'},indent=2))
        finally:storage.close()


if __name__=='__main__':main()
