"""Local administration for RoadWatch knowledge. Only index --vectors can contact a provider."""

import argparse
import json
import sqlite3
import sys
from pathlib import Path

from roadwatch_config import load

from .embeddings import ApiEmbedder, RagError
from .extraction import parse_json, read_source
from .governance import inventory
from .store import RagStore, trusted_endpoints


def read(path):
    if not path:
        return {}
    value = parse_json(read_source(path).decode('utf-8-sig'))
    if not isinstance(value, dict):
        raise ValueError('Expected a JSON object')
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('migrate').add_argument('--dry-run', action='store_true')
    commands.add_parser('seed', help='Add bundled demonstrations')
    commands.add_parser('index').add_argument(
        '--vectors', action='store_true', help='Send permitted sections only'
    )
    intake = commands.add_parser('import')
    intake.add_argument('file', type=Path)
    intake.add_argument('--metadata', type=Path)
    intake.add_argument('--actor', required=True)
    reviewed = commands.add_parser('import-reviewed', help='Deprecated draft intake only')
    reviewed.add_argument('file', type=Path)
    reviewed.add_argument('--reviewer', required=True)
    inspect = commands.add_parser('inspect')
    inspect.add_argument('revision')
    inspect.add_argument('--offset', type=int, default=0)
    commands.add_parser('resolve-citation').add_argument('ref')
    search = commands.add_parser('search')
    search.add_argument('query')
    search.add_argument('--exclude-incident')
    search.add_argument('--demo', action='store_true')
    search.add_argument('--context', type=Path, help='Local assessment only. No effect on incident context.')
    for action in ('submit', 'verify', 'release', 'withdraw', 'resolve', 'permit', 'revoke'):
        cmd = commands.add_parser(action)
        cmd.add_argument('revision')
        cmd.add_argument('--actor', required=True)
        cmd.add_argument('--reason', required=True)
        if action == 'verify':
            cmd.add_argument('--attestation', type=Path)
        if action == 'release':
            cmd.add_argument('--supersedes', dest='other')
        if action == 'resolve':
            cmd.add_argument('--other', required=True)
        if action in ('permit', 'revoke'):
            cmd.add_argument('--purpose', choices=('model', 'embedding'), required=True)
    args = parser.parse_args()
    try:
        settings = load()
        path = settings['rag.db_path']
        if args.command == 'migrate' and args.dry_run:
            print(json.dumps(inventory(path, preflight=True)))
            return
        store = RagStore.from_env(settings)
        if args.command == 'migrate':
            result = inventory(path)
        elif args.command == 'seed':
            result = {'inserted': store.seed()}
        elif args.command == 'import':
            result = {'revision': store.intake(args.file, read(args.metadata), args.actor)}
        elif args.command == 'import-reviewed':
            print('Deprecated. Imported as a draft for review.', file=sys.stderr)
            result = store.import_legacy_json(read_source(args.file), args.reviewer)
        elif args.command == 'inspect':
            result = store.inspect(args.revision, args.offset)
        elif args.command == 'resolve-citation':
            result = store.resolve(args.ref)
        elif args.command == 'index':
            if args.vectors:
                store = RagStore(path, ApiEmbedder.from_env(settings), trusted=trusted_endpoints(settings))
                result = {'vectors': store.index_vectors()}
            else:
                result = {'indexed': store.rebuild()}
        elif args.command == 'search':
            result = store.retrieve(
                args.query,
                exclude_incident_id=args.exclude_incident,
                include_fixture=args.demo,
                context=read(args.context),
            )
        else:
            purpose = getattr(args, 'purpose', None)
            result = store.transition(
                args.revision,
                args.command,
                args.actor,
                args.reason,
                other=getattr(args, 'other', None),
                purpose=purpose,
                endpoint=store.trusted.get(purpose),
                attestation=read(getattr(args, 'attestation', None)),
            )
    except (RagError, sqlite3.Error, OSError, ValueError, RecursionError) as exc:
        parser.exit(1, f'RAG: {exc}\n')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
