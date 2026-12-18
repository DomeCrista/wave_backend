"""Concurrent v4 ingest/query benchmark on a temporary DB; never uses MQTT network."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import statistics
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from tools.generate_unified_golden import build_envelope


def distribution(samples):
    return {'count': len(samples), 'median_ms': statistics.median(samples),
            'p95_ms': sorted(samples)[int((len(samples)-1)*.95)], 'max_ms': max(samples)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='wave-v4-benchmark-') as directory:
        storage = TelemetryStorage(Path(directory)/'synthetic.sqlite3')
        service = IngestionService(storage)
        envelope = build_envelope()
        device, boot = envelope.device_id, str(envelope.boot_id)
        try:
            for sequence in range(1000):
                envelope.sequence_number = sequence
                service.ingest_hex(envelope.SerializeToString().hex(), sequence*500)
            barrier = threading.Barrier(2)

            def writer():
                barrier.wait()
                samples = []
                for sequence in range(1000, 1100):
                    envelope.sequence_number = sequence
                    start = time.perf_counter_ns()
                    result = service.ingest_hex(envelope.SerializeToString().hex(), sequence*500)
                    samples.append((time.perf_counter_ns()-start)/1e6)
                    assert result['status'] == 'accepted'
                return distribution(samples)

            def reader():
                barrier.wait()
                samples = {name: [] for name in ('detail', 'live', 'trips', 'track')}
                for _ in range(100):
                    for name, call in (
                        ('detail', lambda: storage.get_trip_message(device, boot, 0, 500)),
                        ('live', lambda: storage.get_live_snapshot(device, 600000)),
                        ('trips', lambda: storage.list_sessions(device)),
                        ('track', lambda: storage.list_trip_track(device, boot, 0, limit=1000)),
                    ):
                        start = time.perf_counter_ns()
                        result = call()
                        samples[name].append((time.perf_counter_ns()-start)/1e6)
                        if name == 'detail':
                            assert result['mobile_network']['power']['rssi_dbm'] == -73
                return {name: distribution(values) for name, values in samples.items()}

            with ThreadPoolExecutor(max_workers=2) as pool:
                writing, reading = pool.submit(writer), pool.submit(reader)
                ingest, queries = writing.result(), reading.result()
            report = {'synthetic': True, 'seed_messages': 1000, 'concurrent_writer_reader': True,
                      'stored_messages': storage.count('messages'), 'ingest': ingest, 'queries': queries,
                      'schema_version': storage.connection.execute('PRAGMA user_version').fetchone()[0],
                      'budgets': {
                          'ingest_p95_under_10ms': ingest['p95_ms'] < 10,
                          'trips_max_under_10ms': queries['trips']['max_ms'] < 10,
                          'track_max_under_25ms': queries['track']['max_ms'] < 25,
                      }}
        finally:
            storage.close()
    rendered = json.dumps(report, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered+'\n', encoding='utf-8')
    print(rendered)


if __name__ == '__main__':
    main()
