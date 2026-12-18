import argparse
import csv
import hashlib
import time
from pathlib import Path

from backend.ingest.dbc_decoder import DbcRawDecoder, RAW_CAN_IDS
from backend.generated import telemetry_pb2 as pb
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage


DEFAULT_ROWS_PER_SNAPSHOT = 200


def _boot_id(path: Path, rows_per_snapshot: int) -> int:
    digest = hashlib.sha256()
    digest.update(path.read_bytes())
    digest.update(f"\nrows-per-snapshot={rows_per_snapshot}".encode("ascii"))
    value = int.from_bytes(digest.digest()[:8], "big")
    return value or 1


def _parse_frame(row: dict[str, str]) -> tuple[int, bytes] | None:
    if row.get("Extended", "false").strip().lower() == "true":
        return None
    if row.get("Dir", "Rx").strip().lower() != "rx":
        return None
    can_id = int(row["ID"], 16)
    if can_id not in RAW_CAN_IDS:
        return None
    dlc = int(row["LEN"])
    if not 0 <= dlc <= 8:
        raise ValueError(f"invalid DLC {dlc} for CAN ID 0x{can_id:X}")
    data = bytes(int(row[f"D{index}"], 16) for index in range(1, dlc + 1))
    return can_id, data


def _envelope(*, device_id: str, boot_id: int, sequence_number: int,
              frames: dict[int, bytes], dbc_sha256: str) -> pb.TelemetryEnvelope:
    envelope = pb.TelemetryEnvelope(
        schema_version=3,
        device_id=device_id,
        boot_id=boot_id,
        sequence_number=sequence_number,
        uptime_ms=0,
        firmware_version="csv-replay-row-order-v1",
        dbc_sha256=dbc_sha256,
    )
    for can_id in RAW_CAN_IDS:
        frame = envelope.raw_frames.add(can_id=can_id)
        data = frames.get(can_id)
        if data is not None:
            frame.data = data
            frame.age_ms = 0
            frame.observed = True
    return envelope


def import_csv_capture(csv_path: str | Path, database_path: str | Path, *,
                       device_id: str = "csv-test-log-completo",
                       rows_per_snapshot: int = DEFAULT_ROWS_PER_SNAPSHOT,
                       received_at_ms: int | None = None) -> dict[str, int | str]:
    if rows_per_snapshot <= 0:
        raise ValueError("rows_per_snapshot must be positive")
    source = Path(csv_path)
    decoder = DbcRawDecoder()
    boot_id = _boot_id(source, rows_per_snapshot)
    storage = TelemetryStorage(database_path)
    service = IngestionService(storage, decoder)
    import_time = received_at_ms if received_at_ms is not None else time.time_ns() // 1_000_000
    accepted = duplicates = source_rows = sequence_number = 0
    frames: dict[int, bytes] = {}

    def ingest_window() -> None:
        nonlocal accepted, duplicates, sequence_number
        if not frames:
            return
        envelope = _envelope(
            device_id=device_id,
            boot_id=boot_id,
            sequence_number=sequence_number,
            frames=frames,
            dbc_sha256=decoder.dbc_sha256,
        )
        result = service.ingest_hex(envelope.SerializeToString().hex(), import_time)
        if result["status"] == "accepted":
            accepted += 1
        else:
            duplicates += 1
        sequence_number += 1

    try:
        with source.open(newline="", encoding="utf-8-sig") as stream:
            reader = csv.DictReader(stream)
            for row in reader:
                source_rows += 1
                parsed = _parse_frame(row)
                if parsed is not None:
                    can_id, data = parsed
                    frames[can_id] = data
                if source_rows % rows_per_snapshot == 0:
                    ingest_window()
                    frames.clear()
            ingest_window()
    finally:
        storage.close()

    return {
        "device_id": device_id,
        "boot_id": str(boot_id),
        "source_rows": source_rows,
        "snapshots": sequence_number,
        "accepted": accepted,
        "duplicates": duplicates,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Import a CAN CSV capture as an order-only dashboard replay")
    parser.add_argument("csv_path")
    parser.add_argument("--database", default="telemetry.sqlite3")
    parser.add_argument("--device-id", default="csv-test-log-completo")
    parser.add_argument("--rows-per-snapshot", type=int, default=DEFAULT_ROWS_PER_SNAPSHOT)
    args = parser.parse_args()
    result = import_csv_capture(
        args.csv_path,
        args.database,
        device_id=args.device_id,
        rows_per_snapshot=args.rows_per_snapshot,
    )
    print(
        f"Import {result['device_id']}: {result['accepted']} snapshot aggiunti, "
        f"{result['duplicates']} duplicati, {result['source_rows']} righe sorgente")


if __name__ == "__main__":
    main()
