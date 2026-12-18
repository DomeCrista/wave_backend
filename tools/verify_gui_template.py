"""Prepare an isolated CoolAdmin build or verify its generated output (GUI-001)."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]


def matches(path, row):
    data = path.read_bytes()
    return (hashlib.sha256(data).hexdigest() == row["sha256"]
            or ("sha256_lf" in row and hashlib.sha256(
                data.replace(b"\r\n", b"\n")).hexdigest() == row["sha256_lf"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "check"))
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    target = args.directory.resolve()
    temporary = (ROOT / ".tmp").resolve()
    if temporary not in target.parents:
        parser.error("The build directory must be inside the project's .tmp directory")
    manifest = json.loads((ROOT / "docs/gui/template-manifest.json").read_text())
    original = ROOT / "cooladmin"
    source = ROOT / "gui/cooladmin-upstream"
    for row in manifest["files"]:
        path = original / row["path"]
        if not matches(path, row):
            raise SystemExit(f"Original template changed: {row['path']}")
    for row in manifest["source_files"]:
        if not matches(source / row["path"], row):
            raise SystemExit(f"Recovered source changed: {row['path']}")
    if args.action == "prepare":
        if target.exists():
            parser.error("Use a new directory; existing builds are never overwritten")
        shutil.copytree(original, target)
        for entry in source.iterdir():
            if entry.name == "node_modules":
                continue
            if entry.is_dir():
                shutil.copytree(entry, target / entry.name)
            else:
                shutil.copy2(entry, target / entry.name)
        print(f"Prepared isolated build: {target}")
    else:
        generated = [r for r in manifest["files"]
                     if r["path"].endswith(".html")
                     or r["path"] in ("css/theme.css", "css/app.css")]
        failures = []
        for row in generated:
            path = row["path"]
            rebuilt = target / path
            if not rebuilt.is_file() or rebuilt.read_bytes().replace(b"\r\n", b"\n") != (
                original / path).read_bytes().replace(b"\r\n", b"\n"):
                failures.append(path)
        if failures:
            raise SystemExit("Generated output differs: " + ", ".join(failures))
        print(f"PASS: {len(generated)} generated outputs match (LF normalized); "
              f"{len(manifest['files'])} original files and "
              f"{len(manifest['source_files'])} recovered files unchanged")


if __name__ == "__main__":
    main()
