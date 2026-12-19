# RoadWatch 轻量 SDK 快速入门

`@roadwatch/sdk@0.10.8` 是私有 ESM 包，面向 RoadWatch V0.10.7 的 HTTP 契约和 SSE v1。
综合态势、智能体工作台和全局助手共用同一监听实例的会话。SDK 不保存业务副本，不改变审批和设备权限。
只安装本地压缩包，运行时第三方依赖为零。公开声明随包提供。请勿从 `dist` 深层导入。

## 从空目录接通

准备 Node 26、npm 12、交付目录、已运行的隔离服务、对应的操作席授权和已上报的演练事件编号。
在交付目录设置 `DELIVERY`，再到一个新目录安装。压缩包和校验文件要放在一起。

```bash
export DELIVERY="$PWD"
(cd "$DELIVERY/package" && sha256sum -c SHA256SUMS)
mkdir "$HOME/roadwatch-consumer"
cd "$HOME/roadwatch-consumer"
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund "$DELIVERY/package/roadwatch-sdk-0.10.8.tgz"
cp -R "$DELIVERY/examples" ./examples
node --input-type=module -e "import {createRoadWatch} from '@roadwatch/sdk'; console.log(typeof createRoadWatch)"
```

应输出 `function`。在已授权的 Node 服务端设置固定的 `RW_SDK_URL` 和 `RW_SDK_AUTH=token`，
通过服务的密钥注入机制提供 `RW_SDK_TOKEN`。勿将令牌写入命令行、网页、日志或版本库。
在本机演练时，也可选择后端已启用的回环直连模式。以下端口仅为演练示例。

```bash
export RW_SDK_URL=http://127.0.0.1:8889
export RW_SDK_AUTH=local_trusted
unset RW_SDK_TOKEN
node examples/dashboard.mjs
```

### 身份选择

| 入口 | 条件 | 请求边界 |
|---|---|---|
| 浏览器 `@roadwatch/sdk` | 先在同源 `/auth/login` 登录。默认 `auth: 'session'` | 使用 HttpOnly Cookie。同源 `/proxy`、`/proxy/api/` 均落到 `/proxy/api`。不自行登录。 |
| 服务端 `@roadwatch/sdk/node` | `auth: 'token'` 加固定绝对 `baseURL` 和 `token` | 仅请求配置的基址，使用 Bearer 请求头。远端要求 HTTPS。Node 不保存浏览器 Cookie。 |
| 两个入口的 `local_trusted` | 后端已启用本机演练模式 | 仅 HTTP 直连 localhost 或 127.0.0.1，端口须与监听端口匹配。Node 发送同源 Origin，浏览器需同源 Origin 或 GET Referer。禁用转发代理。 |

基址使用站点根路径或以斜线开头的同源子路径。拒绝内嵌口令、查询串、片段、路径逃逸、重复 `/api/api` 和重定向。
不要把用户输入作为服务基址。各实例独立维护取消、订阅和提交。调用 `rw.close()` 会中止本实例的在途请求。
导入及创建客户端不会联网或启动计时器。传入的自定义 `fetch` 能看到凭据和业务内容，必须由调用方信任并遵守原地址、凭据、取消及禁止重定向的要求。

```js
import {createRoadWatch} from '@roadwatch/sdk/node';
const rw = createRoadWatch({
  baseURL: process.env.RW_SDK_URL,
  auth: 'token',
  token: process.env.RW_SDK_TOKEN,
});
try {
  const team = await rw.agents.status();
  console.log(team.total_sessions, team.human_pending_count);
} finally {
  rw.close();
}
```

## 三个入口

| 示例与命令 | 权限与预期 | 失败及清理 |
|---|---|---|
| [综合态势](sdk-examples/dashboard.mjs) `node examples/dashboard.mjs` | health 和 capabilities 公开。其余需操作席。显示接单状态、四角色、负载和待办。 | `LIVE_DISABLED` 表示未启用，`total_sessions=0` 表示空场。503 的团队状态不得显示为零。程序结束关闭客户端。 |
| [智能体工作台](sdk-examples/workbench.mjs) `node examples/workbench.mjs --incident "$INCIDENT_ID"` | 使用已上报的演练事件和合法新照片。也可用 `--evidence "$EVIDENCE_ID"` 或 `--sid "$SID"`。显示首次快照和增量刷新。 | 403 恢复身份，404 检查事件或等待报告。`quit` 关闭订阅和客户端。待核查时先记录非敏感关联号。 |
| [全局助手](sdk-examples/assistant.mjs) `node examples/assistant.mjs "$SID"` | 已授权的会话。一次正常概览 GET 展示阶段、风险、依据、缺口与下一步。 | 会话不存在返回 404。冲突保留两路观测和 `unassessed`，仅按实际待办展示操作。读完即关闭。 |

示例共用 [connect.mjs](sdk-examples/connect.mjs)。每次启动时明确选择身份，不会自动切换。
综合态势中 HTTP 200 只保证该请求成功。`ready: false` 保留 `reason_code`，模型 `unknown`、组件 `degraded`、待复核、失败和未验证状态均按原值呈现。

浏览器页面通过项目打包工具导入 ESM。全局助手的最短调用如下。渲染时将外部内容视为文本。

```js
import {createRoadWatch} from '@roadwatch/sdk';
const rw = createRoadWatch({baseURL:'/api'});
try {
  const view = await rw.swarm.overview(sid);
  render(view.summary, view.assessment, view.evidence, view.next_step);
} finally {
  rw.close();
}
```

### 工作台的人工流程

1. 在操作席授权的演练环境中打开工作台，等待 `waiting_evidence`，输入 `inspect` 核对中断和证据。
2. 输入 `submit`，选择 `supply_photo`，填写说明和本次中断后同任务、同点位的新照片引用，输入 `YES` 确认。照片由既有抓拍与登记流程提供。SDK 不负责抓拍。
3. 每轮重新 `inspect`，只在当前中断允许时依次选择 `approve`、`acknowledge`、`feedback`、`accept`。反馈必须用另一张新照片。服务端最终判定授权和证据有效性。
4. 输入 `page` 逐页查看时间线。完成后输入 `report` 查看报告和引用。经验候选仍待单独审核。
5. 可在两个操作席先读取相同待办，由一个操作席确认后，另一个再提交旧决定。旧决定将返回 `stale`，不会发出动作 POST。若在最后一次复读后发生竞争，服务端仍可返回 409。

```js
const decision = await rw.actions.inspect(sid);
if (decision?.pending_action.actions.includes('supply_photo')) {
  const answer = await askOperator(decision);
  if (answer?.confirmed && answer.note?.trim() && answer.newPhotoId) {
    const result = await rw.actions.submit(decision, {
      action:'supply_photo', note:answer.note, evidence_refs:[answer.newPhotoId],
    });
    showResult(result);
  }
}
```

`inspect` 在无操作员待办时返回 `null`。同一决定只用一次。提交前比较中断、工单、研判、授权与证据等业务依据，
排除采样时间和无关事件水位。每次新的明确决定生成一个 `action_id`。`registered` 仅说明已登记，
刷新失败时另有 `refreshError`。`rejected` 按错误表处理。`stale` 要求重读并重新确认。

若超时、断网、发送后取消或成功响应被截断，`check_result` 表示送达结果不确定。
工作台输入 `check` 只读核查。只有连续事件中的会话、事件、序号、`event_id`、`approval.received`、
`client_action_id` 与动作都吻合才能确认。核查默认总时限 5 秒。若仍不确定，操作员核实后可输入
`replay` 并再次输入 `REPLAY`。SDK 复用完全相同的请求字节和动作编号，拒绝并发重放和登记后的重放。

```js
if (result.state === 'check_result') {
  const checked = await rw.actions.check(result.submission);
  showResult(checked);
  if (checked.state === 'check_result' && await operatorConfirmsReplay(checked)) {
    showResult(await rw.actions.replay(result.submission, {confirmed:true}));
  }
}
```

决定和原始正文仅保存在原客户端内存中。刷新、关闭或换设备后无法自动恢复。
先通过授权记录核对 sid、事件、中断、动作编号和时间，再核查会话详情及从提交前水位开始的原始事件。
若缺失精确证明，交由操作席查阅原始业务记录。禁止从页面片段重建请求、仅凭相似工单状态确认或换号重发。
创建会话响应丢失时，先用 `swarm.list()` 按事件定位，再以 `swarm.get(sid)` 核实。

## 订阅、翻页和释放

```js
const sub = rw.swarm.subscribe(sid, {
  onUpdate: render, onError: showError, onState: showConnection,
});
await sub.ready;
// 用户主动刷新时可调用 await sub.refresh()
sub.close();
```

订阅同步返回句柄，自行执行首次加载。`ready` 成功时返回首次概览，失败时拒绝并通知 `onError`。
`loading → connecting → open` 表示已建立流。暂时中断通知 `interrupted`，重新连接后通知 `recovered` 并再读概览。
重连间隔依次为 250、500、1000、2000、4000 ms。认证失效进入 `unauthorized`，协议错误或预算耗尽进入 `terminated`。
主动关闭或取消后 `state` 为 `closed`，可重复关闭。回调抛错以 `callback` 通知，错误回调自身的异常会被隔离。

使用 Fetch 流和 SSE v1。单帧与未完成缓冲上限 1 MiB。建连默认 10 秒，失活默认 90 秒，心跳刷新失活计时。
通知合并窗口 50 ms，持续通知最长等待 250 ms，在途自动刷新合并为一次后续读取。
从首次概览的 `last_sequence` 开始，只用连续消费的原始事件序号续传。发现缺帧保留最后连续水位并重连。
缺帧补齐前保持 `connecting`。即使心跳正常，超过一个失活周期仍未补齐也会报 `gap` 并消耗重连预算。
新的概览和时间线不会推进流游标。并发刷新按请求次序防止旧响应覆盖新状态，同水位的 `failed → queued` 仍会显示。

```js
let after = 0n;
for (;;) {
  const page = await rw.swarm.timeline(sid, {after, limit:20, signal});
  renderItems(page.items);
  after = page.next_after;
  if (!page.has_more || !await userRequestsNextPage()) break;
}
```

`sequence`、`last_sequence` 和 `next_after` 从原始 JSON 数字文本转为 bigint。范围 0 至 9223372036854775807。
输入接受 bigint、十进制字符串或安全整数。输出到文本使用 `String(cursor)`，不要先经 Number。
每次调用返回单页，默认 20，允许 1–100。过滤空页仍按 `next_after` 和 `has_more` 继续。

### React 与 Vue

客户端由上层持有，页面切换只释放自己的订阅，整站退出时再调用 `rw.close()`。框架由消费端提供。

```jsx
function Session({rw, sid}) {
  const [view, setView] = React.useState(null);
  React.useEffect(() => {
    setView(null);
    const sub = rw.swarm.subscribe(sid, {onUpdate:setView, onError:showError});
    return () => sub.close();
  }, [rw, sid]);
  return <p>{view?.session_id === sid ? view.summary : '加载中'}</p>;
}
```

```js
import {shallowRef, watch} from 'vue';
// 在 setup 中同步建立 watch，组件卸载自动停止并执行清理。
const view = shallowRef(null);
watch(() => props.sid, (sid, _, onCleanup) => {
  view.value = null;
  const sub = rw.swarm.subscribe(sid, {onUpdate:v => {view.value = v}, onError:showError});
  onCleanup(() => sub.close());
}, {immediate:true});
```

## 接口对照

### 已封装的 14 个操作

| SDK | operationId | 方法与路径 | 成功 | 其余声明状态 |
|---|---|---|---|---|
| `runtime.health` | `getHealth` | `GET /api/health` | 200 Health | 400 |
| `runtime.capabilities` | `getCapabilities` | `GET /api/runtime/capabilities` | 200 RuntimeCapabilities | 无 |
| `runtime.ready` | `getReadiness` | `GET /api/ready` | 200 LiveReady | 400、403、503 |
| `runtime.status` | `getRuntimeStatus` | `GET /api/runtime/status` | 200 RuntimeStatus | 400、403、503 |
| `agents.list` | `listAgents` | `GET /api/agents` | 200 AgentDirectory | 400、403 |
| `agents.status` | `getAgentTeamStatus` | `GET /api/agents/status` | 200 AgentTeamStatus | 400、403、503 |
| `swarm.list` | `listSwarmSessions` | `GET /api/swarm/sessions` | 200 SwarmSessions | 403、503 |
| `swarm.start` | `createSwarmSession` | `POST /api/swarm/sessions` | 201 SwarmSession | 400、403、404、409、413、415、503 |
| `swarm.get` | `getSwarmSession` | `GET /api/swarm/sessions/{sid}` | 200 SwarmSession | 403、404、503 |
| `swarm.overview` | `getSwarmOverview` | `GET /api/swarm/sessions/{sid}/overview` | 200 SwarmOverview | 400、403、404、503 |
| `swarm.timeline` | `getSwarmTimeline` | `GET /api/swarm/sessions/{sid}/timeline` | 200 SwarmTimeline | 400、403、404、503 |
| `swarm.subscribe` | `getSwarmStream` | `GET /api/swarm/sessions/{sid}/stream` | 200 SSE v1 | 400、403、404、503 |
| `swarm.report` | `getSwarmReport` | `GET /api/swarm/sessions/{sid}/report` | 200 SwarmReport | 403、404、503 |
| `actions.submit / replay` | `postSwarmAction` | `POST /api/swarm/sessions/{sid}/actions` | 202 SwarmSession | 400、403、404、409、413、415、503 |

`runtime.ready()` 将契约有效的 503 `LiveNotReady` 作为 `ready: false` 正常返回。
`actions.inspect` 只读概览，`actions.check` 只读概览、详情和 SSE。`swarm.subscribe` 除流握手外会加载和刷新概览。
动作结果为 `registered / stale / rejected / check_result` 的联合类型。

### 仍沿用原 HTTP 的 48 项

| operationId | 方法与路径 |
|---|---|
| `getLogin` | `GET /auth/login` |
| `postLogin` | `POST /auth/login` |
| `getEvents` | `GET /api/events` |
| `postEvent` | `POST /api/events` |
| `getCharts` | `GET /api/charts` |
| `postCharts` | `POST /api/charts` |
| `listEvidence` | `GET /api/evidence` |
| `getEvidence` | `GET /api/evidence/{evidence_id}` |
| `patchEvidence` | `PATCH /api/evidence/{evidence_id}` |
| `getEvidenceImage` | `GET /api/evidence/{evidence_id}/image` |
| `listRobots` | `GET /api/robots` |
| `getRobotStatus` | `GET /api/robots/{robot_id}/status` |
| `getRobotFrame` | `GET /api/robots/{robot_id}/frame` |
| `getRobotStream` | `GET /api/robots/{robot_id}/stream` |
| `captureEvidence` | `POST /api/robots/{robot_id}/capture` |
| `getSpatialReplay` | `GET /api/spatial/replay` |
| `getSpatialReplayGrid` | `GET /api/spatial/replay/grid` |
| `getSwarmMessages` | `GET /api/swarm/sessions/{sid}/messages` |
| `cancelSwarmSession` | `POST /api/swarm/sessions/{sid}/cancel` |
| `retrySwarmSession` | `POST /api/swarm/sessions/{sid}/retry` |
| `getSwarmSpatial` | `GET /api/swarm/sessions/{sid}/spatial` |
| `getSwarmSpatialGrid` | `GET /api/swarm/sessions/{sid}/spatial/grid` |
| `listMissions` | `GET /api/missions` |
| `createMission` | `POST /api/missions` |
| `getMissionCatalog` | `GET /api/missions/catalog` |
| `listMissionFollowUps` | `GET /api/missions/follow-ups` |
| `postMissionFollowUp` | `POST /api/missions/follow-ups` |
| `getMission` | `GET /api/missions/{mid}` |
| `postMissionAction` | `POST /api/missions/{mid}/actions` |
| `postMissionObservation` | `POST /api/missions/{mid}/observations` |
| `postMissionCapture` | `POST /api/missions/{mid}/captures` |
| `postMissionIncident` | `POST /api/missions/{mid}/incidents` |
| `getMissionHistory` | `GET /api/missions/{mid}/history` |
| `getMissionReport` | `GET /api/missions/{mid}/report` |
| `searchKnowledge` | `POST /api/knowledge/search` |
| `listKnowledgeLessons` | `GET /api/knowledge/lessons` |
| `reviewKnowledgeLesson` | `POST /api/knowledge/lessons/{lesson_id}/review` |
| `listKnowledgeDocuments` | `GET /api/knowledge/documents` |
| `getKnowledgeDocument` | `GET /api/knowledge/documents/{revision}` |
| `reviewKnowledgeDocument` | `POST /api/knowledge/documents/{revision}/review` |
| `conflictKnowledgeDocument` | `POST /api/knowledge/documents/{revision}/conflict` |
| `listDevices` | `GET /api/devices` |
| `listDeviceOperations` | `GET /api/device-operations` |
| `proposeDeviceOperation` | `POST /api/device-operations` |
| `getDeviceOperation` | `GET /api/device-operations/{id}` |
| `actOnDeviceOperation` | `POST /api/device-operations/{id}/actions` |
| `streamDeviceOperation` | `GET /api/device-operations/{id}/stream` |
| `appendDeviceReview` | `POST /api/device-operations/{id}/reviews` |

SDK 不提供任意 URL 透传、自动审批、设备派发、聊天推理或自动会话 retry。

## 追踪与错误恢复

客户端和单次请求都支持 `signal`、`timeoutMs` 和 `onTrace`。普通请求默认 5 秒。
`connectTimeoutMs`、`idleTimeoutMs` 为客户端级设置。追踪按每次请求尝试提供
`operationId`、`attempt`、`status`、`requestId`、`kind`、`code` 与 `recovery`。
编号来自 `X-Request-ID`，无有效编号时为 `null`。机器码和恢复动作来自配对的
`X-RoadWatch-Error-Code` 与 `X-RoadWatch-Recovery`。禁止将凭据、说明、原图或原始异常写入日志。

```js
import {RoadWatchError} from '@roadwatch/sdk';
try {
  await rw.swarm.overview(sid, {timeoutMs:5000, signal, onTrace:showTrace});
} catch (error) {
  if (error instanceof RoadWatchError) showError(error);
  else throw error;
}
```

`kind` 区分 `input`、`unsupported`、`closed`、`cancelled`、`timeout`、`network`、
`http`、`protocol`、`gap` 和 `callback`。缺头、错配、未知码、HTML 代理页或无效正文保守降级。
只有 overview 的 503 JSON、合法请求编号、匹配的临时错误码与 `RETRY_LATER` 才自动等待 250、500 ms，
最多再读两次。三次共享一个截止时间，取消立即停止。其他 GET 和所有 POST 均无此重试。
HTTP 退避、会话 retry、显式重放相互独立。

| 恢复动作 | 已知机器码 | 处理 |
|---|---|---|
| `FIX_INPUT` | `INVALID_REQUEST`、`INVALID_JSON`、`INVALID_CURSOR`、`BODY_SIZE_INVALID`、`UNSUPPORTED_MEDIA_TYPE`、`CAPTURE_HEADER_REQUIRED`、`INVALID_EVIDENCE` | 核对输入、媒体类型和新照片，再由操作员决定。 |
| `REAUTHENTICATE` | `AUTH_REQUIRED` | 恢复当前身份，重新读取待办并核查先前提交。 |
| `REFRESH_STATE` | `STALE_ACTION_CONTEXT`、`REVISION_CONFLICT`、`REVIEW_CONFLICT`、`STATE_CONFLICT` | 刷新业务事实，重新取得决定。不要替换旧请求中的版本。 |
| `MANUAL_REVIEW` | `ORIGIN_REJECTED`、`ACTION_ID_CONFLICT`、`EVIDENCE_CONFLICT`、`AUTHORIZATION_INVALID`、`DEVICE_CONFLICT`、`ASSESSMENT_BLOCKED`、`LIVE_DISABLED`、`MODEL_CONFIG_INVALID`、`MODEL_POLICY_DENIED`、`SERVICE_UNAVAILABLE`、`STORAGE_UNAVAILABLE`、`CAMERA_UNAVAILABLE` | 核查原始记录、证据、权限与服务配置。同号异文须核实原提交。 |
| `RETRY_LATER` | `STORAGE_BUSY`、`CHECK_TIMEOUT` | 只有可信概览临时错误会自动退避。其余读取由调用方判断。 |
| `CHECK_RESULT` | `WRITE_RESULT_UNKNOWN` | 先核查。禁止后台补发或更换编号。 |
| `NONE` | `NOT_FOUND`、`UNCLASSIFIED_ERROR` | 停止自动处理，保留可用请求编号并核对资源。 |

## 版本与回退

本版用 Node 26.2.0、npm 12.0.1、TypeScript 5.9.3、Electron 45.7.0 内 Chromium 156 验证。
需支持 Fetch、ReadableStream、TextDecoder、AbortController、AbortSignal.any、
JSON.parse 源文本上下文和 Web Crypto randomUUID。浏览器使用安全上下文或可信回环地址。
不具备无损解析能力时会报 `unsupported`。请勿用舍入后的数字继续核查。

升级时保存已验证的原压缩包和消费端锁文件，确认没有未核查写入后关闭订阅和客户端。
按同一离线安装命令替换版本并复测。回退可在消费项目中执行
`npm uninstall --offline --ignore-scripts --no-audit @roadwatch/sdk`，恢复先前锁文件和客户端或原 HTTP 接入。
没有数据库或 HTTP 契约迁移。旧版独立示例仍可按 V0.10.6、V0.10.7 指南使用。
不得清库、回滚历史回执或自动重新提交待核查动作。
