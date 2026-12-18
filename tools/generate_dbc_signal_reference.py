#!/usr/bin/env python3
"""Generate the complete human-readable and CSV DBC signal reference."""

import argparse
import csv
import hashlib
import re
from collections import Counter
from pathlib import Path

import cantools


ROOT = Path(__file__).resolve().parents[1]
DBC_PATH = ROOT / "dbc" / "psa_aee2010_r3.dbc"
REGISTRY_PATH = ROOT / "deprecated" / "firmware" / "include" / "DbcSignalRegistry.h"
CATALOG_PATH = ROOT / "config" / "telemetry-signals.csv"
CAPTURE_PATH = ROOT / "test" / "data" / "test_log_completo.csv"
CSV_PATH = ROOT / "docs" / "telemetry" / "dbc-signal-reference.csv"
MARKDOWN_PATH = ROOT / "docs" / "telemetry" / "dbc-signal-reference.md"

DBC_HASH_PATTERN = re.compile(r'g_dbc_source_sha256\[\]\s*=\s*"([0-9a-f]{64})"')

CURATED_DESCRIPTIONS = {
    (0x208, "P000_Com_nEng"): "Regime di rotazione del motore, in giri/min.",
    (0x208, "P003_Com_trqActOut"): "Coppia motore effettiva in uscita, in Nm; non equivale alla percentuale di carico motore.",
    (0x208, "P002_Com_rAPP"): "Posizione percentuale del pedale acceleratore calcolata dalla centralina motore.",
    (0x208, "P014_Brk_stRed"): "Stato ridondante relativo al freno; non rappresenta pressione frenante.",
    (0x228, "P334_ACCPed_Position"): "Posizione del pedale acceleratore; non osservata nel corpus CAN locale.",
    (0x228, "P388_Com_rClthPedPos"): "Posizione del pedale frizione; non va interpretata come freno.",
    (0x30D, "P263_VehV_VPsvValWhlFrtL"): "Velocità ruota anteriore sinistra, usata solo come proxy provvisorio della velocità veicolo.",
    (0x30D, "P264_VehV_VPsvValWhlFrtR"): "Velocità ruota anteriore destra; il corpus mostra valori da convalidare fisicamente.",
    (0x30D, "P265_VehV_VPsvValWhlBckL"): "Velocità ruota posteriore sinistra; il corpus mostra valori da convalidare fisicamente.",
    (0x30D, "P266_VehV_VPsvValWhlBckR"): "Velocità ruota posteriore destra; il corpus mostra valori da convalidare fisicamente.",
    (0x348, "P152_Gearbx_stGear"): "Marcia rilevata dal cambio, codificata come valore discreto.",
    (0x348, "P019_Com_trqPrp"): "Coppia motore proposta/richiesta dalla centralina; non mappata nello stato semantico.",
    (0x348, "P017_Com_trqFrc"): "Coppia motore forzata; non mappata nello stato semantico.",
    (0x348, "P091_ConvCD_stDebVal"): "Stato dell'interruttore/pedale frizione; non va interpretato come pressione freno.",
    (0x348, "P134_Com_stEng"): "Stato motore codificato; i singoli valori richiedono conferma semantica.",
    (0x388, "P060_vECU"): "Velocità veicolo calcolata dalla ECU; preferibile al proxy ruota quando osservata e validata.",
    (0x388, "P062_sECU"): "Distanza veicolo cumulativa riportata dalla ECU.",
    (0x388, "P066_aECU"): "Accelerazione longitudinale veicolo riportata dalla ECU.",
    (0x412, "P040_MainBrakeFault"): "Indicatore di guasto dell'interruttore principale del freno.",
    (0x412, "P103_Com_bRevGear"): "Indicatore booleano di retromarcia inserita.",
    (0x412, "PARKING_BRAKE"): "Stato del freno di stazionamento.",
    (0x412, "P013_MainBrake"): "Stato booleano del freno principale; non è una misura di pressione.",
    (0x412, "P012_Com_bFlMin"): "Indicatore di livello carburante minimo raggiunto; non è una percentuale di carburante.",
    (0x488, "P005_CEngDst_tSens"): "Temperatura del sensore del liquido di raffreddamento motore.",
    (0x488, "P158_Air_tAFS"): "Temperatura dell'aria misurata dal sensore AFS; il significato esatto dipende dalla definizione DBC.",
    (0x56E, "GAS_PEDAL"): "Posizione percentuale del pedale acceleratore usata nel catalogo semantico corrente.",
    (0x92, "P__Elec_Int_Cntrl_Word"): "Parola di controllo elettrica del messaggio BSI; il DBC non documenta la suddivisione interna dei bit, quindi non va inviata come misura senza decodifica dedicata.",
    (0x329, "P442_Com_bGbxAuthStopRaw"): "Flag booleano grezzo relativo all'autorizzazione all'arresto del cambio; l'esatto significato funzionale non è documentato e resta da verificare.",
    (0x208, "P037_VehV_stXVV"): "Stato del regolatore di velocità FGR: attivato, disattivato oppure temporaneamente superato dal conducente.",
    (0x208, "P198_ActMod_trqClthTraIntv"): "Coppia anticipata usata durante l'intervento sulla trasmissione/frizione; il riferimento P084 del commento DBC va validato sul veicolo.",
    (0x348, "P211_AirC_pClnt"): "Pressione del refrigerante del climatizzatore; il commento tedesco sulla coppia anticipata appare incoerente con nome, unità e scala del segnale.",
    (0x488, "P032_Com_bEngStrt"): "Stato booleano di avviamento/funzionamento del motore; il commento tedesco indica genericamente «stato motore».",
    (0x488, "P063_vehV_bXVVErr"): "Indicatore di errore del regolatore di velocità FGR.",
    (0xC0000000, "P084_CoDT_trqGearbxDes"): "Coppia cambio desiderata anticipata per la gestione della trasmissione.",
    (0xC0000000, "P093_Temp_aval_FAP"): "Temperatura dei gas a valle del filtro antiparticolato (FAP).",
}

TOKEN_TRANSLATIONS = {
    "ADC2": "protocollo ADC2",
    "ADC3": "protocollo ADC3",
    "ADC4": "protocollo ADC4",
    "Accel": "acceleratore/accelerazione",
    "Accelerator": "acceleratore",
    "Air": "aria",
    "Angle": "angolo",
    "Batt": "batteria",
    "Brake": "freno",
    "Brk": "freno",
    "Bck": "posteriore",
    "Cal": "calcolato",
    "Can": "CAN",
    "Clth": "frizione",
    "Com": "campo/comando della centralina",
    "Coolant": "liquido di raffreddamento",
    "Counter": "contatore",
    "Decel": "decelerazione",
    "Day": "giorno",
    "Month": "mese",
    "Year": "anno",
    "Application": "applicazione",
    "Version": "versione",
    "Edition": "edizione",
    "Calibration": "calibrazione",
    "System": "sistema",
    "Status": "stato",
    "Eng": "motore",
    "Flt": "guasto",
    "Frc": "forzata",
    "Frt": "anteriore",
    "Fuel": "carburante",
    "Gear": "marcia",
    "Gearbx": "cambio",
    "GAS": "acceleratore",
    "Lvl": "livello",
    "Main": "principale",
    "Max": "massimo",
    "Min": "minimo",
    "Motor": "motore",
    "nEng": "regime motore",
    "Out": "uscita",
    "Ped": "pedale",
    "Pos": "posizione",
    "Pres": "pressione",
    "Prp": "proposta",
    "PsvVal": "valore velocità",
    "rAPP": "posizione pedale acceleratore",
    "Req": "richiesta",
    "Sens": "sensore",
    "Speed": "velocità",
    "STATUS": "stato",
    "st": "stato",
    "Temp": "temperatura",
    "Torque": "coppia",
    "trq": "coppia",
    "Act": "attuale/attivo",
    "Actual": "effettivo",
    "Auth": "autorizzazione",
    "b": "flag booleano",
    "Veh": "veicolo",
    "VehV": "velocità veicolo",
    "Volt": "tensione",
    "Whl": "ruota",
    "tSens": "temperatura sensore",
    "Gbx": "cambio",
    "Stop": "arresto",
    "Raw": "valore grezzo",
    "Sys": "sistema",
    "Rstrt": "riavvio",
    "Fault": "guasto",
    "Forbidden": "vietato",
    "CutOff": "interruzione",
    "PsvVal": "valore di velocità",
    "VPsvVal": "valore di velocità",
    "CEngDst": "temperatura liquido raffreddamento motore",
    "Air_tAFS": "temperatura aria al sensore AFS",
    "stGear": "stato marcia",
    "MainBrake": "freno principale",
    "PARKING_BRAKE": "freno di stazionamento",
    "PARKING": "stazionamento",
    "L": "sinistra",
    "R": "destra",
    "GAS_PEDAL": "pedale acceleratore",
    "ESP_STATUS": "stato ESP",
    "ESP": "ESP",
    "INV": "invertito",
    "OR": "oppure",
}

TECHNICAL_TOKENS = (
    "CHECKSUM", "COUNTER", "CRC", "SEED", "RESERVED", "RESERVE",
    "BYTE", "VERSION", "CALIBRATION", "UNLOCK", "LOCK_STATUS",
)
PHYSICAL_UNITS = {"%", "Nm", "N.m", "km/h", "m/s", "m/s2", "m/s**2", "m", "km",
                  "mm", "mm^3", "l", "L", "bar", "kpa", "kPa", "V", "W", "°C",
                  "deg C", "degrees", "Degré/s", "1/min", "rpm", "RPM", "s"}

CSV_FIELDS = [
    "dbc_sha256", "can_id_hex", "can_id_decimal", "frame_type", "message_name",
    "message_dlc", "message_cycle_time_ms", "message_senders", "signal_receivers",
    "message_comment_source", "signal_name", "description_interpretation_it",
    "signal_comment_source", "unit_dbc", "signal_kind", "start_bit_dbc",
    "bit_length", "byte_order", "signed", "scale_factor", "offset",
    "physical_formula", "raw_min_representable", "raw_max_representable",
    "physical_min_from_encoding", "physical_max_from_encoding", "dbc_physical_min",
    "dbc_physical_max", "dbc_range_status", "enum_choices", "capture_rx_frames",
    "seen_in_test_capture", "semantic_status", "semantic_key", "semantic_target",
    "semantic_catalog_note_source", "backend_recommendation", "recommendation_reason_it",
    "interpretation_confidence", "confidence_basis_it", "formula_validation",
    "vehicle_validation",
]


def clean_text(value):
    return " ".join(str(value or "").replace("\r", " ").replace("\n", " ").split())


def original_name(name):
    return name.replace("S_0_COUNTER", "0_COUNTER").replace("S_0_CHECKSUM", "0_CHECKSUM")


def humanize_name(name):
    label = re.sub(r"^P\d{3}_", "", name)
    label = re.sub(r"^P_+", "", label)
    chunks = re.split(r"[_\s]+", label)
    translated = []
    keys = sorted(TOKEN_TRANSLATIONS, key=len, reverse=True)
    fallback = re.compile(r"[A-Z]+(?=[A-Z][a-z]|$)|[A-Z]?[a-z]+|[0-9]+|.", re.DOTALL)
    for chunk in chunks:
        position = 0
        while position < len(chunk):
            token = next((
                key for key in keys
                if chunk.startswith(key, position) and
                (position + len(key) == len(chunk) or
                 chunk[position + len(key)].isupper() or
                 chunk[position + len(key)].isdigit())
            ), None)
            if token is None:
                token_match = fallback.match(chunk, position)
                token = token_match.group(0)
            translated.append(TOKEN_TRANSLATIONS.get(token, token))
            position += len(token)
    return clean_text(" ".join(translated))


def raw_limits(length, is_signed):
    if is_signed:
        return -(1 << (length - 1)), (1 << (length - 1)) - 1
    return 0, (1 << length) - 1


def number(value):
    if value is None:
        return ""
    return format(float(value), ".9g")


def physical_limits(signal):
    raw_min, raw_max = raw_limits(signal.length, signal.is_signed)
    first = raw_min * signal.scale + signal.offset
    second = raw_max * signal.scale + signal.offset
    return min(first, second), max(first, second)


def choices_text(choices):
    if not choices:
        return ""
    return "; ".join(f"{value}={clean_text(label)}" for value, label in choices.items())


def load_catalog():
    catalog = {}
    with CATALOG_PATH.open(newline="", encoding="utf-8-sig") as stream:
        for row in csv.DictReader(stream):
            catalog[(int(row["can_id"], 0), row["dbc_signal"])] = row
    return catalog


def load_capture_counts():
    counts = Counter()
    with CAPTURE_PATH.open(newline="", encoding="utf-8-sig") as stream:
        for row in csv.DictReader(stream):
            if row["Dir"].strip().lower() != "rx":
                continue
            can_id = int(row["ID"], 16)
            extended = row["Extended"].strip().lower() == "true"
            counts[(can_id, extended)] += 1
    return counts


def is_technical(name, comment):
    text = f"{name} {comment or ''}".upper()
    return any(token in text for token in TECHNICAL_TOKENS)


def describe_signal(signal, name, can_id):
    key = (can_id, name)
    if key in CURATED_DESCRIPTIONS:
        return CURATED_DESCRIPTIONS[key]
    label = humanize_name(name)
    comment = clean_text(signal.comment)
    if comment:
        return f"Campo relativo a «{label}». Nota descrittiva originale del DBC: «{comment}»."
    return f"Campo «{label}» dedotto dal nome DBC; il file non contiene una descrizione testuale."


def classify_signal(signal, name, catalog_row, capture_count):
    status = catalog_row.get("status", "") if catalog_row else ""
    comment = clean_text(signal.comment)
    technical = is_technical(name, comment)
    unit = signal.unit
    has_physical_unit = unit in PHYSICAL_UNITS
    has_enum = bool(signal.choices)

    if status == "verified" and catalog_row.get("target") != "none":
        recommendation = "P1 - INVIA CORE"
        reason = "Mapping semantico verificato e formula controllata nel corpus; è un dato telemetrico prioritario."
    elif status == "verified":
        recommendation = "P2 - DBC NOMINATO, SENZA ID CORE"
        reason = "Formula numerica verificata; nessuna destinazione semantica attiva. Conservare identità DBC e limiti di interpretazione."
    elif technical:
        recommendation = "ESCLUDI o SOLO DIAGNOSTICA"
        reason = "Campo tecnico/protocollo (contatore, checksum, seed, versione o riservato), non misura utile a ogni publish."
    elif status == "unobserved" or capture_count == 0:
        recommendation = "NON INVIARE FINCHÉ NON OSSERVATO"
        reason = "Il CAN ID non compare nella cattura locale: mancano evidenze che il veicolo trasmetta questo dato."
    elif status == "observed":
        recommendation = "P2 - CANDIDATO DA VALIDARE"
        reason = "Segnale presente nel corpus ma non ancora verificato semanticamente o fisicamente; validare prima di abilitarlo nel backend."
    elif has_physical_unit and capture_count > 0:
        recommendation = "P2 - CANDIDATO, A BASSA FREQUENZA"
        reason = "Quantità con unità fisica e CAN ID presente nel corpus; validare il significato e trasmettere solo se utile."
    elif has_enum or signal.length == 1:
        recommendation = "P3 - SOLO SU CAMBIO/DIAGNOSTICA"
        reason = "Stato discreto/flag: può essere utile come evento, ma ripeterlo a ogni publish spreca banda."
    else:
        recommendation = "P3 - ON-DEMAND DOPO REVISIONE"
        reason = "Nome o codifica non sufficienti per giustificare l'invio periodico; verificare prima l'uso applicativo."

    if status == "verified":
        confidence = "ALTA"
        basis = "Catalogo semantico verified; decodifica confrontata con decoder indipendente, non equivale a validazione fisica sul veicolo."
    elif status == "observed":
        confidence = "MEDIA"
        basis = "Presente nel corpus/catalogo, ma significato o plausibilità non ancora promossi a verified."
    elif status == "unobserved":
        confidence = "BASSA"
        basis = "Il catalogo identifica il segnale ma il relativo CAN ID manca dalla cattura locale."
    elif comment and has_enum:
        confidence = "MEDIA"
        basis = "Commento DBC e tabella valori forniscono indizi; semantica non verificata indipendentemente."
    elif comment or has_physical_unit:
        confidence = "MEDIA"
        basis = "Interpretazione supportata da commento DBC o unità fisica, senza mapping semantico verificato."
    else:
        confidence = "BASSA"
        basis = "Inferenza dal nome/codifica; commento o unità utili assenti e significato da confermare."
    return recommendation, reason, confidence, basis


def markdown_escape(value):
    return clean_text(value).replace("|", "\\|")


def main():
    source_bytes = DBC_PATH.read_bytes()
    dbc_hash = hashlib.sha256(source_bytes).hexdigest()
    source = source_bytes.decode("utf-8")
    # These two legacy identifiers begin with a digit and are normalized only
    # for cantools parsing, matching the existing replay test workaround.
    parse_source = source.replace("0_COUNTER", "S_0_COUNTER").replace("0_CHECKSUM", "S_0_CHECKSUM")
    database = cantools.database.load_string(parse_source, database_format="dbc", strict=False)
    catalog = load_catalog()
    capture_counts = load_capture_counts()

    registry_text = REGISTRY_PATH.read_text(encoding="utf-8")
    registry_hash_match = DBC_HASH_PATTERN.search(registry_text)
    if not registry_hash_match or registry_hash_match.group(1) != dbc_hash:
        raise ValueError("Generated DBC registry is missing or stale; regenerate it before this reference")

    rows = []
    message_meta = {}
    for message in database.messages:
        key = (message.frame_id, message.is_extended_frame)
        frame_count = capture_counts.get(key, 0)
        message_meta[key] = {
            "name": clean_text(message.name),
            "dlc": message.length,
            "extended": message.is_extended_frame,
            "senders": ", ".join(message.senders or []),
            "cycle": message.cycle_time,
            "comment": clean_text(message.comment),
            "capture_count": frame_count,
        }
        for signal in message.signals:
            name = original_name(signal.name)
            catalog_row = catalog.get((message.frame_id, name))
            raw_min, raw_max = raw_limits(signal.length, signal.is_signed)
            physical_min, physical_max = physical_limits(signal)
            dbc_range_specified = not (
                signal.minimum is None or signal.maximum is None or
                (signal.minimum == 0 and signal.maximum == 0)
            )
            capture_count = frame_count
            comment = clean_text(signal.comment)
            recommendation, reason, confidence, confidence_basis = classify_signal(
                signal, name, catalog_row or {}, capture_count)
            enum_choices = choices_text(signal.choices)
            if signal.choices:
                signal_kind = "ENUMERAZIONE"
            elif signal.length == 1:
                signal_kind = "FLAG/BIT"
            elif signal.unit in PHYSICAL_UNITS:
                signal_kind = "QUANTITÀ FISICA"
            else:
                signal_kind = "CAMPO CODIFICATO / DA INTERPRETARE"
            if not dbc_range_specified:
                dbc_range_status = "non specificato nel DBC (0/0 o assente)"
            else:
                dbc_range_status = "limiti fisici dichiarati dal DBC"

            description = describe_signal(signal, name, message.frame_id)
            rows.append({
                "dbc_sha256": dbc_hash,
                "can_id_hex": f"0x{message.frame_id:X}",
                "can_id_decimal": message.frame_id,
                "frame_type": "extended 29-bit" if message.is_extended_frame else "standard 11-bit",
                "message_name": clean_text(message.name),
                "message_dlc": message.length,
                "message_cycle_time_ms": number(message.cycle_time),
                "message_senders": ", ".join(message.senders or []),
                "signal_receivers": ", ".join(signal.receivers or []),
                "message_comment_source": clean_text(message.comment),
                "signal_name": name,
                "description_interpretation_it": description,
                "signal_comment_source": comment,
                "unit_dbc": signal.unit or "",
                "signal_kind": signal_kind,
                "start_bit_dbc": signal.start,
                "bit_length": signal.length,
                "byte_order": "little-endian (Intel)" if signal.byte_order == "little_endian" else "big-endian (Motorola)",
                "signed": signal.is_signed,
                "scale_factor": number(signal.scale),
                "offset": number(signal.offset),
                "physical_formula": f"physical = raw * {number(signal.scale)} + {number(signal.offset)}",
                "raw_min_representable": raw_min,
                "raw_max_representable": raw_max,
                "physical_min_from_encoding": number(physical_min),
                "physical_max_from_encoding": number(physical_max),
                "dbc_physical_min": number(signal.minimum),
                "dbc_physical_max": number(signal.maximum),
                "dbc_range_specified": dbc_range_specified,
                "dbc_range_status": dbc_range_status,
                "enum_choices": enum_choices,
                "capture_rx_frames": capture_count,
                "seen_in_test_capture": capture_count > 0,
                "semantic_status": catalog_row.get("status", "") if catalog_row else "",
                "semantic_key": catalog_row.get("semantic_key", "") if catalog_row else "",
                "semantic_target": catalog_row.get("target", "") if catalog_row else "",
                "semantic_catalog_note_source": catalog_row.get("notes", "") if catalog_row else "",
                "backend_recommendation": recommendation,
                "recommendation_reason_it": reason,
                "interpretation_confidence": confidence,
                "confidence_basis_it": confidence_basis,
                "formula_validation": "cross_checked" if catalog_row and catalog_row.get("status") == "verified" else "dbc_only",
                "vehicle_validation": "pending",
            })

    rows.sort(key=lambda row: (int(row["can_id_decimal"]), row["signal_name"]))
    if len(rows) != 431:
        raise ValueError(f"Expected 431 registry signals; parsed {len(rows)}")

    CSV_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CSV_PATH.open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.DictWriter(stream, fieldnames=CSV_FIELDS, extrasaction="ignore", lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)

    by_message = {}
    for row in rows:
        key = (row["can_id_hex"], row["message_name"], row["frame_type"])
        by_message.setdefault(key, []).append(row)
    signal_comment_count = sum(bool(row["signal_comment_source"]) for row in rows)
    enum_count = sum(bool(row["enum_choices"]) for row in rows)
    missing_unit_count = sum(not row["unit_dbc"] for row in rows)
    missing_range_count = sum(not row["dbc_range_specified"] for row in rows)
    observed_ids = sum(meta["capture_count"] > 0 for meta in message_meta.values())
    observed_signal_count = sum(row["seen_in_test_capture"] for row in rows)
    verified_count = sum(row["semantic_status"] == "verified" for row in rows)
    recommendation_counts = Counter(row["backend_recommendation"] for row in rows)
    p2_count = sum(count for label, count in recommendation_counts.items() if label.startswith("P2 -"))
    p3_count = sum(count for label, count in recommendation_counts.items() if label.startswith("P3 -"))
    excluded_count = recommendation_counts["ESCLUDI o SOLO DIAGNOSTICA"]
    not_observed_count = recommendation_counts["NON INVIARE FINCHÉ NON OSSERVATO"]

    markdown = [
        "# Riferimento completo dei segnali DBC PSA AEE2010 R3",
        "",
        f"DBC sorgente: [`{DBC_PATH.name}`](../../dbc/{DBC_PATH.name})  ",
        f"SHA-256: `{dbc_hash}`  ",
        f"Il file DBC definisce {len(database.messages)} messaggi; il registro runtime contiene {len(by_message)} messaggi con segnali esportabili e {len(rows)} segnali.",
        "",
        "> Documento generato da `tools/generate_dbc_signal_reference.py`. "
        "Le formule, unità e range riportano il DBC senza reinterpretarne la scala. "
        "Le descrizioni italiane e le raccomandazioni sono valutazioni, non una validazione OEM o su veicolo.",
        "",
        "## Come leggere i dati",
        "",
        "- `physical = raw × scale + offset`: conversione definita dal DBC; non applicare una seconda scala nel backend.",
        "- `raw range` è l'intervallo rappresentabile dalla larghezza e dal segno del campo; `DBC range` sono i limiti fisici dichiarati. `0/0` o limiti assenti sono trattati come range non specificato.",
        "- `Start bit`, endianess e lunghezza sono la definizione DBC; per Motorola lo start bit segue la convenzione DBC/cantools.",
        "- Gli enum elencano `valore grezzo = etichetta` quando la tabella è presente. Senza choices, non inventare etichette per valori discreti.",
        "- Commenti DBC e note del catalogo sono riportati in lingua originale; la descrizione italiana è un'interpretazione prudente di nome/commento.",
        "- La confidenza riguarda l'interpretazione semantica del nome/commento, non l'accuratezza elettrica, il valore misurato o la compatibilità con ogni veicolo.",
        "",
        "## Copertura ed evidenza",
        "",
        f"- Commento DBC disponibile per {signal_comment_count}/{len(rows)} segnali; tabelle enum/choices per {enum_count}/{len(rows)}.",
        f"- Unità assente per {missing_unit_count}/{len(rows)} segnali; range fisico DBC assente o `0/0` per {missing_range_count}/{len(rows)}.",
        f"- Il DBC non specifica il periodo di trasmissione per {sum(message.cycle_time is None for message in database.messages)} messaggi; la tabella riporta il conteggio nel corpus storico, non una frequenza garantita.",
        f"- Corpus locale `{CAPTURE_PATH.name}`: {sum(capture_counts.values())} frame RX totali; {observed_ids} ID DBC presenti, corrispondenti a {observed_signal_count} segnali potenzialmente decodificabili.",
        "- La cattura storica non prova che un segnale sia presente nel veicolo collegato oggi. Nel log seriale corrente `CAN rx=0` significa che, in quella sessione, nessun frame CAN è arrivato.",
        "- Il CSV affiancato contiene tutti i 431 record e i campi atomici per filtri, fogli di calcolo e analisi automatica.",
        "",
        "## Raccomandazioni per il backend",
        "",
        f"- `P1 - INVIA CORE`: {recommendation_counts['P1 - INVIA CORE']} mapping semantici attivi; {verified_count} formule numeriche verified. Mantenere gli ID pubblici stabili.",
        f"- `P2 - CANDIDATO`: {p2_count} misure osservate/quantitative da convalidare prima di abilitarle.",
        f"- `P3`: {p3_count} flag, stati e campi incerti; in genere invio su variazione, a bassa frequenza o on-demand.",
        f"- `ESCLUDI o SOLO DIAGNOSTICA`: {excluded_count} checksum, contatori, seed, byte riservati o dati statici/protocollo.",
        f"- `NON INVIARE FINCHÉ NON OSSERVATO`: {not_observed_count} segnali il cui CAN ID non compare nel corpus locale; questo non prova che il veicolo non li trasmetta.",
        "- Il payload v2 completo da 431 record è grande: usare una whitelist o telemetria a richiesta per ridurre banda e costi.",
        "",
        f"## Segnali ({len(rows)})",
        "",
        f"Tabella completa filtrabile: [`dbc-signal-reference.csv`](dbc-signal-reference.csv).",
        "",
    ]

    for key in sorted(by_message, key=lambda item: int(item[0], 16)):
        can_id_hex, message_name, frame_type = key
        signals_for_message = by_message[key]
        meta = message_meta[(int(can_id_hex, 16), frame_type == "extended 29-bit")]
        markdown.extend([
            f"### `{can_id_hex}` - {message_name}",
            "",
            f"DLC: {meta['dlc']} byte; frame {frame_type}; mittente DBC: {markdown_escape(meta['senders']) or 'non definito'}; "
            f"periodo dichiarato: {number(meta['cycle']) + ' ms' if meta['cycle'] is not None else 'non definito'}; "
            f"frame RX nel corpus: {meta['capture_count']}.",
        ])
        if meta["comment"]:
            markdown.append(f"Commento messaggio DBC (originale): {markdown_escape(meta['comment'])}")
        markdown.extend([
            "",
            "| Segnale | Descrizione / interpretazione | Unità | Decodifica | Range | Commento / enum | Corpus | Invio consigliato | Confidenza |",
            "|---|---|---|---|---|---|---:|---|---|",
        ])
        for row in signals_for_message:
            encoding = (f"bit {row['start_bit_dbc']}+{row['bit_length']}, "
                        f"{'LE' if row['byte_order'].startswith('little') else 'BE'}, "
                        f"{'signed' if row['signed'] else 'unsigned'}; raw×{row['scale_factor']}+{row['offset']}")
            if row["dbc_range_specified"]:
                dbc_range = f"DBC [{row['dbc_physical_min']}, {row['dbc_physical_max']}]"
            else:
                dbc_range = "range fisico DBC non specificato"
            dbc_range += f"; raw [{row['raw_min_representable']}, {row['raw_max_representable']}]"
            comment_and_choices = row["signal_comment_source"]
            if row["enum_choices"]:
                comment_and_choices += ("; " if comment_and_choices else "") + row["enum_choices"]
            corpus = str(row["capture_rx_frames"])
            if not row["seen_in_test_capture"]:
                corpus += " (assente)"
            markdown.append(
                f"| `{row['signal_name']}` | {markdown_escape(row['description_interpretation_it'])} | "
                f"`{markdown_escape(row['unit_dbc']) or 'non definita'}` | {markdown_escape(encoding)} | "
                f"{markdown_escape(dbc_range)} | {markdown_escape(comment_and_choices) or 'nessun commento/enum'} | "
                f"{corpus} | {markdown_escape(row['backend_recommendation'])}: {markdown_escape(row['recommendation_reason_it'])} | "
                f"**{row['interpretation_confidence']}** - {markdown_escape(row['confidence_basis_it'])} |"
            )
        markdown.append("")

    MARKDOWN_PATH.write_text("\n".join(markdown) + "\n", encoding="utf-8", newline="\n")
    print(f"Generated {MARKDOWN_PATH} and {CSV_PATH} with {len(rows)} signals")
    print(f"DBC SHA-256: {dbc_hash}; messages: {len(database.messages)}; corpus-observed signals: {observed_signal_count}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=CSV_PATH.parent)
    output = parser.parse_args().output_dir
    output.mkdir(parents=True, exist_ok=True)
    CSV_PATH = output / CSV_PATH.name
    MARKDOWN_PATH = output / MARKDOWN_PATH.name
    main()
