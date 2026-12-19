"""Same-origin operator capabilities. Verification, release and grants stay off HTTP."""

import re
import sqlite3
from urllib.parse import parse_qs, urlsplit

from .extraction import clean
from .governance import UnknownRevision
from .store import IndexNotReady, RagError, ReviewConflict

REVISION = r'ENG-[A-Za-z0-9_-]{1,80}@[1-9][0-9]{0,9}'
LESSON = r'EXP-[a-f0-9]{32}'
ROUTE = re.compile(
    r'/api/knowledge/(search|lessons|documents)(?:/('
    + REVISION
    + '|'
    + LESSON
    + r')(?:/(review|conflict))?)?'
)
SEAT = '部署授权操作席'


def serve(handler, knowledge_store):
    if not handler.operator_authorized():
        return handler.send_json(403, {'error': '维护知识需要操作席认证'})
    url = urlsplit(handler.path)
    match = ROUTE.fullmatch(url.path)
    if not match:
        return handler.send_json(404, {'error': '未知知识接口'}, 'NOT_FOUND')
    resource, key, operation = match.groups()
    invalid = {'error': '请检查知识请求、编号或审核意见'}
    try:
        query = parse_qs(url.query, keep_blank_values=True, max_num_fields=2)
        if key and not re.fullmatch(LESSON if resource == 'lessons' else REVISION, key):
            raise ValueError('资料编号无效')
        if handler.command == 'GET' and not operation and resource in ('lessons', 'documents'):
            if set(query) - ({'offset'} if key else {'after'}):
                raise ValueError('查询参数无效')
            after = query.get('after', [''])[0]
            if after and not re.fullmatch(LESSON if resource == 'lessons' else REVISION, after):
                return handler.send_json(400, invalid, 'INVALID_CURSOR')
            store = knowledge_store()
            if resource == 'lessons' and not key:
                lessons, cursor = store.pending_lessons(after)
                result = dict(lessons=lessons, next_cursor=cursor, review_authorization='operator')
            elif resource == 'documents':
                if key:
                    try:
                        offset = int(query.get('offset', [0])[0])
                        if not 0 <= offset <= 10000:
                            raise ValueError
                    except ValueError:
                        return handler.send_json(400, invalid, 'INVALID_CURSOR')
                    result = store.inspect(key, offset)
                else:
                    result = store.documents(after)
            else:
                raise ValueError('经验编号无效')
        elif handler.command == 'POST' and not query:
            data = handler.read_json(4096)
            if data is None:
                return
            if resource == 'search' and not key and set(data) == {'query'}:
                phrase = clean(data['query'], 600)
                store = knowledge_store()
                found = store.retrieve(phrase, include_fixture=store.allow_fixtures, browse=True)
                result = dict(results=found['excerpts'], matches=found['matches'], outcome=found['outcome'])
            elif (
                resource == 'lessons'
                and operation == 'review'
                and not set(data) - {'action', 'reviewer'}
                and data.get('action') in ('approve', 'reject')
            ):
                status = handler.perform_write(
                    knowledge_store().review_lesson, key, approve=data['action'] == 'approve', reviewer=SEAT
                )
                result = dict(document_id=key, status=status)
            elif resource == 'documents' and operation:
                action = data.get('action') if operation == 'review' else 'conflict'
                if (
                    set(data) != {'digest', 'reason', 'action' if operation == 'review' else 'other'}
                    or operation == 'review'
                    and action not in ('approve', 'reject')
                    or operation == 'conflict'
                    and not re.fullmatch(REVISION, clean(data['other']))
                ):
                    raise ValueError('审核字段无效')
                result = handler.perform_write(
                    knowledge_store().transition, key,
                    action,
                    SEAT,
                    clean(data['reason'], 500),
                    expected=clean(data['digest'], 64),
                    other=data.get('other'),
                )
            else:
                raise ValueError('知识请求无效')
        else:
            return handler.send_json(405, {'error': '方法无效'}, 'INVALID_REQUEST')
    except UnknownRevision:
        return handler.send_json(400, invalid, 'NOT_FOUND')
    except ValueError:
        return handler.send_json(400, invalid, 'INVALID_REQUEST')
    except ReviewConflict:
        return handler.send_json(
            409, {'error': '版本、审核状态或完整性已变化，请刷新', 'code': 'review_conflict'}, 'REVIEW_CONFLICT'
        )
    except IndexNotReady:
        return handler.send_json(503, {'error': '请初始化本地知识索引', 'code': 'index_not_ready'},
                                 'SERVICE_UNAVAILABLE')
    except (RagError, OSError, sqlite3.Error) as exc:
        reason = 'SERVICE_UNAVAILABLE' if isinstance(exc, RagError) else handler.storage_reason
        return handler.send_json(503, {'error': '维护知识服务不可用', 'code': 'knowledge_unavailable'}, reason)
    handler.send_json(200, result)
