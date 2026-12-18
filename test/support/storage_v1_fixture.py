"""Reconstruct a v1 schema on temporary test databases only."""
from backend.core.storage import SCHEMA


def restore_v1_fixture(connection, version=1):
    connection.commit()
    connection.execute("PRAGMA foreign_keys=OFF")
    with connection:
        for table in ("radio_diagnostics",):
            connection.execute(f"DROP TABLE IF EXISTS {table}")
        statement = next(s for s in SCHEMA.split(";") if "CREATE TABLE IF NOT EXISTS dbc_measurements" in s)
        connection.execute(statement.replace("dbc_measurements", "dbc_legacy"))
        connection.execute("INSERT INTO dbc_legacy SELECT * FROM dbc_measurements")
        connection.execute("DROP VIEW dbc_measurements")
        connection.execute("ALTER TABLE dbc_legacy RENAME TO dbc_measurements")
        connection.execute("DROP TABLE dbc_samples")
        connection.execute("DROP TABLE dbc_signal_definitions")
        connection.execute("DROP TRIGGER insert_trip_stats")
        connection.execute("DROP TABLE trip_stats")
        for name in ("idx_messages_device_id", "idx_messages_replay", "idx_messages_time",
                     "idx_messages_trip_time", "idx_devices_seen"):
            connection.execute(f"DROP INDEX {name}")
        connection.execute(f"PRAGMA user_version={version}")
    connection.execute("PRAGMA foreign_keys=ON")
