"""Start the PC backend using local MQTT provisioning and the existing database."""
import argparse
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.configure_mqtt import DEFAULT_PROFILE, load_profile


def mqtt_environment(profile):
    return {
        "TELEMETRY_MQTT_HOST": profile["host"],
        "TELEMETRY_MQTT_PORT": str(profile["port"]),
        "TELEMETRY_MQTT_TLS": "true",
        "TELEMETRY_MQTT_TOPIC": profile["topic"],
        "TELEMETRY_MQTT_USERNAME": profile["username"],
        "TELEMETRY_MQTT_PASSWORD": profile["password"],
        "TELEMETRY_MQTT_CLIENT_ID": "wave-backend-local",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=DEFAULT_PROFILE)
    args, backend_args = parser.parse_known_args()
    os.environ.update(mqtt_environment(load_profile(args.config)))
    from backend.main import main as backend_main
    sys.argv = ["backend.main", *backend_args]
    if "--mqtt" not in backend_args:
        sys.argv.append("--mqtt")
    backend_main()


if __name__ == "__main__":
    main()
