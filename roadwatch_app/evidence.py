import logging
import re
import sqlite3
from urllib.parse import parse_qs, urlsplit

from evidence_store import (
    CATEGORIES, EVIDENCE_ID, RISKS, EvidenceConflict, EvidenceImageError, validate_annotation,
)
from robot_gateway import CaptureError

EVIDENCE_ROUTE = re.compile(r'/api/evidence/(EV-[0-9A-F]{32})(/image)?\Z')


class EvidenceRoutes:
    def evidence_storage_error(self, error):
        logging.getLogger(__name__).error('Evidence storage failed: %s', error)
        self.send_json(500, {'error': '中台证据存储失败，请重试', 'code': 'storage_error'})

    def serve_evidence(self, path, query):
        store = self.server.evidence
        try:
            if path == '/api/evidence':
                params = parse_qs(query, keep_blank_values=True)
                limit = int(params.get('limit', ['50'])[0])
                offset = int(params.get('offset', ['0'])[0])
                if not 1 <= limit <= 100 or not 0 <= offset <= 2**31 - 1:
                    raise ValueError
                result = {'evidence': store.list(limit, offset), 'categories': CATEGORIES, 'risk_levels': RISKS}
                image = False
            else:
                match = EVIDENCE_ROUTE.fullmatch(path)
                if not match:
                    self.send_json(404, {'error': 'evidence not found'})
                    return
                evidence_id, image_suffix = match.groups()
                image = bool(image_suffix)
                read = store.read_image if image else store.get
                result = read(evidence_id, authorized=self.operator_authorized())
        except ValueError:
            self.send_json(400, {'error': 'limit 或 offset 无效'})
            return
        except (OSError, sqlite3.Error) as exc:
            self.evidence_storage_error(exc)
            return
        if result is None:
            self.send_json(404, {'error': '证据不存在'})
        elif image:
            mime, content = result
            self.send_bytes(200, content, mime)
        else:
            self.send_json(200, result)

    def do_PATCH(self):
        if self.server.protect_writes and not self.operator_authorized():
            return self.reject_write()
        match = EVIDENCE_ROUTE.fullmatch(urlsplit(self.path).path)
        if not match or match.group(2):
            self.send_json(404, {'error': 'not found'})
            return
        data = self.read_json(8192)
        if data is None:
            return
        try:
            record = self.server.evidence.annotate(
                match.group(1), validate_annotation(data), authorized=self.operator_authorized())
        except ValueError as exc:
            self.send_json(400, {'error': str(exc)})
        except EvidenceConflict as exc:
            self.send_json(409, {'error': str(exc)})
        except (OSError, sqlite3.Error) as exc:
            self.evidence_storage_error(exc)
        else:
            self.send_json(200, record) if record else self.send_json(404, {'error': '证据不存在'})

    def capture_evidence(self):
        # Require a non-simple request even when the caller supplies no Origin header.
        if self.headers.get('X-RoadWatch-Capture') != '1' or not self.same_origin():
            self.send_json(403, {'error': '抓拍请求须来自中台同源页面或带抓拍请求头的 API 客户端',
                                 'code': 'capture_origin'})
            return
        if self.headers.get('Content-Length', '0') != '0' or self.headers.get('Transfer-Encoding'):
            self.send_json(400, {'error': '抓拍接口需要空请求体'})
            return
        robot = self.server.robot
        try:
            image = robot.capture()
            if len(image.data) > self.server.settings['evidence.max_image_bytes']:
                return self.send_json(413, {'error': '抓拍图像超过证据大小限制'})
            evidence = self.server.evidence.capture(robot.config, image)
        except CaptureError as exc:
            code = {
                'offline': 503, 'disabled': 503, 'stale': 409, 'no_image': 409,
                'timeout': 504,
            }.get(exc.code, 502)
            self.send_json(code, {'error': str(exc), 'code': exc.code})
        except (OSError, sqlite3.Error) as exc:
            self.evidence_storage_error(exc)
        else:
            self.send_json(201, evidence)

    def report_evidence(self, data):
        evidence_id = data.pop('evidence_id')
        if not isinstance(evidence_id, str) or not EVIDENCE_ID.fullmatch(evidence_id):
            self.send_json(400, {'error': '证据编号无效'})
            return
        try:
            event, created = self.server.evidence.report(
                evidence_id, validate_annotation(data, report=True), authorized=self.operator_authorized())
        except ValueError as exc:
            self.send_json(400, {'error': str(exc)})
        except EvidenceConflict as exc:
            self.send_json(409, {'error': str(exc)})
        except EvidenceImageError as exc:
            self.send_json(409, {'error': str(exc), 'code': 'evidence_image_invalid'})
        except (OSError, sqlite3.Error) as exc:
            self.evidence_storage_error(exc)
        else:
            if event is None:
                self.send_json(404, {'error': '证据不存在'})
            else:
                self.send_json(201 if created else 200, {
                    'id': event['id'], 'status': 'accepted', 'event': event,
                    'mode': 'mock' if event['source_type'] == 'mock_robot' else 'real',
                })
