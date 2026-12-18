import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.web.api import ThreadingHTTPServer, make_handler
from backend.generated import mobile_network_pb2 as mobile_pb
from backend.generated import telemetry_pb2 as pb
from backend.notify.notifications import MIN_REFIRE_MS
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage


def v5(sequence, uptime=60000, esp_temp_x10=412, supply_mv=4248, reset=1, device="dev-1"):
    e = pb.TelemetryEnvelopeV5(schema_version=5, device_id=device, boot_id=77, uptime_ms=uptime,
                               snapshot_uptime_ms=uptime - 100, snapshot_id=sequence + 1, part_index=0, part_count=1,
                               sequence_number=sequence, firmware_version="t")
    e.store_health.capacity = 2304
    e.can_health.frames_received = 1
    h = e.device_health
    h.schema_version = 1
    h.esp.cpu_freq_mhz = 240
    h.esp.temperature_c_x10 = esp_temp_x10
    h.esp.heap_total, h.esp.heap_free = 300000, 120000
    h.esp.reset_reason = reset
    m = h.modem
    for o in (m.supply, m.temperature):
        o.has_observation = o.has_attempt = True
        o.observed_uptime_ms = o.attempt_uptime_ms = uptime - 500
        o.attempt_status, o.absence_reason = mobile_pb.OK, mobile_pb.AVAILABLE
    m.supply_mv, m.temperature_c = supply_mv, 31
    return e


class NotificationsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temp.name) / "n.sqlite3")
        self.service = IngestionService(self.storage)
        self.n = self.service.notifications
        self.t = 1_000_000

    def tearDown(self):
        self.storage.close()
        self.temp.cleanup()

    def feed(self, envelope, at):
        return self.service.ingest_hex_details(envelope.SerializeToString().hex(), received_at_ms=at)

    def rule(self, **kw):
        base = {"metric": "esp_temp_c", "operator": ">", "threshold": 70, "severity": "warning"}
        return self.n.create_rule({**base, **kw}, self.t)

    def test_catalog_and_rule_validation(self):
        catalog = self.n.catalog()
        self.assertIn("modem_supply_v", [m["id"] for m in catalog["items"]])
        rule = self.rule()
        self.assertEqual("Temperatura ESP32 maggiore di 70 °C", rule["name"])
        for bad in ({"metric": "nope"}, {"operator": "=="}, {"threshold": "x"}, {"threshold": float("inf")},
                    {"severity": "fatal"}, {"cooldown_s": -1}, {"cooldown_s": 1.5}, {"enabled": 1}, {"name": "x" * 61}):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.rule(**bad)

    def test_fires_once_on_crossing_and_rearms_after_clearing(self):
        self.rule()
        self.feed(v5(1, esp_temp_x10=650), self.t)
        self.assertEqual(0, self.n.list()["unread_count"])
        self.feed(v5(2, esp_temp_x10=720), self.t + 1000)
        self.feed(v5(3, esp_temp_x10=730), self.t + 2000)  # still above: no repeat
        listing = self.n.list()
        self.assertEqual(1, listing["unread_count"])
        item = listing["items"][0]
        self.assertEqual("esp_temp_c", item["metric"])
        self.assertEqual(72.0, item["value"])
        self.assertEqual("Temperatura ESP32: 72 °C (maggiore di 70 °C)", item["message"])
        self.feed(v5(4, esp_temp_x10=600), self.t + 3000)  # clears
        self.feed(v5(5, esp_temp_x10=750), self.t + 4000)  # too soon after last fire: held back
        self.assertEqual(1, self.n.list()["unread_count"])
        self.feed(v5(6, esp_temp_x10=750), self.t + MIN_REFIRE_MS + 5000)
        self.assertEqual(2, self.n.list()["unread_count"])

    def test_cooldown_repeats_while_active(self):
        self.rule(cooldown_s=60)
        for i, offset in enumerate((0, 30_000, 61_000, 90_000, 125_000)):
            self.feed(v5(i + 1, esp_temp_x10=800), self.t + offset)
        self.assertEqual(3, self.n.list()["unread_count"])  # 0 s, 61 s, 125 s

    def test_missing_stale_and_invalidated_values_never_fire(self):
        self.rule(metric="modem_supply_v", operator="<", threshold=5)
        stale = v5(1, uptime=120000)
        stale.device_health.modem.supply.observed_uptime_ms = 1000
        stale.device_health.modem.supply.attempt_uptime_ms = 1000
        self.feed(stale, self.t)
        invalid = v5(2, uptime=121000)
        invalid.device_health.modem.supply.invalidated = True
        self.feed(invalid, self.t + 1000)
        no_component = v5(3, uptime=122000)
        no_component.ClearField("device_health")
        self.feed(no_component, self.t + 2000)
        self.assertEqual(0, self.n.list()["unread_count"])
        self.feed(v5(4, uptime=123000, supply_mv=3300), self.t + 3000)
        self.assertEqual(1, self.n.list()["unread_count"])

    def test_device_filter_disabled_rules_and_abnormal_reset(self):
        self.rule(device_id="other")
        disabled = self.rule(enabled=False)
        self.feed(v5(1, esp_temp_x10=900), self.t)
        self.assertEqual(0, self.n.list()["unread_count"])
        self.n.update_rule(disabled["id"], {"enabled": True})
        self.feed(v5(2, esp_temp_x10=900), self.t + 1000)
        self.assertEqual(1, self.n.list()["unread_count"])
        self.rule(metric="abnormal_reset", operator=">=", threshold=1, severity="critical")
        self.feed(v5(3, reset=6), self.t + 2000)  # RESET_TASK_WDT
        self.assertEqual("critical", self.n.list()["items"][0]["severity"])

    def test_editing_a_rule_restarts_its_life_cycle_and_state_survives_restart(self):
        rule = self.rule()
        self.feed(v5(1, esp_temp_x10=800), self.t)
        updated = self.n.update_rule(rule["id"], {"threshold": 85})
        self.assertEqual("Temperatura ESP32 maggiore di 85 °C", updated["name"])
        self.feed(v5(2, esp_temp_x10=800), self.t + 1000)
        self.assertEqual(1, self.n.list()["unread_count"])  # 80 < 85: no new notification
        self.n.update_rule(rule["id"], {"threshold": 70, "name": "Caldo"})
        self.feed(v5(3, esp_temp_x10=800), self.t + MIN_REFIRE_MS + 2000)
        self.assertEqual(2, self.n.list()["unread_count"])
        # A new service on the same database keeps "already active" and does not notify again.
        again = IngestionService(self.storage)
        again.ingest_hex_details(v5(4, esp_temp_x10=800).SerializeToString().hex(), received_at_ms=self.t + 99_000)
        self.assertEqual(2, again.notifications.list()["unread_count"])

    def test_read_state_listing_and_limits(self):
        self.rule()
        for i in range(3):
            self.feed(v5(i * 2 + 1, esp_temp_x10=800), self.t + i * 100_000)
            self.feed(v5(i * 2 + 2, esp_temp_x10=500), self.t + i * 100_000 + 1000)
        listing = self.n.list()
        self.assertEqual(3, listing["unread_count"])
        first = listing["items"][-1]["id"]
        self.assertEqual(2, len(self.n.list(after_id=first)["items"]))
        self.assertEqual(2, self.n.mark_read({"ids": [first]}, self.t)["unread_count"])
        self.assertEqual(0, self.n.mark_read({"all": True}, self.t)["unread_count"])
        self.assertEqual(0, len(self.n.list(unread_only=True)["items"]))
        with self.assertRaises(ValueError):
            self.n.mark_read({"ids": []}, self.t)
        with self.assertRaises(ValueError):
            self.n.list(limit=0)

    def test_deleting_a_rule_keeps_its_history(self):
        rule = self.rule()
        self.feed(v5(1, esp_temp_x10=800), self.t)
        self.assertTrue(self.n.delete_rule(rule["id"]))
        self.assertFalse(self.n.delete_rule(rule["id"]))
        self.assertEqual(1, len(self.n.list()["items"]))
        self.assertEqual([], self.n.list_rules()["items"])


class NotificationsHttpTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.temp.name) / "h.sqlite3")
        self.service = IngestionService(self.storage)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.service, require_login=False))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.storage.close()
        self.temp.cleanup()

    def call(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        request = Request(self.base + path, data=data, method=method,
                          headers={"Content-Type": "application/json"} if data else {})
        try:
            with urlopen(request) as response:
                return response.status, json.loads(response.read())
        except HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_full_cycle(self):
        status, metrics = self.call("GET", "/api/notifications/metrics")
        self.assertEqual(200, status)
        self.assertGreater(len(metrics["items"]), 10)
        status, created = self.call("POST", "/api/notifications/rules",
                                    {"metric": "esp_temp_c", "operator": ">", "threshold": 70})
        self.assertEqual(201, status)
        rule_id = created["item"]["id"]
        status, error = self.call("POST", "/api/notifications/rules", {"metric": "bogus", "threshold": 1})
        self.assertEqual((400, "invalid_notification_request"), (status, error["error"]))
        status, patched = self.call("PATCH", f"/api/notifications/rules/{rule_id}", {"threshold": 80})
        self.assertEqual(80, patched["item"]["threshold"])
        self.assertEqual(404, self.call("PATCH", "/api/notifications/rules/999", {"threshold": 1})[0])
        self.service.ingest_hex_details(v5(1, esp_temp_x10=900).SerializeToString().hex(), received_at_ms=5_000_000)
        status, feed = self.call("GET", "/api/notifications?unread=1&limit=10")
        self.assertEqual((200, 1), (status, feed["unread_count"]))
        self.assertEqual(feed["last_id"], feed["items"][0]["id"])
        status, read = self.call("POST", "/api/notifications/read", {"all": True})
        self.assertEqual(0, read["unread_count"])
        self.assertEqual(400, self.call("GET", "/api/notifications?limit=abc")[0])
        self.assertEqual(200, self.call("DELETE", f"/api/notifications/rules/{rule_id}")[0])
        self.assertEqual(404, self.call("DELETE", f"/api/notifications/rules/{rule_id}")[0])
        self.assertEqual([], self.call("GET", "/api/notifications/rules")[1]["items"])


if __name__ == "__main__":
    unittest.main()
