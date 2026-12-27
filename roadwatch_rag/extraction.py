"""Deterministic local extraction. Offsets are Unicode code points in the extracted body."""

import hashlib
import json
import re
import unicodedata
from datetime import date
from io import BytesIO
from pathlib import Path

MAX_FILE = 16 * 1024 * 1024
MAX_TEXT = 2_000_000
CHUNK = 800
GUIDANCE = ('standard', 'specification', 'manufacturer', 'inspection', 'sop', 'maintenance', 'emergency')
CATEGORIES = (*GUIDANCE, 'asset', 'case', 'experience')
OPTIONAL = (
    'edition',
    'publisher',
    'published',
    'effective_from',
    'effective_until',
    'authority',
    'scope',
    'identifier',
)
ID = re.compile(r'ENG-[A-Za-z0-9_-]{1,80}')
HEADING = re.compile(
    r'^(#{1,6})\s+(.+)|^((?:第[一二三四五六七八九十百零0-9]+[章节条款]|'
    r'\d+(?:\.\d+)+(?!\d)|\d+[、.)])\s*.*)'
)
TOKEN = re.compile(r'[a-z0-9]+(?:[-_./][a-z0-9]+)*|[\u3400-\u9fff]+')


def digest(raw):
    return hashlib.sha256(raw if isinstance(raw, bytes) else raw.encode()).hexdigest()


def canonical(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def terms(text):
    result = []
    for word in TOKEN.findall(unicodedata.normalize('NFKC', text).lower()):
        if word[0].isascii():
            result.append(re.sub('[^a-z0-9]', '', word))
        else:
            result.extend(word[i : i + 2] for i in range(len(word) - 1))
            if len(word) == 1:
                result.append(word)
    return ' '.join(result)


def clean(value, limit=200):
    if (
        not isinstance(value, str)
        or not value.strip()
        or len(value) > limit
        or any(ord(c) < 32 for c in value)
    ):
        raise ValueError('Expected bounded nonempty text')
    return value.strip()


def check_scope(scope):
    if scope is None:
        return
    if not isinstance(scope, dict) or not scope:
        raise ValueError('Missing applicability')
    if set(scope) == {'all'} and scope['all'] is True:
        return
    if set(scope) - {'categories', 'locations', 'asset_ids', 'spatial_ids'}:
        raise ValueError('Unknown applicability dimension')
    for values in scope.values():
        if not isinstance(values, list) or not 1 <= len(values) <= 64:
            raise ValueError('Expected a nonempty scope list')
        for value in values:
            if clean(value, 100) != value:
                raise ValueError('Invalid scope value')


def metadata(document):
    required = {'document_id', 'version', 'category', 'source', 'title'}
    if (
        not isinstance(document, dict)
        or not required <= document.keys()
        or document.keys() - required - set(OPTIONAL) - {'retain', 'fixture'}
        or not ID.fullmatch(clean(document['document_id']))
        or type(document['version']) != int
        or not 1 <= document['version'] <= 2147483647
        or document['category'] not in CATEGORIES
        or document['category'] == 'experience'
    ):
        raise ValueError('Invalid ENG identity, category or metadata fields')
    result = {k: None for k in OPTIONAL} | {'retain': False, 'fixture': False} | document
    for k, v in result.items():
        if k in ('retain', 'fixture'):
            if type(v) != bool:
                raise ValueError('Permissions and provenance must be booleans')
        elif k == 'scope':
            check_scope(v)
        elif k != 'version' and (k in required or v is not None):
            result[k] = clean(v, 400 if k == 'source' else 200)
    for k in ('published', 'effective_from', 'effective_until'):
        if result[k] and date.fromisoformat(result[k]).isoformat() != result[k]:
            raise ValueError('Dates must be YYYY-MM-DD')
    if (result['effective_until'] or '9999') < (result['effective_from'] or ''):
        raise ValueError('Reversed validity interval')
    return result


def parse_json(text):
    def unique(pairs):
        if len(dict(pairs)) != len(pairs):
            raise ValueError('Duplicate JSON key')
        return dict(pairs)

    return json.loads(text, object_pairs_hook=unique)


def read_source(path):
    with path.open('rb') as file:
        raw = file.read(MAX_FILE + 1)
    if not raw or len(raw) > MAX_FILE:
        raise ValueError('Empty or oversized source')
    return raw


def extract(path, supplied):
    path = Path(path)
    return extract_bytes(read_source(path), path.suffix.lower().lstrip('.'), supplied)


def extract_bytes(raw, kind, supplied):
    if not 0 < len(raw) <= MAX_FILE:
        raise ValueError('Empty or oversized source')
    if kind == 'pdf':
        from pypdf import PdfReader, __version__

        try:
            reader = PdfReader(BytesIO(raw), strict=True)
            if reader.is_encrypted or not 1 <= len(reader.pages) <= 500:
                raise ValueError()
            pages = []
            size = 0
            for page in reader.pages:
                text = page.extract_text() or ''
                size += len(text)
                if size > MAX_TEXT:
                    raise ValueError()
                pages.append(text)
        except Exception:
            raise ValueError('Invalid, encrypted or oversized PDF') from None
        method = 'pypdf-' + __version__
    elif kind in ('txt', 'md', 'markdown', 'json'):
        text = raw.decode('utf-8-sig')
        if kind == 'json':
            content = parse_json(text)
            if not isinstance(content, dict) or 'body' not in content:
                raise ValueError('JSON requires body and document metadata')
            text = content.pop('body')
            if content.keys() & supplied.keys():
                raise ValueError('Duplicate metadata')
            supplied = content | supplied
        if not isinstance(text, str) or not text.strip():
            raise ValueError('Expected nonempty source text')
        pages = [text]
        method = 'utf-8'
    else:
        raise ValueError('Use UTF-8 Markdown, text, JSON or text-layer PDF')
    body = '\f'.join(pages)
    if len(body) > MAX_TEXT or re.search('[\x00-\x08\x0b\x0e-\x1f]', body):
        raise ValueError('Invalid or oversized extracted text')
    info = dict(
        format=kind,
        method=method,
        pages=len(pages),
        incomplete_pages=[i for i, p in enumerate(pages, 1) if not p.strip() or '\ufffd' in p],
    )
    return metadata(supplied), body, raw, info


def paragraph(body, first, last, levels, page):
    while first < last and body[last - 1].isspace():
        last -= 1
    while first < last:
        while first < last and body[first].isspace():
            first += 1
        if first == last:
            break
        stop = min(first + CHUNK, last)
        excerpt = body[first:stop]
        yield (' / '.join(levels.values()), page, first, stop, excerpt, digest(excerpt))
        first = stop


def split(body, pdf=False):
    levels = {}
    offset = 0
    for page, text in enumerate(body.split('\f') if pdf else [body], 1):
        start = end = offset

        for line in text.splitlines(keepends=True):
            heading = HEADING.match(line.strip())
            if heading or not line.strip():
                yield from paragraph(body, start, end, levels, page if pdf else None)
                if heading:
                    title = heading[2] or heading[3]
                    depth = len(heading[1]) if heading[1] else min(6, 2 + title.split(' ')[0].count('.'))
                    levels = {n: label for n, label in levels.items() if n < depth}
                    levels[depth] = title[:120]
                start = end if heading else end + len(line)
            end += len(line)
        yield from paragraph(body, start, end, levels, page if pdf else None)
        offset += len(text) + 1
