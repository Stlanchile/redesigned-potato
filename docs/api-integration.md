# RoadWatch V0.11.2 第三方 HTTP 接入

本文面向综合态势、智能体工作台和全局助手的接入开发者。先看 [76 项操作及请求、响应定义](../contracts/openapi.json)，再按下文处理并发、失败和人工核查。[只读示例](agent-team-example.mjs)与[人工动作示例](api-actions-example.mjs)可一起复制到接入站点。两个模块仅使用平台 API，无需 React、构建步骤或 SDK。

应用 V0.11.2 使用私有 SDK 0.10.8（QoL 构建见交付包 `version.json`）、HTTP V0.11.2 和 SSE v1。
[SDK 与原 HTTP 入口](sdk-quickstart.md#接口对照)逐项列出 14 项映射和其余 62 项。
综合态势只读团队，工作台按事件创建或复用会话，助手按同一实例的 sid 只读概览。人工审批需另行确认。
在原工作台用 `summary` 查看当次失败，另一次 [Doctor 采样](sdk-troubleshooting.md)会产生新请求编号。

## 接入清单

1. 在服务端确认部署的认证方式。先查公开的 `GET /api/health` 和 `GET /api/runtime/capabilities`，使用操作席身份读取 `GET /api/ready`。要了解降级原因，再读 `GET /api/runtime/status`。详见[运行状态指南](runtime-readiness.md)。
2. 初次进入时查 `GET /api/agents`，按需刷新 `GET /api/agents/status`。从授权的业务上下文取得 `sid`，调用 `GET /api/swarm/sessions/{sid}/overview`。展示研判依据、证据、工单、允许动作和各自必填项。按页浏览 `GET /api/swarm/sessions/{sid}/timeline`。
3. 将响应头中的请求编号交给排障人员。失败时按有限机器码和匹配的默认动作处理。保留每次人工提交的原文和操作编号，直到结果核实完成。

## 认证与边界

| 模式 | 调用方式 | 限制 |
|---|---|---|
| `session` | 浏览器同源访问 `/auth/login`，登录后使用 `credentials: 'same-origin'` | 登录表单以 POST 提交，成功返回 303、`Location` 和 `HttpOnly`、`SameSite=Strict` 的 `rw_session`。写请求须有合法的同源 `Origin`。Vite 开发代理仅连接回环 session 后端。 |
| `token` | 中台服务端经 `Authorization: Bearer …` 携带独立部署配置的操作席令牌 | 不向页面下发令牌。服务端可以省略 `Origin`。如发送来源信息，仍需通过校验。 |
| `local_trusted` | 本机演练直连 `127.0.0.1`，使用与监听地址及端口匹配的 `Host` 和同源 `Origin` | 同源页面发起的 GET 可带 `Referer`。不得经转发代理。 |

登录及业务动作由操作员确认。不要把 Cookie、口令、令牌、备注或证据拼入 URL、前端包、异常提示或排障日志。普通抓拍与任务抓拍均要求 `X-RoadWatch-Capture: 1`。普通抓拍使用空正文，任务抓拍按契约发送 JSON。受保护资源可能以 404 隐藏存在性。匿名响应不能用于推断资源是否存在。设备操作仅供开发环境中的模拟设备使用。

浏览器可直接读取同源响应头。以下代码要求支持 `fetch`、`crypto.randomUUID`、`AbortSignal.any/timeout` 的现代安全上下文或本机回环。使用 `parseJSON` 读取含大序号的正文。

```js
import {parseJSON} from './agent-team-example.mjs';
import {parseError} from './api-actions-example.mjs';

export async function readiness() {
  let response;
  try {
    response = await fetch('/api/ready', {
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(3000)
    });
    if (response.ok) return parseJSON(await response.text());
  } catch { /* 故障仅展示受控信息 */ }
  return parseError(response);
}
```

服务端使用同一示例时，将认证封装到该客户端使用的请求函数。下例读取进程提供的本机 token 配置。固定已获授权的目标并拒绝跳转，防止令牌发往其他站点。若调用远端服务，按部署要求使用已核实的 HTTPS 地址。只读的 `inspectAction` 不会提交。

```js
import {actionClient} from './api-actions-example.mjs';

const origin = new URL('http://127.0.0.1:8885');
const token = process.env.ROADWATCH_SECURITY_OPERATOR_TOKEN;
if (!token) throw Error('缺少操作席配置');
const client = actionClient((path, options) => {
  const url = new URL(path, origin);
  if (url.origin !== origin.origin) throw Error('目标不符');
  const headers = new Headers(options.headers);
  headers.set('Authorization', 'Bearer ' + token);
  return fetch(url, {...options, headers, redirect:'error'});
});
const decision = await client.inspectAction(process.env.ROADWATCH_SESSION_ID);
```

## 三个响应头

| 响应头 | 约定 |
|---|---|
| `X-Request-ID` | 应用每请求独立生成 32 位小写十六进制随机值。客户端自带的同名标头被忽略。重放时另发新编号。 |
| `X-RoadWatch-Error-Code` | 应用产生的 API 4xx、5xx 返回一个公共机器码。 |
| `X-RoadWatch-Recovery` | 与机器码成对出现，给出一个默认动作。成功、跳转、流握手成功均不含这两个错误头。 |

请求编号只用于关联此次 HTTP 处理。业务动作的幂等键仍是 `action_id`。请求编号不参与动作比较，不写入业务 JSON、数据库、回执、检查点或 SSE 帧。设备正文中的小写 `code`、就绪的 `reason_code` 和图表冲突的 `revision`、`charts` 仍有各自的业务含义。

`parseError(response, {write:true})` 返回 `{status, requestId, code, recovery, message}`。这里的 `write` 表示操作是否可能产生副作用。没有响应时传 `null`，状态值为 0，未收到合法请求编号时 `requestId` 为 `null`。缺头、未知码、错配的恢复动作、非 JSON 代理页或连接故障均不展示原始正文或异常。无法确定是否送达的写入标记 `CHECK_RESULT`。旧版明确的 4xx 缺头时使用保守的 `UNCLASSIFIED_ERROR / NONE`，按操作上下文人工判断。后续新增接口沿用这些头，消费者应允许新增机器码并保留此降级路径。

### 错误目录

唯一机器可读映射见 OpenAPI 顶层 `x-roadwatch-recovery`。同一状态可能需要不同操作，不能解析中文文案推断下一步。

| 默认动作 | 机器码与判定 | 建议 |
|---|---|---|
| `FIX_INPUT` | `INVALID_REQUEST` 字段或长度格式错误，`INVALID_JSON` 正文不完整或 JSON 无效，`INVALID_CURSOR` 分页或事件游标错误，`BODY_SIZE_INVALID` 正文为空或超限，`UNSUPPORTED_MEDIA_TYPE` 媒体类型错误 | 按该操作的请求约束修正，确认后再发。 |
| `FIX_INPUT` | `CAPTURE_HEADER_REQUIRED` 缺抓拍头，`INVALID_EVIDENCE` 缺图、来源或绑定错误、旧图或重复照片 | 核对本次操作关联的原始资料，再由操作员选择新证据。 |
| `REAUTHENTICATE` | `AUTH_REQUIRED` 凭据缺失、错误或会话过期 | 恢复身份后重新读取待办，核查上次提交。 |
| `REFRESH_STATE` | `STALE_ACTION_CONTEXT` 中断或工单已变，`REVISION_CONFLICT` 版本不符，`REVIEW_CONFLICT` 审核依据变化，`STATE_CONFLICT` 状态不再允许 | 刷新权威状态，作出新决定。不要替换旧请求中的版本号后重发。 |
| `MANUAL_REVIEW` | `ORIGIN_REJECTED` 来源或直连要求不符，`ACTION_ID_CONFLICT` 同号异文，`EVIDENCE_CONFLICT` 证据锁定、关联冲突或原图损坏 | 核查来源、原始操作及关联记录。禁止换编号绕过冲突。 |
| `MANUAL_REVIEW` | `AUTHORIZATION_INVALID` 授权失效，`DEVICE_CONFLICT` 设备占用或风险锁定，`ASSESSMENT_BLOCKED` 受管告警证据不满足联动条件 | 核对授权、研判与设备状态。保留锁定和原回执。 |
| `MANUAL_REVIEW` | `LIVE_DISABLED` Live 关闭，`MODEL_CONFIG_INVALID` 模型配置不完整，`MODEL_POLICY_DENIED` 传输策略拒绝 | 由管理员核查启用条件、模型配置和授权。 |
| `MANUAL_REVIEW` | `SERVICE_UNAVAILABLE` 依赖、索引、运行时或模拟设备服务不可用，`STORAGE_UNAVAILABLE` 存储或完整性故障，`CAMERA_UNAVAILABLE` 相机或帧异常 | 按原业务原因核查，确认受影响服务恢复。 |
| `RETRY_LATER` | `STORAGE_BUSY` 已确认的只读锁竞争，`CHECK_TIMEOUT` 被动检查或读取超时 | 只对已知安全的被动读取做有限退避。例如间隔 250 和 500 ms 最多再查两次，并服从总超时和用户取消。 |
| `CHECK_RESULT` | `WRITE_RESULT_UNKNOWN` 可能已经提交 | 查询权威记录。禁止后台补发。 |
| `NONE` | `NOT_FOUND` 路径或资源缺失，`UNCLASSIFIED_ERROR` 信息不足 | 停止自动处理，保留排障编号。 |

### 审批与补证

在同一个模块实例中保留决定与原始提交。`inspectAction` 返回冻结的决策依据，或在没有人工待办时返回 `null`。按 `pending_action.actions` 和 `required_inputs[action]` 渲染界面。下例的两个提交函数只在操作员确认后调用，`decision` 是操作员实际看到的那一份。

```js
import {inspectAction, submitAction, checkAction, replayAction} from './api-actions-example.mjs';

const decision = await inspectAction(sid);
if (decision) showDecision(decision.pending_action.actions, decision.required_inputs, decision);

function approveAfterConfirmation(decision) {
  return submitAction(decision, {action:'approve', note:'已核对现场证据和处置方案'});
}

function supplyAfterConfirmation(decision, newEvidenceId) {
  return submitAction(decision, {
    action:'supply_photo', note:'已完成同点位补拍', evidence_refs:[newEvidenceId]
  });
}
```

`sid`、`showDecision` 与操作者输入由接入方提供。`feedback` 同样需要新的证据引用。普通补拍先抓拍再按事件资料登记任务及点位。受管告警通过任务抓拍绑定原事件、目标及任务。服务端检查来源、时序、归属、内容摘要、锁定和复用情况。照片须晚于相应中断，不能只核对缩略图或编号。

动作示例只对只读的 overview 实施有限退避。遇到 503 JSON 响应、合法请求编号以及匹配的 `STORAGE_BUSY` 或 `CHECK_TIMEOUT` 与 `RETRY_LATER` 组合时，依次等待 250 ms、500 ms，最多再读取两次。三次读取共用同一截止时间。用户取消或超时立即停止等待。会话详情、事件订阅和写入不走这条重试路径。

确认前会再次读 overview，比较会话、事件、中断、允许动作、必填项、工单及版本、研判和证据等决策依据。仅 `as_of` 或无关原始事件水位变动不阻止提交。同一决定只消费一次，重读失败后请重新核对。通过校验后才生成一次 `action_id`，仅复制本次中断实际给出的 `work_order_id` 和 `expected_version`，冻结最小序列化正文。两个席位仍可能在重读后竞争，服务端进行最终校验。

| 示例结果 | 接入方处理 |
|---|---|
| `stale` | 本地重读已发现变化，未发 POST。展示最新概览并要求重新决定。 |
| `rejected` | 读取 `error`，按目录处置。不可把 409 当作原操作成功。 |
| `registered` | 已收到匹配的 202 回应，或得到该操作登记的原始事件证明。继续查进度。202 后刷新失败时单独处理 `refreshError`。 |
| `check_result` | 保留 `submission`，核对结果。超时、取消或响应截断可能发生在服务端提交之后。 |

```js
// result 来自上面的确认提交。核查仅读取现有记录。
if (result.state === 'check_result') {
  const proof = await checkAction(result.submission);
  showRegistrationStatus(proof.state);
}

// 仅由操作员在核查后单独触发。不要从错误处理器直接调用。
function replayAfterExplicitConfirmation(submission) {
  return replayAction(submission, {confirmed:true});
}
```

`checkAction` 从提交前最后一次概览的 `last_sequence` 出发，核对概览、会话详情和同一会话的原始 `GET /api/swarm/sessions/{sid}/stream?after=…`。默认总核查时限为 5 秒，可以传 `{signal}` 取消。仅当连续完整的 SSE v1 事件中，`session_id`、`incident_id`、`event_id`、`sequence`、`approval.received` 的 `payload.client_action_id` 和动作均匹配，才确认登记。缺帧、超时、错误会话或仅有相似时间线记录均继续待核查。示例只在内存中接受本客户端产生的原始提交。刷新页面后应通过授权的业务记录人工核查，不从页面碎片重建请求。

## 不确定结果的核查依据

| 操作 | 首先查询 | 人工重放约束 |
|---|---|---|
| Swarm 人工动作 | 概览、详情、上述原始事件 | 按原会话、原 ID、原冻结正文重放。返回当前会话快照，可能较首次登记时更晚。 |
| 模拟设备动作 | `GET /api/device-operations/{id}` 的授权、命令、事件、读回与核验 | 原 ID、原正文返回原始回执。例如重放派发仍返回 `dispatched`，当前设备可能已 `verified`。不重复投递。 |
| 模拟设备核查 | 详情的 `reviews` 与 `review_status` | 原请求返回原核查回执。核查序号独立，机器版本、结果和风险锁定保持。 |
| 任务及任务抓拍 | 任务详情、证据绑定及授权可见的审计回执 | 仅按有幂等约定的端点重放原文。不要把普通抓拍当成带操作编号的任务抓拍。 |
| 普通抓拍、其他不带幂等键的操作 | 已有证据记录或相应业务状态 | 人工核对，不自动抓拍或补写。 |
| 会话 `retry` 与 `cancel` | 当前会话详情、检查点恢复后的状态 | 重新评估是否需要操作，不推定幂等。 |

设备发现可能初始化模拟数据，设备查询也可能推进超时。即便是 GET，也要结合操作语义决定恢复方式。任何情况下都不要通过自动生成新编号规避同号冲突。

## 双端 HTTP 实录

以下是隔离合成旅程中观察到的请求和响应，省略主机、来源及无关传输头，隐去 Cookie。Python 一侧列出消费者在 Vite 代理处看到的 HTTP/1.1，Python 直连监听仍使用 HTTP/1.0。各次请求的 ID 不同，请勿复制样例编号提交业务请求。

### 409 需要刷新中断或工单

当时的工单版本为 1，请求误填了 2。展示新概览并让操作员重新决定。

Python 经同源 Vite 代理

```http
POST /api/swarm/sessions/SWARM-08cf1be510a046dab4cb7310522d2412/actions HTTP/1.1
Content-Type: application/json
Cookie: rw_session=<已脱敏>

{"action":"approve","action_id":"test-approve","note":"人工确认","interrupt_id":"b62b2cd64f0c060642ae947fbec25182","expected_version":2,"work_order_id":"WO-EVT-API-09833AEAFC9B"}

HTTP/1.1 409 Conflict
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
X-Request-ID: 947f829d85fc6434f8945f38662ecd3c
X-RoadWatch-Error-Code: STALE_ACTION_CONTEXT
X-RoadWatch-Recovery: REFRESH_STATE

{"error": "中断或工单版本已变化"}
```

独立 Node Mock

```http
POST /api/swarm/sessions/SWARM-00000000000000000000000000000001/actions HTTP/1.1
Content-Type: application/json
Cookie: rw_session=<已脱敏>

{"action":"approve","action_id":"test-approve","note":"人工确认","interrupt_id":"INT-00000000000000000000000000000002","expected_version":2,"work_order_id":"WO-EVT-API-000000000001"}

HTTP/1.1 409 Conflict
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
X-Request-ID: 0faf604dc74052b0b28ad02730572554
X-RoadWatch-Error-Code: STALE_ACTION_CONTEXT
X-RoadWatch-Recovery: REFRESH_STATE

{"error":"中断或工单版本已变化"}
```

### 409 需要核对操作记录

操作员已经用版本 1 和说明“人工确认”成功登记 `test-approve`。随后请求沿用了该编号，说明变成“不同决定”。先查此前记录，停止提交。

Python 经同源 Vite 代理

```http
POST /api/swarm/sessions/SWARM-08cf1be510a046dab4cb7310522d2412/actions HTTP/1.1
Content-Type: application/json
Cookie: rw_session=<已脱敏>

{"action":"approve","action_id":"test-approve","note":"不同决定","interrupt_id":"b62b2cd64f0c060642ae947fbec25182","expected_version":1,"work_order_id":"WO-EVT-API-09833AEAFC9B"}

HTTP/1.1 409 Conflict
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
X-Request-ID: 03978fb73c8efbe6d9cf24a27454f09d
X-RoadWatch-Error-Code: ACTION_ID_CONFLICT
X-RoadWatch-Recovery: MANUAL_REVIEW

{"error": "操作编号冲突"}
```

独立 Node Mock

```http
POST /api/swarm/sessions/SWARM-00000000000000000000000000000001/actions HTTP/1.1
Content-Type: application/json
Cookie: rw_session=<已脱敏>

{"action":"approve","action_id":"test-approve","note":"不同决定","interrupt_id":"INT-00000000000000000000000000000002","expected_version":1,"work_order_id":"WO-EVT-API-000000000001"}

HTTP/1.1 409 Conflict
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
X-Request-ID: c151d9bc729d2eb5888da89fa791955d
X-RoadWatch-Error-Code: ACTION_ID_CONFLICT
X-RoadWatch-Recovery: MANUAL_REVIEW

{"error":"操作编号冲突"}
```

### 503 Live 已关闭

`GET /api/ready` 保留严格的 `LiveNotReady` 正文，此时 `GET /api/runtime/status` 仍可返回正常的 200 降级报告。

Python 经同源 Vite 代理

```http
GET /api/ready HTTP/1.1
Cookie: rw_session=<已脱敏>

HTTP/1.1 503 Service Unavailable
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
X-Request-ID: bedd434143311f0a4f85ff4902c7e4d8
X-RoadWatch-Error-Code: LIVE_DISABLED
X-RoadWatch-Recovery: MANUAL_REVIEW

{"scope": "live_intake", "ready": false, "reason_code": "LIVE_DISABLED"}
```

独立 Node Mock

```http
GET /api/ready HTTP/1.1
Cookie: rw_session=<已脱敏>

HTTP/1.1 503 Service Unavailable
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
X-Request-ID: 7f53ff1f1757e41463310a4825c3c516
X-RoadWatch-Error-Code: LIVE_DISABLED
X-RoadWatch-Recovery: MANUAL_REVIEW

{"scope":"live_intake","ready":false,"reason_code":"LIVE_DISABLED"}
```

## 排障与日志

应用向标准错误输出 JSON 行。按实际请求 ID 在已获授权的本地日志中精确查找。下面的命令仅输出匹配事件的白名单字段。输入文件可以混有其他日志。

```bash
python3 - "$REQUEST_ID" "$HTTP_LOG" <<'PY'
import json, re, sys
rid, path = sys.argv[1:]
if not re.fullmatch(r'[a-f0-9]{32}', rid):
    raise SystemExit('请求编号无效')
with open(path, encoding='utf-8') as log:
    for line in log:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and row.get('request_id') == rid:
            fields = ('request_id', 'phase', 'method', 'route', 'status', 'error_code',
                      'duration_ms', 'lifetime_ms', 'interrupted')
            print({k: row[k] for k in fields if k in row})
PY
```

普通请求记录一次 `complete`，使用白名单路由模板，未知路由为 `unknown`。`duration_ms` 来自单调时钟。长连接单列 `handshake` 及 `stream_closed`，后者的 `lifetime_ms` 从握手完成算起。网络断开不能证明业务失败。解析器直接拒绝、代理自身错误和无响应的请求可能没有应用编号。静态资源由实际托管方负责。流已开始后只会结束或断开，不会在二进制或 SSE 帧尾插入错误 JSON。

## 时间、水位和业务含义

- `as_of` 是快照生成时间。事件发生时间、证据接收时间和原始采集时间各有含义，使用带时区的 UTC 时间比较。`null` 代表缺值或不适用，`unknown` 代表无法判定。禁止用本机时间补齐缺失的采集时间。
- 时间线按 `after` 排他读取，`limit` 为 1–100。下一页用原样的 `next_after`。`has_more=false` 只说明读到本次水位，后续还可能产生新记录。过滤后序号可跳跃。`last_sequence` 是原始事件水位，同一水位也可能出现更新的业务状态。
- 首次订阅原始 SSE 可从概览的 `last_sequence` 开始。`Last-Event-ID` 优先于 `after`。重连使用最后一个已完整处理的原始事件序号。不要用时间线 `next_after` 推进 SSE。设备 SSE 有独立的操作序号。切换会话关闭旧订阅，防止先前读取覆盖新界面。
- Swarm 序号上限为 `9223372036854775807`。JavaScript 使用 `parseJSON(await response.text())`，利用 JSON reviver 的 `context.source` 把超出安全范围的序号转换为 `BigInt`。URL 使用十进制字符串。`response.json()` 后再转大整数无法恢复精度。不支持无损读取的环境应停止推进游标。业务请求正文不要夹带 `BigInt`。
- `health` 成功仅表明能响应。`ready` 是当次 Live 接单条件。`runtime/status` 的 200 可以包含降级。查询会话成功时，`failed` 或 `needs_review` 仍需处置。202 后还须关注执行、工单、报告和经验审核。设备 `verification_failed`、`unknown`、`timed_out` 是业务结果，HTTP 可以是 200。人工核查不解除风险锁定。演练结果不能证明现场隐患已经消除。

## 兼容与回退

V0.11.2 增加[实时传感与复核](telemetry.md)四个原生 HTTP 操作，共 76 个操作、246 个 Schema、168 个示例。仅复核请求能写本地复核库。最新状态来自监听实例缓存。曲线缺口和各通道时效要单独显示。

V0.11.1 增加[工单与消息中心](work-orders-inbox.md)的 10 个操作，合计 72 个操作、226 个 Schema 和 144 个示例。原有 62 个操作、181 个 Schema、104 个示例、设备小写码、图表冲突快照、图片、栅格、SSE v1 和跳转语义保留。旧消费者可忽略新增响应头。两端对合法但不存在的知识修订沿用各自原状态，Python 为 400，Mock 为 503，均用 `NOT_FOUND` 解释原因。不要按某一端的状态推断另一端的操作结果。

| 旧行为 | 现行提示或处理 |
|---|---|
| 原始 JSON、UTF-8、数值或递归异常可能包含输入片段 | JSON 解析失败使用 `invalid JSON request`，不完整正文使用 `incomplete request body`，游标和表单采用固定提示。拒绝非标准 `NaN`、`Infinity`。 |
| 摄像头状态和流错误可暴露上游地址或原始异常 | `status_error`、`stream_error` 保留字符串类型，使用固定的不可用、超时或无效帧提示。 |
| 存储异常原文进入证据日志，旧通用文案建议重试 | 改为“中台证据存储异常，请核对记录”。保留 `storage_error`，可能已写入时核查记录。事件列表降级仍使用 `evidence_error`。 |
| Swarm、任务及知识调用可能把内部解析、键或模型异常传给客户端 | 保留明确的领域校验消息，其余改为输入、存储或模型服务的受控提示。未知异常使用通用错误。 |
| 默认访问日志可包含路径、查询和异常 | 仅记录模板和有限字段。协议解析错误不回显请求行。 |

回退时停止本轮服务，等待事务完成并保护原始业务资料。用干净副本验证增量反向应用后，按团队流程切换回 V0.10.6 程序，重新核对旧契约和消费者。此版无数据库迁移，保留现有业务库、SQLite 伴随文件、授权、检查点、原始证据、回执和风险锁定。不要清库或删除锁文件来恢复服务。
