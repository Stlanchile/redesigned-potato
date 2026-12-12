"""Import one local sensor export into the configured mock evidence store."""
import argparse
import json
from pathlib import Path

from evidence_store import EvidenceStore
from roadwatch_config import load
from .contracts import MAX_BYTES
from .store import SensorStore, UNAVAILABLE


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    command = parser.add_subparsers(required=True)
    command.add_parser('import').add_argument('batch', type=Path)
    args = parser.parse_args()
    settings = load()
    if not settings['sensors.enabled']:
        parser.error('sensors.enabled is false')
    try:
        if not args.batch.is_file():
            raise ValueError()
        with args.batch.open('rb') as stream:
            raw = stream.read(MAX_BYTES + 1)
        store = SensorStore(EvidenceStore(settings['evidence.data_dir']))
        digest, created = store.import_bytes(raw)
    except UNAVAILABLE:
        parser.error('cannot import sensor batch, check v1 format, identity and original evidence')
    print(json.dumps(dict(sha256=digest, imported=created)))


if __name__ == '__main__':
    main()
