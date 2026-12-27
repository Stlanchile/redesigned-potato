"""Candidate registrations always use ENG revisions and the controlled release lifecycle."""

import re

from roadwatch_records import (
    SEAT,
    append,
    check_version,
    current,
    digest,
    ensure,
    fields,
    found,
    identifier,
    listing,
    require,
    text,
    token,
)

from .extraction import extract_bytes
from .governance import revision_row, seal
from .retrieval import citation, synchronized


def prepare(data, expected, aid, provenance, attachment):
    action = data.get('action')
    require(action in ('register', 'case', 'revise'))
    fields(data, 'action title scope', 'body file_id id reason verification_id category')
    require(('body' in data) != ('file_id' in data))
    if action == 'revise':
        key = token(data.get('id'))
        text(data.get('reason'), 500)
    elif action == 'case':
        key = 'ENG-CASE-' + digest(provenance['event_id'])[:32]
    else:
        key = identifier('ENG')
    require(isinstance(data['scope'], dict))
    if action != 'revise':
        require('id' not in data and 'reason' not in data)
        check_version(None, expected)
    if 'file_id' in data:
        item, raw = attachment
        fmt = item['name'].rsplit('.', 1)[-1].lower()
        require(fmt in ('txt', 'md', 'pdf'))
    else:
        raw, fmt = text(data['body'], 160000).encode(), 'md'

    def register(db, store):
        previous = current(db, 'materials', key)
        if action == 'revise':
            found(previous)
            ensure(not provenance)
        check_version(previous, expected)
        source = previous['provenance'] if previous else provenance
        if source:
            require(data.get('category', 'case') == 'case')
            if attachment:
                ensure(item['mission_id'] == source['mission_id'] and item['target_id'] == source['target_id'])
        else:
            require(data.get('category') not in ('case', 'experience'), '案例须来自已核实记录')
        category = 'case' if source else data.get('category', 'inspection')
        meta = dict(
            document_id=key,
            version=expected + 1,
            category=category,
            source='演练核实记录 ' + source['event_id'] if source else '演练操作席登记',
            title=data['title'],
            scope=data['scope'],
            retain=True,
            fixture=True,
        )
        meta, body, raw_bytes, info = extract_bytes(raw, fmt, meta)
        status = 'incomplete' if info['incomplete_pages'] else 'draft'
        ref = store._register(db, meta, body, raw_bytes, info, SEAT, status)
        row = revision_row(db, ref)
        snapshot = dict(
            status=status,
            revision=ref,
            revision_digest=seal(row),
            source_sha256=row['source_sha256'],
            extraction=info,
            title=meta['title'],
            scope=meta['scope'],
            category=category,
            mission_id=source.get('mission_id'),
            target_id=source.get('target_id'),
            provenance=source,
            reason=data.get('reason'),
            file_id=data.get('file_id'),
        )
        return append(db, 'materials', key, expected, snapshot, aid)

    return register


def read(store, query):
    with store._db() as db:
        result = listing(db, 'materials', query, 'mission_id target_id category')
    if 'id' in result:
        result['governance'] = store.inspect(result['revision'])
    return result


def cite(db, store, data, business, aid, expected):
    fields(data, 'action target_type target_id target_version chunk_id revision_digest reason')
    require(data['action'] == 'link' and data['target_type'] in ('assessment', 'order'))
    check_version(business, data['target_version'])
    selection, why = published(db, store, business, data['chunk_id'], data['revision_digest'])
    return append(
        db,
        'citations',
        identifier('CIT'),
        expected,
        dict(
            business_id=data['target_id'],
            business_version=business['version'],
            target_type=data['target_type'],
            mission_id=business['mission_id'],
            target_id=business['target_id'],
            reason=text(data['reason'], 500),
            applicability=why,
            citation=selection,
        ),
        aid,
    )


def answers(store, query):
    fields(query, 'q')
    result = store.retrieve(text(query['q'], 600), include_fixture=True, browse=True)
    return dict(
        result,
        generation='unavailable',
        generated_answer=None,
        reinspection_references=[r['id'] for r in result['excerpts'] if r['role'] == 'precedent'],
    )


def published(db, store, business, chunk_id, revision_digest):
    ref = text(chunk_id, 128)
    require(re.fullmatch(r'ENG-[a-zA-Z0-9_-]{1,80}@[1-9][0-9]*#s[1-9][0-9]*', ref))
    key = ref.split('#')[0]
    context = dict(
        locations=[business['target_id']],
        asset_ids=[business['target_id']],
        categories=[business['category']] if business.get('category') else [],
    )
    ensure(synchronized(db), '索引未就绪', 'REVIEW_CONFLICT')
    eligible, _ = store._eligible(db, context, include_fixture=True, revisions=[key])
    ensure(key in eligible, '修订未发布、已撤销、失效或不适用', 'REVIEW_CONFLICT')
    row, why = eligible[key]
    ensure(seal(row) == revision_digest, '请核对所选修订摘要', 'REVIEW_CONFLICT')
    chunk = found(db.execute('SELECT * FROM chunks WHERE id=? AND revision=?', (ref, key)).fetchone())
    return citation(row, chunk), why
