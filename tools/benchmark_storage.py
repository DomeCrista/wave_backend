"""Synthetic SQLite benchmark. Only databases under TemporaryDirectory are opened."""
import argparse
from contextlib import closing
import json
import hashlib
from pathlib import Path
import sqlite3
import statistics
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.core.storage import TelemetryStorage, SCHEMA
from backend.ingest.service import IngestionService
from backend.ingest.signal_policy import is_integrity_field


class LegacyConnection(sqlite3.Connection):
    def execute(self, sql, parameters=()):
        sql = sql.replace("FROM messages msg CROSS JOIN measurements m ON msg.id=m.message_id",
                          "FROM measurements m JOIN messages msg ON msg.id=m.message_id")
        sql = sql.replace("FROM messages msg CROSS JOIN dbc_measurements m ON msg.id=m.message_id",
                          "FROM dbc_measurements m JOIN messages msg ON msg.id=m.message_id")
        return super().execute(sql, parameters)


class LegacyStorage(TelemetryStorage):
    """Frozen v1 layout/query baseline, restricted to the tool's temporary DB."""
    def __init__(self, path):
        self._lock = threading.RLock()
        self.connection = sqlite3.connect(path, check_same_thread=False, factory=LegacyConnection)
        self.connection.row_factory = sqlite3.Row
        self.migration_backup_path = None
        self.connection.executescript(SCHEMA)
        self.connection.execute("CREATE UNIQUE INDEX idx_messages_trip_sequence ON messages(device_id, boot_id, trip_number, sequence_number)")
        self.connection.execute("PRAGMA user_version=1")

    def list_sessions(self, device_id, limit=100, offset=0):
        limit, offset = self._page(limit, offset)
        with self._lock:
            rows = self.connection.execute("""SELECT m.boot_id, m.trip_number, t.name AS trip_name,
                MIN(m.received_at_ms) AS started_at_ms, MAX(m.received_at_ms) AS ended_at_ms,
                COUNT(*) AS message_count, MIN(m.sequence_number) AS first_sequence,
                MAX(m.sequence_number) AS last_sequence FROM messages m LEFT JOIN trip_metadata t
                ON t.device_id=m.device_id AND t.boot_id=m.boot_id AND t.trip_number=m.trip_number
                WHERE m.device_id=? GROUP BY m.boot_id,m.trip_number
                ORDER BY ended_at_ms DESC LIMIT ? OFFSET ?""", (device_id,limit,offset)).fetchall()
        return [dict(row) for row in rows]


def timed(call, repeats=5):
    samples = []
    for _ in range(repeats):
        start = time.perf_counter()
        call()
        samples.append((time.perf_counter() - start) * 1000)
    return {"median_ms": statistics.median(samples), "max_ms": max(samples)}


def seed(storage, per_trip):
    service = IngestionService(storage)
    outcome = service.ingest_hex_details((ROOT / "test/data/telemetry_v3_golden.hex").read_bytes())
    with storage.connection:
        storage.connection.execute("DELETE FROM devices")
        storage.connection.execute("DELETE FROM messages")
        storage.connection.execute("DELETE FROM trip_number_counters")
        if storage.connection.execute("PRAGMA user_version").fetchone()[0] >= 2:
            storage.connection.execute("DELETE FROM trip_stats")
    raw = outcome.envelope.SerializeToString()
    dbc = [m for m in outcome.decoded.measurements if not is_integrity_field(m.signal_name)]
    semantic = outcome.decoded.semantic_measurements
    next_id = 1
    # Two devices, two multi-hour trips each; 2 Hz is a synthetic assumption.
    for device in ("bench-a", "bench-b"):
        for trip in range(2):
            for begin in range(0, per_trip, 1000):
                stop = min(begin + 1000, per_trip)
                messages, measurements, dbcs = [], [], []
                for sequence in range(begin, stop):
                    stamp = 1700000000000 + trip * per_trip * 500 + sequence * 500
                    messages.append((next_id, device, str(trip + 1), trip, sequence,
                        sequence * 500, stamp, "synthetic", "", outcome.decoded.dbc_sha256, raw, stamp))
                    measurements.extend((next_id, m.signal_id, m.value, m.quality, m.source, m.age_ms) for m in semantic)
                    dbcs.extend((next_id, m.can_id, m.signal_name, m.unit, m.value,
                        2 if sequence % 10 == 0 else m.quality, m.age_ms + (sequence % 10) * 500) for m in dbc)
                    next_id += 1
                with storage.connection:
                    storage.connection.executemany("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", messages)
                    storage.connection.executemany("INSERT INTO measurements VALUES (?,?,?,?,?,?)", measurements)
                    storage.connection.executemany("INSERT INTO dbc_measurements VALUES (?,?,?,?,?,?,?)", dbcs)
            with storage.connection:
                storage.connection.execute("INSERT OR REPLACE INTO devices VALUES (?,?,?,?,?)",
                    (device, next_id - 1, str(trip + 1), per_trip - 1, stamp))
                storage.connection.execute("INSERT OR REPLACE INTO trip_number_counters VALUES (?,?)", (device, trip + 1))
    return service, outcome, len(dbc)


def query_bench(storage, per_trip):
    queries = {
        "devices": lambda: storage.list_devices(),
        "trips": lambda: storage.list_sessions("bench-a"),
        "publish": lambda: storage.get_trip_message("bench-a", "2", 1, per_trip - 1),
        "track": lambda: storage.list_trip_track("bench-a", "2", 1, limit=1000),
        "track_offset": lambda: storage.list_trip_track("bench-a", "2", 1, limit=100, offset=per_trip - 100),
        "semantic": lambda: storage.list_measurements("bench-a", signal_id=1, limit=100),
        "dbc": lambda: storage.list_dbc_measurements("bench-a", signal_name="P000_Com_nEng", limit=100),
        "dbc_window": lambda: storage.list_dbc_measurements("bench-a", signal_name="P000_Com_nEng",
            from_ms=1700000000000+(per_trip-100)*500, to_ms=1700000000000+per_trip*500-1, limit=100),
    }
    output = {}
    for name, query in queries.items():
        statements = []
        storage.connection.set_trace_callback(statements.append)
        metrics = timed(query)
        storage.connection.set_trace_callback(None)
        selects = list(dict.fromkeys(sql for sql in statements if sql.lstrip().upper().startswith("SELECT")))
        metrics["plans"] = [{"sql": sql, "plan": [row[3] for row in storage.connection.execute("EXPLAIN QUERY PLAN " + sql)]} for sql in selects]
        output[name] = metrics
    return output


def durability_comparison(directory, raw):
    output = {}
    for mode, batch in (("DELETE", 1), ("WAL", 1), ("WAL", 20)):
        path = Path(directory) / f"durability-{mode}-{batch}.sqlite3"
        connection = sqlite3.connect(path, timeout=0.05)
        connection.execute(f"PRAGMA journal_mode={mode}")
        connection.execute("PRAGMA synchronous=FULL")
        connection.execute("CREATE TABLE writes (id INTEGER PRIMARY KEY, raw BLOB)")
        samples = []
        for begin in range(0, 200, batch):
            start = time.perf_counter()
            with connection:
                connection.executemany("INSERT INTO writes(raw) VALUES (?)", [(raw,)] * batch)
            samples.append((time.perf_counter()-start)*1000/batch)
        reader = sqlite3.connect(path, timeout=0.05)
        reader.execute("BEGIN")
        reader.execute("SELECT * FROM writes").fetchone()
        blocked = False
        try:
            with connection:
                connection.execute("INSERT INTO writes(raw) VALUES (?)", (raw,))
        except sqlite3.OperationalError:
            blocked = True
        reader.rollback()
        reader.close()
        connection.close()
        output[f"{mode}_batch_{batch}"] = {"per_record_median_ms": statistics.median(samples),
            "reader_blocks_commit": blocked, "uncommitted_window_ms_at_2hz": (batch-1)*500}
    return output


def fingerprint(connection):
    result = {}
    for table, order in (("messages", "id"), ("measurements", "message_id, signal_id"),
                         ("dbc_measurements", "message_id, can_id, signal_name"),
                         ("devices", "device_id"), ("trip_metadata", "device_id, boot_id, trip_number"),
                         ("trip_number_counters", "device_id")):
        digest = hashlib.sha256()
        for row in connection.execute(f"SELECT * FROM {table} ORDER BY {order}"):
            # Preserve exact BLOB data and typed values in the comparison.
            digest.update(repr(tuple(row)).encode("utf-8"))
            digest.update(b"\n")
        result[table] = digest.hexdigest()
    return result


def migration_bench(source, directory):
    sys.path.insert(0, str(ROOT / "test"))
    from support.storage_v1_fixture import restore_v1_fixture
    path = Path(directory) / "v1-migration-copy.sqlite3"
    with closing(sqlite3.connect(source)) as original, closing(sqlite3.connect(path)) as target:
        original.backup(target)
        restore_v1_fixture(target)
        before = fingerprint(target)
    before_bytes = path.stat().st_size
    start = time.perf_counter()
    migrated = TelemetryStorage(path)
    elapsed = time.perf_counter()-start
    after = fingerprint(migrated.connection)
    freelist = migrated.connection.execute("PRAGMA freelist_count").fetchone()[0]
    fk_ok = not migrated.connection.execute("PRAGMA foreign_key_check").fetchall()
    backup_bytes = migrated.migration_backup_path.stat().st_size
    migrated.close()
    return {"seconds": elapsed, "all_logical_table_hashes_equal": before == after,
            "foreign_keys_ok": fk_ok, "before_bytes": before_bytes,
            "after_bytes": path.stat().st_size, "backup_bytes": backup_bytes,
            "free_pages_after": freelist, "automatic_vacuum": False}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--per-trip", type=int, default=21600)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--baseline", action="store_true", help="reproduce the v1 layout and query baseline")
    args = parser.parse_args()
    if not 1000 <= args.per_trip <= 86400:
        parser.error("per-trip must be 1000..86400")
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "synthetic.sqlite3"
        storage_type = LegacyStorage if args.baseline else TelemetryStorage
        storage = storage_type(path)
        start = time.perf_counter()
        service, outcome, dbc_count = seed(storage, args.per_trip)
        seed_s = time.perf_counter()-start
        queries = query_bench(storage, args.per_trip)
        samples = []
        for sequence in range(100):
            envelope = outcome.envelope
            envelope.device_id = "bench-insert"
            envelope.sequence_number = sequence
            start = time.perf_counter()
            service.ingest_hex(envelope.SerializeToString().hex())
            samples.append((time.perf_counter()-start)*1000)
        counts = {table: storage.count(table) for table in ("messages", "measurements", "dbc_measurements")}
        bytes_used = storage.connection.execute("PRAGMA page_count").fetchone()[0] * storage.connection.execute("PRAGMA page_size").fetchone()[0]
        inventory = {"observations_per_publish": dbc_count, "raw_preserved": True,
            "synthetic_stale_fraction": 0.1, "unchanged_value_fraction": 1.0,
            "policy": "retain every observation, including age and quality; unchanged is not absent"}
        version = storage.connection.execute("PRAGMA user_version").fetchone()[0]
        wal_bytes = Path(str(path) + "-wal").stat().st_size if Path(str(path) + "-wal").exists() else 0
        storage.close()
        def reopen():
            if args.baseline:
                with closing(sqlite3.connect(path)) as connection:
                    connection.execute("PRAGMA user_version").fetchone()
                    connection.execute("PRAGMA foreign_keys=ON")
            else:
                instance = TelemetryStorage(path)
                instance.close()
        result = {"sqlite_version": sqlite3.sqlite_version, "schema_version": version,
            "per_trip": args.per_trip, "devices": 2, "trips_per_device": 2,
            "hours_per_trip_at_synthetic_2hz": args.per_trip/7200, "seed_s": seed_s,
            "counts": counts, "database_bytes": bytes_used, "wal_bytes_before_close": wal_bytes,
            "projected_bytes_per_hour": bytes_used/(4*args.per_trip/7200),
            "ingest": {"median_ms": statistics.median(samples), "p95_ms": sorted(samples)[94], "max_ms": max(samples)},
            "startup": timed(reopen), "queries": queries, "inventory": inventory,
            "durability": durability_comparison(directory, outcome.envelope.SerializeToString())}
        if version >= 2:
            result["migration_v1_copy"] = migration_bench(path, directory)
        result["budgets"] = {
            "ingest_p95_under_10ms": result["ingest"]["p95_ms"] < 10,
            "startup_max_under_100ms": result["startup"]["max_ms"] < 100,
            "series_and_trips_max_under_10ms": all(queries[name]["max_ms"] < 10 for name in ("trips", "semantic", "dbc", "dbc_window")),
            "track_max_under_25ms": all(queries[name]["max_ms"] < 25 for name in ("track", "track_offset")),
            "growth_under_12MiB_per_hour": result["projected_bytes_per_hour"] < 12 * 1024**2,
        }
        serialized = json.dumps(result, indent=2)
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(serialized+"\n", encoding="utf-8")
        print(json.dumps({key: value for key, value in result.items() if key not in ("queries", "durability")}, indent=2))
        print(json.dumps({"queries_ms": {name: value["median_ms"] for name, value in queries.items()}, "durability": result["durability"]}, indent=2))


if __name__ == "__main__":
    main()
