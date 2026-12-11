import io
import json
import unittest
from unittest.mock import patch, Mock
from agent_runtime.provider import Multimodal, ModelError
from incident_agents.contracts import Image, STRING, object_schema


class Provider(unittest.TestCase):
    @patch.dict(
        'os.environ',
        {
            'SWARM_MODEL_BASE_URL': 'http://localhost/v1',
            'SWARM_ANALYSIS_MODEL': 'vision',
            'SWARM_ALLOW_EXTERNAL_EVIDENCE_UPLOAD': 'false',
            'SWARM_MODEL_MAX_RETRIES': '1',
        },
    )
    def test_wire_and_errors(self):
        opener = Mock()
        audit = Mock()
        model = Multimodal('analysis', audit, opener)
        args = (
            'system',
            {'location': 'P1'},
            object_schema(note=STRING),
            {'ev': Image('image/jpeg', b'jpeg')},
        )
        with self.assertRaises(ModelError):
            model(*args)
        opener.assert_not_called()
        with patch.dict('os.environ', SWARM_ALLOW_EXTERNAL_EVIDENCE_UPLOAD='true'):
            model = Multimodal('analysis', audit, opener)
            opener.side_effect = [
                TimeoutError(),
                io.BytesIO(
                    json.dumps(
                        {
                            'choices': [{'message': {'content': '{"note":"yes"}'}}],
                            'usage': {'total_tokens': 24},
                        }
                    ).encode()
                ),
            ]
            self.assertEqual(model(*args), {'note': 'yes'})
            body = json.loads(opener.call_args.args[0].data)
            self.assertIn('data:image/jpeg;base64,', str(body['messages'][1]))
            self.assertEqual(body['response_format']['json_schema']['schema'], args[2])
            opener.side_effect = [io.BytesIO(b'{"choices": [{"message": {"content": "{}"}}]}')]
            with self.assertRaisesRegex(ModelError, '契约'):
                model(*args)


class LocalWire(unittest.TestCase):
    def test_multimodal_http_request_and_usage(self):
        import base64
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from mock_robot import JPEG
        from test_robot_gateway import running

        captured = []

        class Endpoint(BaseHTTPRequestHandler):
            def do_POST(self):
                captured.append(
                    (
                        self.path,
                        self.headers.get('Authorization'),
                        json.loads(self.rfile.read(int(self.headers['Content-Length']))),
                    )
                )
                result = json.dumps(
                    {
                        'choices': [{'message': {'content': '{"note":"已接收测试图像"}'}}],
                        'usage': {'total_tokens': 17},
                    }
                ).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(result)))
                self.end_headers()
                self.wfile.write(result)

        with (
            running(ThreadingHTTPServer(('127.0.0.1', 0), Endpoint)) as server,
            patch.dict(
                'os.environ',
                {
                    'SWARM_MODEL_BASE_URL': f'http://127.0.0.1:{server.server_port}/v1',
                    'SWARM_ANALYSIS_MODEL': 'wire-test',
                    'SWARM_ALLOW_EXTERNAL_EVIDENCE_UPLOAD': 'true',
                    'SWARM_MODEL_API_KEY': 'local-test-only',
                },
            ),
        ):
            audit = Mock()
            result = Multimodal('analysis', audit)(
                '系统指令',
                {'location': 'test'},
                object_schema(note=STRING),
                {'EV-test': Image('image/jpeg', JPEG)},
            )
        self.assertEqual(result['note'], '已接收测试图像')
        path, auth, body = captured[0]
        self.assertEqual((path, auth), ('/v1/chat/completions', 'Bearer local-test-only'))
        content = body['messages'][1]['content']
        self.assertEqual(base64.b64decode(content[-1]['image_url']['url'].split(',')[1]), JPEG)
        event, meta = audit.call_args.args
        self.assertEqual((event, meta['model'], meta['usage']), ('completed', 'wire-test', {'total_tokens': 17}))
        self.assertEqual(meta['schema_validation'], 'passed')
