"""Deployment settings. The server passes one immutable snapshot to its consumers."""

import math
import os
import re
import tomllib
from pathlib import Path
from types import MappingProxyType
from .schema import FIELDS

ROOT = Path(__file__).resolve().parent.parent
ALIASES = {old: key for key, (old, _) in FIELDS.items() if old}
PATHS = {"rag.db_path", "evidence.data_dir", "storage.swarm_dir"}


class Settings:
    def __init__(self, profile, values, conflicts):
        self.conflicts = tuple(sorted(conflicts))
        self.profile = profile
        self.values = MappingProxyType(values)

    def __getitem__(self, key):
        return self.values[key]

    def capabilities(self):
        return {
            "profile": self.profile,
            "swarm": {
                "live_enabled": self["swarm.enabled"],
                "replay_enabled": True,
                "default_mode": self["swarm.default_mode"],
            },
            "model": {
                "configured": all(
                    self[k]
                    for k in (
                        "model.base_url",
                        "model.analysis_model",
                        "model.summarize_model",
                    )
                )
            },
            "rag": {"configured": Path(self["rag.db_path"]).is_file()},
            "robot": {"enabled": self["robot.enabled"]},
            "authentication": {"mode": self["security.mode"]},
        }


def load(root=ROOT, environ=None, overrides=None):
    env = os.environ if environ is None else environ
    local = {}
    if (root / ".env").exists():
        from dotenv.parser import parse_stream

        with (root / ".env").open(encoding="utf8") as stream:
            for binding in parse_stream(stream):
                if binding.error:
                    raise ValueError(
                        f"Invalid .env syntax on line {binding.original.line}"
                    )
                if binding.key:
                    local[binding.key] = binding.value
    profile = env.get(
        "ROADWATCH_PROFILE", local.get("ROADWATCH_PROFILE", "development")
    )
    if profile not in ("development", "presentation", "production"):
        raise ValueError("Invalid ROADWATCH_PROFILE")
    values = {key: default for key, (_, default) in FIELDS.items()}
    conflicts = set()
    for filename in ("defaults", profile):
        path = root / "config" / (filename + ".toml")
        if filename == "production" and not path.exists():
            path = path.with_name("production.example.toml")
        if path.exists():
            with path.open("rb") as file:
                try:
                    groups = tomllib.load(file)
                except tomllib.TOMLDecodeError:
                    raise ValueError(f"Invalid TOML in {path.name}") from None
            for group, fields in groups.items():
                if not isinstance(fields, dict) or not any(
                    k.startswith(group + ".") for k in values
                ):
                    raise ValueError("Unknown configuration section")
                for field, value in fields.items():
                    key = group + "." + field
                    if key not in values:
                        raise ValueError("Unknown configuration field")
                    if filename != "defaults" and values[key] != value:
                        conflicts.add(key)
                    values[key] = value
    names = {"ROADWATCH_" + k.upper().replace(".", "_"): k for k in values}
    for source in (local, env):
        if any(
            k.startswith("ROADWATCH_") and k not in names and k != "ROADWATCH_PROFILE"
            for k in source
        ):
            raise ValueError("Unknown ROADWATCH environment variable")
        for name, key in {**ALIASES, **names}.items():
            if name in source:
                if values[key] != source[name]:
                    conflicts.add(key)
                values[key] = source[name]
    conflicts.update(k for k, v in (overrides or {}).items() if values[k] != v)
    values.update(overrides or {})
    for key, value in values.items():
        default = FIELDS[key][1]
        try:
            if isinstance(default, bool):
                values[key] = {"true": True, "false": False}[str(value).lower()]
            elif (key.startswith("robot.") and type(default) is int) or type(
                default
            ) is float:
                values[key] = float(value)
                if not math.isfinite(values[key]):
                    raise ValueError()
            elif type(default) is int:
                values[key] = int(str(value))
            elif not isinstance(value, str):
                raise ValueError()
            elif key in PATHS or (key == "spatial.dataset_path" and value):
                values[key] = str((root / (value or default)).resolve())
        except (ValueError, TypeError, KeyError):
            raise ValueError("Invalid " + (FIELDS[key][0] or key)) from None
    settings = Settings(profile, values, conflicts)
    validate(settings)
    return settings


def validate(s):
    ranges = {
        "telemetry.local_port": (1, 65535),
        "telemetry.interval_seconds": (0.2, 60),
        "telemetry.timeout_seconds": (0.1, 10),
        "telemetry.gas_ttl": (0.2, 3600),
        "telemetry.thermal_ttl": (0.2, 3600),
        "telemetry.rgb_ttl": (0.2, 3600),
        "telemetry.retention_days": (1, 365),
        "spatial.freshness_seconds": (0, 3600),
        "evidence.max_image_bytes": (1, 33554432),
        "server.port": (0, 65535),
        "security.session_seconds": (1, 86400),
        "swarm.workers": (1, 32),
        "rag.limit": (1, 100),
        "rag.min_similarity": (0, 1),
        "model.max_image_bytes": (1, 32000000),
        "model.max_retries": (0, 5),
        "model.max_output_tokens": (1, 65536),
        "evaluation.max_calls": (1, 4096),
        "rag.timeout_seconds": (1, 300),
        "model.timeout_seconds": (1, 300),
        "langgraph.max_graph_steps": (4, 512),
        "langgraph.max_evidence_rounds": (0, 12),
        "langgraph.max_knowledge_rounds": (0, 12),
        "langgraph.max_model_calls": (1, 64),
        "langgraph.max_tool_calls": (1, 128),
        "langgraph.max_active_seconds": (1, 7200),
        "langgraph.max_evidence_items": (2, 64),
        "sse.heartbeat_seconds": (1, 60),
    }
    for key, (low, high) in ranges.items():
        if not low <= s[key] <= high:
            raise ValueError("Invalid " + key)
    if not s["server.host"].strip():
        raise ValueError("Invalid server.host")
    if s["telemetry.provider"] not in ("tunnel", "go2"):
        raise ValueError("Invalid telemetry.provider")
    if s["telemetry.origin"] not in ("physical", "synthetic") or s["telemetry.purpose"] not in ("exercise", "field"):
        raise ValueError("Invalid telemetry provenance")
    if s["telemetry.origin"] == "synthetic" and (s["telemetry.purpose"] == "field" or s.profile == "production"):
        raise ValueError("Synthetic telemetry requires a nonproduction exercise")
    for name in ("source_id", "generation", "robot_id", "target_id"):
        value = s["telemetry." + name]
        if value and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
            raise ValueError("Invalid telemetry." + name)
    if s["telemetry.mission_id"] and not re.fullmatch(r"MIS-[0-9a-f]{32}", s["telemetry.mission_id"]):
        raise ValueError("Invalid telemetry.mission_id")
    if s["telemetry.enabled"] and not s["telemetry.source_id"]:
        raise ValueError("Configure telemetry.source_id")
    if s["server.dashboard_mode"] not in ("bundled", "external"):
        raise ValueError("Invalid server.dashboard_mode")
    if s["model.output_token_parameter"] not in ("max_tokens", "max_completion_tokens"):
        raise ValueError("Invalid model.output_token_parameter")
    if s["model.structured_output"] not in ("native_schema", "json_object"):
        raise ValueError("Invalid model.structured_output")
    mode = s["security.mode"]
    if mode not in ("token", "session", "local_trusted"):
        raise ValueError("Invalid security.mode")
    if mode == "local_trusted" and (
        s.profile == "production" or s["server.host"] not in ("127.0.0.1", "localhost")
    ):
        raise ValueError(
            "local_trusted requires a loopback development or presentation server"
        )
    if mode == "session" and (
        len(s["security.session_secret"]) < 32 or len(s["security.login_password"]) < 16
    ):
        raise ValueError(
            "Session authentication requires a session secret and operator login password"
        )
    if (
        mode == "session"
        and s.profile == "production"
        and not s["security.secure_cookie"]
    ):
        raise ValueError("Production sessions require HTTPS")
    if (
        (s["security.operator_token"] or s["swarm.enabled"] or s.profile == "production")
        and mode == "token"
        and len(s["security.operator_token"]) < 24
    ):
        raise ValueError("Configure SWARM_OPERATOR_TOKEN (at least 24 characters)")
    if s["swarm.default_mode"] not in ("live", "replay") or s["logging.level"] not in (
        "DEBUG",
        "INFO",
        "WARNING",
        "ERROR",
    ):
        raise ValueError("Invalid workspace mode or logging level")


def live_problem(s):
    """Compatibility entry point for existing configuration clients."""
    from roadwatch_app.readiness import live_problem as check
    return check(s)


def check_storage(s, evidence_root=None):
    from tempfile import TemporaryFile

    for directory in (
        Path(evidence_root or s["evidence.data_dir"]),
        Path(s["rag.db_path"]).parent,
        *([Path(s["storage.swarm_dir"])] if s["swarm.enabled"] else []),
    ):
        try:
            # Preserve lazy creation of the evidence store and legacy event feed.
            while not directory.exists():
                directory = directory.parent
            with TemporaryFile(dir=directory) as probe:
                probe.write(b"1")
                probe.flush()
        except OSError:
            raise ValueError("RoadWatch storage directory is not writable") from None
