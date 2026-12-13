import sqlite3
from importlib import import_module
from urllib.parse import urlsplit


def live_problem(s):
    if not s["swarm.enabled"]:
        return "Live Swarm 未启用"
    try:
        from agent_runtime.provider import Multimodal, ModelError
    except ImportError:
        return "Live Swarm 运行依赖尚未安装"
    try:
        if (
            urlsplit(s["model.base_url"]).hostname == "api.openai.com"
            and not s["model.api_key"]
        ):
            return "模型服务未配置"
        for agent in ("analysis", "summarize"):
            Multimodal(agent, None, settings=s)
    except (ModelError, ValueError):
        return "模型服务未配置"
    from roadwatch_rag.governance import inventory
    try:
        info = inventory(s["rag.db_path"])
        # Keep recovery and human review available after the last withdrawal.
        # The retrieval and decision gates enforce current corpus eligibility.
        if info["version"] != 2:
            return "维护知识库尚未初始化"
    except (sqlite3.Error, OSError, ValueError):
        return "维护知识库尚未初始化"
    try:
        import_module("agent_runtime.runtime")
    except ImportError:
        return "Live Swarm 运行依赖尚未安装"
    return ""
