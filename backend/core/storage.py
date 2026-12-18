import logging
import sqlite3
import threading
import tempfile
from contextlib import closing, contextmanager
from pathlib import Path

from backend.ingest.decoder import TelemetrySnapshot, parse_wire_envelope
from backend.ingest.mobile_network import network_summary
from backend.ingest.battery import battery_summary
from backend.ingest.device_health import health_summary
from backend.ingest.signal_policy import is_integrity_field
from backend.live.current_trip import CurrentTripProjection
from backend.ingest.can_v5 import frame_json


LIVE_DEVICE_TIMEOUT_MS = 2000
STORAGE_SCHEMA_VERSION = 9
CACHE_KIB_MAIN = 65536      # 64 MiB per la connessione di scrittura
CACHE_KIB_READER = 32768    # 32 MiB per ciascuno dei 4 lettori
MMAP_BYTES = 536870912      # 512 MiB: DB e WAL stanno nella RAM del server


SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    device_id TEXT NOT NULL,
    boot_id TEXT NOT NULL,
    trip_number INTEGER NOT NULL DEFAULT 0,
    sequence_number INTEGER NOT NULL,
    uptime_ms INTEGER NOT NULL,
    utc_timestamp_ms INTEGER,
    firmware_version TEXT NOT NULL,
    dbc_sha256 TEXT NOT NULL,
    decoder_dbc_sha256 TEXT NOT NULL DEFAULT '',
    raw_payload BLOB NOT NULL,
    received_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS measurements (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    signal_id INTEGER NOT NULL,
    value REAL NOT NULL,
    quality INTEGER NOT NULL,
    source INTEGER NOT NULL,
    age_ms INTEGER NOT NULL,
    PRIMARY KEY(message_id, signal_id)
);
CREATE TABLE IF NOT EXISTS dbc_measurements (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    can_id INTEGER NOT NULL,
    signal_name TEXT NOT NULL,
    unit TEXT NOT NULL,
    value REAL NOT NULL,
    quality INTEGER NOT NULL,
    age_ms INTEGER NOT NULL,
    PRIMARY KEY(message_id, can_id, signal_name)
);
CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    last_message_id INTEGER NOT NULL REFERENCES messages(id),
    last_boot_id TEXT NOT NULL,
    last_sequence_number INTEGER NOT NULL,
    last_seen_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS trip_metadata (
    device_id TEXT NOT NULL,
    boot_id TEXT NOT NULL,
    trip_number INTEGER NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY(device_id, boot_id, trip_number)
);
CREATE TABLE IF NOT EXISTS trip_number_counters (
    device_id TEXT PRIMARY KEY,
    next_trip_number INTEGER NOT NULL
);
"""


class TelemetryStorage:
    def __init__(self, path: str | Path):
        self._lock = threading.RLock()
        self._arrivals: dict[str, int] = {}
        self._arrivals_lock = threading.Lock()
        self._live_state: dict[tuple, object] = {}
        self._path = str(path)
        self._readers: list[sqlite3.Connection] = []
        self._readers_lock = threading.Lock()
        self._probe: sqlite3.Connection | None = None
        self._probe_lock = threading.Lock()
        self._neutral: dict[int, int] = {}   # data_version prima → dopo di un commit neutro (vedi neutral_write)
        self._neutral_lock = threading.Lock()
        self.connection =sqlite3.connect(path, check_same_thread=False)
        self.connection.row_factory = sqlite3.Row
        self.migration_backup_path: Path | None = None
        self._current_trip = CurrentTripProjection()
        # limite successivo appreso dai viaggi (WI-176): `f(device, publish, current_trip) -> dict | None`, impostato dal servizio
        self.next_limit = None
        try:
            self._initialize_schema()
            self.connection.execute("PRAGMA journal_mode = WAL")
            self.connection.execute("PRAGMA synchronous = FULL")
            self._tune(self.connection, CACHE_KIB_MAIN)
        except Exception:
            self.connection.close()
            raise

    def _check_integrity(self) -> None:
        if [row[0] for row in self.connection.execute("PRAGMA integrity_check")] != ["ok"]:
            raise sqlite3.DatabaseError("storage integrity check failed")
        if self.connection.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise sqlite3.IntegrityError("storage foreign key check failed")

    def _initialize_schema(self) -> None:
        version = self.connection.execute("PRAGMA user_version").fetchone()[0]
        if version > STORAGE_SCHEMA_VERSION:
            raise ValueError(f"unsupported storage schema version: {version}")
        self.connection.execute("PRAGMA foreign_keys = ON")
        if version == STORAGE_SCHEMA_VERSION:
            from backend.driving.driving_storage import validate_schema
            validate_schema(self.connection)
            from backend.trips.trip_history import migrate as migrate_history, validate_schema as validate_history
            # Additive, idempotent tables (e.g. trip_driving_style) added without a user_version bump.
            if self.connection.execute("SELECT COUNT(*) FROM sqlite_master WHERE name IN ('trip_driving_style','trip_titles','trip_favorites')").fetchone()[0] < 3:
                migrate_history(self.connection)
                self.connection.commit()
            validate_history(self.connection)
            from backend.driving.driving_v3_storage import validate_schema as validate_maneuvers
            validate_maneuvers(self.connection)
            from backend.driving.driving_events_v2 import RUNS_KEPT, prune_runs
            # Manutenzione idempotente: legge soltanto, scrive solo se esistono ricalcoli v2 in eccesso.
            if self.connection.execute('SELECT 1 FROM (SELECT COUNT(*) AS n FROM driving_v2_runs GROUP BY trip_id) WHERE n>? LIMIT 1',
                                       (RUNS_KEPT,)).fetchone():
                with self.connection:
                    prune_runs(self.connection)
            return

        self._check_integrity()
        existing = self.connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='messages'"
        ).fetchone() is not None
        database_path = self.connection.execute("PRAGMA database_list").fetchone()[2]
        if existing and database_path:
            # A SQLite snapshot includes committed WAL data. Never overwrite a backup.
            with tempfile.NamedTemporaryFile(
                    prefix=Path(database_path).name + (".pre-wi122-" if version == 8 else ".pre-wi118-" if version in (6,7) else ".pre-wi115-" if version == 5 else ".pre-wi062-" if version == 3 else ".pre-wi042-" if version == 1 else ".pre-wi040-"),
                    suffix=".sqlite3", dir=Path(database_path).parent, delete=False) as backup_file:
                self.migration_backup_path = Path(backup_file.name)
            with closing(sqlite3.connect(self.migration_backup_path)) as backup:
                self.connection.backup(backup)
                if backup.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise sqlite3.DatabaseError("migration backup integrity check failed")

        # Rebuild legacy messages without cascading deletion of dependent rows.
        self.connection.execute("PRAGMA foreign_keys = OFF")
        try:
            self.connection.execute("BEGIN IMMEDIATE")
            if version == 0:
                for statement in SCHEMA.split(";"):
                    if statement.strip() and not statement.strip().startswith("PRAGMA"):
                        self.connection.execute(statement)
                message_columns = {
                    row[1] for row in self.connection.execute("PRAGMA table_info(messages)")
                }
                if "decoder_dbc_sha256" not in message_columns:
                    self.connection.execute(
                        "ALTER TABLE messages ADD COLUMN decoder_dbc_sha256 TEXT NOT NULL DEFAULT ''")
                if "trip_number" not in message_columns:
                    self._migrate_trip_number()
                elif existing:
                    # All-zero early schemas need backfill; persisted identities win over
                    # inferred numbering, including gaps and deleted trip counters.
                    has_identity = any(self.connection.execute(query).fetchone() is not None
                                       for query in (
                        "SELECT 1 FROM sqlite_master WHERE name='idx_messages_trip_sequence'",
                        "SELECT 1 FROM trip_metadata LIMIT 1",
                        "SELECT 1 FROM trip_number_counters LIMIT 1",
                        "SELECT 1 FROM messages WHERE trip_number<>0 LIMIT 1"))
                    if not has_identity:
                        self._backfill_trip_numbers()
                self.connection.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_trip_sequence "
                    "ON messages(device_id, boot_id, trip_number, sequence_number)")
                self.connection.execute(
                    """INSERT INTO trip_number_counters(device_id, next_trip_number)
                       SELECT device_id, MAX(trip_number) + 1 FROM (
                           SELECT device_id, trip_number FROM messages
                           UNION ALL SELECT device_id, trip_number FROM trip_metadata
                       ) GROUP BY device_id
                       ON CONFLICT(device_id) DO UPDATE SET next_trip_number=
                           MAX(trip_number_counters.next_trip_number, excluded.next_trip_number)""")
            if version < 2:
                self._migrate_query_storage()
            from backend.ingest.radio_storage import migrate as migrate_radio
            if version < 4:
                migrate_radio(self.connection)
            from backend.ingest.can_v5 import initialize
            initialize(self.connection)
            if version < 6:
                from backend.driving.driving_storage import migrate as migrate_driving
                migrate_driving(self.connection)
            if version < 7:
                from backend.driving.driving_events_v2 import migrate as migrate_events_v2
                migrate_events_v2(self.connection)
            if version < 8:
                from backend.trips.trip_history import migrate as migrate_history
                migrate_history(self.connection)
            if version < 9:
                from backend.driving.driving_v3_storage import migrate as migrate_maneuvers
                migrate_maneuvers(self.connection)
            from backend.driving.driving_storage import validate_schema
            validate_schema(self.connection)
            from backend.driving.driving_v3_storage import validate_schema as validate_maneuvers
            validate_maneuvers(self.connection)
            self._check_integrity()
            self.connection.execute(f"PRAGMA user_version = {STORAGE_SCHEMA_VERSION}")
            self.connection.commit()
        except Exception:
            self.connection.rollback()
            raise
        finally:
            self.connection.execute("PRAGMA foreign_keys = ON")

    def _migrate_query_storage(self) -> None:
        self.connection.execute("""CREATE TABLE dbc_signal_definitions (
            id INTEGER PRIMARY KEY, can_id INTEGER NOT NULL, signal_name TEXT NOT NULL,
            unit TEXT NOT NULL, UNIQUE(can_id, signal_name, unit))""")
        self.connection.execute("""CREATE TABLE dbc_samples (
            message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
            definition_id INTEGER NOT NULL REFERENCES dbc_signal_definitions(id),
            value REAL NOT NULL, quality INTEGER NOT NULL, age_ms INTEGER NOT NULL,
            PRIMARY KEY(message_id, definition_id)) WITHOUT ROWID""")
        self.connection.execute("""INSERT INTO dbc_signal_definitions(can_id, signal_name, unit)
            SELECT DISTINCT can_id, signal_name, unit FROM dbc_measurements""")
        self.connection.execute("""INSERT INTO dbc_samples
            SELECT m.message_id, d.id, m.value, m.quality, m.age_ms
            FROM dbc_measurements m JOIN dbc_signal_definitions d
              ON d.can_id=m.can_id AND d.signal_name=m.signal_name AND d.unit=m.unit""")
        self.connection.execute("DROP TABLE dbc_measurements")
        self.connection.execute("""CREATE VIEW dbc_measurements AS
            SELECT s.message_id, d.can_id, d.signal_name, d.unit, s.value, s.quality, s.age_ms
            FROM dbc_samples s JOIN dbc_signal_definitions d ON d.id=s.definition_id""")
        # Keep insertion compatibility while factoring repeated textual metadata.
        self.connection.execute("""CREATE TRIGGER insert_dbc_measurement INSTEAD OF INSERT ON dbc_measurements
            BEGIN
                SELECT RAISE(ABORT, 'null DBC field') WHERE NEW.message_id IS NULL
                    OR NEW.can_id IS NULL OR NEW.signal_name IS NULL OR NEW.unit IS NULL
                    OR NEW.value IS NULL OR NEW.quality IS NULL OR NEW.age_ms IS NULL;
                SELECT RAISE(ABORT, 'duplicate DBC signal in message') WHERE EXISTS (
                    SELECT 1 FROM dbc_samples s JOIN dbc_signal_definitions d ON d.id=s.definition_id
                    WHERE s.message_id=NEW.message_id AND d.can_id=NEW.can_id AND d.signal_name=NEW.signal_name);
                INSERT OR IGNORE INTO dbc_signal_definitions(can_id, signal_name, unit)
                    VALUES (NEW.can_id, NEW.signal_name, NEW.unit);
                INSERT INTO dbc_samples(message_id, definition_id, value, quality, age_ms)
                    SELECT NEW.message_id, id, NEW.value, NEW.quality, NEW.age_ms
                    FROM dbc_signal_definitions WHERE can_id=NEW.can_id
                      AND signal_name=NEW.signal_name AND unit=NEW.unit;
            END""")
        self.connection.execute("""CREATE TABLE trip_stats (
            device_id TEXT NOT NULL, boot_id TEXT NOT NULL, trip_number INTEGER NOT NULL,
            started_at_ms INTEGER NOT NULL, ended_at_ms INTEGER NOT NULL,
            message_count INTEGER NOT NULL, first_sequence INTEGER NOT NULL,
            last_sequence INTEGER NOT NULL, PRIMARY KEY(device_id, boot_id, trip_number)) WITHOUT ROWID""")
        self.connection.execute("""INSERT INTO trip_stats
            SELECT device_id, boot_id, trip_number, MIN(received_at_ms), MAX(received_at_ms),
                   COUNT(*), MIN(sequence_number), MAX(sequence_number)
            FROM messages GROUP BY device_id, boot_id, trip_number""")
        self.connection.execute("""CREATE TRIGGER insert_trip_stats AFTER INSERT ON messages
            BEGIN
                INSERT INTO trip_stats VALUES (NEW.device_id, NEW.boot_id, NEW.trip_number,
                    NEW.received_at_ms, NEW.received_at_ms, 1, NEW.sequence_number, NEW.sequence_number)
                ON CONFLICT(device_id, boot_id, trip_number) DO UPDATE SET
                    started_at_ms=MIN(started_at_ms, excluded.started_at_ms),
                    ended_at_ms=MAX(ended_at_ms, excluded.ended_at_ms), message_count=message_count+1,
                    first_sequence=MIN(first_sequence, excluded.first_sequence),
                    last_sequence=MAX(last_sequence, excluded.last_sequence);
            END""")
        for statement in (
            "CREATE INDEX idx_messages_device_id ON messages(device_id, id DESC)",
            "CREATE INDEX idx_messages_replay ON messages(device_id, boot_id, sequence_number)",
            "CREATE INDEX idx_messages_time ON messages(device_id, received_at_ms, sequence_number, id)",
            "CREATE INDEX idx_messages_trip_time ON messages(device_id, boot_id, trip_number, received_at_ms, sequence_number, id)",
            "CREATE INDEX idx_devices_seen ON devices(last_seen_ms DESC)",
            "CREATE INDEX idx_trip_stats_end ON trip_stats(device_id, ended_at_ms DESC)",
        ):
            self.connection.execute(statement)

    def _migrate_trip_number(self) -> None:
        rows = self.connection.execute(
            """SELECT id, device_id, boot_id, sequence_number, uptime_ms,
                      utc_timestamp_ms, firmware_version, dbc_sha256,
                      decoder_dbc_sha256, raw_payload, received_at_ms
               FROM messages ORDER BY id""").fetchall()
        latest_by_device: dict[str, tuple[str, int, int]] = {}
        migrated_rows = []
        for row in rows:
            previous = latest_by_device.get(row["device_id"])
            if previous is None:
                trip_number = 0
            else:
                trip_number = previous[2]
                if row["boot_id"] != previous[0] or row["sequence_number"] == 0:
                    trip_number += 1
            latest_by_device[row["device_id"]] = (
                row["boot_id"], row["sequence_number"], trip_number)
            migrated_rows.append((
                row["id"], row["device_id"], row["boot_id"], trip_number,
                row["sequence_number"], row["uptime_ms"], row["utc_timestamp_ms"],
                row["firmware_version"], row["dbc_sha256"], row["decoder_dbc_sha256"],
                row["raw_payload"], row["received_at_ms"]))

        self.connection.execute(
            """CREATE TABLE messages_trip_new (
                   id INTEGER PRIMARY KEY,
                   device_id TEXT NOT NULL,
                   boot_id TEXT NOT NULL,
                   trip_number INTEGER NOT NULL DEFAULT 0,
                   sequence_number INTEGER NOT NULL,
                   uptime_ms INTEGER NOT NULL,
                   utc_timestamp_ms INTEGER,
                   firmware_version TEXT NOT NULL,
                   dbc_sha256 TEXT NOT NULL,
                   decoder_dbc_sha256 TEXT NOT NULL DEFAULT '',
                   raw_payload BLOB NOT NULL,
                   received_at_ms INTEGER NOT NULL
               )""")
        self.connection.executemany(
            "INSERT INTO messages_trip_new (id, device_id, boot_id, trip_number, "
            "sequence_number, uptime_ms, utc_timestamp_ms, firmware_version, "
            "dbc_sha256, decoder_dbc_sha256, raw_payload, received_at_ms) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", migrated_rows)
        self.connection.execute("DROP TABLE messages")
        self.connection.execute(
            "ALTER TABLE messages_trip_new RENAME TO messages")

    def _backfill_trip_numbers(self) -> None:
        rows = self.connection.execute(
            """SELECT id, device_id, boot_id, sequence_number, trip_number
               FROM messages ORDER BY id""").fetchall()
        latest_by_device: dict[str, tuple[str, int, int]] = {}
        updates = []
        for row in rows:
            previous = latest_by_device.get(row["device_id"])
            if previous is None:
                trip_number = 0
            else:
                trip_number = previous[2]
                if row["boot_id"] != previous[0] or row["sequence_number"] == 0:
                    trip_number += 1
            latest_by_device[row["device_id"]] = (
                row["boot_id"], row["sequence_number"], trip_number)
            if row["trip_number"] != trip_number:
                updates.append((trip_number, row["id"]))
        if updates:
            self.connection.executemany(
                "UPDATE messages SET trip_number=? WHERE id=?", updates)

    READER_POOL_SIZE = 4

    def data_version(self) -> int | None:
        """`PRAGMA data_version` di una connessione dedicata: cambia a ogni commit di qualunque altra
        connessione (ingest, analytics, API). None se il DB è in memoria: lì non è affidabile."""
        if self._path in ("", ":memory:") or self._path.startswith("file::memory:"):
            return None
        with self._probe_lock:
            if self._probe is None:
                self._probe = sqlite3.connect(self._path, check_same_thread=False)
                self._probe.execute("PRAGMA query_only = ON")
            return self._probe.execute("PRAGMA data_version").fetchone()[0]

    NEUTRAL_KEPT = 512

    @contextmanager
    def neutral_write(self):
        """Transazione su tabelle che nessuna lettura in cache usa (campioni di sistema, rinnovo delle sessioni).

        Sotto il lock di scrittura nessun altro commit può cadere fra le due letture di `data_version`: il passaggio
        prima → dopo è solo di questo commit e `ResponseCache` lo attraversa senza svuotarsi. Se la connessione ha già
        una transazione aperta (lock rientrante) il commit porterebbe con sé scritture altrui: resta un commit normale."""
        with self._lock:
            own = not self.connection.in_transaction
            before = self.data_version() if own else None
            with self.connection:
                yield self.connection
            if before is None:
                return
            after = self.data_version()
            if after != before:
                with self._neutral_lock:
                    self._neutral[before] = after
                    while len(self._neutral) > self.NEUTRAL_KEPT:
                        self._neutral.pop(next(iter(self._neutral)))

    def same_content(self, old, new) -> bool:
        """True se da `old` a `new` ci sono stati solo commit neutri."""
        with self._neutral_lock:
            for _ in range(self.NEUTRAL_KEPT + 1):
                if old == new:
                    return True
                if old not in self._neutral:
                    return False
                old = self._neutral[old]
        return False

    @staticmethod
    def _tune(conn: sqlite3.Connection, cache_kib: int) -> None:
        """Cache di pagine e mmap grandi rispetto al DB (ADR-0125); non cambiano durabilità né risultati."""
        conn.execute(f"PRAGMA cache_size = -{cache_kib}")
        conn.execute(f"PRAGMA mmap_size = {MMAP_BYTES}")
        conn.execute("PRAGMA temp_store = MEMORY")

    @contextmanager
    def reader(self):
        """Connessione di sola lettura (WAL: non blocca ingest né altre letture).

        Vede l'ultimo commit. Per DB in memoria (test) ricade sulla connessione
        principale sotto lock. Usare solo per letture pure."""
        if self._path in ("", ":memory:") or self._path.startswith("file::memory:"):
            with self._lock:
                yield self.connection
            return
        with self._readers_lock:
            conn = self._readers.pop() if self._readers else None
        if conn is None:
            conn = sqlite3.connect(self._path, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA busy_timeout = 5000")
            conn.execute("PRAGMA query_only = ON")
            self._tune(conn, CACHE_KIB_READER)
        try:
            yield conn
        finally:
            with self._readers_lock:
                keep = len(self._readers) < self.READER_POOL_SIZE
                if keep:
                    self._readers.append(conn)
            if not keep:
                conn.close()

    def close(self) -> None:
        with self._readers_lock:
            readers, self._readers = self._readers, []
        for conn in readers:
            conn.close()
        with self._probe_lock:
            probe, self._probe = self._probe, None
        if probe is not None:
            probe.close()
        with self._lock:
            self.connection.close()

    def touch(self, device_id: str, received_at_ms: int) -> None:
        """Record message arrival (even duplicates/rejects) without the DB lock, to reset the offline timer."""
        with self._arrivals_lock:
            if received_at_ms > self._arrivals.get(device_id, -1):
                self._arrivals[device_id] = received_at_ms

    def ingest(self, envelope: TelemetrySnapshot, raw: bytes, received_at_ms: int,
               *, semantic_measurements, dbc_measurements,
               decoder_dbc_sha256: str) -> int | None:
        utc = envelope.utc_timestamp_ms if envelope.utc_valid else None
        with self._lock, self.connection:
            boot_id = str(envelope.boot_id)
            if envelope.schema_version == 5:
                from backend.ingest.can_v5 import check_part
                if check_part(self.connection, envelope): return None
            replay = self.connection.execute(
                """SELECT 1 FROM messages
                   WHERE device_id=? AND boot_id=? AND sequence_number=? AND raw_payload=?
                   LIMIT 1""",
                (envelope.device_id, boot_id, envelope.sequence_number, raw),
            ).fetchone()
            if replay is not None:
                return None
            known_boot = self.connection.execute(
                """SELECT trip_number FROM messages
                   WHERE device_id=? AND boot_id=?
                   ORDER BY trip_number DESC LIMIT 1""",
                (envelope.device_id, boot_id),
            ).fetchone()
            counter = self.connection.execute(
                "SELECT next_trip_number FROM trip_number_counters WHERE device_id=?",
                (envelope.device_id,),
            ).fetchone()
            starts_new_trip = known_boot is None
            if starts_new_trip:
                trip_number = (
                    counter["next_trip_number"] if counter is not None else
                    self.connection.execute(
                        "SELECT COALESCE(MAX(trip_number), -1) + 1 FROM messages WHERE device_id=?",
                        (envelope.device_id,),
                    ).fetchone()[0]
                )
            else:
                # Keep historical splits intact; new observations go to the last
                # stored trip for that boot, never to whichever boot arrived last.
                trip_number = known_boot["trip_number"]
            cursor = self.connection.execute(
                """INSERT OR IGNORE INTO messages
                       (device_id, boot_id, trip_number, sequence_number, uptime_ms, utc_timestamp_ms,
                           firmware_version, dbc_sha256, decoder_dbc_sha256,
                           raw_payload, received_at_ms)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (envelope.device_id, str(envelope.boot_id), trip_number,
                 envelope.sequence_number,
                 envelope.uptime_ms, utc, envelope.firmware_version,
                       envelope.dbc_sha256, decoder_dbc_sha256, raw, received_at_ms),
            )
            if cursor.rowcount == 0:
                return None
            message_id = cursor.lastrowid
            if envelope.schema_version == 5:
                from backend.ingest.can_v5 import save_part
                save_part(self.connection, envelope, message_id, trip_number)
            if starts_new_trip:
                self.connection.execute(
                    """INSERT INTO trip_number_counters(device_id, next_trip_number)
                       VALUES (?, ?) ON CONFLICT(device_id) DO UPDATE SET
                       next_trip_number=excluded.next_trip_number""",
                    (envelope.device_id, trip_number + 1),
                )
            self.connection.executemany(
                """INSERT INTO measurements
                       (message_id, signal_id, value, quality, source, age_ms)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                [(message_id, item.signal_id, item.value, item.quality, item.source, item.age_ms)
                 for item in semantic_measurements],
            )
            self.connection.executemany(
                  """INSERT INTO dbc_measurements
                      (message_id, can_id, signal_name, unit, value, quality, age_ms)
                      VALUES (?, ?, ?, ?, ?, ?, ?)""",
                  [(message_id, item.can_id, item.signal_name, item.unit, item.value,
                    item.quality, item.age_ms) for item in dbc_measurements
                   if not is_integrity_field(item.signal_name)],
                 )
            self.connection.execute(
                """INSERT INTO devices
                       (device_id, last_message_id, last_boot_id, last_sequence_number, last_seen_ms)
                       VALUES (?, ?, ?, ?, ?)
                       ON CONFLICT(device_id) DO UPDATE SET
                         last_message_id=excluded.last_message_id,
                         last_boot_id=excluded.last_boot_id,
                         last_sequence_number=excluded.last_sequence_number,
                         last_seen_ms=excluded.last_seen_ms""",
                (envelope.device_id, message_id, str(envelope.boot_id),
                 envelope.sequence_number, received_at_ms),
            )
            self._current_trip.inserted(envelope.device_id, boot_id, trip_number,
                                        envelope.sequence_number)
        return trip_number

    def get_can_snapshot(self, device_id, boot_id, snapshot_id):
        from backend.ingest.can_v5 import snapshot_status
        with self.reader() as c:
            return snapshot_status(c, device_id, str(boot_id), str(snapshot_id))

    def count(self, table: str) -> int:
        if table not in {"messages", "measurements", "dbc_measurements", "devices"}:
            raise ValueError("unsupported table")
        with self.reader() as c:
            return c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]

    @staticmethod
    def _page(limit: int, offset: int) -> tuple[int, int]:
        if not 1 <= limit <= 1000 or offset < 0:
            raise ValueError("limit must be 1..1000 and offset must be non-negative")
        return limit, offset

    def list_devices(self, limit: int = 100, offset: int = 0) -> list[dict[str, object]]:
        limit, offset = self._page(limit, offset)
        from backend.core.device_visibility import hidden_device_ids
        hidden=hidden_device_ids()
        where=' WHERE device_id NOT IN ('+','.join('?' for _ in hidden)+')' if hidden else ''
        with self.reader() as c:
            rows = c.execute(
                """SELECT device_id, last_boot_id, last_sequence_number, last_seen_ms
                   FROM devices"""+where+" ORDER BY last_seen_ms DESC LIMIT ? OFFSET ?",
                (*hidden,limit, offset)).fetchall()
        return [dict(row) for row in rows]

    def get_live_snapshot(self, device_id: str, now_ms: int,
                           timeout_ms: int = LIVE_DEVICE_TIMEOUT_MS) -> dict[str, object] | None:
        if now_ms < 0 or timeout_ms < 0:
            raise ValueError("now_ms and timeout_ms must be non-negative")
        with self._lock:
            current = self.connection.execute("""SELECT boot_id, trip_number FROM trip_stats
                WHERE device_id=? ORDER BY trip_number DESC LIMIT 1""", (device_id,)).fetchone()
            if current is None:
                return None
            row = self.connection.execute("""SELECT boot_id, sequence_number,
                received_at_ms AS last_seen_ms, trip_number, uptime_ms FROM messages
                WHERE device_id=? AND boot_id=? AND trip_number=?
                ORDER BY sequence_number DESC LIMIT 1""",
                (device_id, current["boot_id"], current["trip_number"])).fetchone()
            if row is None:
                return None
            summary = self._current_trip.read(self.connection, device_id, row["boot_id"],
                                              row["trip_number"], row["uptime_ms"])
            publish = self.get_trip_message(
                device_id, row["boot_id"], row["trip_number"], row["sequence_number"])
            if publish["schema_version"] == 5:
                from backend.ingest.can_v5 import LiveProjection
                key = (device_id, row["boot_id"], row["trip_number"])
                state = self._live_state.pop(key, None) or LiveProjection()
                state.update(self.connection, *key)  # solo i messaggi nuovi (incrementale)
                self._live_state[key] = state
                while len(self._live_state) > 8:
                    self._live_state.pop(next(iter(self._live_state)))
                publish.update(state.render(row["uptime_ms"]))
        with self._arrivals_lock:
            arrival_ms = self._arrivals.get(device_id, row["last_seen_ms"])
        age_ms = max(0, now_ms - max(row["last_seen_ms"], arrival_ms))
        if summary is not None:
            summary["next_limit"] = None
            if self.next_limit is not None and not summary.get("loading"):
                try:  # stima dai viaggi passati: indice già pronto e cache a celle, mai sotto il lock del database
                    summary["next_limit"] = self.next_limit(device_id, publish, summary)
                except Exception:  # noqa: BLE001 - una stima non deve rompere la Live
                    logging.getLogger(__name__).exception("next speed limit failed")
        return {
            "device_id": device_id,
            "boot_id": row["boot_id"],
            "trip_number": row["trip_number"],
            "sequence_number": row["sequence_number"],
            "last_seen_ms": row["last_seen_ms"],
            "age_ms": age_ms,
            "online": age_ms <= timeout_ms,
            "publish": publish,
            "current_trip": summary,
        }

    def list_sessions(self, device_id: str, limit: int = 100,
                      offset: int = 0) -> list[dict[str, object]]:
        limit, offset = self._page(limit, offset)
        with self.reader() as c:
            rows = c.execute(
                """SELECT m.boot_id, m.trip_number, t.name AS trip_name,
                          m.started_at_ms, m.ended_at_ms, m.message_count,
                          m.first_sequence, m.last_sequence
                   FROM trip_stats m LEFT JOIN trip_metadata t
                     ON t.device_id=m.device_id AND t.boot_id=m.boot_id AND t.trip_number=m.trip_number
                   WHERE m.device_id=? ORDER BY m.ended_at_ms DESC LIMIT ? OFFSET ?""",
                (device_id, limit, offset)).fetchall()
        return [dict(row) for row in rows]

    @staticmethod
    def _validate_trip_name(name: str) -> str:
        if not isinstance(name, str):
            raise ValueError("trip name must be a string")
        name = name.strip()
        if not name:
            raise ValueError("trip name cannot be empty")
        if len(name) > 80:
            raise ValueError("trip name must be at most 80 characters")
        if any(ord(char) < 32 for char in name):
            raise ValueError("trip name cannot contain control characters")
        return name

    def rename_trip(self, device_id: str, boot_id: str, trip_number: int,
                    name: str) -> str | None:
        name = self._validate_trip_name(name)
        if trip_number < 0:
            raise ValueError("trip_number must be non-negative")
        with self._lock, self.connection:
            exists = self.connection.execute(
                """SELECT 1 FROM messages WHERE device_id=? AND boot_id=?
                   AND trip_number=? LIMIT 1""",
                (device_id, boot_id, trip_number),
            ).fetchone()
            if exists is None:
                return None
            self.connection.execute(
                """INSERT INTO trip_metadata(device_id, boot_id, trip_number, name)
                   VALUES (?, ?, ?, ?) ON CONFLICT(device_id, boot_id, trip_number)
                   DO UPDATE SET name=excluded.name""",
                (device_id, boot_id, trip_number, name),
            )
        return name

    def delete_trip(self, device_id: str, boot_id: str,
                    trip_number: int) -> int | None:
        if trip_number < 0:
            raise ValueError("trip_number must be non-negative")
        with self._lock, self.connection:
            exists = self.connection.execute(
                """SELECT COUNT(*) AS count FROM messages WHERE device_id=?
                   AND boot_id=? AND trip_number=?""",
                (device_id, boot_id, trip_number),
            ).fetchone()
            deleted_count = exists["count"]
            if deleted_count == 0:
                return None
            self._live_state.clear()

            current = self.connection.execute(
                """SELECT d.last_message_id FROM devices d
                   JOIN messages m ON m.id=d.last_message_id
                   WHERE d.device_id=? AND m.boot_id=? AND m.trip_number=?""",
                (device_id, boot_id, trip_number),
            ).fetchone()
            if current is not None:
                replacement = self.connection.execute(
                    """SELECT id, boot_id, trip_number, sequence_number, received_at_ms
                       FROM messages WHERE device_id=? AND NOT(boot_id=? AND trip_number=?)
                       ORDER BY id DESC LIMIT 1""",
                    (device_id, boot_id, trip_number),
                ).fetchone()
                if replacement is None:
                    self.connection.execute("DELETE FROM devices WHERE device_id=?", (device_id,))
                else:
                    self.connection.execute(
                        """UPDATE devices SET last_message_id=?, last_boot_id=?,
                           last_sequence_number=?, last_seen_ms=? WHERE device_id=?""",
                        (replacement["id"], replacement["boot_id"],
                         replacement["sequence_number"], replacement["received_at_ms"],
                         device_id),
                    )
            self.connection.execute(
                "DELETE FROM messages WHERE device_id=? AND boot_id=? AND trip_number=?",
                (device_id, boot_id, trip_number),
            )
            self.connection.execute(
                "DELETE FROM trip_stats WHERE device_id=? AND boot_id=? AND trip_number=?",
                (device_id, boot_id, trip_number),
            )
            self.connection.execute(
                "DELETE FROM trip_metadata WHERE device_id=? AND boot_id=? AND trip_number=?",
                (device_id, boot_id, trip_number),
            )
            self.connection.execute(
                "DELETE FROM can_snapshots_v5 WHERE device=? AND boot=? AND trip=?",
                (device_id, boot_id, trip_number))
            self._current_trip.deleted(device_id, boot_id, trip_number)
        return deleted_count

    def list_trip_messages(self, device_id: str, boot_id: str, trip_number: int,
                           limit: int = 1000, offset: int = 0) -> list[dict[str, object]]:
        limit, offset = self._page(limit, offset)
        if trip_number < 0:
            raise ValueError("trip_number must be non-negative")
        with self.reader() as c:
            rows = c.execute(
                """SELECT boot_id, trip_number, sequence_number, uptime_ms,
                          utc_timestamp_ms, received_at_ms
                   FROM messages WHERE device_id=? AND boot_id=? AND trip_number=?
                   ORDER BY sequence_number, id LIMIT ? OFFSET ?""",
                (device_id, boot_id, trip_number, limit, offset)).fetchall()
        return [dict(row) for row in rows]

    def list_trip_track(self, device_id: str, boot_id: str, trip_number: int,
                        limit: int = 1000, offset: int = 0) -> list[dict[str, object]]:
        """Return one bounded track record per publish, including invalid fixes.

        Keeping invalid fixes in the page makes offset pagination deterministic;
        clients decide which records can be drawn.
        """
        limit, offset = self._page(limit, offset)
        if trip_number < 0:
            raise ValueError("trip_number must be non-negative")
        with self.reader() as c:
            rows = c.execute(
                """SELECT sequence_number, utc_timestamp_ms, received_at_ms, raw_payload
                   FROM messages WHERE device_id=? AND boot_id=? AND trip_number=?
                   ORDER BY sequence_number, id LIMIT ? OFFSET ?""",
                (device_id, boot_id, trip_number, limit, offset)).fetchall()
        track = []
        for row in rows:
            envelope = parse_wire_envelope(row["raw_payload"])
            gps = envelope.gps if envelope.HasField("gps") else None
            valid = bool(
                gps is not None and gps.fix_valid and not gps.stale and
                -90.0 <= gps.latitude <= 90.0 and
                -180.0 <= gps.longitude <= 180.0
            )
            track.append({
                "sequence_number": row["sequence_number"],
                "utc_timestamp_ms": row["utc_timestamp_ms"],
                "received_at_ms": row["received_at_ms"],
                "fix_valid": valid,
                "latitude": gps.latitude if valid else None,
                "longitude": gps.longitude if valid else None,
                "speed_kmh": gps.speed_kmh if valid else None,
                "course_deg": gps.course_deg if valid else None,
            })
        return track

    def get_trip_message(self, device_id: str, boot_id: str, trip_number: int,
                          sequence_number: int) -> dict[str, object] | None:
        if trip_number < 0 or sequence_number < 0:
            raise ValueError("trip_number and sequence_number must be non-negative")
        with self.reader() as c:
            row = c.execute(
                """SELECT * FROM messages
                   WHERE device_id=? AND boot_id=? AND trip_number=? AND sequence_number=?""",
                (device_id, boot_id, trip_number, sequence_number)).fetchone()
            if row is None:
                return None
            envelope = parse_wire_envelope(row["raw_payload"])
            semantic_rows = c.execute(
                """SELECT signal_id, value, quality, source, age_ms FROM measurements
                   WHERE message_id=? ORDER BY signal_id""", (row["id"],)).fetchall()
            dbc_rows = c.execute(
                """SELECT can_id, signal_name, unit, value, quality, age_ms
                   FROM dbc_measurements WHERE message_id=? ORDER BY can_id, signal_name""",
                (row["id"],)).fetchall()

        result: dict[str, object] = {
            "device_id": row["device_id"],
            "boot_id": row["boot_id"],
            "trip_number": row["trip_number"],
            "sequence_number": row["sequence_number"],
            "schema_version": envelope.schema_version,
            "uptime_ms": row["uptime_ms"],
            "utc_timestamp_ms": row["utc_timestamp_ms"],
            "received_at_ms": row["received_at_ms"],
            "firmware_version": row["firmware_version"],
            "dbc_sha256": row["dbc_sha256"],
            "decoder_dbc_sha256": row["decoder_dbc_sha256"],
            "mobile_network": network_summary(envelope),
            "battery": battery_summary(envelope),
            "device_health": health_summary(envelope),
            "measurements": [dict(item) for item in semantic_rows],
            "dbc_measurements": [dict(item) for item in dbc_rows],
            "raw_frames": frame_json(envelope),
        }
        if envelope.schema_version == 5:
            result["can_snapshot"] = self.get_can_snapshot(envelope.device_id, str(envelope.boot_id), str(envelope.snapshot_id))
        for field in ("gps", "can_health", "network_health"):
            if envelope.HasField(field):
                result[field] = {
                    descriptor.name: getattr(getattr(envelope, field), descriptor.name)
                    for descriptor in getattr(envelope, field).DESCRIPTOR.fields
                }
        return result

    def list_measurements(self, device_id: str, *, boot_id: str | None = None,
                          trip_number: int | None = None,
                          signal_id: int | None = None, from_ms: int | None = None,
                          to_ms: int | None = None, limit: int = 1000,
                          offset: int = 0) -> list[dict[str, object]]:
        limit, offset = self._page(limit, offset)
        if signal_id is not None and signal_id not in range(1, 6):
            raise ValueError("signal_id must be a public schema v1 signal")
        if from_ms is not None and from_ms < 0 or to_ms is not None and to_ms < 0:
            raise ValueError("time bounds must be non-negative")
        if from_ms is not None and to_ms is not None and from_ms > to_ms:
            raise ValueError("from_ms cannot be greater than to_ms")
        clauses = ["msg.device_id=?"]
        values: list[object] = [device_id]
        for column, value in (("msg.boot_id", boot_id), ("msg.trip_number", trip_number),
                      ("m.signal_id", signal_id),
                              ("msg.received_at_ms>=", from_ms), ("msg.received_at_ms<=", to_ms)):
            if value is not None:
                if column.endswith(">=") or column.endswith("<="):
                    clauses.append(column + "?")
                else:
                    clauses.append(column + "=?")
                values.append(value)
        values.extend((limit, offset))
        query = f"""SELECT msg.boot_id, msg.sequence_number, msg.uptime_ms,
                            msg.utc_timestamp_ms, msg.received_at_ms,
                            m.signal_id, m.value, m.quality, m.source, m.age_ms
                     FROM messages msg CROSS JOIN measurements m ON msg.id=m.message_id
                     WHERE {' AND '.join(clauses)}
                     ORDER BY msg.received_at_ms, msg.sequence_number, m.signal_id
                     LIMIT ? OFFSET ?"""
        with self.reader() as c:
            rows = c.execute(query, values).fetchall()
        return [dict(row) for row in rows]

    def list_dbc_measurements(self, device_id: str, *, boot_id: str | None = None,
                              trip_number: int | None = None,
                              signal_name: str | None = None, from_ms: int | None = None,
                              to_ms: int | None = None, limit: int = 1000,
                              offset: int = 0) -> list[dict[str, object]]:
        limit, offset = self._page(limit, offset)
        if from_ms is not None and from_ms < 0 or to_ms is not None and to_ms < 0:
            raise ValueError("time bounds must be non-negative")
        if from_ms is not None and to_ms is not None and from_ms > to_ms:
            raise ValueError("from_ms cannot be greater than to_ms")
        clauses = ["msg.device_id=?"]
        values: list[object] = [device_id]
        for column, value in (("msg.boot_id", boot_id), ("msg.trip_number", trip_number),
                      ("m.signal_name", signal_name),
                              ("msg.received_at_ms>=", from_ms), ("msg.received_at_ms<=", to_ms)):
            if value is not None:
                if column.endswith(">=") or column.endswith("<="):
                    clauses.append(column + "?")
                else:
                    clauses.append(column + "=?")
                values.append(value)
        values.extend((limit, offset))
        query = f"""SELECT msg.boot_id, msg.sequence_number, msg.uptime_ms,
                            msg.utc_timestamp_ms, msg.received_at_ms,
                    msg.dbc_sha256, msg.decoder_dbc_sha256,
                            m.can_id, m.signal_name, m.unit, m.value, m.quality, m.age_ms
                     FROM messages msg CROSS JOIN dbc_measurements m ON msg.id=m.message_id
                     WHERE {' AND '.join(clauses)}
                     ORDER BY msg.received_at_ms, msg.sequence_number, m.can_id, m.signal_name
                     LIMIT ? OFFSET ?"""
        with self.reader() as c:
            rows = c.execute(query, values).fetchall()
        return [dict(row) for row in rows]
