"""Both HTTP entry points register the exact same native action body."""
from evidence_store import EvidenceImageError, InvalidEvidence
from .runtime import Conflict, InvalidAction, MissingResource, RuntimeClosed


class Rejected(Exception):
    def __init__(self, status, message, reason):
        super().__init__(message)
        self.status, self.reason = status, reason


def submit(runtime, sid, body, write):
    if (body.keys() - {'action_id', 'session_id', 'work_order_id', 'expected_version',
                       'interrupt_id', 'action', 'note', 'evidence_refs'}
            or body.get('session_id', sid) != sid):
        raise Rejected(400, '人工操作字段无效', 'INVALID_REQUEST')
    try:
        write(runtime.resume_session, sid, body)
        return runtime.get_session(sid)
    except RuntimeClosed as exc:
        raise Rejected(503, str(exc), 'SERVICE_UNAVAILABLE') from exc
    except MissingResource as exc:
        raise Rejected(404, exc.args[0], 'NOT_FOUND') from exc
    except Conflict as exc:
        raise Rejected(409, str(exc), exc.reason) from exc
    except EvidenceImageError as exc:
        raise Rejected(409, str(exc), 'EVIDENCE_CONFLICT') from exc
    except InvalidEvidence as exc:
        raise Rejected(400, str(exc), 'INVALID_EVIDENCE') from exc
    except InvalidAction as exc:
        raise Rejected(400, str(exc), 'INVALID_REQUEST') from exc
