# 工单与消息中心接入手册 · V0.11.1

值班人员可以在 [独立看板](external-dashboard.md) 办理人工工单、查看待办、补拍和核对回执。关闭 Live、相机和模型后，人工单及站内通知仍可用。Swarm 工单由原会话生成，两处入口共享编号、版本、授权和回执。现场隐患、设备核验、工单验收、任务归档和经验审核各有独立结论。

前端先用下面任一方式跑通页面，再对照[状态与按钮](#状态与按钮)、[请求与回执](#请求与回执)和[中断及失败恢复](#中断及失败恢复)。存储设计见 [ADR 0111](adr/0111-work-orders-inbox.md)。HTTP 0.11.1 保留原 62 项，新增 10 项。SDK 0.10.8 的 14 项映射和 SSE v1 保持兼容，含本次新增功能的 58 项直接走 HTTP。

## 三种本机启动方式

从同一个独立工作树的根目录开两个终端。按[开发指南](development.md)准备 Python 3.11 的 `.venv`、锁定依赖与 Node 26.2。独立页面只用浏览器 API 和 Node 标准库。需要 React 工作台时先在该树安装锁定的前端依赖。每种方式选一个独立浏览器配置，防止同主机不同端口共用 Cookie。所有演练都在回环地址运行。切换方式前先用 Ctrl+C 停止两个终端的进程。

### A · Live 关闭，独立办公

终端一启动 Python。标准隔离启动器关闭 Live，`--simulate-devices` 也不会开启 Live。

```bash
.venv/bin/python -m scripts.isolated_dev backend --port 8894 --auth session --dashboard-mode external
```

终端二提供页面和同源代理。

```bash
node docs/external-dashboard/build.mjs
node docs/external-dashboard/proxy.mjs --backend http://127.0.0.1:8894 --port 5194
```

打开 [5194 登录](http://127.0.0.1:5194/auth/login?next=missions)，只在本机读取 `data/development/session` 第二行的密码。进入 [工单中心](http://127.0.0.1:5194/#/work-orders)，新建人工单，填写标题、责任岗位和要求。点击“核对内容”并确认。用“查看工单”打开详情，填写说明后依次编辑、审批、签收、文字反馈、退回、再次反馈和验收。应到 v8。进入[消息中心](http://127.0.0.1:5194/#/notifications)，按编号筛选，勾选消息并标读。重启后用相同编号核对版本和时间线。此模式的数据保存在当前工作树的 `data/development/`。

### B · Python 双入口演练

终端一构建原工作台，启动独立测试夹具。夹具用真实 Python Runtime、SQLite 和 LangGraph，注入模型替身、合成原图、传感批次和本机模拟设备。两个 P04-SENSOR 事件各有一张 v1 草稿。终端打印两组编号。停止进程时清理临时数据。

```bash
npm --prefix frontend run build
PYTHONPATH=.:tests .venv/bin/python tests/work_orders_fixture.py --demo
```

终端二使用演练端口。

```bash
node docs/external-dashboard/build.mjs
node docs/external-dashboard/proxy.mjs --backend http://127.0.0.1:8895 --port 5195
```

打开 [5195 登录](http://127.0.0.1:5195/auth/login?next=missions)，夹具密码 `roadwatch-mock-only` 仅供本机演练。在[工单中心](http://127.0.0.1:5195/#/work-orders)选第一张待审批单，用新标签打开“原工作台”。地址为 `/swarm.html?mode=live&session=<sid>`。保持两页可见，每一步等两个页面显示对应版本或下一操作，再继续。

| 版本 | 从哪里操作 | 看到的结果 |
|---|---|---|
| v1 | Handle 生成草稿 | 待审批，0 条业务回执 |
| v2 | 中心审批 | 待签收 |
| v3 | 工作台签收 | 待反馈 |
| v4 | 中心点“任务补拍”，使用照片 A 反馈 | 待验收 |
| v5 | 工作台填写理由并退回 | 待反馈，中心可看退回说明 |
| v6 | 中心重新补拍，用照片 B 反馈 | 待验收，两次反馈分开保留 |
| v7 | 工作台确认验收 | 已验收，6 条业务回执、7 条流转通知 |

再等事件报告、候选经验和会话结束，打开所属任务核对当前详情。第二张单反向走一次，由工作台审批、中心签收、工作台任务补拍并反馈、中心验收。结果应到 v5。验收不会触发设备指令。即使已验收，现场隐患仍可为“未核实”。

### C · 纯 Node Mock

终端一使用进程内模拟数据，重启清空。工作台和中心读取同一个 Mock 实例。无需 Python、模型密钥或真实设备。

```bash
npm --prefix frontend run build
node frontend/dev/mock-office.mjs
```

终端二仍用 5195 代理。

```bash
node docs/external-dashboard/build.mjs
node docs/external-dashboard/proxy.mjs --backend http://127.0.0.1:8895 --port 5195
```

使用 [5195 登录](http://127.0.0.1:5195/auth/login?next=missions) 和 `roadwatch-mock-only`。可直接建人工单，也可打开[预置事件](http://127.0.0.1:5195/#/work-orders?incident_id=EVT-API-000000000001)，明确点击“创建或复用会话”并确认。先到[消息中心](http://127.0.0.1:5195/#/notifications)看补证提醒，此时还没有主单。通过提醒进入原工作台。在这份合成数据中，按下文抓拍和登记一张 `M-04`、`P04` 的新照片，填写证据编号与说明，提交补拍。回中心看 v1、审批，在工作台签收，再核对中心 v3。Mock 用于接线和交互，持久化、断电、锁和真实图执行请用方式 A、B 或文末专项。

## 状态与按钮

工单详情返回 `source`、`status`、`version`、`pending`、`allowed_actions`、`required_inputs`。仅在可办且已核对当前授权时呈现允许的动作。以下是常见上限，每项都要先填 `note` 再确认。创建单独使用标题和要求。

| 工单状态 | 人工单 | Swarm 工单在 `waiting_human` 时 |
|---|---|---|
| `draft` | `edit` 编辑、`approve` 审批、`reject` 拒绝 | 审批、拒绝、按中断转复核 |
| `approved` | `acknowledge` 签收 | 签收、按中断转复核 |
| `acknowledged` | `feedback` 文字反馈，可引用现存证据 | 反馈必须有本轮新照片，也可按中断转复核 |
| `awaiting_acceptance` | `return_for_followup` 退回、`accept` 验收 | 退回、验收、按中断转复核 |
| `resolved`、`rejected`、`needs_review` | 已终止流转 | 关闭工单按钮，按会话的实际待办继续 |

转复核使用 `request_review`。拒绝或转复核后，工作台可能仍需 `record_review` 登记结论。补证 `supply_photo`、重新研判 `reassess` 和登记复核属于会话动作，按当前中断走原会话接口。未出单时不要自行补造主单或添加版本。`accepted=true` 表示确实到达已验收的版本。会话完成、审批登记、复核完成均不足以推出验收。

人工单的编辑只允许修改 `title`、`requirements`、`owner_role`、`priority`、`due_at` 中有变化的字段，提交非空 `changes`。优先级支持 `low`、`normal`（默认）、`high`、`urgent`，时间需含秒和时区，`null` 可清空。创建为 v1，编辑和每个成功动作各增加一个版本。时间线保留创建及所有版本的快照，详情中的业务回执从第一次修改开始计算。

## 请求与回执

全部十项都需要部署授权操作席。浏览器用同源 session，保留 Origin、Cookie、错误响应和 `X-Request-ID`。服务端代理保管 Bearer token，`local_trusted` 仅供本机直连。请求体用 `application/json`，上限 16 KiB。业务响应均为 `no-store`。原始字段和反例见 [OpenAPI](../contracts/openapi.json)、[契约样例](../contracts/examples.json)及[双端旅程](../contracts/journeys.mjs)。

| 方法及路径 | 结果 |
|---|---|
| `GET /api/work-orders` | 200，工单列表，可按事件定位 |
| `POST /api/work-orders` | 201，人工单或补充协作单的创建回执 |
| `GET /api/work-orders/{order_id}` | 200，现行状态、办理依据、回执和协作关系 |
| `GET /api/work-orders/{order_id}/timeline` | 200，按序分页的版本、登记和实际提交 |
| `POST /api/work-orders/{order_id}/actions` | 人工 200，Swarm 登记 202 |
| `GET /api/notifications` | 200，消息列表、未读数和待办数 |
| `GET /api/notifications/{notification_id}` | 200，发生时事实、现行状态和站内定位 |
| `POST /api/notifications` | 201，普通通知的发布回执 |
| `POST /api/notifications/read` | 200，明确选中的消息编号和标读回执 |
| `POST /api/dispatch/receipts/lookup` | 200，按范围核实原回执，找不到时 404 |

### 人工闭环

以下 JSON 使用合成编号。系统生成的工单、任务、会话、证据和消息编号均应从实际响应取得。每次新决定生成独立的 `action_id`，重放保留原字段和值。人工操作号在同一个部署的办公库全局唯一，允许 `A-Z a-z 0-9 _ . : -`，最长 100 个字符。

`POST /api/work-orders` 创建草稿。标题、要求、责任岗位分别限 120、2000、64 字，禁止 HTML。点位可独立填写，若指定任务则校验真实任务及点位。

```json
{"action_id":"desk-1","title":"核对交接记录","requirements":"提交书面说明","owner_role":"值班席","priority":"high","due_at":"2027-01-09T18:00:00+08:00"}
```

201 返回创建时的 v1 回执。同号同文重放始终得到这份回执，最新版本另查详情。

```json
{"action_id":"desk-1","scope":"create_order","actor":"部署授权操作席","at":"2026-12-23T08:00:00.000Z","order_id":"WO-MAN-00000000000000000000000000000001","version":1,"previous_version":0,"status":"draft","action":"create","notification_id":"N-M-00000000000000000000000000000001-V1"}
```

对 `POST /api/work-orders/{order_id}/actions` 依次发送下面两条独立请求，每次先读详情确认版本。人工反馈的 `evidence_refs` 可省略，文字回执会标注“人工登记”。如引用证据，只传最多 10 个不同的 `EV-…` 编号。服务端核验关联事件或实际任务点位、来源、登记和原图，不接受文件地址、Base64 或 Swarm 未使用的待用照片。

```json
{"action_id":"desk-2","action":"edit","expected_version":1,"note":"补充期限","changes":{"priority":"urgent","due_at":"2027-01-08T17:00:00+08:00"}}
```

```json
{"action_id":"desk-3","action":"approve","expected_version":2,"note":"按修订要求执行"}
```

要辅助已有业务，使用创建接口，在必填字段之外传 `relation:"supplement"`、`reason` 和唯一关联目标。目标为 `related_order_id` 或 `related_incident_id`，另一字段完全省略。只允许直接关联原单，不能串联协作单。单号引用会继承已核实的事件、任务和点位。反查原单详情的 `supplements`，或按相应 `related_*` 筛选。协作单使用独立人工版本，不改变事件、主单、任务、设备或隐患状态。

```json
{"action_id":"desk-4","title":"资料复核","requirements":"整理两轮回执","owner_role":"资料席","relation":"supplement","related_order_id":"WO-MAN-00000000000000000000000000000001","reason":"夜班交接"}
```

### Swarm 原生动作与补拍

用 `GET /api/work-orders?incident_id=<业务事件号>` 返回的 `locator` 查原单。业务事件号对应任务 `incidents[].event_id`，SSE 的 `event_id` 则是 `sid/sequence`。演示图片、回放号和浏览器本地草稿没有此关联。`not_started` 时只有操作员明确确认才调用 `POST /api/swarm/sessions`，正文为 `{"incident_id":"EVT-API-000000000001"}`。已有会话先检查 `session_id`、`state` 和 `unavailable_reason`。区分排队、处理、待补证、无方案、复核、已出单与来源不可用。

读取详情，在展示和提交时分别读取 `GET /api/swarm/sessions/{sid}/overview`。核对 `next_step.owner=operator`、`pending_action.actions`、`next_step.required_inputs`、工单及版本、会话、任务绑定、证据和研判依据。如有变化，撤销本次确认并重新展示。下面是审批请求，路径中的工单号必须和正文一致。

```json
{"action_id":"shift-38","action":"approve","note":"已逐项核对","session_id":"SWARM-00000000000000000000000000000001","interrupt_id":"INT-00000000000000000000000000000001","work_order_id":"WO-EVT-API-000000000001","expected_version":1}
```

两入口共用 `(sid, action_id)` 和 `(sid, interrupt)`。保留原正文，包括 `session_id` 的有无、`evidence_refs` 的省略或显式空数组。202 只确认登记，返回原生会话快照。以 `workorder.created` 或 `workorder.updated` 和对应版本核实实际流转。`approval.received`、`registration.sequence` 用于核查登记。`committed_sequence` 指向最近真实提交。执行失败、转复核或取消时，不能根据已登记的意图改写工单状态。

- **任务补拍** 先重读任务、事件、绑定点位和观察编号，向 `POST /api/missions/{mission_id}/captures` 发送 `X-RoadWatch-Capture: 1` 和带 `action_id`、`expected_revision`、`event_id`、`target_id` 的 JSON。仅把本次中断之后得到的新编号传入 `feedback.evidence_refs`。退回后另拍一张，联合演练还会排除同内容换编号。
- **普通事件** 从 `original_evidence_id` 取原记录，按原机器人、任务文本和点位抓拍及登记。中心可点“现场抓拍”。下面代码仅在方式 C 的已登录同源页面、预置事件进入待补证后执行一次。将返回的编号填到工作台“新抓拍证据编号”。补证会消费该照片，后续工单反馈需重新拍摄。

```js
async function mockPhoto() {
  const picture = await fetch('/api/robots/TRON1-01/capture', {
    method: 'POST', headers: {'X-RoadWatch-Capture': '1'}
  })
  if (!picture.ok) throw Error('先核查抓拍结果')
  const {evidence_id} = await picture.json()
  const tagged = await fetch('/api/evidence/' + evidence_id, {
    method: 'PATCH', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({mission_id: 'M-04', inspection_point_id: 'P04'})
  })
  if (!tagged.ok) throw Error('请核查登记记录')
  return evidence_id
}
await mockPhoto()
```

### 消息、标读和核查

`POST /api/notifications` 只接受普通站内文字、可选岗位及最多一个经核实的工单或任务编号。无外部跳转，也不向外部联系人投递。身份为“部署授权操作席”。岗位用于分派和筛选，所有获授权的操作席均可读，按部署共享标读状态。

```json
{"action_id":"desk-5","title":"夜班交接","content":"请核对书面说明","owner_role":"值班席","order_id":"WO-MAN-00000000000000000000000000000001"}
```

`POST /api/notifications/read` 每次显式选择 1 至 100 个不同编号。任一不可用则整批失败，并发到达的新消息不会被标读。

```json
{"action_id":"desk-6","notification_ids":["N-M-00000000000000000000000000000001-V1"]}
```

`POST /api/dispatch/receipts/lookup` 查办公回执。`scope` 可为 `create_order`、`order_action`、`publish` 或 `read`。仅 `order_action` 要求 `order_id`。核实操作号、范围、目标、动作和前后版本，标读另核对编号清单。

```json
{"scope":"order_action","order_id":"WO-MAN-00000000000000000000000000000001","action_id":"desk-3"}
```

## 筛选、统计和更新

| 范围 | 可用参数 |
|---|---|
| 两种列表 | `source=manual\|swarm`、`owner_role`、`mission_id`、`pending=true\|false` |
| 工单 | `status`、`target_id`、`priority`、`incident_id`、`related_incident_id`、`related_order_id` |
| 消息 | `type=work_order\|evidence\|review\|announcement`、`order_id`、`unread=true\|false` |
| 列表和时间线 | `limit` 默认 20，最大 100。继续时把 `next_cursor` 原样作为 `cursor`，保持路径、筛选条件和页大小 |

1. 两种列表按发生时间和稳定编号倒序。`watermarks` 为各来源的首屏水位。后续页保持首屏版本和计数。新增或更新请刷新首屏。游标限当前实例，最长 5 分钟，也可能因容量或重启失效。时间线按提交序号正序。水位、`through` 和时间线序号用十进制字符串。原生 overview 和 SSE 仍按原契约发送数字，使用[无损解析示例](external-dashboard/receipts.mjs)保护 64 位序号。
2. `total`、`pending_count`、`unread_count` 均按当前筛选统计。每个有效版本只有一条流转通知，补证或复核按真实中断记录。`pending_count` 只计算当前可办事项，`unread_count` 只看阅读状态。已办理仍可未读，标读不代替签收。打开列表或详情不会标读。旧消息保留当时事实，显示当前状态及已结束、已替换或暂不可办的原因。办理前重新读取目标。
3. `sources` 区分 `available`、`absent`、`LIVE_DISABLED`、`RUNTIME_CLOSED` 及故障原因。`partial=true` 只展示 `count_scope` 内可核验的统计。已读来源异常时 `unread_count=null`，按未读筛选会报错。无日志与数据不可用需分别呈现。`supplements=null` 表示协作来源暂不可读。
4. 示例在页面可见时约每 1.45 秒重读首屏或详情。翻页保留快照，隐藏或路由切换取消读取，恢复时重读。处理过期、存储忙或断线时先停止办理，恢复后重新确认。此处没有新增订阅协议。

## 中断及失败恢复

在发 POST 前冻结正文、操作号和提交前的 `last_sequence`。示例仅把尚未确认的办公或工单请求暂存在本标签页 `sessionStorage`，核实后清除。这里可能含有操作说明，请保护好该浏览器配置。浏览器禁用存储时只能在当前页面内核查。关页或清除浏览数据可能丢失待核查上下文。不得把凭据、照片、确认过的工单或待办台账写入浏览器存储。

| 场景 | 操作 |
|---|---|
| `AUTH_REQUIRED` 或登录过期 | 重新登录，再打开原站内地址，核查待确认项。`ORIGIN_REJECTED` 先检查 Host、Origin 和同源代理 |
| `INVALID_REQUEST`、`INVALID_EVIDENCE`、`EVIDENCE_CONFLICT` | 核对字段、任务、点位、原图和新抓拍资格。不要换编号重用旧图 |
| `INVALID_CURSOR` | 丢弃过期游标，重新读首屏。跨筛选、跨实例、重启后同样处理 |
| `REVISION_CONFLICT` 或 `STALE_ACTION_CONTEXT` | 重读详情和原中断，展示变化，操作员重新决定。禁止把旧确认套在新版本上 |
| `ACTION_ID_CONFLICT` | 停止重放，核对原号、正文和已有回执。变更正文需独立的新决定 |
| `STATE_CONFLICT` 或 `AUTHORIZATION_INVALID` | 检查当前状态、历史一致性及知识或传感依据。必要时进入原工作台复核 |
| `LIVE_DISABLED`、`RUNTIME_CLOSED` 或存储故障 | Swarm 只读或不可用。人工业务可单独筛选 `source=manual`。读取繁忙可稍后重读，写入先核实结果 |
| 断线、代理代答、`WRITE_RESULT_UNKNOWN`、无有效响应头 | 保留原操作及上下文，人工业务查原回执，Swarm 查原始 SSE。不得自动补发、换号或凭相同目标状态判成功 |

核查 Swarm 时从 `GET /api/swarm/sessions/{sid}/stream?after=<提交前序号>` 连续读取原始 SSE v1。忽略心跳。逐帧核对序号、`event_id`、`session_id`、`incident_id`。在 `approval.received` 匹配 `client_action_id`、`action`、`update.action`、`update.order_id`、说明及证据。内部 `action_id` 与客户端操作号分开。缺帧、超时、正文不符或只见消息摘要时保持待核查。只有操作员明确决定后才可原号原文重放。核实登记后仍要等待对应工单事件。抓拍结果不明时先按任务或证据记录核对，避免重复采集。

## 升级与回退

1. 先停写，停止占用同一数据目录的进程。协调备份运行日志、LangGraph 检查点、证据和原图、任务、知识、传感、设备、办公库及 SQLite 伴随文件。按实例成组保存，先在独立副本预演。
2. 使用同一实例配置启动新版。人工业务在证据目录使用独立 `dispatch.sqlite3`。空实例首次 GET 不建业务库。有 Swarm 历史时记录一次分界，分界前的已办提醒默认已读，当时有效的待办保留未读。后续新增默认未读，显式标读优先。启动遇到源故障先核实 `sources`，恢复后检查分界、原编号、版本、登记和回执。只读查询不推进会话。
3. **只切看板** 时停止外置代理，让同源入口回到 `dashboard_mode=bundled` 并重启后端。沿用原数据目录和 API，用原工单号核对。内置看板中的浏览器演示记录仍留在原浏览器，未导入新库。切回 `external` 时恢复同源代理，再验证登录与深链。
4. **回退程序** 时重新停写和备份，在副本验证旧后端可以读取原会话。旧版看不到新增的办公业务和已读状态。完整保留办公库、审计、原回执、检查点、原图、伴随文件及所有权文件。不得清库、删除锁、用早期快照覆盖更新的回执或撤销已执行动作。再次升级时核查停用期间产生的事件和通知，避免双实例写入。
5. **容量边界** 首屏用集合查询校验并排序公开摘要，工作量随匹配记录和参与校验的源记录增长。Python 每个实例最多保留 32 MiB 压缩续页数据。宽查询超出限制时缩小范围。大规模部署先测同量级数据。本机合成样本耗时不能作为现场保证。

## 本机复验

先按[开发指南](development.md)准备锁定 Electron 归档、完整 SHA-256 历史和前端构建。升级脚本从 V0.11.0 的固定提交导出到临时目录，强制退出仅作用于它启动的测试子进程。

```bash
export REPORT_DIR="$(mktemp -d /tmp/roadwatch-v0111.XXXXXXXX)"
PYTHONPATH=.:tests .venv/bin/python -m unittest -v test_work_orders test_work_orders_live
node --test tests/dispatch-receipts.test.mjs tests/mock-api.test.mjs
PYTHONPATH=.:tests .venv/bin/python tests/work_orders_upgrade.py
PYTHONPATH=.:tests .venv/bin/python tests/work_orders_perf.py --output "$REPORT_DIR/perf.json"
npm --prefix frontend run build
scripts/test-electron.sh external-dashboard
RW_WORK_ORDERS_DIR="$REPORT_DIR/browser" scripts/test-electron.sh work-orders
PYTHON="$PWD/.venv/bin/python" node scripts/sdk_scenarios.mjs verify --all
```

浏览器证据在 `$REPORT_DIR/browser`。`verified.json` 是两条 Python 演练的逐版本核查，`authority.json` 是停写后读取的权威登记与事件，`office.json` 和 `ordinary-result.json` 分别记录办公恢复及普通事件反馈，`mock-office.json` 单独记录 Mock。交付前仍需执行模块、完整 BASE 变更检查和全量组合验证。
