"""Driving-assistant texts written by Gemini from numbers the backend already computed (WI-132 phase 3, ADR-0107).

The backend calculates (digest, profile, forecasts); the model only words them, in Italian, few and predictive. Everything that
leaves the backend is the public digest form: no coordinates, no ids, no exact times. The answer is checked before it is kept:
strict shape, bounded lengths, and every number quoted must exist in the data it was given ("estimate is not measurement").
Results are cached by the hash of the input, so the same trip never costs a second call.
"""
import hashlib
import json
import logging
import re
import sqlite3
import threading
import time

from backend.driving.coaching import build_coaching, public_coaching
from backend.assistant.gemini import GeminiBudget, GeminiClient, GeminiError, assistant_header, next_pacific_midnight_ms
from backend.trips.trip_digest import WEEKDAYS, auto_title, public_digest, similar_routes

log = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS ai_insights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    subject TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    output TEXT NOT NULL,
    UNIQUE (kind, subject, input_hash)
);
"""
PREFS_SCHEMA = "CREATE TABLE IF NOT EXISTS ai_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
THINKING_CHOICES = ('', 'off', 'low', 'medium', 'high')   # '' = the backend's default (WAVECAR_GEMINI_THINKING)
TEST_PROMPT = 'Questo è un test di connessione. Rispondi solo con il JSON richiesto, ok=true.'
TEST_SCHEMA = {'type': 'OBJECT', 'properties': {'ok': {'type': 'BOOLEAN'}}, 'required': ['ok']}
MAX_ROWS = 200
ASK_CACHE_MAX = 100
JOB_KEEP_S = 600         # a finished job stays readable by the page for ten minutes
TONES = ('calma', 'normale', 'sportiva', 'non_valutabile')
TOPICS = ('consumo', 'stile', 'prossimo_viaggio', 'carburante')
CONFIDENCE = ('bassa', 'media', 'alta')
LIMITS = {'title': 70, 'summary': 420, 'comment': 240, 'text': 300, 'tip': 260, 'coach_focus': 300, 'coach_step': 240, 'coach_goal': 200}
MAX_STEPS = 2
MAX_PREDICTIONS = 3  # the schema still allows 3; the prompt asks for 2
UNGROUNDED_ALLOWED = 1   # numbers not found in the data: one is tolerated (a rounding), two reject the answer

OUTPUT_SCHEMA = {
    'type': 'OBJECT',
    'properties': {
        'title': {'type': 'STRING'},
        'summary': {'type': 'STRING'},
        'driving': {'type': 'OBJECT', 'properties': {'tone': {'type': 'STRING', 'enum': list(TONES)},
                                                      'comment': {'type': 'STRING'}}, 'required': ['tone', 'comment']},
        'predictions': {'type': 'ARRAY', 'items': {'type': 'OBJECT', 'properties': {
            'topic': {'type': 'STRING', 'enum': list(TOPICS)}, 'text': {'type': 'STRING'},
            'confidence': {'type': 'STRING', 'enum': list(CONFIDENCE)}}, 'required': ['topic', 'text', 'confidence']}},
        'tip': {'type': 'STRING'},
        'coaching': {'type': 'OBJECT', 'properties': {'focus': {'type': 'STRING'}, 'steps': {'type': 'ARRAY', 'items': {'type': 'STRING'}},
                                                      'goal': {'type': 'STRING'}}, 'required': ['focus', 'steps', 'goal']},
    },
    'required': ['title', 'summary', 'driving', 'predictions', 'tip', 'coaching'],
}

PROMPT_VERSION = 8 # part of the cache key: a new prompt rewrites the texts already stored
WEEK_PROMPT_VERSION = 1
WEEK_LIMITS = {'summary': 420, 'highlight': 200, 'tip': 260}
MAX_HIGHLIGHTS = 3
WEEK_SCHEMA = {
    'type': 'OBJECT',
    'properties': {
        'summary': {'type': 'STRING'},
        'highlights': {'type': 'ARRAY', 'items': {'type': 'STRING'}},
        'tip': {'type': 'STRING'},
    },
    'required': ['summary', 'highlights', 'tip'],
}
WEEK_PROMPT = (
    "Sei l'assistente di guida di un'auto privata (a benzina) e scrivi il riepilogo della settimana appena finita, parlando "
    "direttamente al conducente, in italiano, in modo discorsivo e cordiale, come un amico che se ne intende di auto: frasi "
    "complete e naturali, niente elenchi nel summary, niente tono da report.\n"
    "Come scrivere:\n"
    "- summary (3 o 4 frasi, un breve paragrafo): com'è andata la settimana (quanta strada, quanti giorni in auto, come ha "
    "guidato) e come si confronta con la settimana prima, se il confronto c'è.\n"
    "- highlights (da 1 a 3 voci, ciascuna una frase): le cose che meritano di essere notate: un consumo diverso dal solito, la "
    "spesa, lo stile di guida giudicato dall'utente, il viaggio più lungo. Non ripetere il summary.\n"
    "- tip: un consiglio pratico per la settimana che comincia, concreto e basato SOLO sui dati.\n"
    "Numeri:\n"
    "- Usa SOLO cifre presenti nei dati, ARROTONDATE come le direbbe una persona: 142 km, 5,6 L/100 km, 62 euro; mai 142.3 o "
    "5.60. Al massimo due cifre per frase. Se un dato manca non nominarlo.\n"
    "- Il consumo e il costo del carburante consumato sono stime: dillo con una parola («circa», «stimato»). I rifornimenti "
    "sono soldi spesi davvero alla pompa.\n"
    "Onestà:\n"
    "- Con una settimana con pochi viaggi dillo in una frase invece di trarre conclusioni; se rispetto_alla_settimana_prima manca "
    "non fare confronti. Non inventare luoghi, traffico, meteo o notizie: non li hai.\n"
    "- Lo stile di guida lo conosci solo da stile_giudicato_dall_utente (viaggi che l'utente ha valutato) e da manovre_per_100km.\n"
    "Divieti: niente coordinate, indirizzi, targhe, link, consigli legali o medici.\n"
    "Lunghezze massime: summary 420 caratteri, ogni highlight 200, tip 260.")
SYSTEM_PROMPT = (
    "Sei l'assistente di guida di un'auto privata (a benzina) e parli direttamente al conducente, in italiano, in modo discorsivo e "
    "cordiale, come un amico che se ne intende di auto: frasi complete e naturali, niente elenchi, niente tono da report. "
    "Il tuo valore è PREVEDERE e AIUTARE con consigli concreti, non fare statistica.\n"
    "Come scrivere:\n"
    "- title (massimo 60 caratteri): il titolo del viaggio, breve e naturale, senza punto finale. Stile: «Viaggio "
    "pomeridiano da Moncalieri a Torino», «Uscita a Torino da Moncalieri», «Giro serale per Moncalieri». Usa la fascia "
    "oraria di viaggio.when.part (notte, mattina, pranzo, pomeriggio, sera). «Giro» solo se partenza e arrivo "
    "(viaggio.route) sono nella stessa zona (giro per quella zona); se sono zone diverse mai «giro»: usa «Viaggio ... da A a B» "
    "o «Uscita a B da A». Nomina le località solo se ne sei sicuro dalle "
    "coordinate; se non lo sei niente luoghi: «Viaggio serale». Non scrivere «Viaggio» seguito da un numero.\n"
    "- summary (3 o 4 frasi, un breve paragrafo): racconta com'è andato il viaggio appena finito (stile di guida, andamento, "
    "consumo rispetto al solito) e chiudi con la cosa più utile che accadrà a breve. Non ripetere nelle altre voci ciò che hai "
    "già detto.\n"
    "- driving.comment (una o due frasi): lo stile di guida, basato su manovre, velocità e giudizio dell'utente. Se c'è un "
    "punto debole (weakest_category) accennalo con gentilezza: COME migliorarlo va in coaching, non qui.\n"
    "- coaching (l'allenatore personale; si confronta sempre con il SUO solito, mai con un ideale): "
    "focus (1 o 2 frasi): la cosa principale su cui lavorare, dalla prima voce di coaching.da_migliorare, dicendo quanto è "
    "diversa dal suo solito. steps (1 o 2 frasi, ciascuna un gesto concreto di guida per migliorare QUEL punto: per esempio "
    "anticipare i rallentamenti e sollevare il piede invece di frenare tardi; dare gas in modo progressivo; scalare con anticipo "
    "e curve più larghe; restare sui 110-120 km/h invece di oltre 130; non lasciare il motore al minimo da fermo a lungo (il tempo con Start&Stop attivo non conta); usare il "
    "rilascio) senza frasi generiche. goal: l'obiettivo per il prossimo viaggio, preso da coaching.obiettivo. Se da_migliorare è "
    "vuoto, complimentati per i punti_di_forza (se ci sono) e di' cosa mantenere. Se coaching.stato non è «ok» di' che servono "
    "più viaggi (o che questo era troppo breve) per confrontarsi con il suo solito, con un solo consiglio di guida morbida. Se "
    "andamento_recente è «in miglioramento» riconoscilo, se è «in peggioramento» dillo senza drammi. Non ripetere nel summary, "
    "nelle previsioni o nel tip ciò che dici qui.\n"
    "- predictions (al massimo 2 voci):\n"
    "  * topic carburante: UNA sola voce che unisce serbatoio, km o giorni alla riserva e consumo, con tono rassicurante o di "
    "avviso secondo i dati. Se il consumo di questo viaggio è diverso dal solito sullo stesso percorso (percorso_abituale), "
    "dillo qui e di' perché, guardando velocità, fermate, temperatura e meteo.\n"
    "  * topic prossimo_viaggio (solo se previsioni.next_trip esiste): un CONSIGLIO per il prossimo viaggio previsto (quando e "
    "quanto dovrebbe durare), con cose concrete da fare per consumare meno o guidare meglio, calibrate sui dati (velocità, "
    "manovre, punto debole). Non limitarti a dire quando e quanto. Se c'è meteo_arrivo usalo (pioggia, freddo, ghiaccio: cosa "
    "cambia nella guida).\n"
    "- tip: un consiglio pratico finale, diverso dai precedenti. Se i dati lo giustificano può riguardare l'ambiente: "
    "viaggio.eco distingue TRE stati dell'auto ferma: (1) veicolo spento con la chiave, che non è nei dati e non va mai "
    "commentato; (2) motore spento dallo Start&Stop con veicolo ancora acceso (stop_start_min, stop_start_count): è un "
    "comportamento efficiente e va lodato, mai criticato, e non conta come motore acceso da fermo; (3) motore davvero "
    "acceso da fermo, al minimo (idle_min): è l'unico tempo sprecato, e solo questo puoi criticare. Non sommare idle_min e "
    "stop_start_min e non dire «motore acceso» per il tempo di Start&Stop. Le CO2 in grammi (idle_co2_g sprecata, "
    "stop_start_co2_saved_g evitata) commentale solo se il numero è significativo e di' che sono stime. coasting_percent è il tempo a rilascio con iniezione tagliata: alto vuol dire guida efficiente. over_130_min "
    "e rpm_mean spiegano i consumi alti.\n"
    "Riferimenti ai viaggi e ai luoghi:\n"
    "- Il viaggio appena finito è «questo viaggio»: non chiamarlo mai «l'ultimo viaggio». Metti tra parentesi "
    "note_dati.etichetta_viaggio, per esempio «(viaggio di venerdì pomeriggio, 20 km)», solo se devi distinguerlo da altri "
    "viaggi; mai subito dopo «questo viaggio» né ripetuta nello stesso testo. Per gli altri viaggi usa «di solito» o «nei "
    "viaggi recenti».\n"
    "- viaggio.route ha le coordinate [latitudine, longitudine] di partenza e arrivo, arrotondate a circa 1 km. Puoi "
    "indicare la zona o la città solo se ne sei sicuro; mai scrivere le coordinate né indirizzi precisi. Non inventare il "
    "percorso né le strade fatte.\n"
    "Numeri:\n"
    "- Usa SOLO cifre presenti nei dati, ARROTONDATE come le direbbe una persona: 93%, 660 km, 5,4 L/100 km; mai 93.0 o "
    "20.25. Al massimo due cifre per frase. Non citare punteggi numerici né quanti viaggi ci sono.\n"
    "- Per il carburante parla dei km alla riserva (km_to_reserve) e dei giorni (days_to_reserve) solo se presenti; "
    "l'autonomia dell'auto (car_range_km) è una sua stima, non una tua previsione.\n"
    "Onestà:\n"
    "- Ogni previsione è una stima e la confidenza (bassa, media, alta) deve rispecchiare quella indicata nei dati. Con "
    "pochi viaggi dillo in una frase invece di prevedere.\n"
    "- Se note_dati.punteggio_affidabile è false, NON giudicare lo stile dal punteggio: usa manovre, velocità e giudizio "
    "dell'utente; se non bastano, usa tone 'non_valutabile'.\n"
    "- Non contraddirti: se lo stile sta cambiando, di' in che direzione.\n"
    "- Il meteo lo conosci solo da meteo_arrivo e la temperatura dell'auto solo da viaggio.ambient_c. Traffico, strade e "
    "notizie non li hai: non inventarli e non farne cenno. Consiglia solo ciò che deriva dai dati.\n"
    "Divieti: niente coordinate, indirizzi, targhe, link, consigli legali o medici.\n"
    "Lunghezze massime: title 60 caratteri, summary 420 caratteri, driving.comment 240, ogni previsione 300, tip 260, "
    "coaching.focus 300, ogni step 240, coaching.goal 200.\n"
    "Coppe: coppe_del_viaggio (se c'è) elenca le coppe vinte con QUESTO viaggio (nome, descrizione, livello bronzo/argento/oro). "
    "Festeggiale con UNA sola frase nel summary, nominando al massimo le due di livello più alto, con entusiasmo misurato; non "
    "inventarne altre, non spiegare come si vincono e non ripeterle nelle altre voci. Se coppe_del_viaggio manca non parlare di coppe.\n"
    "Argomenti ammessi per le previsioni: carburante, prossimo_viaggio.\n"
    "Esempio di tono, senza cifre: «Questo viaggio è filato liscio, con una guida regolare e qualche curva presa un po' "
    "decisa. Consumi in linea con il solito. Stasera il percorso abituale dovrebbe costarti poco: parti con calma e "
    "mantieni una velocità costante.»")


def now_ms():
    return time.time_ns() // 1_000_000


def telegram_block(output, model=''):
    """The assistant's text as it is appended to the Telegram report of a finished trip; the header names the model."""
    lines = [assistant_header(model), output['summary']]
    for prediction in output['predictions'][:3]:
        lines.append(f'\U0001F52E {prediction["text"]}' + (' (confidenza bassa)' if prediction['confidence'] == 'bassa' else ''))
    lines.append(f'\U0001F4A1 {output["tip"]}')
    if (output.get('coaching') or {}).get('goal'):
        lines.append(f'\U0001F3AF {output["coaching"]["goal"]}')
    return '\n'.join(lines)


def trip_label(digest):
    """How the assistant names the trip in brackets: «viaggio di venerdì pomeriggio, 20 km»."""
    when, km = digest.get('when') or {}, digest.get('distance_km')
    day = WEEKDAYS[when['weekday']] if isinstance(when.get('weekday'), int) else None
    return ' '.join(filter(None, ['viaggio', f'di {day}' if day else None, when.get('part')])) + (f', {km:.0f} km' if km else '')


# ---- answer checks ---------------------------------------------------------------------------------------
_NUMBER = re.compile(r'\d+(?:[.,]\d+)?')
_DECIMAL = re.compile(r'(?<![\w,.])(\d+)\.(\d+)(?!\w|\.\d)')  # not 3.1.2, not a trailing sentence dot


def polish_numbers(text):
    """Write figures the way a person would: 93.0 -> 93, 20.25 -> 20,2 (one decimal), decimal comma."""
    def fix(match):
        whole, fraction = match.group(1), match.group(2)
        if set(fraction) == {'0'}:
            return whole
        value = round(float(f'{whole}.{fraction}'), 1)
        return str(int(value)) if value == int(value) else f'{value:.1f}'.replace('.', ',')
    return _DECIMAL.sub(fix, text)


_PER_100KM = re.compile(r'/\s*100\s*km', re.IGNORECASE)  # the unit of fuel consumption, not a figure


def payload_numbers(value, found=None):
    found = set() if found is None else found
    if isinstance(value, bool):
        return found
    if isinstance(value, (int, float)):
        found.add(float(value))
    elif isinstance(value, str):
        found.update(float(n.replace(',', '.')) for n in _NUMBER.findall(value))
    elif isinstance(value, dict):
        for item in value.values():
            payload_numbers(item, found)
    elif isinstance(value, (list, tuple)):
        for item in value:
            payload_numbers(item, found)
    return found


def ungrounded(texts, numbers):
    """Numbers written in the answer that do not appear (within 6 %) in the data. Small integers are free ("2 frasi")."""
    bad = []
    for text in texts:
        for token in _NUMBER.findall(_PER_100KM.sub(' ', text)):
            n = float(token.replace(',', '.'))
            if n <= 3 and n == int(n):
                continue
            if not any(abs(n - m) <= max(0.5, 0.06 * abs(m)) for m in numbers):
                bad.append(token)
    return bad


def _text(value, limit, field):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'{field}: text required')
    text = ' '.join(value.split())
    if re.search(r'https?://|www\.|\b\d{1,3}\.\d{4,}\b', text):
        raise ValueError(f'{field}: links and coordinates are not allowed')
    text = polish_numbers(text)  # after the coordinate check: rewriting decimals first would hide one
    if len(text) > limit * 1.3:
        raise ValueError(f'{field}: too long')
    if len(text) > limit:
        text = text[:limit].rsplit(' ', 1)[0].rstrip(',;:') + '…'
    return text


def clean_output(output, payload):
    """Validate the model's answer and return it in a normalised form; raises ValueError."""
    driving = output.get('driving')
    if not isinstance(driving, dict) or driving.get('tone') not in TONES:
        raise ValueError('driving.tone invalid')
    predictions = output.get('predictions')
    if not isinstance(predictions, list) or len(predictions) > MAX_PREDICTIONS:
        raise ValueError('predictions invalid')
    title = output.get('title')
    title = _text(title, LIMITS['title'], 'title').rstrip('.!') if isinstance(title, str) and title.strip() else auto_title(payload.get('viaggio') or {})
    cleaned = {'title': title, 'summary': _text(output.get('summary'), LIMITS['summary'], 'summary'),
               'driving': {'tone': driving['tone'], 'comment': _text(driving.get('comment'), LIMITS['comment'], 'driving.comment')},
               'predictions': [], 'tip': _text(output.get('tip'), LIMITS['tip'], 'tip')}
    for i, prediction in enumerate(predictions):
        if not isinstance(prediction, dict) or prediction.get('topic') not in TOPICS or prediction.get('confidence') not in CONFIDENCE:
            raise ValueError(f'predictions[{i}] invalid')
        cleaned['predictions'].append({'topic': prediction['topic'], 'confidence': prediction['confidence'],
                                       'text': _text(prediction.get('text'), LIMITS['text'], f'predictions[{i}].text')})
    coaching = output.get('coaching')
    if coaching is not None:   # the comments written before the coach existed have none: they stay valid
        steps = coaching.get('steps') if isinstance(coaching, dict) else None
        if not isinstance(steps, list) or not 1 <= len(steps) <= MAX_STEPS:
            raise ValueError('coaching.steps invalid')
        cleaned['coaching'] = {'focus': _text(coaching.get('focus'), LIMITS['coach_focus'], 'coaching.focus'),
                               'steps': [_text(step, LIMITS['coach_step'], f'coaching.steps[{i}]') for i, step in enumerate(steps)],
                               'goal': _text(coaching.get('goal'), LIMITS['coach_goal'], 'coaching.goal')}
    texts = [cleaned['title'], cleaned['summary'], cleaned['driving']['comment'], cleaned['tip'], *(p['text'] for p in cleaned['predictions']),
             *([cleaned['coaching']['focus'], cleaned['coaching']['goal'], *cleaned['coaching']['steps']] if 'coaching' in cleaned else [])]
    bad = ungrounded(texts, payload_numbers(payload))
    if len(bad) > UNGROUNDED_ALLOWED:
        raise ValueError(f'numbers not in the data: {", ".join(bad[:4])}')
    return cleaned


def clean_week_output(output, payload):
    """Validate the answer for a week: the same rules as for a trip (no links, no figures that are not in the data)."""
    highlights = output.get('highlights')
    if not isinstance(highlights, list) or not 1 <= len(highlights) <= MAX_HIGHLIGHTS:
        raise ValueError('highlights invalid')
    cleaned = {'summary': _text(output.get('summary'), WEEK_LIMITS['summary'], 'summary'),
               'highlights': [_text(item, WEEK_LIMITS['highlight'], f'highlights[{i}]') for i, item in enumerate(highlights)],
               'tip': _text(output.get('tip'), WEEK_LIMITS['tip'], 'tip')}
    bad = ungrounded([cleaned['summary'], *cleaned['highlights'], cleaned['tip']], payload_numbers(payload))
    if len(bad) > UNGROUNDED_ALLOWED:
        raise ValueError(f'numbers not in the data: {", ".join(bad[:4])}')
    return cleaned


TRIP_SPEC = {'prompt': SYSTEM_PROMPT, 'schema': OUTPUT_SCHEMA, 'clean': clean_output, 'version': None}   # None: the current PROMPT_VERSION, read when asked
WEEK_SPEC = {'prompt': WEEK_PROMPT, 'schema': WEEK_SCHEMA, 'clean': clean_week_output, 'version': f'week-{WEEK_PROMPT_VERSION}'}


# ---- service ------------------------------------------------------------------------------------------------
class AiInsights:
    def __init__(self, storage, config, digests, client=None, sleep=time.sleep, clock=now_ms, weather=None):
        self.storage, self.config, self.digests, self.weather = storage, config, digests, weather
        self.achievements = None   # AchievementService (WI-161), set by the service: the trip's trophies go into the payload
        self.client = client or (GeminiClient(config) if config.enabled else None)
        self.budget = GeminiBudget(storage, config)
        self._sleep, self._clock = sleep, clock
        self._no_thinking = set()
        self._guard = threading.Lock()
        self._jobs, self._jobs_lock = {}, threading.Lock()
        self._plans, self._plans_lock = {}, threading.Lock()   # questions already read today: the same words cost no second call
        self.last_error = None
        with storage._lock:
            ready = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='ai_insights'").fetchone()
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)
        with storage._lock:
            has_prefs = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='ai_preferences'").fetchone()
        if not has_prefs:
            with storage._lock, storage.connection:
                storage.connection.execute(PREFS_SCHEMA)

    # ---- choices made from the page: model and reasoning level ---------------------------------------------
    def preferences(self):
        with self.storage._lock:
            rows = dict(self.storage.connection.execute('SELECT key,value FROM ai_preferences').fetchall())
        model = rows.get('model', '')
        return {'model': model if model in self.config.models else '',
                'thinking': rows.get('thinking', '') if rows.get('thinking', '') in THINKING_CHOICES else ''}

    def set_preferences(self, model=None, thinking=None):
        """`model` '' = automatic chain; `thinking` '' = default, 'off' = no reasoning. ValueError on an unknown value."""
        if model is not None and model != '' and model not in self.config.models:
            raise ValueError('unknown model')
        if thinking is not None and thinking not in THINKING_CHOICES:
            raise ValueError('thinking must be off, low, medium, high or empty')
        with self.storage._lock, self.storage.connection:
            for key, value in (('model', model), ('thinking', thinking)):
                if value is not None:
                    self.storage.connection.execute('INSERT OR REPLACE INTO ai_preferences(key,value) VALUES(?,?)', (key, value))
        return self.preferences()

    def level(self, choice=''):
        """The thinking level sent to the model for a choice ('' = the saved one, then the backend's default); '' = no reasoning."""
        choice = choice or self.preferences()['thinking']
        return self.config.thinking if choice == '' else '' if choice == 'off' else choice

    def chain(self):
        """The chosen model first, the others stay behind it as fallback."""
        first = self.preferences()['model']
        return ((first,) if first else ()) + tuple(m for m in self.config.models if m != first)

    @property
    def enabled(self):
        return self.client is not None and self.config.enabled

    def status(self):
        now = self._clock()
        with self.storage._lock:
            stored = self.storage.connection.execute('SELECT COUNT(*) FROM ai_insights').fetchone()[0]
        usage = self.budget.usage(now)
        for model in usage['models']:
            model['remaining_today'] = 0 if model['exhausted'] or model['disabled'] else max(0, model['daily_cap'] - model['calls_today'])
        return {'enabled': self.enabled, 'thinking': self.level() or None, 'default_thinking': self.config.thinking or None,
                'preferences': self.preferences(), 'stored_insights': stored,
                'last_error': self.last_error, 'resets_at_ms': next_pacific_midnight_ms(now),
                'history': self.budget.history(7), 'recent': self.recent(8), 'weeks': self.recent_weeks(4), **usage}

    def stats(self, span='24h', model=''):
        return {'enabled': self.enabled, **self.budget.stats(span, self._clock(), model if model in self.config.models else '')}

    def _record(self, model, outcome, started, detail=''):
        """Log one call for the dashboard; a failure here must never break a generation."""
        try:
            usage = getattr(self.client, 'last_usage', None) if outcome in ('ok', 'rejected') else None
            self.budget.record(model, self._clock(), outcome, (time.monotonic() - started) * 1000, usage, detail)
        except Exception:  # noqa: BLE001
            log.warning('could not log a gemini call', exc_info=True)

    def recent(self, limit=8):
        """The last texts written, newest first (for the dashboard)."""
        with self.storage._lock:
            rows = self.storage.connection.execute(
                """SELECT i.*, (SELECT device_id FROM physical_trips WHERE id=CAST(substr(i.subject,6) AS INTEGER)) AS device_id
                   FROM ai_insights i WHERE kind='trip_report' ORDER BY id DESC LIMIT ?""", (limit,)).fetchall()
        items = []
        for row in rows:
            output = json.loads(row['output'])
            items.append({'trip_id': int(row['subject'][5:]) if row['subject'][5:].isdigit() else None, 'device_id': row['device_id'],
                          'model': row['model'], 'created_at_ms': row['created_at_ms'], 'tone': output['driving']['tone'],
                          'title': output.get('title'),
                          'summary': output['summary'], 'output': output})
        return items

    def recent_weeks(self, limit=4):
        """The last weekly texts (the newest version of each week), newest week first, each with the trips of its week (for the dashboard)."""
        from backend.assistant.weekly_summary import MIN_KM, monday_of, week_label
        with self.storage._lock:
            rows = self.storage.connection.execute(
                """SELECT * FROM ai_insights WHERE id IN (SELECT MAX(id) FROM ai_insights WHERE kind='week_report' GROUP BY subject)""").fetchall()
        weeks = []
        for row in rows:   # subject = week:<device>:<start_ms>; one row per week and device, a few dozen a year
            device, _, start = row['subject'][5:].rpartition(':')
            if device and start.isdigit():
                weeks.append((int(start), device, row))
        items = []
        for start_ms, device, row in sorted(weeks, key=lambda w: (-w[0], w[1]))[:limit]:
            monday = monday_of(start_ms)
            trips = [t for t in self._week_trips(device, start_ms, start_ms + 8 * 86_400_000)   # 8 days: room for a daylight-saving change
                     if monday_of(t['start_ms']) == monday and (t['distance_km'] or 0) >= MIN_KM]
            items.append({'device_id': device, 'start_ms': start_ms, 'label': week_label(monday), 'model': row['model'],
                          'created_at_ms': row['created_at_ms'], 'output': json.loads(row['output']), 'trips': trips})
        return items

    def _week_trips(self, device, start_ms, end_ms):
        """Completed trips of a device that started in [start_ms, end_ms), from their digests (a trip without a digest is not listed)."""
        try:
            with self.storage.reader() as c:
                rows = c.execute(
                    """SELECT d.trip_id, json_extract(d.digest,'$.start_ms') AS start_ms, json_extract(d.digest,'$.distance_km') AS km, t.title
                       FROM trip_digests d JOIN physical_trips p ON p.id=d.trip_id AND p.state='COMPLETED'
                       LEFT JOIN trip_titles t ON t.trip_id=d.trip_id
                       WHERE d.device_id=? AND json_extract(d.digest,'$.start_ms') >= ? AND json_extract(d.digest,'$.start_ms') < ?
                         AND NOT EXISTS(SELECT 1 FROM physical_trip_merges WHERE source_trip_id=d.trip_id)
                         AND NOT EXISTS(SELECT 1 FROM physical_trip_management WHERE trip_id=d.trip_id AND status='removed')
                       ORDER BY start_ms, d.trip_id LIMIT 60""", (device, start_ms, end_ms)).fetchall()
        except sqlite3.OperationalError:   # a database without trips or digests yet
            return []
        return [{'trip_id': r['trip_id'], 'start_ms': int(r['start_ms']), 'distance_km': r['km'], 'title': r['title']} for r in rows]

    # ---- what is sent -----------------------------------------------------------------------------------
    def trip_payload(self, device, trip_id):
        full = self.digests.digest(device, trip_id)
        digest = public_digest(full)
        end_ms = full['start_ms'] + int((full.get('duration_min') or 0) * 60000) if full.get('start_ms') else None
        insight = self.digests.insight(device, fuel_until_ms=end_ms)  # tank at the end of THIS trip, not the latest reading
        profile, fuel = insight['profile'], insight.get('fuel_level') or {}
        style = (insight['forecasts'].get('driving_style') or {})
        meteo = None
        if self.weather is not None and full.get('route'):
            meteo = self.weather.forecast(*full['route']['end'])  # where the car is now: the next trip starts there
        extra = {k: v for k, v in (('percorso_abituale', similar_routes(full, self.digests.digests(device))), ('meteo_arrivo', meteo)) if v}
        extra['coaching'] = public_coaching(build_coaching(full, self.digests.digests(device)))
        trophies = self.trip_trophies(device, trip_id)
        if trophies:
            extra['coppe_del_viaggio'] = trophies
        return {**extra, 'viaggio': digest, 'profilo': profile, 'previsioni': insight['forecasts'],
                'carburante_auto': {k: fuel[k] for k in ('litres', 'percent', 'range_km') if k in fuel},
                'note_dati': {'etichetta_viaggio': trip_label(digest),
                              'viaggi_nel_profilo': profile.get('trips', 0),
                              'punteggio_affidabile': style.get('score_reliable', digest['score'].get('model') == 'maneuver-score-1.1.0')}}

    def trip_trophies(self, device, trip_id):
        """The trophies won by this trip, as the model may read them (name, rule, tier; no ids). [] when unavailable."""
        if self.achievements is None:
            return []
        try:
            items = self.achievements.for_trip(device, trip_id)
        except Exception:  # noqa: BLE001 - the comment must not depend on the trophies
            log.warning('trophies of trip %s not available for the assistant', trip_id, exc_info=True)
            return []
        return [{'nome': i['name'], 'descrizione': i['description'], 'livello': i['tier']} for i in items[:6]]

    # ---- cache --------------------------------------------------------------------------------------------
    def cached(self, kind, subject):
        with self.storage._lock:
            row = self.storage.connection.execute(
                'SELECT * FROM ai_insights WHERE kind=? AND subject=? ORDER BY id DESC LIMIT 1', (kind, subject)).fetchone()
        return self._row(row, True) if row else None

    @staticmethod
    def _row(row, cached):
        return {'kind': row['kind'], 'subject': row['subject'], 'model': row['model'], 'created_at_ms': row['created_at_ms'],
                'output': json.loads(row['output']), 'cached': cached}

    def _store(self, kind, subject, input_hash, model, output):
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            c.execute('INSERT OR REPLACE INTO ai_insights(kind,subject,input_hash,model,created_at_ms,output) VALUES(?,?,?,?,?,?)',
                      (kind, subject, input_hash, model, self._clock(), json.dumps(output, ensure_ascii=False)))
            c.execute('DELETE FROM ai_insights WHERE id <= (SELECT MAX(id) FROM ai_insights) - ?', (MAX_ROWS,))

    # ---- generation -----------------------------------------------------------------------------------------
    def trip_report(self, device, trip_id, thinking=None, force=False, notify=None):
        """Cached by the hash of the data (`force` writes a new text); None when the assistant is off or every model failed."""
        if not self.enabled:
            return None
        subject = f'trip:{trip_id}'
        payload = self.trip_payload(device, trip_id)
        result = self._generate('trip_report', subject, payload, self.level() if thinking is None else thinking, force,
                                notify or (lambda *a, **k: None))
        if result and result['output'].get('title'):
            self.save_title(trip_id, result['output']['title'], 'ai')
        return result

    # ---- generation as a background job, with the real phase for the page (ADR-0112) -----------------------------
    def start_job(self, device, trip_id, force=False):
        """Start (or join) the generation of a trip's text and return at once: the page polls `job` for the phase."""
        with self._jobs_lock:
            job = self._jobs.get(trip_id)
            if job and job['state'] == 'running':
                return self._public_job(job)
            job = {'trip_id': trip_id, 'state': 'running', 'phase': 'queued', 'model': None, 'wait_s': None, 'until_ms': None,
                   'started_ms': self._clock(), 'finished_ms': None, 'step': 0, 'steps': len(self.chain()), 'insight': None, 'error': None}
            self._jobs[trip_id] = job
            for old in [k for k, v in self._jobs.items() if v['state'] != 'running' and self._clock() - (v['finished_ms'] or 0) > JOB_KEEP_S * 1000]:
                del self._jobs[old]
        threading.Thread(target=self._run_job, args=(device, trip_id, force, job), name='ai-report-job', daemon=True).start()
        return self._public_job(job)

    def job(self, trip_id):
        with self._jobs_lock:
            job = self._jobs.get(trip_id)
            return self._public_job(job) if job else None

    def _run_job(self, device, trip_id, force, job):
        def notify(phase, model=None, wait_s=None):
            job.update(phase=phase, model=model or job['model'], wait_s=wait_s, step=self._step(model or job['model']),
                       until_ms=self._clock() + int(wait_s * 1000) if wait_s else None)
        found, error = None, None
        try:
            found = self.trip_report(device, trip_id, force=force, notify=notify)
        except Exception as exc:  # noqa: BLE001 - the page must hear about it, not hang
            log.exception('assistant job for trip %s failed', trip_id)
            error = f'{type(exc).__name__}'
        job.update(state='done' if found else 'failed', phase='done' if found else 'failed', insight=found, wait_s=None, until_ms=None,
                   error=None if found else (error or self.last_error or 'nessuna risposta'), finished_ms=self._clock())

    def _public_job(self, job):
        end = job['finished_ms'] or self._clock()
        return {**{k: job[k] for k in ('trip_id', 'state', 'phase', 'model', 'wait_s', 'until_ms', 'insight', 'error', 'step', 'steps')},
                'elapsed_s': round((end - job['started_ms']) / 1000, 1)}

    def _step(self, model):
        """Position (1-based) of a model in the chain: the page shows «modello 2 di 4», since the wait has no fixed limit."""
        chain = self.chain()
        return chain.index(model) + 1 if model in chain else 0

    # ---- the trip's dynamic title (ADR-0111) ------------------------------------------------------------------
    def save_title(self, trip_id, title, source):
        """The model's title replaces an automatic one; an automatic one never replaces the model's. The user's own name always wins in the history."""
        try:
            with self.storage._lock, self.storage.connection:
                self.storage.connection.execute(
                    """INSERT INTO trip_titles(trip_id,title,source,created_at_ms) VALUES(?,?,?,?)
                       ON CONFLICT(trip_id) DO UPDATE SET title=excluded.title,source=excluded.source,created_at_ms=excluded.created_at_ms
                       WHERE excluded.source='ai' OR trip_titles.source='auto'""", (trip_id, title, source, self._clock()))
        except sqlite3.IntegrityError:  # the trip was merged or removed meanwhile
            log.info('no title saved for trip %s', trip_id)

    def ensure_title(self, device, trip_id):
        """A title without any model call: nobody should see «Viaggio 18» once the trip is finished."""
        with self.storage._lock:
            if self.storage.connection.execute('SELECT 1 FROM trip_titles WHERE trip_id=?', (trip_id,)).fetchone():
                return
        self.save_title(trip_id, auto_title(self.digests.digest(device, trip_id)), 'auto')

    def week_report(self, device, week, label, thinking=None, force=False):
        """The assistant's words for one finished week (cached by the hash of the numbers); None when the assistant is off or every model failed."""
        if not self.enabled:
            return None
        from backend.assistant.weekly_summary import public_week
        payload = {'settimana_del': label, **public_week(week)}
        return self._generate('week_report', f'week:{device}:{week["start_ms"]}', payload, self.level() if thinking is None else thinking, force,
                              spec=WEEK_SPEC)

    def plan_question(self, question, today, prompt, schema, clean):
        """«Chiedi ai tuoi dati» (WI-139): the model reads the question and returns a plan; it sees no data. One call, made to the model with
        the most requests a day (the questions must not eat the few of the large ones). The plan is kept in memory (bounded) for the day."""
        if not self.enabled:
            return None
        key = hashlib.sha256(json.dumps([question.lower(), today, prompt], ensure_ascii=False).encode()).hexdigest()
        with self._plans_lock:
            if key in self._plans:
                return self._plans[key]
        user, spec = f'Oggi è {today}.\nDomanda: {question}', {'prompt': prompt, 'schema': schema, 'clean': clean}
        order = sorted(self.config.models, key=lambda m: -self.config.limit(m)[1])
        with self._guard:
            for model in order:
                result = self._try_model(model, user, {'domanda': question}, '', spec=spec)
                if result == 'auth':
                    return None
                if result:
                    result = {**result, 'model': model}   # who read the question: shown with the answer
                    with self._plans_lock:
                        if len(self._plans) >= ASK_CACHE_MAX:
                            self._plans.pop(next(iter(self._plans)))
                        self._plans[key] = result
                    return result
        return None

    def test_model(self, model, choice=''):
        """Test mode: one tiny real call to `model` with the chosen reasoning level, to see whether it works. It uses the daily budget
        and is logged like any call, but never disables a model or changes the preferences. None when the assistant is off."""
        if not self.enabled:
            return None
        if model not in self.config.models:
            raise ValueError('unknown model')
        if choice not in THINKING_CHOICES:
            raise ValueError('thinking must be off, low, medium, high or empty')
        level = self.level(choice)
        result = {'model': model, 'thinking': level or None, 'ok': False, 'outcome': '', 'detail': '', 'latency_ms': None,
                  'input_tokens': None, 'output_tokens': None}
        with self._guard:
            reason, wait = self.budget.acquire(model, self._clock())
            if reason != 'ok':
                return {**result, 'outcome': reason}
            if wait:
                self._sleep(wait)
            started = time.monotonic()
            try:
                answer = self.client.generate(model, TEST_PROMPT, 'Test.', TEST_SCHEMA, level)
                outcome, detail = ('ok', '') if answer.get('ok') is True else ('rejected', 'risposta inattesa')
            except GeminiError as exc:
                outcome, detail = exc.kind, str(exc)
            self._record(model, outcome, started, detail)
        usage = getattr(self.client, 'last_usage', None) if outcome in ('ok', 'rejected') else None
        return {**result, 'ok': outcome == 'ok', 'outcome': outcome, 'detail': detail[:200],
                'latency_ms': round((time.monotonic() - started) * 1000), 'input_tokens': usage[0] if usage else None,
                'output_tokens': usage[1] if usage else None}

    def _generate(self, kind, subject, payload, thinking, force=False, notify=lambda *a, **k: None, spec=TRIP_SPEC):
        digest = hashlib.sha256(json.dumps({'prompt': PROMPT_VERSION if spec['version'] is None else spec['version'], 'data': payload}, sort_keys=True,
                                           ensure_ascii=False).encode()).hexdigest()
        with self.storage._lock:
            row = None if force else self.storage.connection.execute(
                'SELECT * FROM ai_insights WHERE kind=? AND subject=? AND input_hash=?', (kind, subject, digest)).fetchone()
        if row:
            return self._row(row, True)
        user = 'Dati (JSON):\n' + json.dumps(payload, ensure_ascii=False, sort_keys=True)
        notify('queued')
        with self._guard:  # one generation at a time: the free tier is a few calls a minute; no total time limit, every model is tried
            for position, model in enumerate(self.chain()):
                if position:
                    notify('fallback', model=model)
                result = self._try_model(model, user, payload, thinking, notify, spec)
                if result == 'auth':
                    return None
                if result:
                    notify('checking', model=model)
                    self._store(kind, subject, digest, model, result)
                    return {'kind': kind, 'subject': subject, 'model': model, 'created_at_ms': self._clock(),
                            'output': result, 'cached': False}
        return None

    def _try_model(self, model, user, payload, thinking, notify=lambda *a, **k: None, spec=TRIP_SPEC):
        """One attempt on one model (a 503/504 passes to the next at once). No time limit of ours: Google closes a slow call (gemini.SERVER_TIMEOUT_S)."""
        minute_waits = 0
        while True:
            now = self._clock()
            reason, wait = self.budget.acquire(model, now)
            if reason != 'ok':
                self.last_error = f'{model}: {reason}'
                return None
            if wait:
                notify('spacing', model=model, wait_s=wait)  # the free tier allows a few calls a minute: calls are spaced
                self._sleep(wait)
            notify('asking', model=model)
            use_thinking = '' if model in self._no_thinking else thinking
            started = time.monotonic()
            try:
                answer = self.client.generate(model, spec['prompt'], user, spec['schema'], use_thinking)
                result = spec['clean'](answer, payload)
                self._record(model, 'ok', started)
                return result
            except ValueError as exc:  # the answer broke the rules: another model may do better
                self.last_error = f'{model}: invalid answer ({exc})'
                self._record(model, 'rejected', started, str(exc))
                return None
            except GeminiError as exc:
                self.last_error = f'{model}: {exc}'
                self._record(model, exc.kind, started, str(exc))
                if exc.kind == 'thinking':
                    self._no_thinking.add(model)  # this model refuses the parameter: retry once without it
                    continue
                if exc.kind == 'minute':
                    if minute_waits:  # still limited after a wait: leave this model for now, but not for the whole day
                        return None
                    minute_waits += 1
                    wait = min(max(exc.retry_after, 15), 40)
                    notify('limit', model=model, wait_s=wait)
                    self._sleep(wait)
                    continue
                if exc.kind == 'quota':
                    self.budget.mark_exhausted(model, self._clock())
                elif exc.kind == 'gone':
                    self.budget.disable(model, str(exc), self._clock())
                elif exc.kind == 'auth':
                    log.warning('gemini rejected the key: %s', exc)
                    return 'auth'
                return None
