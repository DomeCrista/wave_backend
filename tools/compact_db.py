"""Compatta offline il DB SQLite (VACUUM INTO) senza toccare l'originale.

Uso (backend fermo!):  python tools/compact_db.py telemetry.sqlite3 telemetry.compact.sqlite3
Poi sostituire il file originale con quello compatto (e rimuovere i -wal/-shm vecchi)."""
import sqlite3
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    if not source.is_file() or target.exists():
        print("sorgente mancante o destinazione già esistente")
        return 1
    with sqlite3.connect(f"file:{source}?mode=ro", uri=True) as db:
        db.execute("VACUUM INTO ?", (str(target),))
    with sqlite3.connect(target) as db:
        if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            print("integrity_check fallito")
            return 1
    print(f"{source.stat().st_size / 1048576:.1f} MB -> {target.stat().st_size / 1048576:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
