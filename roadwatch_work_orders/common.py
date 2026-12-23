"""Shared wire constraints and safe, typed rejections."""
import re
import sqlite3

EVENT = r'EVT-API-[0-9A-F]{12}'
MISSION = r'MIS-[0-9a-f]{32}'
SWARM_ORDER = 'WO-' + EVENT
MANUAL_ORDER = r'WO-MAN-[0-9a-f]{32}'
ORDER = f'(?:{SWARM_ORDER}|{MANUAL_ORDER})'
NOTICE = r'N-(?:[SM]-[0-9a-f]{32}-(?:V[1-9][0-9]{0,18}|I[0-9a-f]{32})|P-[0-9a-f]{32})'
OPERATOR = '部署授权操作席'


class Problem(Exception):
    def __init__(self, status=400, message='请求字段无效', reason='INVALID_REQUEST'):
        super().__init__(message)
        self.status = status
        self.reason = reason


def require(condition, message='请求字段无效'):
    if not condition:
        raise Problem(400, message)


def valid(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def missing():
    raise Problem(404, '未找到对应记录', 'NOT_FOUND')


def consistent(condition):
    if not condition:
        raise Problem(409, '来源记录不一致，请核对事件、工单与回执', 'STATE_CONFLICT')


def unavailable(exc):
    code = getattr(exc, 'sqlite_errorcode', 0) & 255
    if code in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
        return Problem(503, '存储繁忙，请稍后重读', 'STORAGE_BUSY')
    if isinstance(exc, TimeoutError) or code == sqlite3.SQLITE_INTERRUPT:
        return Problem(503, '业务快照读取超时', 'CHECK_TIMEOUT')
    return Problem(503, '存储暂不可用', 'STORAGE_UNAVAILABLE')


READ_ERRORS = (sqlite3.Error, OSError, ValueError, LookupError, TypeError, AttributeError, OverflowError, RecursionError)
