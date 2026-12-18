"""Genera dbc/wave_firmware_complete.dbc: tutti i bit dei frame che il firmware raccoglie (backend/ingest/can_policy.py).

Fonti, in ordine di priorità: (1) DBC del repo + estensioni verificate su veicolo (ADR-0062/0096), (2) PSA-RE AEE2010.full / AEE2010.ev
(clone di https://github.com/prototux/PSA-RE, solo lettura dei YAML). I segnali PSA-RE si aggiungono solo se il loro intervallo di bit
non coincide già con un segnale del repo; i bit sovrapposti restano dichiarati (layout alternativo) e marcati nel commento.
Segnali PSA-RE con bit sovrapposti vanno in dbc/wave_firmware_alternatives.dbc (cantools non decodifica layout sovrapposti).
Il file NON sostituisce il DBC del decoder (lo SHA-256 abilita le estensioni): è la tabella di conversione esatta di riferimento.

Uso: python tools/generate_complete_dbc.py --psare <clone PSA-RE> [--out dbc/wave_firmware_complete.dbc] [--report docs/telemetry/dbc-firmware-vs-psare.md]
"""
import argparse
import re
import sys
from pathlib import Path

import cantools
import yaml
from cantools.database.can import Database, Message, Signal
from cantools.database.conversion import BaseConversion

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.can_policy import ALWAYS_SENT_CAN_IDS  # noqa: E402
from backend.ingest.dbc_decoder import DbcRawDecoder  # noqa: E402

BITS = re.compile(r'^(\d+)\.([0-7])(?:-(\d+)\.([0-7]))?$')
PRIORITY = ['AEE2010.full/HS.IS', 'AEE2010.full/HS.HS1', 'AEE2010.full/HS.HS2', 'AEE2010.full/HS.LAS', 'AEE2010.full/HS.ADAS',
            'AEE2010.full/HS.HS3', 'AEE2010.full/HS.LIGHT', 'AEE2010.full/HS.TRQ', 'AEE2010.full/HS.DPL', 'AEE2010.full/HS.HYB',
            'AEE2010.ev/HS.LAS']  # solo bus veloci: il firmware legge il CAN HS; i bus LS riusano gli ID per altri frame


def msb_range(bits):
    """'B.b-B.b' (byte da 1) -> (offset MSB-first, lunghezza) ; start DBC Motorola = (B-1)*8+b."""
    m = BITS.match(str(bits))
    if not m:
        return None
    first = (int(m[1]) - 1) * 8 + 7 - int(m[2])
    if m[3] is None:
        return first, 1, (int(m[1]) - 1) * 8 + int(m[2])
    last = (int(m[3]) - 1) * 8 + 7 - int(m[4])
    return first, last - first + 1, (int(m[1]) - 1) * 8 + int(m[2])


def load_psare(root):
    frames = {}  # can_id -> {variant: data}
    for path in sorted((root / 'buses').glob('AEE2010.*/*/*.yml')):
        arch, bus = path.parent.parent.name, path.parent.name
        if arch not in ('AEE2010.full', 'AEE2010.ev'):
            continue
        data = yaml.safe_load(path.read_text(encoding='utf-8'))
        if not data or data.get('type') != 'can':
            continue
        can_id = data['id'] if isinstance(data['id'], int) else int(str(data['id']), 0)
        frames.setdefault(can_id, {})[f'{arch}/{bus}'] = data
    return frames


def pick(variants):
    for name in PRIORITY:
        if name in variants:
            return name, variants[name]
    return None, None


def text(value):
    return value.get('en') if isinstance(value, dict) else value


def bitset(sig):
    """Bit occupati in numerazione MSB-first (byte*8 + 7 - bit), valida per @0 e @1."""
    if sig.byte_order == 'big_endian':
        first = (sig.start // 8) * 8 + 7 - sig.start % 8
        return set(range(first, first + sig.length))
    return {(i // 8) * 8 + 7 - i % 8 for i in range(sig.start, sig.start + sig.length)}


def start_of(sig):
    return sig.start if sig.byte_order == 'little_endian' else (sig.start // 8) * 8 + 7 - sig.start % 8


def build(psare, report):
    repo = DbcRawDecoder()
    out, alt = [], []
    # Valori verificati su veicolo: prevalgono sulle etichette PSA-RE (HS.IS nomina LEFT/RIGHT_INDICATOR_REQUEST al contrario di HS1/HS2 e dei log, trip 12).
    verified = {(0x612, 'CDE_CLG_ET_HDC'): {0: 'Off', 1: 'Left indicator (verified, trip 12)', 2: 'Right indicator (verified, trip 12)', 3: 'Invalid'}}
    for can_id in sorted(ALWAYS_SENT_CAN_IDS):
        base = repo.messages.get(can_id)
        variants = {k: v for k, v in psare.get(can_id, {}).items() if k in PRIORITY}
        variant, ref = pick(variants)
        length = base.length if base else min(8, int(ref['length']))
        signals, extra, taken, names, notes = [], [], {}, set(), []
        row = {'id': can_id, 'repo': base.name if base else '-', 'psare': ref['name'] if ref else '-', 'variant': variant or '-',
               'repo_n': 0, 'matched': 0, 'added': 0, 'overlap': 0, 'skipped': 0, 'bits_repo': 0, 'bits_all': 0}
        psa_by_range = {}
        for name, sig in ((ref or {}).get('signals') or {}).items():
            r = msb_range(sig.get('bits'))
            if r and not name.startswith('UNUSED'):
                psa_by_range.setdefault((r[0], r[1]), []).append((name, sig, r))
        for sg in (base.signals if base else []):
            names.add(sg.name)
            key = (start_of(sg), sg.length)
            alias = psa_by_range.get(key) if sg.byte_order == 'big_endian' else None
            comment = (sg.comment or '').strip()
            choices = verified.get((can_id, sg.name)) or sg.choices
            if alias:
                row['matched'] += 1
                comment = (comment + ' ' if comment else '') + '[PSA-RE: ' + ', '.join(a[0] for a in alias) + ']'
                if not choices and alias[0][1].get('type') == 'enum':
                    choices = {int(k): text(v) for k, v in (alias[0][1].get('values') or {}).items() if text(v)}
            row['repo_n'] += 1
            signals.append(Signal(name=sg.name, start=sg.start, length=sg.length, byte_order=sg.byte_order, is_signed=sg.is_signed,
                                  conversion=BaseConversion.factory(scale=sg.scale, offset=sg.offset, choices=choices or None, is_float=False),
                                  minimum=sg.minimum, maximum=sg.maximum, unit=sg.unit, receivers=sg.receivers,
                                  comment=('[REPO] ' + comment).strip()))
            if sg.byte_order == 'big_endian':
                taken[key] = sg.name
        occupied = set()
        for sg in signals:
            occupied |= bitset(sg)
        row['bits_repo'] = len(occupied)
        for (first, ln), items in sorted(psa_by_range.items()):
            if (first, ln) in taken:
                continue
            for name, sig, r in items:
                if first + ln > length * 8:
                    row['skipped'] += 1
                    notes.append(f'{name} oltre il DLC {length}')
                    continue
                final = name if name not in names else f'{name}_PSARE'
                while final in names:
                    final += '_'
                names.add(final)
                values = {int(k): text(v) for k, v in (sig.get('values') or {}).items() if text(v)} if sig.get('type') == 'enum' else None
                signed = sig.get('type') == 'sint'
                overlap = bool(occupied & set(range(first, first + ln)))
                row['overlap' if overlap else 'added'] += 1
                note = text(sig.get('comment')) or ''
                tag = f'[PSA-RE {variant}{"; bit sovrapposti a un segnale del repo: layout alternativo" if overlap else ""}]'
                (extra if overlap else signals).append(Signal(
                    name=final, start=r[2], length=ln, byte_order='big_endian', is_signed=signed,
                    conversion=BaseConversion.factory(scale=sig.get('factor', 1), offset=sig.get('offset', 0), choices=values or None, is_float=False),
                    minimum=sig.get('min'), maximum=sig.get('max'), unit=sig.get('units') or '',
                    receivers=[], comment=f'{tag} {note}'.strip()))
                if not overlap:
                    occupied.update(range(first, first + ln))
        row['bits_all'] = len(occupied)
        row['notes'] = notes
        hs = {k: v for k, v in variants.items() if k in PRIORITY}
        row['variants_differ'] = len({tuple(sorted((n, str(s.get('bits'))) for n, s in (v.get('signals') or {}).items()))
                                      for v in hs.values()}) > 1
        out.append(Message(frame_id=can_id, name=base.name if base else ref['name'], length=length, signals=signals, strict=False,
                           senders=list(base.senders) if base and base.senders else ['Vector__XXX'],
                           comment=f'Firmware CAN ID 0x{can_id:X}. Repo: {row["repo"]}; PSA-RE: {row["psare"]} ({row["variant"]}).'))
        if extra:
            alt.append(Message(frame_id=can_id, name=out[-1].name, length=length, signals=extra, senders=out[-1].senders, strict=False,
                               comment=f'Layout alternativi PSA-RE ({variant}) con bit sovrapposti ai segnali di {out[-1].name} (dbc/wave_firmware_complete.dbc).'))
        report.append(row)
    return out, alt


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--psare', required=True, type=Path)
    ap.add_argument('--out', type=Path, default=ROOT / 'dbc' / 'wave_firmware_complete.dbc')
    ap.add_argument('--report', type=Path, default=ROOT / 'docs' / 'telemetry' / 'dbc-firmware-vs-psare.md')
    args = ap.parse_args()
    report = []
    primary, alt = build(load_psare(args.psare), report)
    db = Database(messages=primary, strict=False)
    alt_db = Database(messages=alt, strict=False)
    args.out.with_name('wave_firmware_alternatives.dbc').write_text(alt_db.as_dbc_string(), encoding='utf-8', newline='\n')
    args.out.write_text(db.as_dbc_string(), encoding='utf-8', newline='\n')
    lines = ['# DBC firmware completo vs PSA-RE AEE2010',
             '',
             'Generato da `tools/generate_complete_dbc.py` (non modificare a mano). Messaggi: gli ID che il firmware invia a ogni epoca',
             '(`backend/ingest/can_policy.py`). `bit repo`/`bit totali` = bit coperti da segnali nel DBC del repo / nel DBC completo (senza alternativi).',
             '',
             '| ID | Messaggio repo | Messaggio PSA-RE (variante) | Segnali repo | Coincidenti PSA-RE | Aggiunti | Alternativi (file a parte) | Scartati | Bit repo | Bit totali | Varianti PSA-RE discordanti |',
             '|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|']
    for r in report:
        lines.append(f"| 0x{r['id']:X} | {r['repo']} | {r['psare']} ({r['variant']}) | {r['repo_n']} | {r['matched']} | {r['added']} | {r['overlap']} | "
                     f"{r['skipped']} | {r['bits_repo']} | {r['bits_all']} | {'sì' if r['variants_differ'] else 'no'} |")
    lines.append('')
    args.report.write_text('\n'.join(lines), encoding='utf-8', newline='\n')
    print(f'{args.out} ({len(db.messages)} messaggi, {sum(len(m.signals) for m in db.messages)} segnali)')


if __name__ == '__main__':
    main()
