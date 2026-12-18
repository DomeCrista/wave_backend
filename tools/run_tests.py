#!/usr/bin/env python
"""Selective test runner (WI-174). Standard library only.

    python tools/run_tests.py --changed [BASE]   tests relevant to the files changed since BASE (default origin/develop)
    python tools/run_tests.py --all              whole Python suite + Node unit tests
    python tools/run_tests.py --smoke NAME...    browser smokes only (e.g. next_browser share_browser); never run by default
    python tools/run_tests.py --changed --dry-run   print the selection without running

Selection: a changed `backend/<pkg>/<mod>.py` selects the Python test modules that mention `backend.<pkg>.<mod>`
(one import level, not transitive); wide files (backend/core/, backend/web/api.py, backend/ingest/service.py, dbc/,
proto/, test/support, test/data) select the whole Python suite. A changed file under backend/static or gui/wave/src
selects the Node unit tests whose text mentions its path or file name. A changed test file selects itself.
"""
import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEST_DIR = ROOT / 'test'
FRONT_DIR = TEST_DIR / 'frontend'
WIDE_PREFIXES = ('backend/core/', 'backend/generated/', 'dbc/', 'proto/', 'test/support/', 'test/data/')
WIDE_FILES = ('backend/web/api.py', 'backend/ingest/service.py', 'backend/main.py', 'backend/__init__.py')
NODE_WIDE = ('test/frontend/harness.cjs',)


def python_tests():
    return sorted(TEST_DIR.glob('test_*.py'))


def node_tests():
    return sorted(FRONT_DIR.glob('*.test.cjs'))


def read(path):
    return path.read_text(encoding='utf-8', errors='replace')


def module_name(rel):
    """`backend/costs/refuels.py` -> `backend.costs.refuels`; packages `__init__` -> the package."""
    parts = rel[:-3].split('/')
    if parts[-1] == '__init__':
        parts = parts[:-1]
    return '.'.join(parts)


def select(changed, py_tests=None, js_tests=None, reader=read):
    """Map changed repository paths (posix, relative) to ({python modules: reason}, {node files: reason})."""
    py_tests = python_tests() if py_tests is None else py_tests
    js_tests = node_tests() if js_tests is None else js_tests
    py, js = {}, {}
    texts = {}

    def text(path):
        if path not in texts:
            texts[path] = reader(path)
        return texts[path]

    def add_py(path, why):
        py.setdefault(path, why)

    def add_js(path, why):
        js.setdefault(path, why)

    for rel in changed:
        if rel.startswith('deprecated/'):
            continue
        name = rel.rsplit('/', 1)[-1]
        if rel.startswith('test/') and name.startswith('test_') and name.endswith('.py'):
            add_py(TEST_DIR / name, f'modificato {rel}')
        elif rel.endswith('.test.cjs') and rel.startswith('test/frontend/'):
            add_js(FRONT_DIR / name, f'modificato {rel}')
        elif rel in NODE_WIDE:
            for t in js_tests:
                add_js(t, f'{rel} (comune a tutti i test Node)')
        elif rel.startswith(WIDE_PREFIXES) or rel in WIDE_FILES:
            for t in py_tests:
                add_py(t, f'{rel} (file ad ampio impatto: suite Python completa)')
        elif rel.startswith('backend/') and rel.endswith('.py'):
            mod = module_name(rel)
            pkg, _, leaf = mod.rpartition('.')
            pattern = re.compile(r'\b' + re.escape(mod) + r'\b|from\s+' + re.escape(pkg) + r'\s+import[^\n]*\b' + re.escape(leaf) + r'\b')
            for t in py_tests:
                if pattern.search(text(t)):
                    add_py(t, f'importa {mod}')
        if rel.startswith(('backend/static/', 'gui/wave/src/', 'gui/wave/')) or rel.endswith('.js'):
            for t in js_tests:
                body = text(t)
                if rel in body or ('/' + name) in body or ("'" + name + "'") in body:
                    add_js(t, f'carica {name}')
    return py, js


def git_lines(*args):
    out = subprocess.run(['git', *args], cwd=ROOT, capture_output=True, text=True, check=False)
    if out.returncode != 0:
        raise SystemExit(f'git {" ".join(args)} fallito: {out.stderr.strip()}')
    return [line.strip().replace('\\', '/') for line in out.stdout.splitlines() if line.strip()]


def changed_files(base):
    files = set(git_lines('diff', '--name-only', f'{base}...HEAD'))
    files |= set(git_lines('diff', '--name-only', 'HEAD'))                 # staged + unstaged
    files |= set(git_lines('ls-files', '--others', '--exclude-standard'))  # new, untracked
    return sorted(files)


def run(cmd, label, env=None):
    print(f'\n$ {label}', flush=True)
    return subprocess.run(cmd, cwd=ROOT, env=env).returncode


def run_python(selection):
    modules = [p.stem for p in selection]   # like `discover -s test`: test/ is the top-level directory (a package called `test` would clash with the stdlib)
    env = dict(os.environ, PYTHONPATH=os.pathsep.join([str(TEST_DIR), str(ROOT), os.environ.get('PYTHONPATH', '')]))
    return run([sys.executable, '-B', '-m', 'unittest', *modules], f'python -B -m unittest ({len(modules)} moduli)', env)


def run_python_all():
    return run([sys.executable, '-B', '-m', 'unittest', 'discover', '-s', 'test', '-p', 'test_*.py'], 'python -B -m unittest discover')


def run_node(selection):
    files = [str(p.relative_to(ROOT)) for p in selection]
    return run(['node', '--test', *files], f'node --test ({len(files)} file)')


def run_smoke(names):
    code = 0
    for name in names:
        candidates = [FRONT_DIR / name, FRONT_DIR / (name + '.cjs'), FRONT_DIR / (name + '.py')]
        path = next((c for c in candidates if c.is_file()), None)
        if path is None:
            print(f'smoke sconosciuto: {name} (disponibili: {", ".join(sorted(p.stem for p in FRONT_DIR.glob("*_browser.*")))})')
            code = code or 2
            continue
        cmd = ['node', str(path)] if path.suffix == '.cjs' else [sys.executable, str(path)]
        code = run(cmd, f'smoke {path.name}') or code
    return code


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    group = ap.add_mutually_exclusive_group(required=True)
    group.add_argument('--changed', nargs='?', const='origin/develop', metavar='BASE')
    group.add_argument('--all', action='store_true')
    group.add_argument('--smoke', nargs='+', metavar='NAME')
    ap.add_argument('--dry-run', action='store_true', help='mostra la selezione senza eseguire')
    args = ap.parse_args(argv)

    if args.smoke:
        return run_smoke(args.smoke)
    if args.all:
        if args.dry_run:
            print('--all: suite Python completa + test Node unit')
            return 0
        return run_python_all() or run_node(node_tests())

    files = changed_files(args.changed)
    py, js = select(files)
    print(f'{len(files)} file cambiati rispetto a {args.changed}')
    for path, why in sorted(py.items()):
        print(f'  py   {path.name}: {why}')
    for path, why in sorted(js.items()):
        print(f'  node {path.name}: {why}')
    if not py and not js:
        print('Nessun test pertinente: niente da lanciare (usa --all prima della PR).')
        return 0
    if args.dry_run:
        return 0
    code = 0
    if py:
        code = run_python(sorted(py)) or code
    if js:
        code = run_node(sorted(js)) or code
    print('\nESITO:', 'OK' if code == 0 else 'FALLITO')
    return 1 if code else 0


if __name__ == '__main__':
    sys.exit(main())
