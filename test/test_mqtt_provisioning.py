import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend.core.config import MqttConfiguration
from tools.configure_mqtt import load_profile, render_header
from tools.start_backend import main as start_backend, mqtt_environment


class MqttProvisioningTest(unittest.TestCase):
    def profile(self):
        return dict(host="broker.example", port=8883, tls=True, username="test-user",
                    password="test-secret", apn="public-apn", topic="telemetry/car/live")

    def load(self, profile):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "profile.json"
            path.write_text(json.dumps(profile), encoding="utf-8")
            return load_profile(path)

    def test_shared_profile_applies_tls_auth_and_existing_topics_to_backend(self):
        profile = self.load(self.profile())
        with patch.dict(os.environ, mqtt_environment(profile), clear=True):
            config = MqttConfiguration.from_environment()
        self.assertEqual("broker.example", config.host)
        self.assertEqual(8883, config.port)
        self.assertTrue(config.tls)
        self.assertEqual(("test-user", "test-secret"), (config.username, config.password))
        self.assertEqual("telemetry/car/live", config.topic)
        self.assertEqual("wave-backend-local", config.client_id)

    def test_invalid_profiles_cannot_generate_insecure_or_injected_configuration(self):
        for field, value in (("host", "broker\"\nAT"), ("password", "p\\"), ("username", ""),
                             ("password", "p" * 129), ("apn", "bad\r\n"), ("tls", False),
                             ("port", 1883), ("port", True), ("port", 65536), ("topic", "test/#")):
            with self.subTest(field=field, value=value):
                profile = self.profile()
                profile[field] = value
                with self.assertRaises(ValueError):
                    self.load(profile)

    def test_pem_is_static_and_escaped_for_fenced_upload(self):
        # Base64/PEM container fixture; cryptographic CA validation is the modem's job.
        pem = "-----BEGIN CERTIFICATE-----\r\nVEVTVA==\r\n-----END CERTIFICATE-----\r\n"
        header = render_header(self.profile(), pem)
        self.assertIn("static constexpr char MQTT_CA_PEM[]", header)
        self.assertIn('"telemetry/car/live", true, "test-user"', header)
        self.assertIn('"test-secret", MQTT_CA_PEM', header)
        self.assertNotIn("\r", header)
        self.assertIn("\\n-----END CERTIFICATE-----\\n", header)

    def test_missing_or_oversize_ca_rejected(self):
        for pem in ("", "not a certificate", "-----BEGIN CERTIFICATE-----\n" + "A" * 3072):
            with self.subTest(size=len(pem)):
                with self.assertRaises(ValueError):
                    render_header(self.profile(), pem)

    def test_launcher_keeps_database_and_http_options_and_enables_mqtt(self):
        import sys
        with tempfile.TemporaryDirectory() as directory:
            profile_path = Path(directory) / "profile.json"
            profile_path.write_text(json.dumps(self.profile()), encoding="utf-8")
            arguments = ["start_backend.py", "--config", str(profile_path),
                         "--database", "existing.sqlite3", "--host", "127.0.0.1", "--port", "8080"]
            with patch.object(sys, "argv", arguments), patch.dict(os.environ, {}, clear=True), \
                    patch("backend.main.main") as backend_main:
                start_backend()
                backend_main.assert_called_once_with()
                self.assertEqual(["backend.main", *arguments[3:], "--mqtt"], sys.argv)
                self.assertEqual("true", os.environ["TELEMETRY_MQTT_TLS"])


if __name__ == "__main__":
    unittest.main()
