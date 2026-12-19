# RoadWatch V0.10.6 智能体团队与会话概览

给定已授权的 `sid`，先读一次 `GET /api/swarm/sessions/{sid}/overview`。用 `active_agent`、`current_step` 判断谁在工作，用 `assessment`、`evidence` 核对依据，用 `work_order` 和 `next_step` 展示进度与下一步。按钮只取 `pending_action.actions`。不需要读取完整消息或先回放 SSE。

## 三个入口

将[同源示例模块](agent-team-example.mjs)复制到消费方项目。下列代码运行在已登录的同源页面中，`sid` 由当前选择的会话提供。所有文本用 `textContent` 或框架的文本节点渲染。示例不依赖 React、数据库或 LangGraph。

```js
import {dashboard, directory, assistant, conflicts, workspace, page} from './agent-team-example.mjs';

// 综合态势。只有点选待办后才需要会话详情。
const load = await dashboard();
console.table(load.agents);
console.log(load.session_counts.waiting_evidence, load.session_counts.needs_review);
console.table(load.pending_items);

// 全局助手。用同一响应中的观测解引用，勿在全局按 SN 编号匹配。
const overview = await assistant(sid);
console.log(overview.summary, overview.next_step);
for (const pair of conflicts(overview)) console.table(pair);

// 工作台。目录在页面生存期加载一次，概览成功后才订阅。
const roles = await directory();
const live = workspace(sid, snapshot => console.log(snapshot), console.error);
await live.connect();
const firstPage = await live.nextPage();
console.table(firstPage.items);
// 点击“继续”时再执行 await live.nextPage()。
// 切换会话或卸载时执行 live.close()，为新 sid 创建新的 workspace。
```

| GET 路径 | Operation ID | 成功响应 |
|---|---|---|
| `/api/agents` | `listAgents` | 固定顺序的目录，可在 Live 关闭时加载 |
| `/api/agents/status` | `getAgentTeamStatus` | 当前监听实例的负载与人工待办 |
| `/api/swarm/sessions/{sid}/overview` | `getSwarmOverview` | 一个会话的一致业务快照 |
| `/api/swarm/sessions/{sid}/timeline` | `getSwarmTimeline` | 当前会话按原始序号递增的业务节点 |

四个接口都先做操作席认证，返回 JSON 和 `Cache-Control: no-store`。沿用[认证和运行状态说明](runtime-readiness.md)。浏览器使用同源 session。token 客户端使用 `Authorization: Bearer` 请求头。local_trusted 需要直接回环连接和同源 Origin 或页面 Referer。Vite 会话代理已覆盖这些路径。不要在 URL 中携带凭据。

| HTTP 状态 | 客户端处理 |
|---|---|
| 200 | 读取本次结果，正常空场会返回完整零值 |
| 400 | 核对 sid 和查询参数。sid 格式为 `SWARM-` 加 32 位小写十六进制 |
| 403 | 检查同源和认证，凭据失效时停止旧订阅并重新登录 |
| 404 | 该实例没有此会话，核对所选实例和 sid |
| 503 | Live 不可用、存储故障、锁竞争、超时或关键记录矛盾。显示暂不可用，不能把上次快照当作当前状态 |

错误对象只含 `error`。除 timeline 外不接收查询参数。[OpenAPI](../contracts/openapi.json)定义完整结构，[正反例](../contracts/examples.json)和[双端旅程](../contracts/journeys.mjs)用于验证接入。

## 读懂业务快照

| 字段 | 来源与展示规则 |
|---|---|
| 目录 `agents[].id/name/duty/inputs/outputs` | 代码中的角色职责与消息类别。感知、研判、处置、复盘共四个角色，可共享模型。目录不表示在线 |
| `as_of`、`total_sessions`、`session_counts` | 读取快照时的 UTC 时间，当前实例会话表的总数与八种状态计数。包括历史终态 |
| `agents[].running_sessions` | 按正在执行该角色的会话数累计。支撑步骤和调度间隙不计入，因此总和可以小于 running |
| `human_pending_count`、`pending_items`、`pending_truncated` | 复核、补证、工单待办三类会话计数之和。按此优先级、同级按 session_id 升序取前十条。每条带会话、事件、状态和提示 |
| `session_id`、`incident_id`、`mission_binding` | 创建时固定的会话与原事件。任务关联含任务、模式、目录版本、目标、观测、时间、类别及证据 ID，未绑定为 null |
| `provenance.execution/evidence` | 创建事件记录的 mock_model 或 real_model、mock_robot 或 real_robot。缺失分量为 null。模拟来源不证明现场事实 |
| `last_sequence` | 同快照内本会话已提交的最大原始事件序号，无事件为 0。仅用作事件水位 |
| `status/stage/current_step/active_agent` | 会话表、原中断和执行生命周期。只在 running 且本轮开始标记仍有效、node_start 仍存在时标记活动角色。handoff 不证明接收方开工 |
| `agents[].state/summary` | 最近一次执行的 not_started、running、completed、failed、interrupted 或 unknown。缺少执行标记但有业务记录时保守显示 unknown |
| `initial_risk`、`assessment` | 前者来自初报，可为空。后者来自最近提交的研判消息，尚未形成时为 null。decision 可为 plan、no_action、needs_review。message_id 和两组 refs 追溯到当时依据 |
| `assessment.recorded_severity/severity/basis` | 保留原风险。复核未决、冲突或依据失效时有效风险降为 unassessed。recorded 只代表当时已提交。已知新补证、重新研判或旧方案转复核会使既往建议标为 historical。登记复核后，即使会话已重新排队或结案，原建议仍为历史记录 |
| `assessment.finding` | conflict 需要明确冲突比较，corroborated 需要被引用的独立印证记录。insufficient 表示不足，unknown 表示暂无可靠判断。时间未对齐、共享来源、单位不兼容分别见 gaps |
| `evidence.photos/sensors` | 原图、补拍与反馈引用，感知消息和传感工具的已提交记录。传感观测同时给出来源、资产、量测、值、单位、观测时间、质量状态、批次摘要和修订。以会话、事件、批次和编号联合定位 |
| `evidence.knowledge/gaps` | 检索结果保留 id、document_id、version 和已有 revision_digest。缺失版本不补造。缺口包含类别、关联编号和可识别来源。未知原因统一为 unknown |
| `usage/truncated` | cited 表示研判引用，conflict 突出成对矛盾依据，observed 表示一般观测，retrieved 表示仅检索，receipt 表示工单回执。照片与观测合计最多 64 条，知识与缺口各 16 条，裁剪时截断标志为 true |
| `work_order` | 工单表的 order_id、version、status、accepted。没有工单为 null。resolved 并有验收及反馈照片回执才标记已验收 |
| `report_available/report_id/lesson_id` | 报告表和经验登记回合回执分别确定。可能已有报告但经验登记失败。经验 ID 表示已登记候选，审核状态请另查知识库 |
| `device_verification/hazard_verification` | 会话库无权确认，均为 unknown。需要时分别查看已有设备操作详情和任务详情。概览不会推进设备生命周期 |
| `summary/pending_action/next_step` | 摘要供阅读。pending_action 仅复制当前中断 ID、允许动作和原有工单上下文。没有待办为 null。owner、label、required_inputs 表示下一责任方、提示和各动作需要填写的字段 |

### 状态与步骤

| status | stage | current_step | owner |
|---|---|---|---|
| queued | scheduling | queued | runtime |
| running | 见下表 | 可信节点或 between_steps | runtime |
| waiting_evidence | evidence_collection | supply_photo | operator |
| waiting_human | work_order | approve、acknowledge、feedback 或 accept | operator |
| needs_review | manual_review | review | operator |
| failed | failed | failure_recovery | operator |
| completed | completed | review_closed、reported 或 ended | none |
| cancelled | cancelled | cancelled | none |

| running 时的 current_step | stage | active_agent |
|---|---|---|
| sense | evidence_collection | sense |
| analysis | assessment | analysis |
| handle | work_order | handle |
| summarize | reporting | summarize |
| rag | knowledge_retrieval | null |
| human | human_action | null |
| submit_lesson | lesson_registration | null |
| between_steps | processing | null |

例如 `/api/ready` 为 200 时，服务能接单，团队负载可以为零。analysis 正在运行时值班员无需审批。waiting_human 时由人接手，active_agent 为空。record_review 可以结束会话且没有报告。即使工单已验收、设备详情显示 verified，任务中的 hazard_verification 仍可能为 unverified。只有任务域的核实记录能说明现场结论。

### 分页与断线恢复

`after` 为排他原始序号，默认 0，范围 0 到 9223372036854775807。`limit` 默认 20，范围 1 到 100。只接受十进制整数，拒绝空值、重复和未知参数。大游标用十进制字符串或 BigInt 传入，避免先转换成 Number。示例使用支持 JSON.parse 源文本上下文的运行环境解析超出安全整数的序号。

每项包含稳定的 `id = session_id/sequence`、`sequence`、`timestamp`、`type`、`actor` 和 `summary`，按需附消息 ID、接收方、证据或知识引用、操作、工单 ID 与版本或候选经验 ID。消息交接合在主记录上。人工操作登记和实际工单变更各自保留。重试、退回和再次复拍使用各自的原始序号。历史资料、心跳和模型调用日志不作为当前事实展示。

```js
let after = 0;
for (;;) {
  const batch = await page(sid, after, 20);
  for (const item of batch.items) console.log(item.id, item.summary);
  after = batch.next_after;
  if (!batch.has_more) break;
}
// 下次用同一 after 追赶页间新增节点。
```

- timeline 用 next_after 续读。它可以跨过噪声。has_more 为 false 表示已读到本次水位，超前游标保持原值。
- [SSE v1](swarm-api-contract.md) 首次从 overview.last_sequence 订阅 `/api/swarm/sessions/{sid}/stream?after=…`，随后只推进已消费的原始事件 ID。自动重连使用 Last-Event-ID，手动重连调用 `live.connect()`。重要事件合并刷新，重连时重读快照。
- 概览使用独立请求序号丢弃旧响应。retry 可以在同一水位将 failed 改成 queued。即便序号相同，也应接受后来请求的状态。写操作取得回执或失败后调用 `await live.refresh()`。

### 审批和验收前重读

每个动作需要非空 note。supply_photo 和 feedback 还需新的同一事件现场照片编号。以最新 required_inputs 为准。以下函数只准备提交内容，真正提交仍由用户确认后调用原有 actions 接口。

```js
async function prepare(sid, seen, action, note, evidence_refs = []) {
  const current = await assistant(sid);
  const p = current.pending_action;
  if (!p?.actions.includes(action) || p.interrupt_id !== seen.interrupt_id ||
      p.expected_version !== seen.expected_version || p.work_order_id !== seen.work_order_id) {
    throw new Error('中断已改变，请重新核对');
  }
  const {actions, ...context} = p;
  return {session_id:sid, action_id:crypto.randomUUID(), ...context, action, note, evidence_refs};
}
```

相同操作重放必须复用原 action_id 和完全相同的正文。收到 409 时先刷新并核对，不自动重发。retry、cancel、审批校验和授权仍由原服务处理。查询不会重新访问文件、知识库或设备去证明外部状态仍有效。

## 四个实测响应

以下为 Python 回环服务、真实 LangGraph、本地模型替身及模拟证据的一次冲突演练。两个电气观测的值分别为 active 和 clear。可对照 [examples.json](../contracts/examples.json) 验证响应。Node Mock 使用自己的内存记录和模拟标识，同步消息可证明已提交模拟结果，不能推断未记录的运行时间或独立印证。

### `GET /api/agents`

```json
{
  "agents": [
    {
      "id": "sense",
      "name": "感知",
      "duty": "采集、整理证据并记录缺口",
      "inputs": ["incident", "evidence_request"],
      "outputs": ["evidence_bundle"]
    },
    {
      "id": "analysis",
      "name": "研判",
      "duty": "核对依据、评估风险并提出建议",
      "inputs": ["evidence_bundle", "knowledge_result"],
      "outputs": ["evidence_request", "knowledge_request", "plan", "no_action", "needs_review"]
    },
    {
      "id": "handle",
      "name": "处置",
      "duty": "生成工单并跟踪人工处置进度",
      "inputs": ["plan", "work_update"],
      "outputs": ["work_order"]
    },
    {
      "id": "summarize",
      "name": "复盘",
      "duty": "整理验收结果、生成报告和候选经验",
      "inputs": ["work_order"],
      "outputs": ["incident_report"]
    }
  ]
}
```

### `GET /api/agents/status`

```json
{
  "as_of": "2026-12-19T10:27:54.767Z",
  "total_sessions": 1,
  "session_counts": {
    "queued": 0,
    "running": 0,
    "needs_review": 1,
    "waiting_evidence": 0,
    "waiting_human": 0,
    "failed": 0,
    "completed": 0,
    "cancelled": 0
  },
  "agents": [
    {"id": "sense", "running_sessions": 0},
    {"id": "analysis", "running_sessions": 0},
    {"id": "handle", "running_sessions": 0},
    {"id": "summarize", "running_sessions": 0}
  ],
  "human_pending_count": 1,
  "pending_items": [
    {
      "session_id": "SWARM-3291a02242ac44b98735c931980868e1",
      "incident_id": "EVT-API-D06905A509E0",
      "status": "needs_review",
      "label": "等待人工复核"
    }
  ],
  "pending_truncated": false
}
```

### `GET /api/swarm/sessions/SWARM-3291a02242ac44b98735c931980868e1/overview`

```json
{
  "session_id": "SWARM-3291a02242ac44b98735c931980868e1",
  "incident_id": "EVT-API-D06905A509E0",
  "mission_binding": {
    "mission_id": "MIS-900ee32124024454bfd0003c353c349e",
    "mode": "exercise",
    "catalog_version": "tuanshan-v1",
    "target_id": "P04-SENSOR",
    "observation_id": "OBS-e8e30a567e4b40388fabf5e1c39286b6",
    "observed_at": "2026-12-19T10:27:54.714Z",
    "category": "indicator_anomaly",
    "evidence_id": "EV-D03E6F925F7E40AF88CAF881682AAA25"
  },
  "as_of": "2026-12-19T10:27:54.764Z",
  "last_sequence": 71,
  "provenance": {"execution": "mock_model", "evidence": "mock_robot"},
  "status": "needs_review",
  "stage": "manual_review",
  "current_step": "review",
  "active_agent": null,
  "summary": "传感观测存在冲突，当前风险尚未确认。核对冲突观测的来源和时间并登记复核结果。",
  "agents": [
    {"id": "sense", "state": "completed", "summary": "已整理原图和传感观测"},
    {"id": "analysis", "state": "completed", "summary": "发现观测冲突，需人工复核"},
    {"id": "handle", "state": "not_started", "summary": "处置 · 尚无执行记录"},
    {"id": "summarize", "state": "not_started", "summary": "复盘 · 尚无执行记录"}
  ],
  "initial_risk": "medium",
  "assessment": {
    "decision": "needs_review",
    "recorded_severity": "low",
    "message_id": "94d55beb29a5438cb59664c2837184b0",
    "evidence_refs": ["SN-A1", "SN-A2", "EV-D03E6F925F7E40AF88CAF881682AAA25", "SN-T1"],
    "knowledge_refs": [],
    "basis": "recorded",
    "finding": "conflict",
    "severity": "unassessed"
  },
  "evidence": {
    "photos": [{"id": "EV-D03E6F925F7E40AF88CAF881682AAA25", "source": "mock_robot", "usage": "cited"}],
    "sensors": [
      {
        "id": "SN-A1",
        "source_id": "M1",
        "asset_id": "P04-CAB",
        "metric": "alarm",
        "value": "active",
        "unit": "",
        "observed_at": "2026-01-01T00:00:12Z",
        "status": "available",
        "batch_digest": "d7d7b4f3b8a0ae1f3bcf6fa905e0463d184f489a873f33991f00eb6691db47f2",
        "revision": 1,
        "usage": "conflict"
      },
      {
        "id": "SN-A2",
        "source_id": "M2",
        "asset_id": "P04-CAB",
        "metric": "alarm",
        "value": "clear",
        "unit": "",
        "observed_at": "2026-01-01T00:00:12Z",
        "status": "available",
        "batch_digest": "d7d7b4f3b8a0ae1f3bcf6fa905e0463d184f489a873f33991f00eb6691db47f2",
        "revision": 1,
        "usage": "conflict"
      },
      {
        "id": "SN-T1",
        "source_id": "AIR",
        "asset_id": "P04-SENSOR",
        "metric": "temperature",
        "value": 77,
        "unit": "F",
        "observed_at": "2026-01-01T00:00:12Z",
        "status": "available",
        "batch_digest": "d7d7b4f3b8a0ae1f3bcf6fa905e0463d184f489a873f33991f00eb6691db47f2",
        "revision": 1,
        "usage": "cited"
      }
    ],
    "knowledge": [
      {
        "id": "KB-006@1#s1",
        "document_id": "KB-006",
        "version": "1",
        "revision_digest": "02a772315980338e1d8a4feefc0c07a5145f694672962fd09a03b28359f64ab1",
        "usage": "retrieved"
      }
    ],
    "gaps": [
      {"kind": "conflict", "evidence_refs": ["SN-A1", "SN-A2"], "source": null},
      {"kind": "missing", "evidence_refs": [], "source": "lidar"},
      {"kind": "uncorroborated_alarm", "evidence_refs": ["SN-A1"], "source": null},
      {"kind": "unknown", "evidence_refs": [], "source": null}
    ],
    "truncated": false
  },
  "work_order": null,
  "report_available": false,
  "report_id": null,
  "lesson_id": null,
  "device_verification": "unknown",
  "hazard_verification": "unknown",
  "pending_action": {"interrupt_id": "4d4016f6774edf8a9f09e4c89cbb80eb", "actions": ["reassess", "record_review"]},
  "next_step": {
    "owner": "operator",
    "label": "核对冲突观测的来源和时间并登记复核结果",
    "required_inputs": {"reassess": ["note"], "record_review": ["note"]}
  }
}
```

### `GET /api/swarm/sessions/SWARM-3291a02242ac44b98735c931980868e1/timeline?after=39&limit=2`

```json
{
  "session_id": "SWARM-3291a02242ac44b98735c931980868e1",
  "incident_id": "EVT-API-D06905A509E0",
  "last_sequence": 71,
  "items": [
    {
      "id": "SWARM-3291a02242ac44b98735c931980868e1/40",
      "sequence": 40,
      "timestamp": "2026-12-19T10:27:54.743Z",
      "type": "evidence.conflict",
      "actor": "sense",
      "summary": "传感观测存在冲突",
      "evidence_refs": ["SN-A1", "SN-A2"]
    },
    {
      "id": "SWARM-3291a02242ac44b98735c931980868e1/41",
      "sequence": 41,
      "timestamp": "2026-12-19T10:27:54.744Z",
      "type": "evidence.collected",
      "actor": "sense",
      "summary": "感知已整理证据并交给研判",
      "message_id": "1a8ea2b038264acc81a2679e2fbca2c8",
      "evidence_refs": ["SN-A1", "SN-A2"],
      "recipient": "analysis"
    }
  ],
  "next_after": 49,
  "has_more": true
}
```

## 存储与本地复验

动态查询使用当前实例 operations.sqlite3 的只读连接、query_only 和显式 BEGIN。锁等待最多 10 ms，SQLite 进度检查与 Python 投影共享 150 ms 读取预算。目录不访问数据库。团队统计执行三条业务 SQL。概览执行三条，时间线执行一到三条，按会话和事件范围读取。分页时仅回查此前的业务身份以跨页去重。没有新增索引、业务表、后台任务或写入路径。

按[开发指南](development.md)安装隔离依赖。以下命令使用临时合成数据库和动态回环端口，性能输出放在工作树外。

```sh
.venv/bin/python -m unittest discover -s tests -p 'test_agent_team*.py' -v
node --test tests/agent-team.test.mjs
npm --prefix frontend run test:mock-contracts
npm --prefix frontend run test:contracts
PYTHONPATH=.:tests .venv/bin/python tests/agent_team_perf.py --output "${REPORT_DIR:?}/performance"
```

回退时先停止调用新接口及隔离服务，等待在途请求结束。保留业务库、伴随文件、原图和检查点，恢复原版本代码后核对中断、工单、报告、候选经验回执和设备风险锁。不要清库或重发命令。
