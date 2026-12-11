"""Seed, index, and search the RoadWatch RAG database."""

import argparse
import json
import sqlite3
from pathlib import Path

from .embeddings import RagError
from .store import RagStore


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('seed', help='Store the bundled knowledge corpus')
    commands.add_parser('index', help='Build the index for the configured embedding model')
    reviewed = commands.add_parser('import-reviewed', help='Register a reviewed engineering document')
    reviewed.add_argument('file', type=Path)
    reviewed.add_argument('--reviewer', required=True)
    search = commands.add_parser('search', help='Find relevant excerpts')
    search.add_argument('query')
    search.add_argument('--exclude-incident')
    args = parser.parse_args()
    try:
        store = RagStore.from_env()
        if args.command == 'seed':
            result = {'inserted': store.seed()}
        elif args.command == 'import-reviewed':
            result = store.import_reviewed(json.loads(args.file.read_text(encoding='utf-8')), args.reviewer)
        elif args.command == 'index':
            result = {'indexed': store.build_index()}
        else:
            result = {'excerpts': store.search(args.query, exclude_incident_id=args.exclude_incident)}
    except (RagError, sqlite3.Error, OSError, ValueError) as exc:
        parser.exit(1, f'RAG: {exc}\n')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
