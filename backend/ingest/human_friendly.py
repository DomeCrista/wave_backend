import re

from backend.core.label_config import load_labels

from backend.ingest.dbc_decoder import DbcDecodeResult, DbcRawDecoder, RAW_CAN_IDS
from backend.generated import telemetry_pb2 as pb
from backend.ingest.signal_policy import is_integrity_field


QUALITY_LABELS = {
    pb.QUALITY_VALID: "valido",
    pb.QUALITY_STALE: "stale",
    pb.QUALITY_OUT_OF_RANGE: "fuori range",
    pb.QUALITY_NOT_OBSERVED: "non osservato",
}
DISPLAY_METADATA = {
    (0x2F5, 'ANGLE'): ('Velocita e dinamica veicolo', 'media'),
    (0x208, 'P002_Com_rAPP'): ('Motore e propulsione', 'media'),
    (0x30D, 'P263_VehV_VPsvValWhlFrtL'): ('Velocita e regolazione', 'media'),
    (0x56E, 'GAS_PEDAL'): ('Motore e propulsione', 'media'),
    (0x56E, 'DRIVER_SELECTED_DRIVE_MODE'): ('Stati e configurazione', 'confermata utente'),
    (0x552, 'P015_Com_lTotDst'): ('Distanza e contachilometri', 'media'),
    (0x348, 'P152_Gearbx_stGear'): ('Trasmissione e marcia', 'alta'),
    (0x5B2, 'P146_Com_tEnvT'): ('Temperature', 'media'),
    (0x52E, 'AUTONOMY_KM'): ('Carburante e autonomia', 'media'),
    (0x348, 'P165_FlFCD_stWtLvlSensDebVal'): ('Carburante e autonomia', 'media'),
}
ENUM_TRANSLATIONS = {
    "locked": "bloccato", "cut": "interrotto", "starting": "in avvio",
    "running": "in funzione", "stopped": "fermo", "go": "pronto",
    "degradedgo": "funzionamento degradato", "reserved": "riservato",
    "not_departed": "non uscito dalla corsia", "departed_right": "uscita a destra",
    "departed_left": "uscita a sinistra", "unavailable": "non disponibile",
    "unselected": "non selezionato", "selected": "selezionato",
    "authorized": "autorizzato", "active": "attivo", "defect": "guasto",
    "collision": "collisione", "comfort": "comfort", "sport": "sport",
    "eco": "eco", "arc deactivation": "ARC disattivato",
    "arc activation": "ARC attivato", "deactivation": "disattivazione",
    "activation": "attivazione", "off": "spento", "wash": "lavaggio",
    "front wiper confirmed": "tergicristallo anteriore confermato",
    "low speed": "velocita bassa", "high speed": "velocita alta",
    "none": "nessuno", "rvv: vehicle speed governor": "regolatore di velocita RVV",
    "lvv: vehicle speed limiter": "limitatore di velocita LVV",
    "acc: adaptive cruise control": "controllo adattivo della velocita ACC",
    "no lvv activation request": "nessuna richiesta di attivazione LVV",
    "lvv activation requested": "richiesta di attivazione LVV",
    "no rvv/acc activation request": "nessuna richiesta di attivazione RVV/ACC",
    "rvv/acc activation requested": "richiesta di attivazione RVV/ACC",
    "turn signal inactive": "indicatori di direzione spenti",
    "right turn signal active": "indicatore destro attivo",
    "left turn signal active": "indicatore sinistro attivo",
    "both turn signals active": "indicatori destro e sinistro attivi",
}
CATEGORY_ORDER = (
    "Temperature", "Carburante e autonomia", "Distanza e contachilometri",
    "Motore e propulsione", "Trasmissione e marcia", "Freni e stabilita",
    "Sterzo e dinamica veicolo", "Velocita e regolazione", "ADAS e assistenza guida",
    "Alimentazione elettrica", "Pressioni e fluidi", "Abitacolo e sicurezza",
    "Luci e carrozzeria", "Controlli e diagnostica", "Stati e configurazione",
)


def build_dbc_catalog(dbc_decoder, labels=None) -> list[dict[str, object]]:
    labels = load_labels() if labels is None else labels
    catalog = []
    for can_id, message in sorted(dbc_decoder.messages.items()):
        for signal in message.signals:
            signal_name = dbc_decoder._original_signal_name(signal.name)
            if is_integrity_field(signal_name, signal.comment or ""):
                continue
            metadata = dbc_decoder.display_metadata.get((can_id, signal_name), {})
            if signal_name == 'DRIVER_SELECTED_DRIVE_MODE' and can_id == 0x56E:
                metadata = {
                    'description_interpretation_it': 'Modalità di guida scelta dal guidatore',
                    'interpretation_confidence': 'confermata utente',
                    'formula_validation': 'raw_bitfield_user_confirmed_adr0062',
                    'vehicle_validation': 'user_confirmed_trip56',
                    'semantic_key': 'vehicle.driver_selected_drive_mode',
                }
            description = metadata.get("description_interpretation_it", "").strip()
            confidence = metadata.get("interpretation_confidence", "bassa").casefold()
            override = DISPLAY_METADATA.get((can_id, signal_name))
            collected = can_id in RAW_CAN_IDS
            configured_label = (labels['dbc'] if collected else labels.get('dbc_uncollected', {})).get((can_id, signal_name))
            description_lower = description.casefold()
            inferred_only_from_name = any(marker in description_lower for marker in (
                "dedotto dal nome dbc", "dedotta dal nome dbc",
                "il file non contiene una descrizione testuale",
            ))
            translated = bool(description and confidence != "bassa" and not inferred_only_from_name)
            label = (
                configured_label if configured_label is not None else description if translated
                else f"{signal_name} (0x{can_id:03X})"
            )
            category = _category(
                can_id, signal, message, signal.unit or "", description)
            choices = {
                str(code): ENUM_TRANSLATIONS.get(str(choice).casefold(), str(choice))
                for code, choice in (signal.choices or {}).items()
            }
            if can_id == 0x56E and signal_name == 'DRIVER_SELECTED_DRIVE_MODE':
                choices = {str(code): str(choice) for code, choice in signal.choices.items()}
            catalog.append({
                "can_id": can_id,
                "collected": collected,
                "message_name": message.name,
                "signal_name": signal_name,
                "label": label,
                "unit": signal.unit or "",
                "category": override[0] if override else category,
                "description": description,
                "dbc_comment": signal.comment or "",
                "confidence": override[1] if override else confidence,
                "classification": _signal_classification(signal),
                "choices": choices,
                "translated": translated or (configured_label is not None and configured_label != f"{signal_name} (0x{can_id:03X})"),
                "formula_validation": metadata.get("formula_validation", "dbc_only"),
                "vehicle_validation": metadata.get("vehicle_validation", "pending"),
                "freshness_policy": "fallback_2000_ms_not_vehicle_verified",
                "semantic_key": metadata.get("semantic_key", ""),
                "semantic_target": metadata.get("semantic_target", ""),
                "semantic_note": metadata.get("semantic_catalog_note_source", ""),
            })
    return catalog


def _signal_classification(signal) -> str:
    name = signal.name.upper()
    if re.search(r"(?:^|_)(CHECKSUM|CHKSUM|CRC)(?:_|$)", name):
        return "checksum"
    if re.search(r"(?:^|_)(COUNTER|COMPTEUR)(?:_|$)", name):
        return "contatore"
    if signal.choices:
        return "enum/stato codificato"
    if signal.length == 1:
        return "flag"
    if signal.unit not in (None, "", "-") or signal.scale != 1 or signal.offset != 0:
        return "misura convertita"
    return "campo discreto DBC"


def _quality(quality: int) -> str:
    return QUALITY_LABELS.get(quality, f"qualita {quality}")


def _raw_bytes(frame) -> str:
    return " ".join(f"{value:02X}" for value in frame.data)


def _category(can_id: int, signal, message, unit: str, description: str) -> str:
    override = DISPLAY_METADATA.get((can_id, signal.name))
    if override:
        return override[0]
    text = " ".join((signal.name, signal.comment or "", message.name,
                     message.comment or "", description)).casefold()
    name = signal.name.casefold()
    if re.search(r"(?:^|_)(checksum|chksum|crc|counter|compteur)(?:_|$)", name):
        return "Controlli e diagnostica"
    if unit == "°C" or any(token in text for token in ("temperature", "temperatura", "temp_", "_temp", "t_env")):
        return "Temperature"
    if any(token in text for token in ("autonomy", "autonomia", "fuel", "carburante", "niv_carb", "flmin", "fuel level")):
        return "Carburante e autonomia"
    if any(token in text for token in ("distance", "distanza", "odometer", "contachilometri", "totdst")):
        return "Distanza e contachilometri"
    if any(token in text for token in ("gear", "gearbox", "gearbx", "clutch", "clth", "transmission", "cambio", "marcia")):
        return "Trasmissione e marcia"
    if any(token in text for token in ("brake", "brk", "frein", "freinage", "abs", "esp", "decel", "freno")):
        return "Freni e stabilita"
    if any(token in text for token in ("lane", "adas", "aeb", "acc_", "arc_", "cruise", "rvv", "lvv", "intervehicle", "collision")):
        return "ADAS e assistenza guida"
    if any(token in text for token in ("engine", "eng", "motor", "torque", "trq", "rpm", "oil", "inject", "motore")):
        return "Motore e propulsione"
    if any(token in text for token in ("battery", "batteria", "voltage", "vltg", "volt", "electric", "elec_")):
        return "Alimentazione elettrica"
    if any(token in text for token in ("pressure", "pressione", "_pclnt", "envp_p", "pression")):
        return "Pressioni e fluidi"
    if any(token in text for token in ("seatbelt", "seat_belt", "driver", "passenger", "ignition", "occupant")):
        return "Abitacolo e sicurezza"
    if any(token in text for token in ("light", "eclairage", "feux", "wiper", "wash", "door", "lamp", "turn_signal")):
        return "Luci e carrozzeria"
    if any(token in text for token in ("speed", "vitesse", "km/h", "setpoint", "wheel", "accel", "longi", "steering", "angle", "yaw", "rate")):
        return "Velocita e dinamica veicolo"
    return "Stati e configurazione"


def _display_description(can_id: int, measurement, signal, dbc_decoder, labels):
    override = DISPLAY_METADATA.get((can_id, measurement.signal_name))
    label = labels["dbc"].get((can_id, measurement.signal_name))
    if label is not None:
        return label, override[1] if override else dbc_decoder.display_metadata.get((can_id, measurement.signal_name), {}).get("interpretation_confidence", "bassa")
    metadata = dbc_decoder.display_metadata.get((can_id, measurement.signal_name), {})
    description = metadata.get("description_interpretation_it", "").strip()
    confidence = metadata.get("interpretation_confidence", "").casefold()
    if description and "il file non contiene una descrizione testuale" not in description:
        if confidence == "bassa":
            return f"Significato non confermato: {description}", confidence
        return description, confidence or "media"
    if signal.comment:
        return f"Significato non tradotto; commento DBC: {signal.comment}", "media"
    return f"Significato non documentato nel DBC ({measurement.signal_name})", "bassa"


def _value_text(measurement, signal) -> str:
    if signal.choices:
        code = int(round(measurement.value))
        choice = signal.choices.get(code)
        if choice is None:
            return f"codice DBC {code} (etichetta non definita)"
        original = str(choice)
        translated = ENUM_TRANSLATIONS.get(original.casefold())
        if translated:
            return f"{code} ({translated}; DBC: {original})"
        if original.casefold() in {"reserved", "unused value", "value_1", "value_2"}:
            return f"codice DBC {code} ({original}; significato non specificato)"
        return f"{code} (DBC: {original})"
    if (not signal.choices and signal.unit in (None, "", "-") and
            signal.scale == 1 and signal.offset == 0):
        return f"codice DBC {measurement.value:g} (etichetta non definita)"
    return f"{measurement.value:g} {measurement.unit}".strip()


def _dashboard_label(description: str, measurement, signal) -> str:
    if not description or description.startswith("Significato non documentato nel DBC"):
        base = getattr(signal, "name", measurement.signal_name)
        return f"Segnale DBC: {base}"
    if description.startswith("Significato non tradotto; commento DBC:"):
        return f"Segnale DBC: {measurement.signal_name}"
    if description.startswith("Significato non confermato:"):
        return description.replace("Significato non confermato: ", "")
    return description


def _table_rows_from_state(state) -> list[tuple[str, str, str, str]]:
    rows = []
    for key, item in sorted(state.items(), key=lambda entry: (entry[1].get("category", ""), entry[1].get("label", ""))):
        label = _dashboard_label(item["label"], item["measurement"], item.get("signal"))
        rows.append((label, item["value"], _quality(item["measurement"].quality), item["origin"]))
    return rows


def format_v3_telemetry(
    envelope,
    decoded: DbcDecodeResult,
    dbc_decoder: DbcRawDecoder,
    previous_state: dict | None = None,
) -> str:
    if envelope.schema_version == 5:
        from backend.ingest.mobile_network import network_summary
        lines = [f"TELEMETRIA v5 | device={envelope.device_id} boot={envelope.boot_id} seq={envelope.sequence_number}",
                 f"CAN snapshot={envelope.snapshot_id} part={envelope.part_index}/{envelope.part_count} total_ids={envelope.snapshot_frame_count}",
                 f"RETE MOBILE | {network_summary(envelope)}"]
        for frame in envelope.raw_frames:
            lines.append(f"  ID=0x{frame.can_id:X} extended={frame.extended} RTR={frame.rtr} DLC={frame.dlc} "
                         f"age={envelope.uptime_ms-frame.last_seen_uptime_ms} ms | {bytes(frame.data).hex().upper()}")
        for measurement in decoded.measurements:
            lines.append(f"  DBC 0x{measurement.can_id:X} {measurement.signal_name}={measurement.value:g} "
                         f"{measurement.unit} [{_quality(measurement.quality)}, age={measurement.age_ms} ms]")
        return "\n".join(lines)
    labels = load_labels()
    semantic_labels = labels["semantic"]
    previous_state = previous_state if previous_state is not None else {}
    current_state = {}
    lines = [
        f"TELEMETRIA v{envelope.schema_version} | device={envelope.device_id} "
        f"boot={envelope.boot_id} seq={envelope.sequence_number}",
        f"DBC backend SHA-256: {decoded.dbc_sha256}",
    ]
    if envelope.schema_version == 4:
        from backend.ingest.battery import battery_summary
        battery = battery_summary(envelope)
        lines.append(f"BATTERIA ESP | {battery}")
        from backend.ingest.mobile_network import network_summary
        network = network_summary(envelope)
        if network['present']:
            power, connection = network['power'], network['connection']
            lines.append(f"RETE MOBILE | RSSI={power['rssi_dbm']} dBm "
                         f"relazione={power['relation']} CSQ={power['csq_code']} "
                         f"tecnologia={connection['technology']} AcT={connection['cops_act']}")
            for label, field in (('potenza', power), ('tecnologia', connection)):
                o = field['observation']
                lines.append(f"  {label}: fresco={o['fresh']} age={o['age_ms']} ms "
                             f"esito={o['attempt_status']} assenza={o['absence_reason']} "
                             f"invalidato={o['invalidated']}")
        else:
            lines.append(f"RETE MOBILE | assente ({network['absence_reason']})")

    if decoded.semantic_measurements:
        lines.append("\nSEGNALI SEMANTICI VERIFICATI")
        for measurement in decoded.semantic_measurements:
            label = semantic_labels.get(measurement.signal_id, f"signal_id {measurement.signal_id}")
            lines.append(
                f"  {label}: {measurement.value:g} "
                f"[{_quality(measurement.quality)}, age {measurement.age_ms} ms]"
            )

    categories = {}
    unobserved = []
    raw_only = []
    for frame in envelope.raw_frames:
        if not frame.observed:
            unobserved.append(f"0x{frame.can_id:03X}")
            continue
        message = dbc_decoder.messages.get(frame.can_id)
        if message is None:
            raw_only.append(frame)
            continue
        for measurement in (item for item in decoded.measurements if item.can_id == frame.can_id):
            signal = next((
                item for item in message.signals
                if DbcRawDecoder._original_signal_name(item.name) == measurement.signal_name
            ), None)
            description, confidence = _display_description(
                frame.can_id, measurement, signal, dbc_decoder, labels)
            category = _category(
                frame.can_id, signal, message, measurement.unit, description)
            classification = _signal_classification(signal) if signal else "campo DBC"
            semantic_id = dbc_decoder.semantic_mappings.get(
                (frame.can_id, measurement.signal_name))
            semantic_label = (
                f"; segnale core: {semantic_labels[semantic_id]}"
                if semantic_id in semantic_labels else ""
            )
            field = (
                f"{description} ({measurement.signal_name}, 0x{frame.can_id:03X} {message.name})"
            )
            value = _value_text(measurement, signal) if signal else f"{measurement.value:g}"
            details = (
                f"{field}: {value} [{classification}; {_quality(measurement.quality)}; "
                f"age {measurement.age_ms} ms; confidenza {confidence}{semantic_label}]"
            )
            current_state[(frame.can_id, measurement.signal_name)] = {
                "label": field,
                "details": details,
                "category": category,
                "measurement": measurement,
                "signal": signal,
                "value": value,
                "origin": f"{measurement.signal_name} ({message.name}, 0x{frame.can_id:03X})",
            }
            categories.setdefault(category, []).append(details)

    dashboard_rows = _table_rows_from_state(current_state)
    if dashboard_rows:
        column_names = ("Dato", "Valore", "Stato", "Origine DBC/ID")
        widths = [len(name) for name in column_names]
        for label, value, state_text, origin in dashboard_rows:
            widths[0] = max(widths[0], len(label))
            widths[1] = max(widths[1], len(value))
            widths[2] = max(widths[2], len(state_text))
            widths[3] = max(widths[3], len(origin))
        separator = " | ".join("-" * width for width in widths)
        lines.append("\nDASHBOARD TELEMETRIA")
        lines.append(" | ".join(name.ljust(widths[idx]) for idx, name in enumerate(column_names)))
        lines.append(separator)
        for label, value, state_text, origin in dashboard_rows:
            lines.append(" | ".join([
                label.ljust(widths[0]),
                value.ljust(widths[1]),
                state_text.ljust(widths[2]),
                origin.ljust(widths[3]),
            ]))

    lines.append("\nDATI CONVERTITI PER CATEGORIA")
    for category in CATEGORY_ORDER:
        details = categories.pop(category, [])
        if details:
            lines.append(f"\nCATEGORIA: {category.upper()}")
            lines.extend(f"  {detail}" for detail in details)
    for category in sorted(categories):
        lines.append(f"\nCATEGORIA: {category.upper()}")
        lines.extend(f"  {detail}" for detail in categories[category])

    if raw_only:
        lines.append("\nDATI RAW NON CLASSIFICATI DAL DBC")
        for frame in raw_only:
            label = (
                "Dati batteria; significato dei singoli byte non documentato"
                if frame.can_id == 0x5F8 else "Frame senza definizione DBC"
            )
            lines.append(
                f"  {label} (0x{frame.can_id:03X}): DLC={len(frame.data)} "
                f"age={frame.age_ms} ms | {_raw_bytes(frame)}"
            )
    if unobserved:
        lines.append("\nID NON OSSERVATI: " + ", ".join(unobserved))

    stale_rows = []
    for key, item in previous_state.items():
        if key not in current_state:
            stale_rows.append((
                _dashboard_label(item["label"], item["measurement"], item.get("signal")),
                item["value"],
                "ultimo valore mantenuto",
                item["origin"],
            ))
    if stale_rows:
        stale_titles = ("Dato", "Valore", "Stato", "Origine DBC/ID")
        widths = [len(title) for title in stale_titles]
        for label, value, status, origin in stale_rows:
            widths[0] = max(widths[0], len(label))
            widths[1] = max(widths[1], len(value))
            widths[2] = max(widths[2], len(status))
            widths[3] = max(widths[3], len(origin))
        lines.append("\nULTIMO VALORE MANTENUTO")
        lines.append(" | ".join(title.ljust(widths[idx]) for idx, title in enumerate(stale_titles)))
        lines.append(" | ".join("-" * width for width in widths))
        for label, value, status, origin in stale_rows:
            lines.append(" | ".join([
                label.ljust(widths[0]),
                value.ljust(widths[1]),
                status.ljust(widths[2]),
                origin.ljust(widths[3]),
            ]))

    previous_state.clear()
    previous_state.update(current_state)

    if envelope.HasField("gps"):
        gps = envelope.gps
        fix_labels = {
            0: "non disponibile",
            1: "no fix",
            2: "2D",
            3: "3D",
            4: "RTK",
            5: "RTK float",
        }
        fix_label = fix_labels.get(gps.fix_mode, f"fix {gps.fix_mode}")
        lines.append("\nPOSIZIONE GPS")
        lines.append(
            f"  Latitudine: {gps.latitude:.5f}° | Longitudine: {gps.longitude:.5f}° | "
            f"Altitudine: {gps.altitude_m:.1f} m | Velocita: {gps.speed_kmh:.1f} km/h | "
            f"fix={gps.fix_mode} ({fix_label}) | satelliti={gps.sats_total} | "
            f"valid={'si' if gps.fix_valid else 'no'}"
        )
    return "\n".join(lines)
