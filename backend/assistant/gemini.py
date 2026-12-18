"""Gemini API client and daily budget for the driving assistant (WI-132 phase 3, ADR-0107).

Free tier: a few requests per model per day, so every call is counted, spaced and capped, and a failure moves on to the next
model of the chain. Outbound HTTPS only through the `google-genai` SDK, optional: without WAVECAR_GEMINI_API_KEY the assistant is off and the
numeric reports of WI-131 are unchanged. The key never reaches logs, errors or the API.
"""
import json
import logging
import os
import re
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

log = logging.getLogger(__name__)

API_VERSION = 'v1beta'    # the SDK defaults to v1, where the newest models and thinking levels are not served
DEFAULT_MODELS = ('gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.1-flash-lite')
# (requests per minute, requests per day) read from the user's AI Studio panel on 2026-11-12. Unknown models get the strictest.
KNOWN_LIMITS = {
    'gemini-3.8-flash': (5, 20), 'gemini-3.6-flash': (5, 20), 'gemini-3.5-flash': (5, 20), 'gemini-3-flash-preview': (5, 20),
    'gemini-4-hydrogen': (5, 20),
    'gemini-3.1-flash-lite': (15, 500), 'gemini-3.5-flash-lite': (15, 500),
    'gemma-4-26b-a4b-it': (30, 14400), 'gemma-4-31b-it': (30, 14400),
}
DEFAULT_LIMIT = (5, 20)
BUDGET_SHARE = 0.8        # never spend more than 80 % of a model's daily requests
MAX_WAIT_S = 20           # spacing between two calls to the same model: longer than this and the next model is tried
# Google is the one that closes: the server deadline (X-Server-Timeout) is sent explicitly and our socket waits a minute more, so a
# slow model ends with Google's own 504 DEADLINE_EXCEEDED (next model), and TIMEOUT_S only frees a dead connection.
SERVER_TIMEOUT_S = 600
TIMEOUT_S = SERVER_TIMEOUT_S + 60
MAX_OUTPUT_TOKENS = 8192   # thinking counts here too: 2048 cut the answers of the newer models (finish reason MAX_TOKENS)
CALLS_KEEP_MS = 35 * 86_400_000   # the log of calls behind the dashboard is kept for a little more than the longest range
# range -> (length ms, bucket ms): the dashboard asks for one of these
STATS_RANGES = {'1h': (3_600_000, 300_000), '24h': (86_400_000, 3_600_000), '7d': (7 * 86_400_000, 21_600_000),
                '30d': (30 * 86_400_000, 86_400_000)}

SCHEMA = """
CREATE TABLE IF NOT EXISTS gemini_usage (
    day TEXT NOT NULL,
    model TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0,
    last_call_ms INTEGER NOT NULL DEFAULT 0,
    exhausted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, model)
);
CREATE TABLE IF NOT EXISTS gemini_disabled (
    model TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS gemini_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms INTEGER NOT NULL,
    model TEXT NOT NULL,
    outcome TEXT NOT NULL,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER,
    output_tokens INTEGER,
    detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_gemini_calls_at ON gemini_calls(at_ms);
"""


_ACRONYM = re.compile(r'^(?:\d+b|a\d+b|it)$', re.IGNORECASE)


def model_label(model):
    """«gemini-3.1-flash-lite» → «Gemini 3.1 Flash Lite»: la stessa regola di gui/wave/src/model-label.js (sito e Telegram uguali)."""
    if not isinstance(model, str) or not model.strip():
        return ''
    parts = [p for p in model.strip().split('-') if p]
    return ' '.join(p if re.fullmatch(r'[\d.]+', p) else p.upper() if _ACRONYM.match(p) else p[0].upper() + p[1:] for p in parts)


def assistant_header(model):
    """Intestazione dei testi dell'assistente su Telegram, con il modello che li ha scritti."""
    label = model_label(model)
    return '\U0001F916 Assistente' + (f' · {label}' if label else '')


class GeminiError(Exception):
    """`kind`: retry (transient), timeout (no answer in time: next model, not the same one again), quota (429, daily), minute (429, per-minute: wait, the day is not over), gone (404), auth (401/403), thinking (parameter refused), invalid (bad answer)."""

    def __init__(self, kind, message, retry_after=0):
        super().__init__(message)
        self.kind, self.retry_after = kind, retry_after


@dataclass(frozen=True)
class GeminiConfig:
    api_key: str = ''
    models: tuple = DEFAULT_MODELS
    thinking: str = 'medium'   # 'low' | 'medium' | 'high' | '' (off); refused parameters are dropped automatically
    limits: tuple = ()      # ((model, rpm, rpd), ...) overriding KNOWN_LIMITS

    @property
    def enabled(self):
        return bool(self.api_key and self.models)

    @classmethod
    def from_environment(cls, env=None):
        env = os.environ if env is None else env
        get = lambda name: (env.get(name) or '').strip()  # noqa: E731
        models = tuple(m.strip() for m in get('WAVECAR_GEMINI_MODELS').split(',') if m.strip()) or DEFAULT_MODELS
        limits = []
        for part in get('WAVECAR_GEMINI_LIMITS').split(','):  # model:rpm:rpd,model:rpm:rpd
            fields = part.strip().split(':')
            if len(fields) == 3 and fields[1].isdigit() and fields[2].isdigit() and int(fields[1]) and int(fields[2]):
                limits.append((fields[0], int(fields[1]), int(fields[2])))
        thinking = get('WAVECAR_GEMINI_THINKING').lower() if env.get('WAVECAR_GEMINI_THINKING') is not None else 'medium'
        return cls(get('WAVECAR_GEMINI_API_KEY'), models, thinking if thinking in ('', 'low', 'medium', 'high') else 'medium',
                   tuple(limits))

    def limit(self, model):
        for name, rpm, rpd in self.limits:
            if name == model:
                return rpm, rpd
        return KNOWN_LIMITS.get(model, DEFAULT_LIMIT)


# ---- client -------------------------------------------------------------------------------------
class GeminiClient:
    """Structured generations through the official `google-genai` SDK (imported lazily: without a key it is never needed)."""

    def __init__(self, config, sdk=None):
        self.config = config
        self._sdk = sdk
        self.last_usage = None  # (input tokens, output tokens incl. thinking) of the last answer, None when not reported

    def _client(self):
        if self._sdk is None:
            from google import genai
            from google.genai import types
            # One attempt only: retries and the move to the next model are decided here, against the daily budget.
            # Without the explicit header the SDK sends X-Server-Timeout = its own timeout, and the two deadlines race.
            options = types.HttpOptions(api_version=API_VERSION, timeout=TIMEOUT_S * 1000,
                                        headers={'X-Server-Timeout': str(SERVER_TIMEOUT_S)},
                                        retry_options=types.HttpRetryOptions(attempts=1))
            self._sdk = genai.Client(api_key=self.config.api_key, http_options=options)
        return self._sdk

    def _scrub(self, text):
        key = self.config.api_key
        return str(text).replace(key, '***') if key else str(text)

    def generate(self, model, system, user, schema, thinking=''):
        """One structured generation. Returns the parsed JSON object; raises GeminiError."""
        from google.genai import errors, types
        config = types.GenerateContentConfig(
            system_instruction=system, response_mime_type='application/json', response_schema=schema, temperature=0.4,
            max_output_tokens=MAX_OUTPUT_TOKENS,
            thinking_config=types.ThinkingConfig(thinking_level=thinking.upper()) if thinking else None)
        self.last_usage = None
        try:
            response = self._client().models.generate_content(model=model, contents=user, config=config)
        except errors.APIError as exc:
            self._raise_api(exc, thinking)
        except Exception as exc:  # network and timeout errors come from the SDK's HTTP layer
            if isinstance(exc, TimeoutError) or 'Timeout' in type(exc).__name__:
                raise GeminiError('timeout', f'no answer in {TIMEOUT_S} s') from None
            raise GeminiError('retry', f'{type(exc).__name__}: {self._scrub(exc)}'[:240]) from None
        usage = getattr(response, 'usage_metadata', None)
        if usage is not None:
            self.last_usage = (usage.prompt_token_count or 0, (usage.candidates_token_count or 0) + (usage.thoughts_token_count or 0))
        return self._parse(response)

    def _raise_api(self, exc, thinking):
        details = exc.details if isinstance(exc.details, dict) else {}
        detail = details.get('error', {}) if isinstance(details.get('error'), dict) else {}
        code = exc.code
        message = self._scrub(f'HTTP {code} {exc.message or ""}'.strip())[:240]
        if code == 429:
            extra = detail.get('details') or []
            ids = ' '.join(str(v.get('quotaId', '')) for d in extra if isinstance(d, dict)
                           for v in d.get('violations') or [] if isinstance(v, dict))
            delay = next((float(str(d['retryDelay']).rstrip('s')) for d in extra
                          if isinstance(d, dict) and str(d.get('retryDelay', '')).rstrip('s').replace('.', '', 1).isdigit()), 0)
            # Only a clearly per-minute violation is not the end of the day; anything unclear keeps the safe, old meaning.
            raise GeminiError('minute' if 'PerMinute' in ids and 'PerDay' not in ids else 'quota', message, delay) from None
        if code == 404:
            raise GeminiError('gone', message) from None
        if code in (401, 403):
            raise GeminiError('auth', message) from None
        if code == 400 and thinking and 'think' in message.lower():
            raise GeminiError('thinking', message) from None
        raise GeminiError('retry' if code >= 500 else 'invalid', message) from None

    def _parse(self, response):
        candidates = response.candidates or []
        if not candidates:
            reason = getattr(response.prompt_feedback, 'block_reason', None)
            raise GeminiError('invalid', 'no candidates' + (f' ({getattr(reason, "name", reason)})' if reason else ''))
        candidate = candidates[0]
        parts = (candidate.content.parts if candidate.content else None) or []
        text = ''.join(p.text or '' for p in parts if not p.thought)
        finish = getattr(candidate.finish_reason, 'name', candidate.finish_reason)
        if finish not in (None, 'STOP'):
            raise GeminiError('invalid', f'finish reason {finish}')
        try:
            value = json.loads(text)
        except ValueError:
            raise GeminiError('invalid', 'answer is not JSON') from None
        if not isinstance(value, dict):
            raise GeminiError('invalid', 'answer is not a JSON object')
        return value


# ---- time: the daily quota resets at midnight Pacific time [V] -------------------------------------------
def _nth_sunday(year, month, n):
    first = datetime(year, month, 1)
    return datetime(year, month, 1 + (6 - first.weekday()) % 7 + 7 * (n - 1))


def pacific_day(ms):
    utc = datetime.fromtimestamp(ms / 1000, timezone.utc).replace(tzinfo=None)
    start = _nth_sunday(utc.year, 3, 2).replace(hour=10)  # 02:00 PST
    end = _nth_sunday(utc.year, 11, 1).replace(hour=9)    # 02:00 PDT
    return (utc + timedelta(hours=-7 if start <= utc < end else -8)).date().isoformat()


def next_pacific_midnight_ms(ms):
    """UTC milliseconds of the next midnight Pacific time (the quota resets then [V])."""
    today = pacific_day(ms)
    local = datetime.fromisoformat(today) + timedelta(days=1)
    for offset in (-7, -8):
        candidate = int((local - timedelta(hours=offset)).replace(tzinfo=timezone.utc).timestamp() * 1000)
        if pacific_day(candidate) != today and pacific_day(candidate - 1) == today:
            return candidate
    return ms + 86_400_000


# ---- budget -----------------------------------------------------------------------------------------
class GeminiBudget:
    def __init__(self, storage, config):
        self.storage, self.config = storage, config
        with storage._lock:
            ready = storage.connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('gemini_usage','gemini_disabled','gemini_calls')").fetchone()[0] == 3
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    def acquire(self, model, now_ms):
        """Reserve one call. Returns ('ok', seconds to wait) or (reason, 0): disabled, exhausted, budget or busy."""
        rpm, rpd = self.config.limit(model)
        cap, gap_ms, day = max(1, int(rpd * BUDGET_SHARE)), int(60_000 / rpm * 1.15), pacific_day(now_ms)
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            if c.execute('SELECT 1 FROM gemini_disabled WHERE model=?', (model,)).fetchone():
                return 'disabled', 0
            row = c.execute('SELECT calls,last_call_ms,exhausted FROM gemini_usage WHERE day=? AND model=?', (day, model)).fetchone()
            calls, last, exhausted = (row['calls'], row['last_call_ms'], row['exhausted']) if row else (0, 0, 0)
            if exhausted:
                return 'exhausted', 0
            if calls >= cap:
                return 'budget', 0
            wait_ms = max(0, last + gap_ms - now_ms)
            if wait_ms > MAX_WAIT_S * 1000:
                return 'busy', 0
            c.execute("""INSERT INTO gemini_usage(day,model,calls,last_call_ms) VALUES(?,?,1,?)
                         ON CONFLICT(day,model) DO UPDATE SET calls=calls+1,last_call_ms=excluded.last_call_ms""",
                      (day, model, now_ms + wait_ms))
        return 'ok', wait_ms / 1000

    def mark_exhausted(self, model, now_ms):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                """INSERT INTO gemini_usage(day,model,calls,last_call_ms,exhausted) VALUES(?,?,0,?,1)
                   ON CONFLICT(day,model) DO UPDATE SET exhausted=1""", (pacific_day(now_ms), model, now_ms))

    def disable(self, model, reason, now_ms):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'INSERT OR REPLACE INTO gemini_disabled(model,reason,at_ms) VALUES(?,?,?)', (model, reason[:200], now_ms))
        log.warning('gemini model %s disabled: %s', model, reason)

    def record(self, model, now_ms, outcome, latency_ms=0, usage=None, detail=''):
        """One real call to Google, whatever its outcome (`ok`, `rejected` or a GeminiError kind): the log behind the dashboard."""
        tokens_in, tokens_out = usage if usage else (None, None)
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            c.execute('INSERT INTO gemini_calls(at_ms,model,outcome,latency_ms,input_tokens,output_tokens,detail) VALUES(?,?,?,?,?,?,?)',
                      (now_ms, model, outcome, max(0, int(latency_ms)), tokens_in, tokens_out, str(detail)[:200]))
            c.execute('DELETE FROM gemini_calls WHERE at_ms<?', (now_ms - CALLS_KEEP_MS,))

    def stats(self, span, now_ms, model=''):
        """Requests, successes, errors by kind, tokens and latency over time, like the usage page of AI Studio."""
        span = span if span in STATS_RANGES else '24h'
        length, bucket = STATS_RANGES[span]
        end = (now_ms // bucket + 1) * bucket
        start = end - length
        with self.storage._lock:
            rows = self.storage.connection.execute(
                'SELECT * FROM gemini_calls WHERE at_ms>=? AND at_ms<? AND (?=\'\' OR model=?) ORDER BY at_ms',
                (start, end, model, model)).fetchall()
        models = [m for m in self.config.models] + sorted({r['model'] for r in rows} - set(self.config.models))
        series = [{'t': start + i * bucket, 'requests': 0, 'ok': 0, 'errors': 0, 'latency_ms': None, 'by_model': {},
                   'by_error': {}, '_lat': []} for i in range(length // bucket)]
        totals = {'requests': 0, 'ok': 0, 'errors': 0, 'input_tokens': 0, 'output_tokens': 0}
        by_model, by_error, latencies = {}, {}, []
        for r in rows:
            point = series[(r['at_ms'] - start) // bucket]
            ok = r['outcome'] == 'ok'
            tin, tout = r['input_tokens'] or 0, r['output_tokens'] or 0
            entry = point['by_model'].setdefault(r['model'], {'requests': 0, 'input_tokens': 0, 'output_tokens': 0})
            entry['requests'] += 1
            entry['input_tokens'] += tin
            entry['output_tokens'] += tout
            point['requests'] += 1
            totals['requests'] += 1
            totals['input_tokens'] += tin
            totals['output_tokens'] += tout
            summary = by_model.setdefault(r['model'], {'model': r['model'], 'requests': 0, 'ok': 0, 'errors': 0,
                                                       'input_tokens': 0, 'output_tokens': 0, '_lat': []})
            summary['requests'] += 1
            summary['input_tokens'] += tin
            summary['output_tokens'] += tout
            if ok:
                point['ok'] += 1
                totals['ok'] += 1
                summary['ok'] += 1
                point['_lat'].append(r['latency_ms'])
                summary['_lat'].append(r['latency_ms'])
                latencies.append(r['latency_ms'])
            else:
                point['errors'] += 1
                totals['errors'] += 1
                summary['errors'] += 1
                point['by_error'][r['outcome']] = point['by_error'].get(r['outcome'], 0) + 1
                by_error[r['outcome']] = by_error.get(r['outcome'], 0) + 1
        mean = lambda values: round(sum(values) / len(values)) if values else None  # noqa: E731
        for point in series:
            point['latency_ms'] = mean(point.pop('_lat'))
        for summary in by_model.values():
            summary['avg_latency_ms'] = mean(summary.pop('_lat'))
        totals['success_rate'] = round(totals['ok'] / totals['requests'], 4) if totals['requests'] else None
        totals['avg_latency_ms'] = mean(latencies)
        failures = [{'at_ms': r['at_ms'], 'model': r['model'], 'outcome': r['outcome'], 'detail': r['detail']}
                    for r in reversed(rows) if r['outcome'] != 'ok'][:8]
        return {'range': span, 'from_ms': start, 'to_ms': end, 'bucket_ms': bucket, 'model': model or None, 'models': models,
                'totals': totals, 'by_model': [by_model[m] for m in models if m in by_model], 'errors_by_kind': by_error,
                'series': series, 'recent_errors': failures}

    def history(self, days=7):
        """Calls per day and model, most recent first."""
        with self.storage._lock:
            rows = self.storage.connection.execute(
                'SELECT day,model,calls,exhausted FROM gemini_usage ORDER BY day DESC, model LIMIT ?', (days * 8,)).fetchall()
        by_day = {}
        for row in rows:
            by_day.setdefault(row['day'], []).append({'model': row['model'], 'calls': row['calls'], 'exhausted': bool(row['exhausted'])})
        return [{'day': day, 'models': models, 'calls': sum(m['calls'] for m in models)} for day, models in list(by_day.items())[:days]]

    def usage(self, now_ms):
        day = pacific_day(now_ms)
        with self.storage._lock:
            rows = {r['model']: r for r in self.storage.connection.execute('SELECT * FROM gemini_usage WHERE day=?', (day,))}
            disabled = {r['model']: r['reason'] for r in self.storage.connection.execute('SELECT * FROM gemini_disabled')}
        items = []
        for model in self.config.models:
            rpm, rpd = self.config.limit(model)
            row = rows.get(model)
            items.append({'model': model, 'calls_today': row['calls'] if row else 0, 'daily_cap': max(1, int(rpd * BUDGET_SHARE)),
                          'daily_limit': rpd, 'per_minute': rpm, 'exhausted': bool(row and row['exhausted']),
                          'disabled': disabled.get(model)})
        return {'day_pacific': day, 'models': items}
