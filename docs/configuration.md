# RoadWatch V0.8.1 配置

[巡检任务历史](missions-v0.9.3.md)默认仅供授权席位查看。向模型提供历史摘要时须显式开启 `privacy.allow_operational_history`，并使 `model.trusted_base_url` 与模型实际端点一致。原图与资料版本分别沿用自身的授权检查。

本地 FTS5 检索仅使用 `rag.db_path` 和 `rag.limit`。向量端点、模型、密钥和相似度阈值仅用于可选向量功能。受管资料还需[按用途、版本与端点授权](knowledge-v0.9.2.md)。

| 配置 | 环境变量 | 兼容名称 | 默认值 | 敏感 |
|---|---|---|---|---|
| robot.enabled | ROADWATCH_ROBOT_ENABLED | ROBOT_ENABLED | `false` | 否 |
| robot.id | ROADWATCH_ROBOT_ID | ROBOT_ID | `"TRON1-01"` | 否 |
| robot.source | ROADWATCH_ROBOT_SOURCE | ROBOT_SOURCE | `"robot"` | 否 |
| robot.base_url | ROADWATCH_ROBOT_BASE_URL | ROBOT_BASE_URL | `"http://10.192.1.2:8765"` | 否 |
| robot.status_interval | ROADWATCH_ROBOT_STATUS_INTERVAL | ROBOT_STATUS_INTERVAL | `2` | 否 |
| robot.connect_timeout | ROADWATCH_ROBOT_CONNECT_TIMEOUT | ROBOT_CONNECT_TIMEOUT | `3` | 否 |
| robot.read_timeout | ROADWATCH_ROBOT_READ_TIMEOUT | ROBOT_READ_TIMEOUT | `10` | 否 |
| robot.max_frame_age | ROADWATCH_ROBOT_MAX_FRAME_AGE | ROBOT_MAX_FRAME_AGE | `5` | 否 |
| robot.reconnect_max_delay | ROADWATCH_ROBOT_RECONNECT_MAX_DELAY | ROBOT_RECONNECT_MAX_DELAY | `15` | 否 |
| spatial.dataset_path | ROADWATCH_SPATIAL_DATASET_PATH | — | `""` | 否 |
| spatial.freshness_seconds | ROADWATCH_SPATIAL_FRESHNESS_SECONDS | — | `2.0` | 否 |
| sensors.enabled | ROADWATCH_SENSORS_ENABLED | — | `false` | 否 |
| evidence.data_dir | ROADWATCH_EVIDENCE_DATA_DIR | EVIDENCE_DATA_DIR | `"data/evidence"` | 否 |
| rag.embedding_base_url | ROADWATCH_RAG_EMBEDDING_BASE_URL | RAG_EMBEDDING_BASE_URL | `"https://api.openai.com/v1"` | 否 |
| rag.embedding_model | ROADWATCH_RAG_EMBEDDING_MODEL | RAG_EMBEDDING_MODEL | `""` | 否 |
| rag.embedding_api_key | ROADWATCH_RAG_EMBEDDING_API_KEY | RAG_EMBEDDING_API_KEY | `""` | 是 |
| rag.min_similarity | ROADWATCH_RAG_MIN_SIMILARITY | RAG_MIN_SIMILARITY | `0.4` | 否 |
| rag.db_path | ROADWATCH_RAG_DB_PATH | RAG_DB_PATH | `"data/rag/knowledge.sqlite3"` | 否 |
| rag.limit | ROADWATCH_RAG_LIMIT | — | `3` | 否 |
| rag.openai_key | ROADWATCH_RAG_OPENAI_KEY | OPENAI_API_KEY | `""` | 是 |
| swarm.enabled | ROADWATCH_SWARM_ENABLED | SWARM_ENABLED | `false` | 否 |
| swarm.workers | ROADWATCH_SWARM_WORKERS | — | `4` | 否 |
| swarm.default_mode | ROADWATCH_SWARM_DEFAULT_MODE | — | `"replay"` | 否 |
| security.operator_token | ROADWATCH_SECURITY_OPERATOR_TOKEN | SWARM_OPERATOR_TOKEN | `""` | 是 |
| security.mode | ROADWATCH_SECURITY_MODE | — | `"token"` | 否 |
| security.session_secret | ROADWATCH_SECURITY_SESSION_SECRET | — | `""` | 是 |
| security.login_password | ROADWATCH_SECURITY_LOGIN_PASSWORD | — | `""` | 是 |
| security.session_seconds | ROADWATCH_SECURITY_SESSION_SECONDS | — | `3600` | 否 |
| security.secure_cookie | ROADWATCH_SECURITY_SECURE_COOKIE | — | `true` | 否 |
| model.provider | ROADWATCH_MODEL_PROVIDER | SWARM_MODEL_PROVIDER | `"openai_compatible"` | 否 |
| model.base_url | ROADWATCH_MODEL_BASE_URL | SWARM_MODEL_BASE_URL | `""` | 否 |
| model.api_key | ROADWATCH_MODEL_API_KEY | SWARM_MODEL_API_KEY | `""` | 是 |
| model.analysis_model | ROADWATCH_MODEL_ANALYSIS_MODEL | SWARM_ANALYSIS_MODEL | `""` | 否 |
| model.summarize_model | ROADWATCH_MODEL_SUMMARIZE_MODEL | SWARM_SUMMARIZE_MODEL | `""` | 否 |
| model.timeout_seconds | ROADWATCH_MODEL_TIMEOUT_SECONDS | SWARM_MODEL_TIMEOUT_SECONDS | `60` | 否 |
| model.max_retries | ROADWATCH_MODEL_MAX_RETRIES | SWARM_MODEL_MAX_RETRIES | `2` | 否 |
| model.max_image_bytes | ROADWATCH_MODEL_MAX_IMAGE_BYTES | SWARM_MAX_IMAGE_BYTES | `8000000` | 否 |
| model.structured_output | ROADWATCH_MODEL_STRUCTURED_OUTPUT | — | `"native_schema"` | 否 |
| model.max_output_tokens | ROADWATCH_MODEL_MAX_OUTPUT_TOKENS | — | `2048` | 否 |
| model.output_token_parameter | ROADWATCH_MODEL_OUTPUT_TOKEN_PARAMETER | — | `"max_completion_tokens"` | 否 |
| model.trusted_base_url | ROADWATCH_MODEL_TRUSTED_BASE_URL | — | `""` | 否 |
| rag.trusted_base_url | ROADWATCH_RAG_TRUSTED_BASE_URL | — | `""` | 否 |
| rag.timeout_seconds | ROADWATCH_RAG_TIMEOUT_SECONDS | — | `15` | 否 |
| privacy.allow_operational_history | ROADWATCH_PRIVACY_ALLOW_OPERATIONAL_HISTORY | — | `false` | 否 |
| privacy.allow_external_embedding_upload | ROADWATCH_PRIVACY_ALLOW_EXTERNAL_EMBEDDING_UPLOAD | — | `false` | 否 |
| evaluation.allow_synthetic_requests | ROADWATCH_EVALUATION_ALLOW_SYNTHETIC_REQUESTS | — | `false` | 否 |
| evaluation.max_calls | ROADWATCH_EVALUATION_MAX_CALLS | — | `48` | 否 |
| privacy.allow_external_evidence_upload | ROADWATCH_PRIVACY_ALLOW_EXTERNAL_EVIDENCE_UPLOAD | SWARM_ALLOW_EXTERNAL_EVIDENCE_UPLOAD | `false` | 否 |
| langgraph.max_evidence_rounds | ROADWATCH_LANGGRAPH_MAX_EVIDENCE_ROUNDS | SWARM_MAX_EVIDENCE_ROUNDS | `3` | 否 |
| langgraph.max_knowledge_rounds | ROADWATCH_LANGGRAPH_MAX_KNOWLEDGE_ROUNDS | SWARM_MAX_KNOWLEDGE_ROUNDS | `3` | 否 |
| langgraph.max_model_calls | ROADWATCH_LANGGRAPH_MAX_MODEL_CALLS | SWARM_MAX_MODEL_CALLS | `12` | 否 |
| langgraph.max_graph_steps | ROADWATCH_LANGGRAPH_MAX_GRAPH_STEPS | SWARM_MAX_GRAPH_STEPS | `80` | 否 |
| langgraph.max_tool_calls | ROADWATCH_LANGGRAPH_MAX_TOOL_CALLS | SWARM_MAX_TOOL_CALLS | `16` | 否 |
| langgraph.max_active_seconds | ROADWATCH_LANGGRAPH_MAX_ACTIVE_SECONDS | SWARM_MAX_ACTIVE_SECONDS | `600` | 否 |
| langgraph.max_evidence_items | ROADWATCH_LANGGRAPH_MAX_EVIDENCE_ITEMS | SWARM_MAX_EVIDENCE_ITEMS | `12` | 否 |
| storage.swarm_dir | ROADWATCH_STORAGE_SWARM_DIR | SWARM_DATA_DIR | `"data/swarm"` | 否 |
| server.host | ROADWATCH_SERVER_HOST | — | `"127.0.0.1"` | 否 |
| server.port | ROADWATCH_SERVER_PORT | — | `8765` | 否 |
| server.dashboard_mode | ROADWATCH_SERVER_DASHBOARD_MODE | — | `"bundled"` | 否 |
| sse.heartbeat_seconds | ROADWATCH_SSE_HEARTBEAT_SECONDS | — | `8` | 否 |
| logging.level | ROADWATCH_LOGGING_LEVEL | — | `"INFO"` | 否 |
| evidence.max_image_bytes | ROADWATCH_EVIDENCE_MAX_IMAGE_BYTES | — | 33554432 | 否 |

## 读取规则

旧看板托管模式为 `bundled` 或 `external`。切换时重启服务，参见[独立看板接入与回切](external-dashboard.md)。

要求 Python 3.11+。从包所在的仓库根目录读取 config/defaults.toml、config/<profile>.toml 和 .env，所有业务数据路径相对于该根目录。production 缺少私有文件时使用 production.example.toml。ROADWATCH_PROFILE 来自进程或 .env，默认 development。

显式 --host、--port 优先于环境。其余优先级从高到低为进程环境、.env、Profile、defaults.toml、程序回退值。同一来源的新名称优先于兼容名称。兼容名称在本版本继续支持，新部署使用表中的 ROADWATCH 名称。重新启动服务加载变更。启动日志列出被覆盖的字段名。

布尔值使用 true/false，忽略大小写。整数使用十进制，浮点数必须有限。空字符串显式覆盖低优先级来源。路径为空恢复内置路径，模型名和凭据为空表示未配置。RAG 使用官方 OpenAI 端点时默认 text-embedding-3-small，专用 Key 为空才回退 OPENAI_API_KEY。自定义端点必须填写模型名称。dotenv 支持引号和注释，不执行 shell 或变量替换。未知 TOML 字段和 ROADWATCH_ 环境名会报错，其它应用环境变量忽略。

## 固定策略

摄像头的帧新鲜度、连接超时和退避由 robot 配置控制。地图使用现有前端拓扑。证据始终验证 SHA-256，LangSmith 外部 tracing 始终关闭。模型图片传输须显式授权，包括本地模型。Checkpoint 与操作数据库位于 storage.swarm_dir；启动时自动恢复未完成执行。workers 限制并行执行数，排队和人工待办可持久化，人工等待不消耗执行时间预算。RAG 仅支持 OpenAI 兼容嵌入端点，production 检索排除 fixture。SDK 和 Vite 开发代理的环境（如 ROADWATCH_SERVER_URL）应配置在其独立进程。
