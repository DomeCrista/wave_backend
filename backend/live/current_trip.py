"""Bounded, read-only projection of persisted trip observations.

Fuel uses the separate user-supplied raw-byte model. Distance is explicitly partial: the
wheel counter's first received observation is not a boot-zero reference.
"""
from collections import OrderedDict
import math
from backend.live.live_fuel import LiveFuel


class CurrentTripProjection:
    PAGE_SIZE = 1000
    CACHE_SIZE = 32
    MODULUS_TENTHS = 65536

    def __init__(self):
        self.cache = OrderedDict()

    def inserted(self, device, boot, trip, sequence):
        key = (device, boot, trip)
        entry = self.cache.get(key)
        if entry is not None and sequence <= entry["cursor"]:
            # A newly persisted earlier sequence can change distance continuity.
            self.cache.pop(key, None)

    def deleted(self, device, boot, trip):
        self.cache.pop((device, boot, trip), None)

    @staticmethod
    def valid(row, prefix, unit, maximum):
        value = row[prefix + "_value"]
        age = row[prefix + "_age"]
        return (value is not None and math.isfinite(value) and
                row[prefix + "_quality"] == 1 and row[prefix + "_unit"] == unit and
                age is not None and 0 <= age < 2000 and age <= row["uptime_ms"] and
                0 <= value <= maximum)

    def read(self, connection, device, boot, trip, uptime):
        key = (device, boot, trip)
        entry = self.cache.get(key)
        if entry is None:
            entry = {"cursor": -1, "fuel": None, "fuel_id": None, "fuel_model": LiveFuel(),
                     "distance_tenths": 0, "previous": None, "last_sequence": None,
                     "first_sequence": None, "wrap_count": 0, "omitted": 0,
                     "broken": False}
            self.cache[key] = entry
        self.cache.move_to_end(key)
        while len(self.cache) > self.CACHE_SIZE:
            self.cache.popitem(last=False)

        # Two definition lookups and at most PAGE_SIZE message/sample PK lookups.
        definitions = {}
        for prefix, can_id, name, unit in (("fuel", 0x612, "INFO_NIV_CARB", "L"),
                                           ("distance", 0x38D, "DISTANCE_ROUES", "m")):
            definition = connection.execute(
                "SELECT id FROM dbc_signal_definitions WHERE can_id=? AND signal_name=? AND unit=?",
                (can_id, name, unit)).fetchone()
            definitions[prefix] = definition[0] if definition else -1
        rows = connection.execute("""
            SELECT m.id, m.sequence_number, m.uptime_ms, m.received_at_ms, m.raw_payload,
                   f.value AS fuel_value, f.quality AS fuel_quality,
                   f.age_ms AS fuel_age, fd.unit AS fuel_unit,
                   d.value AS distance_value, d.quality AS distance_quality,
                   d.age_ms AS distance_age, dd.unit AS distance_unit
            FROM messages m
            LEFT JOIN dbc_samples f ON f.message_id=m.id AND f.definition_id=?
            LEFT JOIN dbc_signal_definitions fd ON fd.id=f.definition_id
            LEFT JOIN dbc_samples d ON d.message_id=m.id AND d.definition_id=?
            LEFT JOIN dbc_signal_definitions dd ON dd.id=d.definition_id
            WHERE m.device_id=? AND m.boot_id=? AND m.trip_number=? AND m.sequence_number>?
            ORDER BY m.sequence_number LIMIT ?
        """, (definitions["fuel"], definitions["distance"], device, boot, trip,
               entry["cursor"], self.PAGE_SIZE)).fetchall()
        for row in rows:
            entry["fuel_model"].add(row["raw_payload"], row["sequence_number"])
            if self.valid(row, "fuel", "L", 127) and (
                    entry["fuel_id"] is None or row["id"] < entry["fuel_id"]):
                entry["fuel_id"] = row["id"]
                entry["fuel"] = {"value_L": row["fuel_value"],
                                 "sequence_number": row["sequence_number"],
                                 "received_at_ms": row["received_at_ms"],
                                 "age_ms": row["fuel_age"], "quality": row["fuel_quality"],
                                 "uptime_ms": str(row["uptime_ms"]), "message_id": str(row["id"])}
            self.distance(entry, row)
            entry["cursor"] = row["sequence_number"]
        remaining = connection.execute("""SELECT 1 FROM messages
            WHERE device_id=? AND boot_id=? AND trip_number=? AND sequence_number>?
            LIMIT 1""", (device, boot, trip, entry["cursor"])).fetchone()
        loading = remaining is not None
        metadata = connection.execute("""SELECT name FROM trip_metadata
            WHERE device_id=? AND boot_id=? AND trip_number=?""", key).fetchone()
        name = metadata[0] if metadata else None
        return {"device_id": device, "boot_id": boot, "trip_number": trip,
                "trip_name": name, "title": name or f"Trip {trip + 1}",
                "fuel_baseline": None if loading else entry["fuel"],
                "fuel_estimate": None if loading else entry["fuel_model"].result(),
                "speed_limit": None if loading else entry["fuel_model"].speed_limit(),
                "uptime_ms": str(uptime), "loading": loading,
                "distance": {"value_m": (entry["distance_tenths"] / 10
                                           if entry["first_sequence"] is not None else None),
                             "status": "partial" if entry["first_sequence"] is not None else "unavailable",
                             "first_sequence": entry["first_sequence"],
                             "wrap_count": entry["wrap_count"],
                             "omitted_intervals": entry["omitted"]}}

    def distance(self, entry, row):
        sequence = row["sequence_number"]
        contiguous = entry["last_sequence"] is None or sequence == entry["last_sequence"] + 1
        entry["last_sequence"] = sequence
        if not contiguous:
            entry["broken"] = True
        if not self.valid(row, "distance", "m", 6553.5):
            entry["broken"] = True
            return
        value = round(row["distance_value"] * 10)
        observed = row["uptime_ms"] - row["distance_age"]
        previous = entry["previous"]
        if previous is None:
            entry["first_sequence"] = sequence
        elif previous == (observed, value):
            # Repeated latest-state publish does not advance the CAN counter.
            return
        else:
            elapsed = observed - previous[0]
            delta = value - previous[1]
            if entry["broken"] or not 0 < elapsed <= 2000:
                entry["omitted"] += 1
            elif delta >= 0:
                entry["distance_tenths"] += delta
            elif previous[1] >= .9 * self.MODULUS_TENTHS and value <= .1 * self.MODULUS_TENTHS:
                entry["distance_tenths"] += self.MODULUS_TENTHS + delta
                entry["wrap_count"] += 1
            else:
                entry["omitted"] += 1
        entry["previous"] = (observed, value)
        entry["broken"] = False
