import argparse
import logging
import os
import sys
import threading
import time
from pathlib import Path

if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.web.api import serve
from backend.core.config import MqttConfiguration
from backend.ingest.mqtt import MqttSubscriber
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.maps.osm_roads import OsmRoads
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from backend.maps.tile_proxy import MAX_BYTES, TileProxy
from backend.maps.vector_map_proxy import VectorMapProxy

log = logging.getLogger(__name__)


def main() -> None:
    parser = argparse.ArgumentParser(description="Local automotive telemetry ingest API")
    parser.add_argument("--database", default="telemetry.sqlite3")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--mqtt", action="store_true", help="enable MQTT ingestion from environment")
    parser.add_argument("--mqtt-log", choices=("off", "summary", "full"), default="summary")
    parser.add_argument("--osm-roads", default="osm/roads.sqlite3",
                        help="road cells built by tools/osm_extract.py (WI-130); missing file = /osm/roads unavailable")
    parser.add_argument("--tile-cache", default=None,
                        help="OSM tile cache directory (WI-134); default: 'tile-cache' next to the database; 'off' disables /map/tiles")
    parser.add_argument("--metrics-host", default=os.environ.get("WAVECAR_METRICS_HOST", "127.0.0.1"))
    parser.add_argument("--metrics-port", type=int, default=int(os.environ.get("WAVECAR_METRICS_PORT", "0")),
                        help="Prometheus /metrics on a separate port without login (WI-148); 0 disables it")
    args = parser.parse_args()
    storage = TelemetryStorage(args.database)
    service = IngestionService(storage)
    subscriber = metrics_server = None
    try:
        service.analytics.start()
        service.outbox.start()
        service.push.start()
        service.system_events.start()
        service.system_monitor.start()
        service.bot.start()
        service.fuel_prices.start()
        service.refuels.start()
        service.maintenance.start()
        service.overview_backfill.start()   # WI-175: panoramiche e riassunti dei viaggi vecchi, uno alla volta (WAVECAR_OVERVIEW_BACKFILL=0 lo spegne)
        # Backfill existing observations and recover persisted jobs off the HTTP thread.
        for device in storage.list_devices(1000, 0):
            service.analytics.notify(device['device_id'])
        def warm_live_cache() -> None:  # first /live would otherwise pay the full CAN projection
            for device in storage.list_devices(1000, 0):
                try:
                    storage.get_live_snapshot(device['device_id'], int(time.time() * 1000))
                except Exception:
                    log.exception("live warm-up failed for %s", device['device_id'])
        threading.Thread(target=warm_live_cache, name="live-warmup", daemon=True).start()
        if args.mqtt:
            configuration = MqttConfiguration.from_environment()
            subscriber = MqttSubscriber(
                configuration, MqttIngestionAdapter(service, configuration.topic),
                log_mode=args.mqtt_log)
            subscriber.start()
            service.system_events.mqtt_health = subscriber.health
            service.system_monitor.mqtt_health = subscriber.health
            from backend.trips.overview_store import mqtt_busy
            service.overview_backfill.busy = mqtt_busy(subscriber.health)
        tile_proxy = vector_proxy = None
        if args.tile_cache != "off":
            cache_mb = int(os.environ.get("WAVECAR_TILE_CACHE_MB", MAX_BYTES // (1024 * 1024)))
            tile_proxy = TileProxy(args.tile_cache or Path(args.database).resolve().parent / "tile-cache",
                                   contact=os.environ.get("WAVECAR_TILE_CONTACT", ""), max_bytes=cache_mb * 1024 * 1024)
            vector_proxy = VectorMapProxy(Path(args.tile_cache or Path(args.database).resolve().parent / "tile-cache") / "ofm",
                                          contact=os.environ.get("WAVECAR_TILE_CONTACT", ""), max_bytes=cache_mb * 1024 * 1024)
        service.system_monitor.cache_dirs = {'Cache delle mappe': Path(args.tile_cache or Path(args.database).resolve().parent / 'tile-cache'),
                                             'Allegati di manutenzione': Path(args.database).resolve().parent / 'attachments'}
        if args.metrics_port:
            from backend.system import metrics
            from backend.system import metrics_collectors
            metrics_collectors.install(metrics.REGISTRY, service, subscriber.health if subscriber is not None else None)
            metrics_server = metrics.serve_metrics(args.metrics_host, args.metrics_port)
            log.info("metrics on %s:%s/metrics", args.metrics_host, args.metrics_port)
        serve(service, args.host, args.port,
              mqtt_health=subscriber.health if subscriber is not None else None,
              osm_roads=OsmRoads(args.osm_roads), tile_proxy=tile_proxy, vector_proxy=vector_proxy)
    finally:
        if metrics_server is not None:
            metrics_server.shutdown()
        if subscriber is not None and not subscriber.stop():
            raise RuntimeError("MQTT worker still active; SQLite left open for safe shutdown")
        service.overview_backfill.close()
        service.system_monitor.close()
        service.maintenance.close()
        service.refuels.close()
        service.fuel_prices.close()
        service.bot.close()
        service.system_events.close()
        service.outbox.close()
        service.push.close()
        service.analytics.close()
        storage.close()


if __name__ == "__main__":
    main()
