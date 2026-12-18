from pathlib import Path
import time
import threading
from collections import OrderedDict
from dataclasses import dataclass

from backend.ingest.decoder import TelemetrySnapshot, decode_hex_envelope
from backend.ingest.dbc_decoder import DbcRawDecoder, DbcDecodeResult
from backend.generated.radio_diagnostics_pb2 import RadioDiagnosticsEnvelope
from backend.system.metrics import LIVE_TRANSIT, ingest_stream
from backend.core.storage import TelemetryStorage
from backend.core.paths import ROOT

@dataclass(frozen=True)
class IngestionOutcome:
    result: dict[str, object]
    envelope: TelemetrySnapshot | RadioDiagnosticsEnvelope
    decoded: DbcDecodeResult | None


class IngestionService:
    def __init__(self, storage: TelemetryStorage, dbc_decoder: DbcRawDecoder | None = None):
        self.storage = storage
        self.dbc_decoder = dbc_decoder or DbcRawDecoder()
        self._decode_lock = threading.Lock()
        self._decoded_cache = OrderedDict()
        self._cache_entries = 64
        self._cache_max_raw_bytes = 4096
        self.unknown_radio_trips = 0
        from backend.live.live_stream import LiveBus
        self.live_bus = LiveBus()
        from backend.notify.notifications import NotificationService
        self.notifications = NotificationService(storage)
        from backend.notify.notification_outbox import DeliveryOutbox
        from backend.notify.telegram import TelegramClient, TelegramConfig
        self.telegram_config = TelegramConfig.from_environment()
        self.outbox = DeliveryOutbox(storage, TelegramClient(self.telegram_config) if self.telegram_config.enabled else None)
        self.notifications.outbox = self.outbox
        from backend.notify.web_push import PushService
        self.push = PushService(storage)
        self.notifications.push = self.push
        from backend.web.auth import AuthService
        self.auth = AuthService(storage)
        import json
        import os
        from pathlib import Path
        driving_config = json.loads(Path(os.environ.get('WAVECAR_DRIVING_CONFIG',
            ROOT / 'config/driving-analytics.json')).read_text())
        from backend.driving.driving_storage import EventReassemblyService
        options = {k:driving_config[k] for k in ('reassembly_timeout_ms','diagnostic_retention_ms','orphan_retention_ms')}
        if any(not isinstance(v,int) or v<1000 for v in options.values()):
            raise ValueError('driving retention/timeouts must be positive milliseconds')
        options['timeout_ms'] = options.pop('reassembly_timeout_ms')
        self.driving = EventReassemblyService(storage, **options)
        from backend.driving.driving_service import DrivingAnalyticsService
        self.analytics = DrivingAnalyticsService(storage, self.driving, driving_config['score'])
        from backend.driving.driving_v3_storage import ManeuverService
        self.maneuvers = ManeuverService(storage, options['timeout_ms'], options['diagnostic_retention_ms'])
        self.analytics.extra_cleanup = self.maneuvers.cleanup
        from backend.trips.trip_history import TripHistoryService
        from backend.trips.trip_replay import TripReplayService
        self.trip_history=TripHistoryService(storage,self.analytics,self.driving)
        self.trip_replay=TripReplayService(self.trip_history,self.dbc_decoder)
        from backend.trips.overview_store import OverviewStore
        self.overviews=OverviewStore(storage)   # panoramiche dei viaggi chiusi su disco (WI-175, ADR-0160)
        from backend.trips.share import ShareService
        self.shares=ShareService(storage,self.trip_history,overviews=self.overviews)
        from backend.trips.trip_boot_merge import BootMerge
        self.boot_merge=BootMerge(self.trip_history)
        from backend.trips.trip_digest import HistorySource, TripDigestService
        self.digests = TripDigestService(storage, HistorySource(self.trip_history, self.analytics, self.overviews))
        from backend.trips.overview_store import OverviewBackfill
        self.overview_backfill = OverviewBackfill(storage, self.trip_history, self.overviews, self.digests)
        from backend.trips.learned_limits import LearnedLimits
        self.learned_limits = LearnedLimits(self.digests)   # limite successivo nella Live, dai viaggi passati (WI-176)
        storage.next_limit = self.learned_limits.for_snapshot
        from backend.assistant.ai_insights import AiInsights
        from backend.assistant.gemini import GeminiConfig
        from backend.assistant.weather import Weather
        self.weather = Weather.from_environment()   # shared by the assistant and the «Auto» card (/api/app/weather)
        self.ai = AiInsights(storage, GeminiConfig.from_environment(), self.digests, weather=self.weather)
        from backend.trips.achievements import AchievementService
        self.achievements = AchievementService(storage, self.digests)   # coppe dei viaggi (WI-161)
        self.ai.achievements = self.achievements
        from backend.notify.system_events import SystemEvents
        self.system_events = SystemEvents(storage, self.notifications, self.outbox, self.telegram_config, self.trip_history)
        self.system_events.ai = self.ai
        self.system_events.achievements = self.achievements
        self.system_events.overviews = self.overviews
        self.system_events.digests = self.digests
        self.analytics.on_refresh = self.system_events.wake
        self.system_events.push = self.push
        self.system_events.shares = self.shares
        from backend.notify.geofence import GeofenceService
        self.geofences = GeofenceService(storage)
        self.geofences.events = self.system_events
        from backend.notify.engine_health import EngineHealthService
        self.engine_health = EngineHealthService(storage)
        self.engine_health.events = self.system_events
        from backend.system.system_status import SystemMonitor
        self.system_monitor = SystemMonitor(storage, outbox=self.outbox, ai=self.ai, analytics=self.analytics)
        self.system_events.monitor = self.system_monitor
        from backend.notify.telegram_bot import TelegramBot
        self.bot = TelegramBot(self.outbox.client, self.telegram_config, self.system_events, self.outbox)
        from backend.costs.cost_service import CostService
        from backend.costs.fuel_prices import FuelPrices
        from backend.costs.refuels import RefuelService
        self.fuel_prices = FuelPrices(storage)
        self.refuels = RefuelService(storage, self.fuel_prices)
        self.refuels.events = self.system_events
        self.bot.refuels = self.refuels
        from backend.costs.maintenance import MaintenanceService
        memory = storage._path in ('', ':memory:') or storage._path.startswith('file::memory:')
        attachments = None if memory else Path(storage._path).resolve().parent / 'attachments'
        self.maintenance = MaintenanceService(storage, self.digests, attachments)
        self.maintenance.events = self.system_events
        from backend.costs.tyre_check import TyreCheckService
        self.tyres = TyreCheckService(storage, self.digests, self.maintenance)
        self.tyres.events = self.system_events
        self.maintenance.tyres = self.tyres
        self.costs = CostService(storage, self.digests, self.refuels, self.fuel_prices, maintenance=self.maintenance)
        from backend.assistant.weekly_summary import WeeklySummary
        self.weekly = WeeklySummary(self.digests, self.costs)
        self.system_events.weekly = self.weekly
        from backend.assistant.data_questions import DataQuestions
        self.questions = DataQuestions(self.ai, self.digests, self.costs, self.refuels, self.maintenance)
        self.bot.questions = self.questions
        self.bot.default_device = self.costs.default_device

    @ingest_stream('driving')
    def ingest_driving_details(self, payload, received_at_ms=None, topic=None):
        result, envelope = self.driving.ingest(payload, topic, received_at_ms)
        if result['status'] == 'accepted': self.analytics.notify(envelope.device_id)
        return IngestionOutcome(result, envelope, None)

    @ingest_stream('maneuvers')
    def ingest_maneuver_details(self, payload, received_at_ms=None, topic=None):
        result, packet = self.maneuvers.ingest(payload, topic, received_at_ms)
        if result['status'] == 'accepted': self.analytics.notify(packet.device_id)
        return IngestionOutcome(result, packet, None)

    def ingest_radio_hex(self, payload, received_at_ms=None):
        return self.ingest_radio_details(payload, received_at_ms).result

    @ingest_stream('radio')
    def ingest_radio_details(self, payload, received_at_ms=None):
        from backend.ingest.radio import decode_radio
        from backend.ingest.radio_storage import ingest
        from backend.core.errors import IngestionError
        e, raw = decode_radio(payload)
        if received_at_ms is None: received_at_ms = time.time_ns() // 1_000_000
        try: result = ingest(self.storage, e, raw, received_at_ms)
        except IngestionError as exc:
            if exc.code == 'unknown_trip':
                with self._decode_lock: self.unknown_radio_trips = min(2**64-1,self.unknown_radio_trips+1)
            raise
        result.update(device_id=e.device_id,boot_id=str(e.boot_id),diagnostic_id=str(e.diagnostic_id),stream='radio_v1')
        return IngestionOutcome(result,e,None)

    def query_radio(self, device, boot, trip, **options):
        from backend.ingest.radio_storage import query
        result=query(self.storage,device,boot,trip,**options)
        with self._decode_lock: result['unknown_trip_rejections']=str(self.unknown_radio_trips)
        return result

    def dbc_catalog(self, labels=None) -> list[dict[str, object]]:
        from backend.ingest.human_friendly import build_dbc_catalog

        return build_dbc_catalog(self.dbc_decoder, labels)

    def ingest_hex(self, payload: str | bytes, received_at_ms: int | None = None) -> dict[str, object]:
        return self.ingest_hex_details(payload, received_at_ms).result

    @ingest_stream('telemetry')
    def ingest_hex_details(self, payload: str | bytes,
                           received_at_ms: int | None = None) -> IngestionOutcome:
        envelope, raw = decode_hex_envelope(payload)
        if received_at_ms is None:
            received_at_ms = time.time_ns() // 1_000_000
        self.storage.touch(envelope.device_id, received_at_ms)
        # Cache decoded data, never accepted/duplicate decisions: delete can make
        # an identical payload eligible for ingestion again.
        with self._decode_lock:
            decoded = self._decoded_cache.get(raw)
            if decoded is None:
                if envelope.schema_version == 5:
                    from backend.ingest.can_v5 import decoder_frames
                    frames = decoder_frames(envelope)
                else:
                    frames = envelope.raw_frames
                decoded = self.dbc_decoder.decode(frames)
                if len(raw) <= self._cache_max_raw_bytes:
                    self._decoded_cache[raw] = decoded
                    if len(self._decoded_cache) > self._cache_entries:
                        self._decoded_cache.popitem(last=False)
            if raw in self._decoded_cache:
                self._decoded_cache.move_to_end(raw)
        trip_number = self.storage.ingest(
            envelope, raw, received_at_ms,
            semantic_measurements=decoded.semantic_measurements,
            dbc_measurements=decoded.measurements,
            decoder_dbc_sha256=decoded.dbc_sha256,
        )
        result = {
            "status": "accepted" if trip_number is not None else "duplicate",
            "device_id": envelope.device_id,
            "boot_id": envelope.boot_id,
            "trip_number": trip_number,
            "sequence_number": envelope.sequence_number,
        }
        result["dbc_diagnostics"] = decoded.diagnostics_dict()
        if trip_number is not None:
            if envelope.utc_valid and envelope.utc_timestamp_ms > 0:  # orologi diversi: sotto zero vale zero
                LIVE_TRANSIT.observe(max(0, received_at_ms - envelope.utc_timestamp_ms) / 1000)
            self.analytics.notify(envelope.device_id, urgent=self.analytics.observe(envelope, decoded))
            self.live_bus.publish(envelope.device_id)
            self.notifications.evaluate(envelope, decoded, received_at_ms)
            self.geofences.evaluate(envelope, received_at_ms)
            self.engine_health.evaluate(envelope, received_at_ms)
        else:
            self.live_bus.publish(envelope.device_id)
        return IngestionOutcome(result, envelope, decoded)
