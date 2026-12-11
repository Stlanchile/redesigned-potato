# RoadWatch V0.8.0 · 启动与现场联调

Live 工作台位于 `/swarm.html?mode=live`。development 的默认入口 `/swarm.html` 提供 React Replay，直接打开仓库根目录的 HTML 可运行离线演练。Live 从中台已上报的机器人证据事件启动。模型、知识检索或摄像头配置缺失时，页面会显示对应错误或证据缺口。

## 准备环境

已验证 Linux、CPython 3.11.16、LangGraph 1.3.2、SQLite Checkpointer 3.2.0。项目根目录执行以下命令。已有本项目虚拟环境时可直接激活。

```bash
uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python -r requirements-swarm.txt
. .venv/bin/activate
npm --prefix frontend ci
npm --prefix frontend run build
cp -n .env.swarm.example .env.swarm
```

在私有的 `.env.swarm` 中填写配置，设置文件权限为仅部署帐号可读。

| 配置项 | 部署时填写 |
|---|---|
| SWARM_ENABLED | 启用 Live 时设为 true（presentation 已开启） |
| SWARM_OPERATOR_TOKEN | 随机部署操作令牌，至少 24 字符，例如用 `openssl rand -hex 32` 生成 |
| SWARM_MODEL_BASE_URL | 已授权模型服务的 API 根路径，如本机服务的 `http://127.0.0.1:8000/v1` |
| SWARM_MODEL_API_KEY | 模型服务要求的服务端凭据 |
| SWARM_ANALYSIS_MODEL | 支持图像、Chat Completions 和嵌套 JSON Schema 的模型 ID |
| SWARM_SUMMARIZE_MODEL | 支持结构化输出的模型 ID，可以与 Analysis 相同 |
| SWARM_ALLOW_EXTERNAL_EVIDENCE_UPLOAD | 核实模型服务和数据使用授权后设为 true。默认拒绝向模型发送图像，包括本地端点 |
| SWARM_DATA_DIR | 默认 data/swarm，Linux 本地磁盘，每个目录由一个中台进程持有 |

Embedding 使用原有 `.env.rag.example` 中的独立配置。按 V0.2 网关文档配置可达的 TRON1 地址、机器人编号和来源类型。只有真实硬件才使用 `ROBOT_SOURCE=robot`。本地模拟桥使用 `mock`。[机器人接入](robot-gateway-v0.2.md) · [抓拍与登记](inspection-evidence-v0.3.md)

```bash
set -a
. ./.env.swarm
# 在此加载本部署已填写的机器人和 Embedding 配置文件
set +a
python server.py --host 127.0.0.1 --port 8765
```

运行在本机或有访问控制的可信隔离网络。操作令牌代表共享席位。中台的其它历史接口继续沿用既有信任边界。公网部署需要独立完成 TLS、身份认证与分权。

## 准备知识

演练可运行 `python -m roadwatch_rag seed`，再运行 `python -m roadwatch_rag index`。内置 12 份资料均带 fixture 标记。真实机器人会话会过滤全部 fixture 文档。

首次接入真实资料时，由部署管理员准备已获工程审核的 JSON 文件，包含 `document_id`（ENG- 前缀）、正整数 `version`、`category`、`title`、`body`、`source`。source 应标明实际文档出处。审核人的记录来自本地导入命令。修改正文需要使用新版本。

```bash
python -m roadwatch_rag import-reviewed approved-document.json --reviewer "实际审核人"
python -m roadwatch_rag index
python -m roadwatch_rag search "与已导入资料相关的问题"
```

## 操作一次会话

1. 在中台确认机器人在线、有新鲜帧。抓拍、登记点位和初步风险，再人工上报事件。
2. 在 Live 工作台展开「巡检会话」，选择事件并启动。刷新后依据 URL 中的会话 ID 重新订阅。单机展演使用 presentation，多席位操作员先访问 /auth/login。详见 [V0.8.1 部署说明](deployment.md)。
3. 查看 Sense 的原图证据、缺口和采集时间，核对 Analysis 的知识编号及版本。没有真实坐标时，地图只匹配已知点位 ID，底图保留「演练拓扑」标识。
4. 按当前中断提示审批、签收。需要补拍或反馈时，从已有抓拍入口取得**中断出现后**的新照片，填写与原事件相同的机器人、任务和点位，保存证据草稿。将 EV 编号填入操作栏并提交说明。已独立上报成其它事件的照片不能再作回执。
5. 验收前可以退回补拍。验收后查看报告和待审经验。在维护知识库审核页进行后续专业审核；启用 Swarm 时使用服务端授权席位。通过审核后由 RagStore 执行 Embedding 和入库。
6. 提示「待人工复核」时可登记实际复核结论，或在可用的中断中重新研判。拒绝方案会保留 rejected 工单。复核结案与工单验收在历史中分别记录。

## 连接检查与恢复

在服务端已加载环境变量的终端检查 `GET /api/robots`、设备状态和 Swarm 会话列表。

```bash
curl -fsS http://127.0.0.1:8765/api/robots
curl -fsS -H "Authorization: Bearer $SWARM_OPERATOR_TOKEN" http://127.0.0.1:8765/api/swarm/sessions
```

会话列表只能验证 HTTP 和授权。验证模型需启动一个获授权的证据事件，核对 `model.completed`、模型 ID、可用的 usage 及 Analysis 消息。模型服务不得重定向请求。Timeout 或暂时性 HTTP 错误有有限重试，契约错误直接记录失败。

备份前停止中台，一起备份证据库与原图、RAG 数据库以及整个 swarm 数据目录。恢复后使用相同的证据和知识配置启动服务，打开原会话 URL。正在运行的会话自动对账，等待人工操作的会话保留原中断。修复服务故障后可对 failed 会话使用重试。预算耗尽后重试仍受原预算约束。

[运行架构](swarm-runtime-architecture.md) · [API 契约](swarm-api-contract.md) · [集成测试](swarm-integration-testing.md)
