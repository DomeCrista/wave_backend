"""Create a demo database with synthetic trips (no real data involved).

The trips follow invented routes around a public city centre. Each second a
telemetry snapshot is built with GNSS data and raw CAN frames (engine RPM, wheel
speed and odometer, load, ignition, gear, coolant temperature),
then fed through the normal ingestion service. Use it to explore the GUI
without a car:

    python tools/demo_seed.py --database demo.sqlite3
    python -m backend.web.auth --database demo.sqlite3 add-user --username demo --role admin
    python -m backend.main --database demo.sqlite3 --host 127.0.0.1 --port 8080

With the backend running, `--live http://127.0.0.1:8080/ingest` streams a trip in
real time so the Live cockpit and the home page show a car that is on the road.
"""
import argparse
import math
import random
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend.core.storage import TelemetryStorage  # noqa: E402
from backend.generated import telemetry_pb2 as pb  # noqa: E402
from backend.ingest.dbc_decoder import RAW_CAN_IDS, DbcRawDecoder  # noqa: E402
from backend.ingest.service import IngestionService  # noqa: E402

DEVICE_ID = "wave-demo"
FUEL_TANK_L = 50.0
# Invented waypoints (lat, lon) around a city centre; the loops are closed.
ROUTES = {
    "city": [(45.0703, 7.6869), (45.0731, 7.6925), (45.0768, 7.6871), (45.0745, 7.6790),
             (45.0702, 7.6762), (45.0668, 7.6810), (45.0703, 7.6869)],
    "ring": [(45.0703, 7.6869), (45.0610, 7.7010), (45.0540, 7.7230), (45.0630, 7.7420),
             (45.0820, 7.7380), (45.0930, 7.7160), (45.0890, 7.6900), (45.0703, 7.6869)],
    "hills": [(45.0703, 7.6869), (45.0650, 7.7100), (45.0560, 7.7330), (45.0480, 7.7560),
              (45.0420, 7.7800), (45.0500, 7.8050), (45.0640, 7.7900), (45.0703, 7.6869)],
}


def _smooth(points, step_m=8.0):
    """Densify a polyline with a Catmull-Rom spline; returns [(lat, lon, cum_m)]."""
    p = [points[0]] + points + [points[-1]]
    out = []
    for i in range(1, len(p) - 2):
        for t in [k / 20 for k in range(20)]:
            def cr(a, b, c, d):
                return 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t
                              + (-a + 3 * b - 3 * c + d) * t ** 3)
            out.append((cr(p[i - 1][0], p[i][0], p[i + 1][0], p[i + 2][0]),
                        cr(p[i - 1][1], p[i][1], p[i + 1][1], p[i + 2][1])))
    out.append(points[-1])
    res, total = [], 0.0
    for i, (la, lo) in enumerate(out):
        if i:
            dy = (la - out[i - 1][0]) * 111_320
            dx = (lo - out[i - 1][1]) * 111_320 * math.cos(math.radians(la))
            total += math.hypot(dx, dy)
        res.append((la, lo, total))
    return res


def _position(path, dist):
    lo, hi = 0, len(path) - 1
    while lo < hi - 1:
        mid = (lo + hi) // 2
        if path[mid][2] <= dist:
            lo = mid
        else:
            hi = mid
    a, b = path[lo], path[hi]
    f = 0 if b[2] == a[2] else min(1, max(0, (dist - a[2]) / (b[2] - a[2])))
    lat, lon = a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f
    course = math.degrees(math.atan2((b[1] - a[1]) * math.cos(math.radians(lat)), b[0] - a[0])) % 360
    return lat, lon, course


def _speed_profile(path, cruise_kmh, rng):
    """Speed (km/h) per second: accelerate, cruise with noise, slow down at corners and stops."""
    total, dist, speed, t = path[-1][2], 0.0, 0.0, 0
    out = []
    while dist < total - 5:
        ahead = _position(path, min(total, dist + 60))[2]
        here = _position(path, dist)[2]
        turn = abs((ahead - here + 180) % 360 - 180)
        target = cruise_kmh * (1 - min(0.65, turn / 70)) + rng.uniform(-4, 4)
        if t and t % rng.randint(150, 260) < 12:
            target = 0  # traffic light
        if total - dist < 120:
            target = min(target, max(0.0, (total - dist) * 0.35))
        speed += max(-9.0, min(3.2, target - speed))
        speed = max(0.0, speed)
        dist += speed / 3.6
        out.append((speed, dist))
        t += 1
        if t > 6000:
            break
    out.extend([(0.0, dist)] * 8)
    return out


def _dbc(decoder, can_id, values):
    msg = decoder.messages.get(can_id)
    if not msg:
        return None
    data = {}
    for sig in msg.signals:
        orig = decoder._original_signal_name(sig.name)
        if orig in values:
            data[sig.name] = values[orig]
        elif sig.minimum is not None and sig.maximum is not None and sig.minimum < sig.maximum:
            data[sig.name] = max(sig.minimum, min(sig.maximum, 0))
        else:
            data[sig.name] = 0
    try:
        return bytes(msg.encode(data, scaling=True, strict=False, padding=True))
    except Exception:
        return None


def _frames(decoder, speed, rpm, gear, pedal, coolant, dist_m, running, fuel_l, odo_km):
    """CAN payloads: 0x208 engine, 0x38D wheels, 0x468 load (laid out as the trip
    analysis reads them) plus the DBC-encoded ignition/gear, coolant, fuel and odometer."""
    out = {
        0x208: int(rpm * 8).to_bytes(2, "big") + bytes([min(250, int(40 + pedal * 1.6)), min(250, int(pedal * 2.5)), 0, 0, 0, 0]),
        0x38D: int(speed * 100).to_bytes(2, "big") + (int(dist_m * 10) % 65536).to_bytes(2, "big") + bytes(4),
        0x468: bytes([0, 0, 64, 0, 0, 0]),
    }
    wheels = {n: speed for n in ("P263_VehV_VPsvValWhlFrtL", "P264_VehV_VPsvValWhlFrtR",
                                  "P265_VehV_VPsvValWhlBckL", "P266_VehV_VPsvValWhlBckR")}
    spec = {
        0x30D: wheels,
        0x348: {"P152_Gearbx_stGear": gear, "P372_T15_st": -1 if running else 0},
        0x488: {"P005_CEngDst_tSens": coolant},
        0x54E: {"FILTERED_FUEL_LEVEL": fuel_l / FUEL_TANK_L * 100},
        0x612: {"INFO_NIV_CARB": fuel_l},
        0x52E: {"AUTONOMY_KM": fuel_l / 0.058},
        0x552: {"P015_Com_lTotDst": odo_km},
    }
    for can_id, values in spec.items():
        payload = _dbc(decoder, can_id, values)
        if payload is not None:
            out[can_id] = payload
    return out


def _envelope(decoder, device_id, boot_id, i, utc_ms, gps, frames):
    """One complete (single-part) wire-v5 snapshot."""
    env = pb.TelemetryEnvelopeV5(
        schema_version=5, device_id=device_id, vehicle_id="demo-car", boot_id=boot_id,
        sequence_number=i, uptime_ms=i * 1000, utc_timestamp_ms=utc_ms, utc_valid=True,
        firmware_version="demo-seed", dbc_sha256=decoder.dbc_sha256,
        snapshot_id=i + 1, part_index=0, part_count=1, snapshot_frame_count=len(frames), snapshot_uptime_ms=i * 1000)
    lat, lon, alt, speed, course = gps
    env.gps.latitude, env.gps.longitude = lat, lon
    env.gps.altitude_m, env.gps.altitude_valid = alt, True
    env.gps.speed_kmh, env.gps.speed_valid = speed, True
    env.gps.course_deg, env.gps.course_valid = course, True
    env.gps.hdop, env.gps.hdop_valid = 0.9, True
    env.gps.sats_total, env.gps.sats_total_valid = 14, True
    env.gps.fix_mode, env.gps.fix_mode_valid, env.gps.fix_valid = 3, True, True
    env.gps.utc_valid, env.gps.fix_utc_timestamp_ms = True, utc_ms
    env.can_health.frames_received = (i + 1) * len(frames)
    env.store_health.capacity, env.store_health.stored_ids = 128, len(frames)
    env.store_health.frames_stored = env.can_health.frames_received
    for can_id, data in sorted(frames.items()):
        env.raw_frames.add(can_id=can_id, data=data, dlc=len(data), last_seen_uptime_ms=i * 1000)
    return env.SerializeToString().hex()


def _drive(route, rng, decoder, start_ms_of, fuel_l, odo_km):
    """Yield (second index, utc_ms, payload hex, end state) for one invented trip."""
    path = _smooth(ROUTES[route])
    cruise = {"city": 38, "ring": 62, "hills": 74}[route] + rng.uniform(-5, 5)
    profile = _speed_profile(path, cruise, rng)
    coolant, boot_id, prev = 25.0, rng.getrandbits(62) or 1, 0.0
    for i, (speed, dist) in enumerate(profile):
        lat, lon, course = _position(path, dist)
        coolant = min(90.0, coolant + 0.35)
        rpm = 0.0 if speed < 0.5 and i < 2 else 850 + speed * 31 + rng.uniform(-40, 40)
        gear = 0 if speed < 3 else min(6, 1 + int(speed // 14))
        pedal = max(0.0, min(100.0, 8 + (speed - prev) * 9 + rng.uniform(0, 6)))
        prev = speed
        used = dist / 1000 * 0.058 + (i / 3600) * 0.6
        frames = _frames(decoder, speed, rpm, gear, pedal, coolant, dist, i < len(profile) - 6,
                         fuel_l - used, odo_km + dist / 1000)
        gps = (lat, lon, 240 + 12 * math.sin(dist / 900), speed, course)
        yield i, boot_id, gps, frames, (fuel_l - used, odo_km + dist / 1000), len(profile)


def seed(database, days=14, trips=10, seed_value=7):
    rng = random.Random(seed_value)
    decoder = DbcRawDecoder()
    storage = TelemetryStorage(database)
    service = IngestionService(storage, decoder)
    now_ms = int(time.time() * 1000)
    names = list(ROUTES)
    total_snapshots, fuel_l, odo_km = 0, FUEL_TANK_L * 0.9, 12400.0
    for n in range(trips):
        route = names[n % len(names)]
        start_ms = now_ms - int((days - n * days / trips) * 86_400_000) + rng.randint(0, 40_000_000)
        if fuel_l < 9:  # refuel
            fuel_l = FUEL_TANK_L * 0.95
        seconds = 0
        for i, boot_id, gps, frames, (fuel_l_now, odo_now), seconds in _drive(route, rng, decoder, start_ms, fuel_l, odo_km):
            payload = _envelope(decoder, DEVICE_ID, boot_id, i, start_ms + i * 1000, gps, frames)
            service.ingest_hex(payload, start_ms + i * 1000)
            total_snapshots += 1
        fuel_l, odo_km = fuel_l_now, odo_now
        print(f"trip {n + 1}/{trips} ({route}): {seconds} s, {odo_km:.1f} km on the odometer")
    # Detect the trips now (the server would do it in the background).
    from backend.driving.driving_service import DrivingAnalyticsService
    driving = DrivingAnalyticsService(storage, None)
    driving.backfill(DEVICE_ID)
    driving.sessionize(DEVICE_ID)
    # Trips are stamped with the wall-clock time at which they were detected;
    # move that stamp back to the (invented) drive time.
    with storage._lock, storage.connection:
        storage.connection.execute(
            """UPDATE physical_trips SET created_at_ms=(
                 SELECT MIN(m.received_at_ms) FROM physical_trip_segments s
                 JOIN messages m ON m.device_id=s.device_id AND m.boot_id=s.boot_id
                 WHERE s.trip_id=physical_trips.id)""")
    storage.close()
    print(f"{total_snapshots} snapshots written to {database}")


def live(url, route="ring"):
    """Drive an invented trip in real time through POST /ingest (one snapshot per second), forever."""
    import urllib.request
    rng = random.Random()
    decoder = DbcRawDecoder()
    fuel_l, odo_km = FUEL_TANK_L * 0.62, 12800.0
    while True:
        for i, boot_id, gps, frames, (fuel_l_now, odo_now), _ in _drive(route, rng, decoder, 0, fuel_l, odo_km):
            payload = _envelope(decoder, DEVICE_ID, boot_id, i, int(time.time() * 1000), gps, frames)
            req = urllib.request.Request(url, data=payload.encode("ascii"), method="POST")
            urllib.request.urlopen(req, timeout=10).read()
            time.sleep(1)
        fuel_l, odo_km = fuel_l_now, odo_now


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database", default="demo.sqlite3")
    ap.add_argument("--days", type=int, default=14)
    ap.add_argument("--trips", type=int, default=10)
    ap.add_argument("--live", metavar="URL", help="instead of seeding, stream a trip in real time to a running backend, e.g. http://127.0.0.1:8080/ingest")
    a = ap.parse_args()
    if a.live:
        live(a.live)
        return
    if Path(a.database).exists():
        sys.exit(f"{a.database} already exists: pick a new file or delete it first")
    seed(a.database, a.days, a.trips)


if __name__ == "__main__":
    main()
