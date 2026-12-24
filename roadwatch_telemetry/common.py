"""Public validation failures use the existing RoadWatch recovery vocabulary."""
import re


class Problem(Exception):
    def __init__(self, status=400, reason='INVALID_REQUEST', message='遥测请求字段无效'):
        super().__init__(message)
        self.status, self.reason = status, reason


def valid(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def require(test):
    if not test:
        raise Problem()


def missing():
    raise Problem(404, 'NOT_FOUND', '未找到对应记录')


def cursor_error():
    raise Problem(400, 'INVALID_CURSOR', '分页参数无效或已过期，请重新查询')
