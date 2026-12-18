"""Trip messages go out as soon as the state changes, not at the next analytics interval (WI-158)."""
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from backend.core.storage import TelemetryStorage
from backend.driving.driving_service import STOP_CLOSE_US
from backend.ingest.service import IngestionService
from backend.notify.notification_outbox import DeliveryOutbox
from backend.notify.telegram import TelegramClient
from test_backend_ingestion import raw_v3_envelope
from test_telegram_outbox import CONFIG, FakeOpener


def sample(speed=None, rpm=None, ignition=None, t=0, boot=1, quality=1):
    semantic = [SimpleNamespace(signal_id=i, value=v, quality=quality, age_ms=10) for i, v in ((1, rpm), (2, speed)) if v is not None]
    raw = [] if ignition is None else [SimpleNamespace(can_id=840, signal_name='P372_T15_st', value=ignition, quality=quality, age_ms=10)]
    return (SimpleNamespace(device_id='dev', boot_id=boot, uptime_ms=t * 1000),
            SimpleNamespace(semantic_measurements=semantic, measurements=raw))


class Fixture(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.analytics = self.service.analytics

    def tearDown(self):
        self.service.system_events.close()
        self.analytics.close()
        self.storage.close()
        self.dir.cleanup()


class EdgeTest(Fixture):
    def edges(self, *samples):
        return [self.analytics.observe(*s) for s in samples]

    def test_start_is_the_second_sample_with_engine_or_movement(self):
        self.assertEqual(self.edges(sample(0, 0, -1), sample(0, 800, -1), sample(0, 800, -1), sample(30, 1500, -1)),
                         [False, False, True, False])

    def test_ignition_off_ends_once_and_rearms_the_start(self):
        self.edges(sample(0, 800, -1), sample(20, 1500, -1))
        self.assertEqual(self.edges(sample(0, 0, 0), sample(0, 0, 0), sample(0, 800, -1), sample(0, 800, -1)),
                         [True, False, False, True])

    def test_key_on_alone_start_and_stop_and_stale_data_change_nothing(self):
        self.assertEqual(self.edges(sample(0, 0, -1), sample(0, 0, 0)), [False, False])
        self.edges(sample(0, 800, -1), sample(0, 800, -1))
        self.assertEqual(self.edges(sample(0, 0, -1, t=10), sample(0, 0, -1, t=100), sample(0, 800, -1, t=101)), [False, False, False])
        self.assertEqual(self.edges(sample(0, 0, 0, quality=2)), [False])

    def test_fifteen_minutes_stopped_end_the_trip(self):
        end = 10 + STOP_CLOSE_US // 1_000_000
        self.edges(sample(0, 800), sample(0, 800))
        self.assertEqual(self.edges(sample(0, 0, t=10), sample(0, 0, t=end - 1), sample(0, 0, t=end), sample(0, 0, t=end + 1)),
                         [False, False, True, False])

    def test_a_new_boot_starts_over(self):
        self.edges(sample(0, 800), sample(0, 800))
        self.assertEqual(self.edges(sample(30, 1500, boot=2), sample(30, 1500, boot=2)), [False, True])


class SchedulingTest(Fixture):
    def jobs(self):
        return self.storage.connection.execute('SELECT COUNT(*) FROM driving_jobs').fetchone()[0]

    def finish(self):
        self.storage.connection.execute("UPDATE driving_jobs SET status='done'")
        self.storage.connection.commit()

    def test_only_an_urgent_sample_skips_the_interval(self):
        self.analytics.enabled = True  # no worker thread: the queue is inspected directly
        self.analytics.notify('dev')
        self.finish()
        self.analytics.notify('dev')
        self.assertEqual(self.jobs(), 1)
        self.analytics.notify('dev', urgent=True)
        self.assertEqual(self.jobs(), 2)

    def test_a_state_change_during_a_recalculation_does_not_wait_for_its_end(self):
        calls = []
        a = self.analytics
        a.backfill = lambda device: None
        a.sessionize = lambda device: calls.append(('states', device))
        a.on_refresh = lambda: calls.append(('wake',))
        a.trips = lambda *args, **kwargs: [{'id': 1}, {'id': 2}]

        def calculate(device, trip_id):
            calls.append(('calculate', trip_id))
            if trip_id == 1:
                a._urgent['dev'] = True  # the ingest thread saw the engine start
        a.calculate = calculate
        a.submit('dev')
        self.assertTrue(a.run_next())
        self.assertEqual(calls, [('states', 'dev'), ('wake',), ('calculate', 1), ('states', 'dev'), ('wake',), ('calculate', 2)])


class EndToEndTest(Fixture):
    def test_trip_started_is_sent_seconds_after_the_engine_runs(self):
        opener = FakeOpener()
        outbox = DeliveryOutbox(self.storage, TelegramClient(CONFIG, opener))
        events = self.service.system_events
        events.outbox, events.config = outbox, CONFIG
        events.poll_trips(time.time_ns() // 1_000_000)  # baseline
        self.analytics.start()
        events.start()

        def send(sequence, rpm):
            envelope = raw_v3_envelope(sequence)
            envelope.uptime_ms = 5000 + sequence * 1000
            frame = next(f for f in envelope.raw_frames if f.can_id == 0x208)
            frame.data = (rpm * 8).to_bytes(2, 'big') + bytes(6)
            self.service.ingest_hex(envelope.SerializeToString().hex())

        def wait(condition, seconds):
            end = time.monotonic() + seconds
            while time.monotonic() < end and not condition():
                time.sleep(.05)
            return condition()

        send(1, 0)  # key on: the first job runs and finds no trip in progress
        self.assertTrue(wait(lambda: self.storage.connection.execute("SELECT 1 FROM driving_jobs WHERE status='done'").fetchone(), 10))
        send(2, 900)
        send(3, 900)
        started = lambda: self.storage.connection.execute("SELECT text FROM notification_deliveries WHERE kind='trip_started'").fetchone()
        self.assertTrue(wait(started, 4), 'the message must not wait for the 30 s interval or the 5 s poll')
        self.assertIn('https://pub.example/next#/live', started()[0])


if __name__ == '__main__':
    unittest.main()
