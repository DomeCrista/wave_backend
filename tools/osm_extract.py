"""Builds the OSM road cells served by /osm/roads (WI-130) from a Geofabrik PBF extract.

Example (a Geofabrik extract and the box of the area you drive in):
  .venv\\Scripts\\python.exe -B tools/osm_extract.py osm/region-latest.osm.pbf --bbox 7.5,44.9,7.9,45.2 --name "My area" --out osm/roads.sqlite3
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.maps.osm_roads import extract  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('pbf')
    parser.add_argument('--out', default='osm/roads.sqlite3')
    parser.add_argument('--bbox', required=True, help='west,south,east,north in degrees: a box, not an administrative border')
    parser.add_argument('--name', default='Local extract')
    args = parser.parse_args()
    bbox = tuple(float(v) for v in args.bbox.split(','))
    if len(bbox) != 4 or not (bbox[0] < bbox[2] and bbox[1] < bbox[3]):
        parser.error('--bbox needs west,south,east,north with west < east and south < north')
    info = extract(args.pbf, bbox, args.out, name=args.name)
    print({k: info[k] for k in ('name', 'cells', 'ways', 'stored_cells', 'osm_timestamp')})


if __name__ == '__main__':
    main()
