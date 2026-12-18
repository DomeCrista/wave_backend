"""Versione del backend e release notes (WI-143).

La versione è la prima voce di `releases.json` (la più recente): un solo posto da aggiornare a ogni rilascio. Il build id (sha del commit)
arriva dall'immagine Docker nella variabile d'ambiente WAVE_BUILD. A ogni avvio con una versione nuova `SystemEvents.check_release`
manda le note su Telegram, comprese quelle delle versioni saltate.
"""
import json
import os
import re
from pathlib import Path
from backend.core.paths import BACKEND_DIR

RELEASES_FILE = BACKEND_DIR / 'releases.json'
SEMVER = re.compile(r'^\d+\.\d+\.\d+$')
MAX_TELEGRAM_CHARS = 3500


def load_releases(path=RELEASES_FILE):
    """Releases newest first: [{'version', 'date', 'notes': [...]}]; an unreadable file means no versioning, never a crash."""
    try:
        releases = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return []
    valid = [r for r in releases if isinstance(r, dict) and SEMVER.match(str(r.get('version', ''))) and isinstance(r.get('notes'), list)]
    return valid


RELEASES = load_releases()
VERSION = RELEASES[0]['version'] if RELEASES else '0.0.0'
BUILD = re.sub(r'[^0-9a-fA-F]', '', os.environ.get('WAVE_BUILD', ''))[:7]


def version_label():
    return f'{VERSION} ({BUILD})' if BUILD else VERSION


def releases_since(last, releases=None):
    """The releases newer than `last` (newest first). Unknown or missing `last` (first run, or a version that is no longer listed):
    only the current one, because the history before it is not news."""
    releases = RELEASES if releases is None else releases
    if not releases:
        return []
    versions = [r['version'] for r in releases]
    if last not in versions:
        return releases[:1]
    return releases[:versions.index(last)]


def release_message(releases, last=None, build=None):
    """Telegram text: current version, then what changed since the previous one, oldest change last."""
    if not releases:
        return None
    current = releases[0]
    head = f"Versione {current['version']}" + (f' (build {build})' if build else '') + f" · {current.get('date', '')}".rstrip(' ·')
    lines = [head]
    if last and last != current['version']:
        lines.append(f'Cosa è cambiato rispetto alla {last}:')
    else:
        lines.append('Novità:')
    for release in releases:
        if len(releases) > 1:
            lines.append(f"\n{release['version']}")
        lines.extend(f'• {note}' for note in release['notes'])
    text = '\n'.join(lines)
    return text if len(text) <= MAX_TELEGRAM_CHARS else text[:MAX_TELEGRAM_CHARS - 1].rstrip() + '…'
