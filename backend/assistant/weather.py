"""Weather for the driving assistant (WI-132, ADR-0110): Open-Meteo, no key, outbound HTTPS only, stdlib only, optional.

The backend asks for the forecast of the arrival area (coordinates already rounded to ~1 km) and hands the model a short Italian
summary: the model never sees a raw forecast and never has to guess the weather. Any failure returns None: the assistant still writes.
"""
import json
import logging
import os
import threading
import time
import urllib.parse
from datetime import datetime, timezone
import urllib.request

log = logging.getLogger(__name__)

API = 'https://api.open-meteo.com/v1/forecast'
ARCHIVE_API = 'https://archive-api.open-meteo.com/v1/archive'
TIMEOUT_S = 6
CACHE_S = 1800
HOURS_AHEAD = 12

# WMO weather codes -> (severity, Italian label); the worst code of the next hours is the one reported.
CODES = {0: (0, 'sereno'), 1: (0, 'poco nuvoloso'), 2: (1, 'nuvoloso'), 3: (1, 'coperto'), 45: (3, 'nebbia'), 48: (4, 'nebbia con brina'),
         51: (2, 'pioggerella'), 53: (2, 'pioggerella'), 55: (3, 'pioggerella intensa'), 56: (5, 'pioggerella gelata'),
         57: (5, 'pioggerella gelata'), 61: (3, 'pioggia debole'), 63: (4, 'pioggia'), 65: (5, 'pioggia forte'),
         66: (6, 'pioggia gelata'), 67: (6, 'pioggia gelata'), 71: (4, 'neve debole'), 73: (5, 'neve'), 75: (6, 'neve forte'),
         77: (4, 'nevischio'), 80: (3, 'rovesci'), 81: (4, 'rovesci'), 82: (5, 'rovesci forti'), 85: (5, 'rovesci di neve'),
         86: (6, 'rovesci di neve forti'), 95: (6, 'temporale'), 96: (7, 'temporale con grandine'), 99: (7, 'temporale con grandine')}


def sky(code):
    return CODES.get(code, (0, 'variabile'))


# Scene of the «Auto» card (WI-147, ADR-0133): the weather now where the car was last seen, as the 3D scene draws it.
CURRENT_CACHE_S = 900
WET_AFTER_MM = .2     # rain of the last 3 hours that still leaves the asphalt wet [D]


def scene_kind(code):
    """WMO code -> what the scene draws: clear, partly, cloudy, overcast, fog, drizzle, rain, storm, snow."""
    if code in (0,):
        return 'clear'
    if code == 1:
        return 'partly'
    if code == 2:
        return 'cloudy'
    if code == 3:
        return 'overcast'
    if code in (45, 48):
        return 'fog'
    if code in (51, 53, 55, 56, 57):
        return 'drizzle'
    if code in (61, 63, 65, 66, 67, 80, 81, 82):
        return 'rain'
    if code in (71, 73, 75, 77, 85, 86):
        return 'snow'
    if code in (95, 96, 99):
        return 'storm'
    return 'cloudy'


# Weather at a past hour (scene of the Replay, GUI-082): the forecast API keeps about three months of past hours, older ones come from the archive.
HOUR_MS = 3_600_000
FORECAST_PAST_DAYS = 85
PAST_CACHE_S = 30 * 86400     # an hour long gone does not change
RECENT_CACHE_S = 3 * 3600     # the last two days may still be revised [D]
HOURLY_SCENE = 'temperature_2m,weather_code,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day'


def iso_hour(ms):
    """Milliseconds (UTC) -> Open-Meteo hour 'YYYY-MM-DDTHH:00' (GMT)."""
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime('%Y-%m-%dT%H:00')


# Strength of rain and snow from the code: light, moderate, heavy (0..1).
INTENSITY = {51: .2, 53: .3, 55: .45, 56: .3, 57: .45, 61: .4, 63: .65, 65: 1, 66: .5, 67: .9, 80: .45, 81: .7, 82: 1,
             71: .35, 73: .6, 75: 1, 77: .3, 85: .5, 86: .9, 95: .85, 96: 1, 99: 1}


def gust_kmh(wind_kmh, gust):
    """Gusts in km/h, never below the mean wind (GUI-101); None when Open-Meteo gives none (the scene then guesses 1.5 times the mean)."""
    if not isinstance(gust, (int, float)) or isinstance(gust, bool):
        return None
    return max(wind_kmh, round(float(gust)))


def summarise_current(data):
    """Open-Meteo answer (current + last hours of precipitation) -> the scene's weather; None when the answer is not what we expect."""
    try:
        current = data['current']
        code = int(current['weather_code'])
        past = [p for p in (data.get('hourly') or {}).get('precipitation', []) if isinstance(p, (int, float))]
        recent = round(sum(past), 1)
        kind = scene_kind(code)
        precip = float(current.get('precipitation') or 0)
        return {'code': code, 'label': sky(code)[1], 'kind': kind, 'intensity': INTENSITY.get(code, 0),
                'cloud_cover': round(float(current.get('cloud_cover') or 0)),
                'precipitation_mm': round(precip, 1), 'recent_precipitation_mm': recent,
                'wet': kind in ('drizzle', 'rain', 'storm') or precip > 0 or recent >= WET_AFTER_MM,
                'wind_kmh': round(float(current.get('wind_speed_10m') or 0)), 'wind_dir_deg': round(float(current.get('wind_direction_10m') or 0)),
                'gust_kmh': gust_kmh(round(float(current.get('wind_speed_10m') or 0)), current.get('wind_gusts_10m')),
                'is_day': bool(current.get('is_day', 1)), 'temperature_c': round(float(current['temperature_2m']), 1),
                'observed_at': str(current.get('time', ''))}
    except (KeyError, ValueError, TypeError):
        return None


def summarise_hour(data, hour):
    """Open-Meteo hourly answer -> the scene's weather at `hour` (GMT), with the rain of the three hours before; None if missing."""
    try:
        hourly = data['hourly']
        i = hourly['time'].index(hour)
        def value(name, default=0):
            column = hourly.get(name) or []
            return column[i] if i < len(column) and column[i] is not None else default
        if hourly['weather_code'][i] is None:
            return None
        code = int(hourly['weather_code'][i])
        precip = float(value('precipitation'))
        recent = round(sum(p for p in hourly['precipitation'][max(0, i - 3):i] if isinstance(p, (int, float))), 1)
        kind = scene_kind(code)
        return {'code': code, 'label': sky(code)[1], 'kind': kind, 'intensity': INTENSITY.get(code, 0),
                'cloud_cover': round(float(value('cloud_cover'))), 'precipitation_mm': round(precip, 1), 'recent_precipitation_mm': recent,
                'wet': kind in ('drizzle', 'rain', 'storm') or precip > 0 or recent >= WET_AFTER_MM,
                'wind_kmh': round(float(value('wind_speed_10m'))), 'wind_dir_deg': round(float(value('wind_direction_10m'))),
                'gust_kmh': gust_kmh(round(float(value('wind_speed_10m'))), value('wind_gusts_10m', None)),
                'is_day': bool(value('is_day', 1)), 'temperature_c': round(float(value('temperature_2m')), 1), 'observed_at': hour}
    except (KeyError, ValueError, TypeError, IndexError):
        return None


def summarise(data, now_hour=None):
    """Open-Meteo answer -> the small dict the model receives; None when the answer is not what we expect."""
    try:
        current, hourly = data['current'], data['hourly']
        times = hourly['time']
        start = times.index(current['time'][:13] + ':00') if now_hour is None else now_hour
        window = slice(start, start + HOURS_AHEAD)
        temps = [t for t in hourly['temperature_2m'][window] if t is not None]
        rain = [p for p in hourly['precipitation_probability'][window] if p is not None]
        codes = [c for c in hourly['weather_code'][window] if c is not None]
        worst = max(codes, key=lambda c: sky(c)[0]) if codes else current['weather_code']
        return {'adesso': {'temperatura_c': round(current['temperature_2m']), 'cielo': sky(current['weather_code'])[1],
                           'vento_kmh': round(current['wind_speed_10m'])},
                'prossime_12_ore': {'temperatura_min_c': round(min(temps)) if temps else None,
                                    'temperatura_max_c': round(max(temps)) if temps else None,
                                    'probabilita_pioggia_max_percento': round(max(rain)) if rain else None,
                                    'condizione_peggiore': sky(worst)[1]}}
    except (KeyError, ValueError, TypeError, IndexError):
        return None


class Weather:
    def __init__(self, enabled=True, opener=None, clock=time.time):
        self.enabled, self._open, self._clock, self._cache = enabled, opener or urllib.request.urlopen, clock, {}
        self._lock = threading.Lock()   # HTTP threads (the «Auto» card) and the assistant share the cache

    @classmethod
    def from_environment(cls, env=None):
        env = os.environ if env is None else env
        return cls((env.get('WAVECAR_WEATHER') or '1').strip().lower() not in ('0', 'off', 'false', 'no'))

    def forecast(self, latitude, longitude):
        if not self.enabled:
            return None
        key = (round(latitude, 2), round(longitude, 2))
        hit = self._cache.get(key)
        if hit and self._clock() - hit[0] < CACHE_S:
            return hit[1]
        query = urllib.parse.urlencode({
            'latitude': key[0], 'longitude': key[1], 'timezone': 'auto', 'forecast_days': 2,
            'current': 'temperature_2m,weather_code,wind_speed_10m',
            'hourly': 'temperature_2m,precipitation_probability,weather_code'})
        try:
            with self._open(urllib.request.Request(f'{API}?{query}', headers={'User-Agent': 'wave-backend'}), timeout=TIMEOUT_S) as response:
                result = summarise(json.loads(response.read()))
        except Exception as exc:  # noqa: BLE001 - weather is a bonus: any failure just leaves it out
            log.warning('weather unavailable (%s)', type(exc).__name__)
            return None
        if result:
            self._remember(key, result)
        return result

    def _remember(self, key, result):
        with self._lock:
            self._cache[key] = (self._clock(), result)
            while len(self._cache) > 96:
                self._cache.pop(next(iter(self._cache)))

    def current(self, latitude, longitude):
        """The weather now (scene of the «Auto» card): cached 15 min per ~1 km area; None when switched off or unavailable."""
        if not self.enabled:
            return None
        key = ('now', round(latitude, 2), round(longitude, 2))
        hit = self._cache.get(key)
        if hit and self._clock() - hit[0] < CURRENT_CACHE_S:
            return hit[1]
        query = urllib.parse.urlencode({
            'latitude': key[1], 'longitude': key[2], 'timezone': 'auto', 'past_hours': 3, 'forecast_hours': 1,
            'current': 'temperature_2m,weather_code,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day',
            'hourly': 'precipitation'})
        try:
            with self._open(urllib.request.Request(f'{API}?{query}', headers={'User-Agent': 'wave-backend'}), timeout=TIMEOUT_S) as response:
                result = summarise_current(json.loads(response.read()))
        except Exception as exc:  # noqa: BLE001 - the scene simply keeps a clear sky
            log.warning('current weather unavailable (%s)', type(exc).__name__)
            return None
        if result:
            self._remember(key, result)
        return result

    def at(self, latitude, longitude, at_ms):
        """The weather at the hour of at_ms (scene of the Replay, GUI-082): same shape as current(), cached per ~1 km area and hour;
        None in the future, when switched off or unavailable."""
        if not self.enabled:
            return None
        now_ms = self._clock() * 1000
        if at_ms > now_ms + 60_000:
            return None
        hour_ms = int(at_ms) // HOUR_MS * HOUR_MS
        key = ('at', round(latitude, 2), round(longitude, 2), hour_ms)
        age_s = (now_ms - hour_ms) / 1000
        hit = self._cache.get(key)
        if hit and self._clock() - hit[0] < (PAST_CACHE_S if age_s > 2 * 86400 else RECENT_CACHE_S):
            return hit[1]
        hour, start = iso_hour(hour_ms), iso_hour(hour_ms - 3 * HOUR_MS)
        base = {'latitude': key[1], 'longitude': key[2], 'timezone': 'GMT', 'hourly': HOURLY_SCENE}
        if age_s <= FORECAST_PAST_DAYS * 86400:
            url = f"{API}?{urllib.parse.urlencode({**base, 'start_hour': start, 'end_hour': hour})}"
        else:
            url = f"{ARCHIVE_API}?{urllib.parse.urlencode({**base, 'start_date': start[:10], 'end_date': hour[:10]})}"
        try:
            with self._open(urllib.request.Request(url, headers={'User-Agent': 'wave-backend'}), timeout=TIMEOUT_S) as response:
                result = summarise_hour(json.loads(response.read()), hour)
        except Exception as exc:  # noqa: BLE001 - the scene simply keeps a clear sky
            log.warning('past weather unavailable (%s)', type(exc).__name__)
            return None
        if result:
            self._remember(key, result)
        return result
