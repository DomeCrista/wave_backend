"""Tendenze dei segnali dei viaggi (GUI-099): una riga per viaggio dai riassunti già salvati, per i grafici del Coach e delle Spese.

Solo la parte pubblica dei riassunti (niente posizioni, niente `signal_points`), al massimo MAX_TRIPS viaggi recenti; nessuna
lettura delle acquisizioni. Dato assente = None (mai 0): un viaggio senza telecamera non ha «0 % oltre il limite».
"""
MAX_TRIPS = 60
MIN_KM = 1.


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def row(digest):
    """Una riga per viaggio: limiti, clima, modalità, altimetria e consumo, tutti facoltativi."""
    s = digest.get('signals') or {}
    sl, cl, el, dm = (s.get(k) if isinstance(s.get(k), dict) else {} for k in ('speed_limit', 'climate', 'elevation', 'drive_mode'))
    fuel = digest.get('fuel') or {}
    known = _num(sl.get('known_seconds'))
    modes = dm.get('modes') if isinstance(dm.get('modes'), dict) else {}
    mode_s = {k: _num((v or {}).get('seconds')) for k, v in modes.items() if isinstance(v, dict)}
    total_mode = sum(v for v in mode_s.values() if v)
    return {
        'trip_id': digest.get('trip_id'), 'start_ms': digest.get('start_ms'), 'distance_km': _num(digest.get('distance_km')),
        'l_per_100km': _num(fuel.get('l_per_100km')),
        # limite letto dalla telecamera: quota del tempo oltre, solo se il limite è stato noto per almeno un minuto
        'limit_known_share': _num(sl.get('known_share')) if sl.get('status') == 'ok' else None,
        'limit_over_share': _num(sl.get('over_share')) if sl.get('status') == 'ok' and known and known >= 60 else None,
        'limit_over_s': _num(sl.get('over_seconds')) if sl.get('status') == 'ok' and known and known >= 60 else None,
        # clima: quota col compressore acceso e temperatura esterna media
        'ac_percent': _num(cl.get('ac_percent')) if cl.get('status') == 'measured' else None,
        'ambient_c': _num((cl.get('ambient_c') or {}).get('mean')) if isinstance(cl.get('ambient_c'), dict) else _num(cl.get('ambient_c')),
        # altimetria: dislivello e consumo per pendenza
        'gain_m': _num(el.get('gain_m')) if el.get('status') == 'measured' else None,
        'climb_l100': _num((el.get('climb') or {}).get('l_per_100km')) if el.get('status') == 'measured' else None,
        'flat_l100': _num((el.get('flat') or {}).get('l_per_100km')) if el.get('status') == 'measured' else None,
        'descent_l100': _num((el.get('descent') or {}).get('l_per_100km')) if el.get('status') == 'measured' else None,
        # modalità di guida: quota del tempo per modalità
        'modes': {k: round(v / total_mode, 3) for k, v in mode_s.items() if v} if total_mode else None,
    }


def build(digests, limit=MAX_TRIPS):
    """{'items': righe dei viaggi più recenti (in ordine di tempo), 'usual': mediane delle quote utili}."""
    usable = [d for d in digests or () if (_num(d.get('distance_km')) or 0) >= MIN_KM]
    usable.sort(key=lambda d: (d.get('start_ms') or 0, d.get('trip_id') or 0))
    items = [row(d) for d in usable[-limit:]]

    def median(key):
        values = sorted(v[key] for v in items if v[key] is not None)
        n = len(values)
        return None if not n else values[n // 2] if n % 2 else (values[n // 2 - 1] + values[n // 2]) / 2

    return {'items': items, 'usual': {k: median(k) for k in ('limit_over_share', 'ac_percent', 'l_per_100km', 'climb_l100', 'flat_l100', 'descent_l100')},
            'max_trips': limit}
