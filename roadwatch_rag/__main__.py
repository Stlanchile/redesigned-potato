"""Seed, index, and search the RoadWatch RAG database."""

import argparse
import json
import os
import sqlite3

from .embeddings import ApiEmbedder, RagError
from .store import DEFAULT_DB, DEFAULT_MIN_SIMILARITY, RagStore


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('seed', help='Store the bundled knowledge corpus')
    commands.add_parser('index', help='Build the index for the configured embedding model')
    search = commands.add_parser('search', help='Find relevant excerpts')
    search.add_argument('query')
    search.add_argument('--exclude-incident')
    args = parser.parse_args()
    try:
        store = RagStore(os.environ.get('RAG_DB_PATH') or DEFAULT_DB, ApiEmbedder.from_env(),
                         float(os.environ.get('RAG_MIN_SIMILARITY', DEFAULT_MIN_SIMILARITY)))
        if args.command == 'seed':
            result = {'inserted': store.seed()}
        elif args.command == 'index':
            result = {'indexed': store.build_index()}
        else:
            result = {'excerpts': store.search(args.query, exclude_incident_id=args.exclude_incident)}
    except (RagError, sqlite3.Error, OSError, ValueError) as exc:
        parser.exit(1, f'RAG: {exc}\n')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
