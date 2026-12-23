import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

from roadwatch_config import ROOT, check_storage, live_problem, load
from robot_gateway import RobotConfig
from server import RoadWatchServer
from http_support import request, running


class Configuration(unittest.TestCase):
    def test_defaults_and_relative_paths(self):
        settings = load(environ={})
        self.assertEqual(settings.profile, "development")
        self.assertFalse(settings["swarm.enabled"])
        self.assertEqual(settings["evidence.data_dir"], str(ROOT / "data/evidence"))
        self.assertFalse(settings["privacy.allow_external_evidence_upload"])

    def test_layers_and_legacy_aliases(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "config").mkdir()
            (root / "config/defaults.toml").write_text('[robot]\nid="default"')
            (root / "config/development.toml").write_text('[robot]\nid="profile"')
            self.assertEqual(load(root, {})["robot.id"], "profile")
            (root / ".env").write_text('ROADWATCH_ROBOT_ID="dotenv" # note')
            self.assertEqual(load(root, {})["robot.id"], "dotenv")
            self.assertEqual(load(root, {"ROBOT_ID": "env"})["robot.id"], "env")
            self.assertEqual(
                load(root, {"ROADWATCH_ROBOT_ID": "new", "ROBOT_ID": "old"})[
                    "robot.id"
                ],
                "new",
            )
            self.assertEqual(
                load(root, {"ROADWATCH_SERVER_PORT": "4321"}, {"server.port": 1234})[
                    "server.port"
                ],
                1234,
            )

    def test_profiles_and_missing_model(self):
        settings = load(environ={"ROADWATCH_PROFILE": "presentation"})
        self.assertEqual(settings["security.mode"], "local_trusted")
        self.assertEqual(live_problem(settings), "模型服务未配置")
        self.assertFalse(settings["privacy.allow_external_evidence_upload"])
        with self.assertRaises(ValueError):
            load(environ={"ROADWATCH_PROFILE": "production"})

    def test_invalid_settings_and_redaction(self):
        for key in (
            "ROADWATCH_PROFILE",
            "ROADWATCH_LANGGRAPH_MAX_MODEL_CALLS",
            "ROBOT_ENABLED",
            "ROADWATCH_SECURITY_MODE",
            "ROADWATCH_UNKNOWN",
        ):
            with self.subTest(key=key), self.assertRaises(ValueError) as error:
                load(environ={key: "private-value"})
            self.assertNotIn("private-value", str(error.exception))
        with self.assertRaises(ValueError):
            load(
                environ={
                    "ROADWATCH_PROFILE": "presentation",
                    "ROADWATCH_SERVER_HOST": "0.0.0.0",
                }
            )

    def test_live_runtime_starts_with_indexed_local_profile(self):
        from roadwatch_rag import ApiEmbedder, RagStore
        from test_roadwatch_rag import FixtureEmbedder

        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        s = load(
            root,
            {},
            {
                "security.mode": "local_trusted",
                "swarm.enabled": True,
                "model.base_url": "http://localhost/v1",
                "model.analysis_model": "analysis",
                "model.summarize_model": "summary",
                "rag.embedding_base_url": "http://localhost/v1",
                "rag.embedding_model": "embedding",
            },
        )
        self.assertEqual(live_problem(s), "维护知识库尚未初始化")
        store = RagStore(
            s["rag.db_path"], FixtureEmbedder(ApiEmbedder.from_env(s).profile)
        )
        store.seed()
        store.build_index()
        server = RoadWatchServer(("127.0.0.1", 0), RobotConfig(), settings=s)
        self.addCleanup(server.server_close)
        self.assertIsNotNone(server.swarm)
        self.assertEqual(server.swarm.list_sessions(), [])

    def test_invalid_storage(self):
        with tempfile.NamedTemporaryFile() as file, self.assertRaises(ValueError):
            check_storage(load(environ={}), file.name)


class Authorization(unittest.TestCase):
    def server(self, **overrides):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        settings = load(root, {}, overrides)
        return self.enterContext(
            running(RoadWatchServer(("127.0.0.1", 0), RobotConfig(), settings=settings))
        )

    def test_bearer_without_live_protects_legacy_writes(self):
        with self.assertRaises(ValueError):
            load(environ={'SWARM_OPERATOR_TOKEN': 'x' * 23})
        token = 'x' * 24
        server = self.server(**{'security.operator_token': token})
        demo = self.server()
        for method, path in [('POST', '/api/charts'), ('PATCH', '/api/evidence/unknown')]:
            with self.subTest(method):
                self.assertEqual(request(server, method, path)[0], 403)
                authorized = request(server, method, path, {'Authorization': 'Bearer ' + token})[0]
                self.assertNotEqual(authorized, 403)
                self.assertEqual(request(demo, method, path)[0], authorized)

    def test_unauthorized_body_receives_complete_json_denial(self):
        server = self.server(**{'security.operator_token': 'x' * 24})
        for method in ('POST', 'PATCH'):
            status, headers, data = request(server, method, '/api/charts',
                                            {'Content-Type': 'application/json'}, b'{' * 32768)
            self.assertEqual(status, 403)
            self.assertEqual(len(data), int(headers['Content-Length']))
            self.assertIn('error', json.loads(data))

    def test_denial_discards_fragments_with_a_shared_byte_limit(self):
        from roadwatch_app.transport import Handler
        for size, limit in [(32768, 32768), (65536, 65536), (65537, 65536), (1000000, 65536)]:
            handler = Mock(headers={'Content-Length': str(size)})
            handler.rfile.read1.side_effect = [b'x'*2000, b'y'*(limit-2000)]
            Handler.reject_write(handler)
            self.assertEqual(handler.rfile.read1.call_args_list, [call(limit), call(limit-2000)])
            self.assertEqual(handler.wait_for_peer_close.call_count, int(size > limit))
            self.assertTrue(handler.close_connection)

    def test_public_allowlist_and_files(self):
        server = self.server(
            **{
                "model.api_key": "private-key",
                "security.operator_token": "private-token-for-testing-only",
            }
        )
        code, _, body = request(server, "GET", "/api/runtime/capabilities")
        self.assertEqual(code, 200)
        self.assertEqual(
            set(json.loads(body)),
            {"swarm", "model", "profile", "rag", "robot", "authentication"},
        )
        self.assertNotIn(b"private-", body)
        for path in ("/.env", "/config/defaults.toml"):
            self.assertEqual(request(server, "GET", path)[0], 404)

    def test_loopback_host_peer_and_origin(self):
        server = self.server(**{"security.mode": "local_trusted"})
        # A Live route must authorize before dispatch or validation of the body.
        from unittest.mock import Mock

        server.swarm = Mock()
        url = "/api/swarm/sessions"
        server.swarm.list_sessions.return_value = []
        self.assertEqual(request(server, "GET", url, {"Referer": "http://proxy.example/"})[0], 403)
        origin = f"http://127.0.0.1:{server.server_port}"
        for headers in (
            {},
            {"Origin": "http://elsewhere"},
            {"Origin": origin, "Via": "proxy"},
            {"Origin": origin, "X-Forwarded-For": "127.0.0.1"},
            {"Host": "elsewhere", "Origin": "http://elsewhere"},
        ):
            self.assertEqual(request(server, "POST", url, headers, b"{}")[0], 403)
        self.assertEqual(
            request(
                server,
                "POST",
                url,
                {"Origin": origin, "Content-Type": "application/json"},
                b"{}",
            )[0],
            400,
        )

    def test_session_login_csrf_expiry_and_stream(self):
        server = self.server(
            **{
                "security.mode": "session",
                "security.session_secret": "x" * 32,
                "security.login_password": "y" * 20,
                "security.session_seconds": 60,
            }
        )
        from unittest.mock import Mock

        server.swarm = Mock()
        stream = "/api/swarm/sessions/SWARM-" + "a" * 32 + "/stream"
        self.assertEqual(request(server, "GET", stream)[0], 403)
        headers = {"Origin": f"https://127.0.0.1:{server.server_port}"}
        code, response, _ = request(
            server, "POST", "/auth/login", headers, "password=" + "y" * 20
        )
        self.assertEqual(code, 303)
        cookie = response["Set-Cookie"]
        for part in ("HttpOnly", "SameSite=Strict", "Secure", "Max-Age=60"):
            self.assertIn(part, cookie)
        headers["Cookie"] = cookie.split(";")[0]
        server.swarm.list_sessions.return_value = []
        self.assertEqual(
            request(server, "GET", "/api/swarm/sessions", headers)[0], 200
        )
        self.assertEqual(
            request(
                server,
                "POST",
                "/api/events",
                dict(headers, Origin="https://elsewhere"),
                b"{}",
            )[0],
            403,
        )
        with patch("roadwatch_config.auth.time.monotonic", return_value=float("inf")):
            self.assertEqual(request(server, "GET", stream, headers)[0], 403)
