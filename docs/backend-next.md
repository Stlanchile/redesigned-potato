# RoadWatch 后端候选接口与操作席接入

开发树 `../2026vc-backend-completion` 基于 `558e7ca8aa1a456141364870ce16b58ebbf3fa72ee4e2a05ca093a5f66b1603d`，
验收树 `../2026vc-backend-fusion01-acceptance` 基于 `e35159102b3b8b4a2a5cfd71ac3d118cba9a3336a94ea1ed91c861f1efc28153`。
唯一写入者及候选契约负责人为本次 Codex 主线程。负责 Python、增量存储、服务端验收、候选声明及本文。
预留回环端口 8897、5196/8896、18796/18797。合成验收可由操作系统分配空闲端口。

## 开发前接口差异表

表内以 `+` 表示 `/api/backend-next`。路径不含 `+` 的接口保持原有路径、模式及认证规则。
所有候选读取及动作限本机 development、session 登录操作席、演练数据。写入要求同源、JSON、
`action_id` 和独立的 `expected_version`（创建为 0）。已存在的候选资源用 `id` 指定。
操作人取自服务端授权席位，不接受表单身份。表内列关键字段。各候选写入的回执丢失先查
`GET +/receipts?action_id=…`。同号同参返回首次结果。版本冲突必须刷新再确认，同号异参人工核对。

| 模块与决定 | 方法及路径 | 字段与状态 | 限制及失败恢复 |
|---|---|---|---|
| 认证复用 | GET /api/runtime/capabilities，POST /auth/login | session cookie | 403 重新登录或检查同源 |
| 01 新增 | GET +/overview | mission_id、tunnel_id、terminal_id、source_id、from、to、timezone，7/30 日 | 空分母与无授时为未知，按相同筛选下钻 |
| 02 复用 | GET /api/missions/catalog，GET/POST /api/missions，GET /api/missions/{mid}，POST /api/missions/{mid}/actions | expected_revision，planned → active → closed 或计划取消 | 旧单点无新前置条件，activate 不派发，重试用原文 |
| 02 新增 | GET +/catalog，GET/POST +/plans，POST +/schedule | template、terminal_id、start、timezone、frequency，启用/暂停/修订，按计划及到期时刻建实例 | 未映射点位不绑定，已建实例不随修订改变 |
| 02 新增 | GET/POST +/dispatches | mission_id、terminal_id、progress，派发/确认/执行/失败/超时/取消/完成 | 仅模拟终端，拒绝占用，迟到只留痕 |
| 02、03 复用 | POST /api/missions/{mid}/captures、/observations，GET /api/evidence/{evidence_id}/image | X-RoadWatch-Capture 为 1，evidence_id、sha256、image_url、supersedes | 相机未配置返回 409 INVALID_EVIDENCE，网关异常可返回 503，继续文字办理，无图不报，补拍不混入观察原件 |
| 03 新增 | GET/POST +/files，GET +/files/content，GET +/timeline | mission_id、target_id、kind、sha256、采集与设备元数据、父原件及算法版本 | 拒绝路径、伪装、跨任务引用和损坏内容，原文重试 |
| 03 复用/扩展 | GET /api/telemetry/latest、/history、/alerts，POST /api/telemetry/alerts/{alert_id}/reviews | 来源、质量、代次、原复核版本，沿用唯一采集线程 | 已固定样本和关联时间窗不变，冲突待核实 |
| 03 新增 | GET/POST +/bindings，GET +/alarms、+/gas.csv | 来源代次、任务轮次、点位、生效区间，业务事件和鸣响段各自有编号 | 重叠拒绝，断线/乱序不推断解除，缺矩阵明确缺失 |
| 04 新增 | GET/POST +/detections，GET/POST +/evaluate | 受管输入、算法、框、仪表、灯、修订，批处理/失败/重试/复核 | 模型不可用时不得捏造结果，同标注集对比 |
| 05 新增 | GET/POST +/assessments | 观察/检测/遥测/原件/历史引用，两套分项，草稿/补证/提交/退回/确认/失效 | 确认需任务 expected_revision，校验原件和事件，缺权重无正式总分 |
| 05 复用 | POST /api/missions/{mid}/incidents，GET /api/missions/{mid}/history | observation_id、evidence_id、risk_level，返回 event_id | 与研判共用上报事务，旧入口无需研判编号 |
| 02 扩展 | GET /api/missions/{mid}/report，GET/POST /api/missions/follow-ups，GET/POST +/checks | 旧 snapshot、sha256 不变，另计材料及结论，缺项生成复检 | 缺项不得计通过，已封存只关联后续任务 |
| 02 新增 | GET/POST +/reports，GET +/reports/export | 选材、原因、版本、分母、审核、摘要，草稿/提交/退回/通过/归档 | 已归档只读，后续办理另查 |
| 08 复用 | GET/POST /api/work-orders，GET /api/work-orders/{order_id}，POST /api/work-orders/{order_id}/actions、/api/dispatch/receipts/lookup，GET /api/notifications | incident_id 主单、related_incident_id 协作单，审批/签收/反馈/退回/验收 | Swarm 202 仅登记，查回执及实际版本 |
| 08 新增 | GET/POST +/repairs、+/verifications | order_id、event_id、受控附件、整改、复检及销号依据 | resolved 仍未核实，默认拒绝共享席销号，显式演练授权且复检通过才允许 |
| 09 复用 | POST /api/knowledge/search，GET /api/knowledge/documents/{revision}，POST /api/knowledge/documents/{revision}/review | digest、action、reason，原治理审核 | 核验、发布、撤销限现有 CLI，陈旧索引拒绝使用 |
| 09 新增 | GET/POST +/materials、+/citations，GET +/answers | 核实案例/受管资料、修订、抽取、适用条件、指定版本段落、研判或在办工单 | 只引用当前已发布版本，无模型只返回出处和原文 |
| 06 复用 | GET /api/agents、/api/swarm/sessions/{sid}/stream，POST /api/swarm/sessions/{sid}/actions | 原角色、SSE v1、检查点、人工授权 | Live 关闭无外发，原业务动作查实际状态 |
| 06 新增 | GET/POST +/workflows、+/runs，GET +/runs/stream | 角色、只读工具、重试上限、运行、引用、审批及恢复 | 回放与分支无业务写入，过期引用需重新确认 |
| 07 复用 | GET /api/devices，GET/POST /api/device-operations，POST /api/device-operations/{id}/actions、/reviews | 既有提案、授权、模拟回执、回读、核查 | 保持风险锁定，恢复不重发 |
| 07 新增 | GET/POST +/procedures、+/drills、+/manual-devices | 版本、步骤、授权、超时/中止/恢复，6、7 号人工核实 | 模拟回读和人工记录区分，均不计机载报警 |
| 共用新增 | GET +/capabilities、+/receipts | 能力状态、授权限制、原操作回执 | 未启用时无候选接口，异常按原错误头处理 |

主契约固定 76 个操作、246 个 Schema 和 168 个示例。保留原有指纹、Node Mock、
消费者、代理、浏览器和 SDK 门禁。独立的 [候选增量](../contracts/backend-next/) 只供 Python
和非界面 HTTP 客户端本地复验。未完成双端联验，不能据此宣称可合入。

## 本机启动和核对

仅使用干净的本地工作树，分别按 [开发指南](development.md) 创建 Python 3.11 环境、安装
`requirements-swarm-linux-cp311.txt` 中的哈希锁定包并准备 Node 依赖。图像解码、像素框绘制、
质量对比和增强使用 Pillow 13.0.0。原有 JPEG 头部检查无法提供像素和这些统计。
MP4 用本机 `ffprobe` 从标准输入读取容器及视频包，找不到检查器时返回 503。
完整验收额外用 `ffmpeg` 生成无声双帧测试片段。验收从现有 `frontend/node_modules` 加载 Ajv 2020，
不需要启动 Node Mock。回退测试需本机已有文首 main 提交对象。融合验收树另按其
`fusion01/README.md` 准备 `.venv-fusion01`、原前端构建和已校验的 Electron，不将模拟器依赖装入服务环境。

在开发树使用后端直连，未配置相机时可以进行文字巡检。

```bash
.venv/bin/python -m scripts.isolated_dev backend --port 8897 --simulate-devices --backend-next
```

在融合树复测原始操作席与 V2.1，浏览器与脚本都使用 5196 作为同源入口。

```bash
.venv/bin/python -m scripts.isolated_dev fusion01 --port 5196 --backend-port 8896 --simulate-devices --with-sim --backend-next
```

- 保持 `--simulate-devices` 一致，确保回切时仍使用同一组数据。去掉 `--with-sim` 后保留历史和文字办理。
  `--with-sim` 默认使用 18796 和 18797。端口冲突时可换用空闲回环端口。
- 仅在获得本机演练授权时附加 `--allow-shared-closure`。该标志仅影响销号，不能跳过复检、设备审批或资料核验。
  不带此标志时即使已经复检通过也会拒绝销号。
- 按 Ctrl+C 停止启动器。移除两个候选标志后重启即可关闭新路由，例如
  `.venv/bin/python -m scripts.isolated_dev backend --port 8897 --simulate-devices --dashboard-mode bundled`。
  在同一工作树运行，旧入口使用原路径。已有七项任务须重新启用候选能力才能按七项规则结束。
- 候选模式要求本机回环、development、session、关闭 Live 和两项外发授权。
  启用采集时仅允许未静态绑定的 synthetic、exercise、tunnel。相机启用时仅允许 127.0.0.1 的 mock。
  Go2 保留原独立路径。禁止混用 `--fusion-sim`、其他采集器或 `local_trusted`。
- `GET +/capabilities` 返回真实启用项、共享席和调度健康状态。不会用模型上传、设备模拟回执、
  网页离线演示或默认图表证明现场能力。

### 脱敏 HTTP 示例

服务器运行后，在同一工作树的第二个终端执行。融合树将 8897 换成 5196。示例每次新建一个一次性计划、
一轮文字任务并关闭，实际留下六条待复检事项，不派发终端或设备命令。

```bash
.venv/bin/python -m scripts.backend_example --port 8897
```

[完整标准库客户端](../scripts/backend_example.py) 只读取本工作树权限受限的
`data/development/session` 第二行，以表单向 `POST /auth/login` 分别登录，检查 303、
两份不同的 `rw_session` 和服务器的演练声明。只向指定的回环端口发请求，输出业务编号及摘要。
以下是脚本中相同的调用顺序，`a`、`b` 是两份独立登录的客户端。

```python
from scripts.backend_example import BASE, new_action, now

request = dict(action_id=new_action(), expected_version=0, action="create",
               title="巡检演练", frequency="once", start=now(),
               template="exercise-five-v1", terminal_id="TRON1-SIM")
plan = a.call(BASE + "plans", request)
assert b.call(BASE + "receipts?action_id=" + request["action_id"]) == plan
scheduled = b.call(BASE + "schedule", dict(action_id=new_action(), id=plan["id"],
                                           expected_version=plan["version"]))
mid = scheduled["instances"][0]["mission_id"]
task = a.call("/api/missions/" + mid)
checks = b.call(BASE + "checks?mission_id=" + mid)
```

带相机与采集的完整示例见 [同一业务链](../tests/test_backend_next.py) 和
[原始 V2.1 客户端](../tests/backend_next_v21.py)。前者使用合成矩阵、明确的归中反馈和标注，后者只读取原桥接可见字段。

### 请求、回执和恢复

请求字段和动作组合以 [候选 OpenAPI](../contracts/backend-next/openapi.json) 为准。
另有 [覆盖表](../contracts/backend-next/coverage.json)、[结构正反例](../contracts/backend-next/examples.json)
和 [错误映射](../contracts/backend-next/recovery.json)。结构样例中的示意编号不代表已存在的业务记录。
在本轮验收中使用服务端实际返回的 ID 继续后续步骤。

1. 全部候选端点要求操作席会话。POST 携带同源 `Origin`、`Content-Type: application/json`，
   抓拍继续附 `X-RoadWatch-Capture: 1`。候选成功为 200。旧任务新建、抓拍、观察和事件继续为 201，
   启动与关闭为 200。旧任务回执保留 `revision = expected_revision + 1`。旧工单和设备继续使用各自的回执协议。
2. 每次新决定使用新的 `action_id`，推荐 UUID 十六进制串。候选操作号跨候选路由生效。
   资源创建传 `expected_version=0`，更新传已读取的当前版本，调度传计划版本。
   维修关联记录单独创建，`order_version` 是原单版本。研判确认额外传 `expected_revision`。
   采样、检查与报告审核不会递增原任务修订号，首次上报事件会递增。
3. 保存完整原请求到收到明确回执为止。超时、连接中断或 `WRITE_RESULT_UNKNOWN` 先按原操作号查
   `GET +/receipts`。重试保持相同路径、编号和 JSON 内容。回执代表首次提交时的结果，
   后续状态另行读取。同号异参返回 409 `ACTION_ID_CONFLICT`，不得换号自动重发。
   冲突时保留现场并读当前记录，确认新决定后再写。业务库暂不可读时先恢复原库。
4. 记录 `X-Request-ID` 供定位。失败同时读取 `X-RoadWatch-Error-Code`、`X-RoadWatch-Recovery`。
   `REAUTHENTICATE` 重新登录，`FIX_INPUT` 修正字段，`REFRESH_STATE` 刷新并重新确认，
   `MANUAL_REVIEW` 人工核对，`CHECK_RESULT` 查回执，`RETRY_LATER` 退避后查状态。
   无匹配记录或未启用的候选路径为 404。403 包含会话失效、来源拒绝和权限不足，须按具体错误区分。
5. 常规列表支持 `limit` 1–200，默认 50，`offset` 从 0 起，返回 `items/total/next_offset`。
   最新修订优先。版本资源使用 `?id=…` 查询详情与 `history`，可加 `version` 回读截至该版的历史。
   计划详情中的 `next_due` 与 `instances` 是当前调度投影，实例自身携带创建时的计划快照。
   `files`、`timeline` 支持编号和范围组合过滤。`alarms?mission_id=…&frames=true` 分页的是原始帧，
   业务分段和总数按完整筛选范围返回。实时写入时重新刷新首屏，偏移量不提供跨请求快照隔离。
6. 所有时间输入须包含时区。响应保留 UTC，旧任务使用毫秒，遥测和上传采样时间保留微秒。
   采样与服务端收到时间分列，缺失、过期和分母为零返回空值或明确的状态。时间查询使用左闭右开区间。

## 模块接入与核对口径

### 01 综合态势

`GET +/overview` 使用各权威库的集合读取，按演练任务及其关联证据、已上报事件、工单和通知统计。
按 `mission_id/tunnel_id/terminal_id/source_id` 选择轮次。`from/to` 筛选任务创建时间，时区默认
`Asia/Shanghai`，可传 IANA `timezone`。来源筛选匹配原件、上传记录或绑定，事项和蜂鸣另按来源过滤。
`mission_ids` 给出可下钻集合。跨库是各库已提交的读取结果，不承诺一个跨库瞬时快照。

| 指标 | 分母、缺测与去重 |
|---|---|
| `missions/today` | 每任务一次，已结束数除以所选任务总数，今日按创建日 |
| `points/checks` | 有观察的计划点位数除以计划点位数。七项只计未取消的五区实例，每轮七项。观察被更正、选定遥测冲突或峰值已变需重核 |
| `originals/incidents/risk` | 只计受管观察原件及其上报的事件，反馈照片不计为观察原件，等级取原上报 |
| `abnormal_observations/recurring_observations` | 未被更正的异常观察。复发为相同目录、点位、类别且 30 日内另有一轮，忽略 other，返回符合条件的观察编号 |
| `follow_ups/orders/site_status` | 待复检数、原工单 pending、验收数与总单数、已验收单从创建到最后更新的平均秒数、关联通知未读数和独立核实状态。保留来源 partial 标志 |
| `telemetry/terminal/dispatches` | 绑定范围内的通道 ID、待复核、确认与待核实鸣响分别计数。仅当前绑定可见实时链路和通道时效，终端在线声明与派发进度单列 |
| `storage/historical_tracks` | 受管采集记录与上传记录分计，逻辑字节按记录，内容字节按 SHA-256 去重，缺失文件另计。轨迹提供受控回放地址和历史路径长度，可信实时坐标和里程未接入时为 null |
| `trends` | 以查询上界前的本地日或当前日为末日，7 日取 30 日末七项，按任务创建、事件上报、工单创建日期分别分桶 |

[B11 对账](../tests/test_backend_overview.py) 使用旧任务列表、详情、复检、工单和通知逐项比较。
旧页面可显示全局独立工单与消息。候选统计仅计所选演练任务关联项，排除无归属业务、现场任务、
旧模拟设备样例、离线内容和看板预置数。

### 02 目录、计划和派发

- `GET +/catalog` 可按隧道、洞别、方向、地图版本、终端或点位筛选。演练隧道 `EXERCISE-ONLY`
  使用 `exercise-five-v1`。团山原有 P03、P04、P05 仍为排水、机电、疏散。
  `XIANRENXI` 与团山对五区均显式 `unmapped`，示意区间没有米制定位含义。
- `POST +/plans` 的 `create/revise` 接收 `routine/special`、模板、模拟终端、时区、起止和
  `once/daily/weekly/monthly`。普通目录 `tuanshan-v1` 需指定目标及要求。五区模板自行展开，
  禁止覆盖目标。日、周、月按原起点的当地钟点计算，月末取当月有效末日，次月回到原日号。
  结束时刻为包含边界。服务端每秒调度，每批最多 100 项，可 `POST +/schedule` 主动核对。
  漏跑补建，计划号和 UTC 计划时刻唯一。修订先结算到期项，暂停期间不补单，恢复从未来周期开始。
- 实例按原任务接口启动。`POST +/dispatches` 先记录 `online`，再显式 `send`，后续使用派发 ID。
  `acknowledge → progress → complete`，进度严格递增，完成时 100%。`fail/cancel` 需说明，
  时限 1–3600 秒，默认 120 秒。终端被占用或同一任务已派发时拒绝重复执行。
  超时、失败、取消或完成后的回执记为 `late`，不改变终态。全部为本机模拟登记。

### 02 七项与报告

新模板使用 `POST +/checks`，每项传 `mission_id/code/observation_id/facts/conclusion`。
读取 `GET +/checks?mission_id=…` 按本轮点位返回原图、业务事件、矩阵推荐、缺项与复检编号。
首次选材版本 0，换选须传旧版本与 `reason`。每项需有效观察及结论，覆盖一个点位不能直接算完该点的全部检查。

| 点位和 code | facts 和证明要求 |
|---|---|
| EX-ROAD，road | obstacle 障碍位置，response 取 detour、stop、clear，result 为实际结果 |
| EX-CRACK，crack | evidence_id 原件，annotated_id 对应标注，review 复核意见 |
| EX-CABINET，cabinet | 同一原件。meters 内 temperature、voltage、current 各带 value 和 °C、V、A，lamps 内 green、red、spare 分别取 on 或 off，另传 review |
| EX-STEP，steps | control 控制方式、passage 为 through 或 detour、parking 停车结果 |
| EX-ENV，gas | event_id 与 buzzer_id 同绑定同原因，四路读数、超限明细、曲线、确认、解除、停响、归中 |
| EX-ENV，heat | event_id、evidence_id 可见光和 matrix_id，核对来源、时刻、峰值和独立静音记录，矩阵提供温差和位置 |
| EX-ENV，smoke | event_id、buzzer_id 与 evidence_id，核对触发、解除、现场原件、确认、停响和归中 |

按旧规则结束，漏点仍需说明。每个缺项在原复检表中生成一项，三项环境检查可分别办理。
已结束任务用 `POST /api/missions/follow-ups` 关联后续轮次并审核观察。
`POST +/reports` 按 `create → submit → approve → archive` 办理，退回走 `return → revise → submit`。
原任务必须已封存。提交、审批、归档重新核对材料。归档后的 `GET +/reports/export?id=…` 返回
`snapshot` 及其规范化 JSON 的 SHA-256，含选材、受控地址、审核时间、席位和原因。
`GET +/reports?id=…` 另有 `current_orders`，新处置不会修改导出。
新版本创建时引用已归档的 `previous` 并说明原因。可用 `follow_up_mission_id`
引用已结束、已关联、已审核且材料完整的复检。补充后的合计另见
`checks.follow_up.combined_completed`。原始完成度以及旧任务 `report_sha256` 永远保留。

### 03 受管数据

`GET +/files` 和 `GET +/timeline` 支持 `mission_id/target_id/source_id/device_id/kind/status/origin`，
`from/to` 按采集时间，`min_m/max_m` 按声明的米制里程闭区间，缺少里程的记录不进入里程筛选。
`chainage_m` 仅为提交者声明，不能变成可信定位。原件沿用旧 evidence_id 和原图 URL。
详情返回 `preview`、来源、摘要和受控下载地址，时间线还包括仪表、灯态、检测、通道事项、样本、蜂鸣及事件。
`purpose=feedback` 与观察原件明确分开，普通上传无原图资质。

`POST +/files` 接受 `upload`，必填任务、点位、kind、source_id、sampled_at、name、
标准 Base64 的 content 和原始字节小写 SHA-256。原文件上限 8 MiB，JSON 请求头声明的主体上限 12 MiB，
其余候选 POST 为 256 KiB。服务器校验实际格式、文件名、大小、摘要以及任务范围。
同一内容共用字节，采集记录按独立编号保存。`missing` 传 reason 登记缺失，
`retry` 使用缺失记录的 id、版本及相同元数据补齐。下载用 `GET +/files/content?id=…`，
可附 mission_id 再约束范围。文件损坏时报告冲突，不从外部路径补取。

| kind | 接入格式和单位 |
|---|---|
| image、thermal_image、annotated | JPEG、PNG，限制 1200 万像素。派生标注传 parent_id 与 processing_version，保留父摘要 |
| video、cloud | 有视频流和数据包的 MP4，ASCII XYZ 的 PCD 或 PLY，点数最多 20 万 |
| map | JSON 的 version、frame、width、height、resolution_m 及一维 cells，未知格为 -1，已知格 0–100 |
| track | JSON 的 map_version、frame 和按 at 升序的 poses，坐标 x_m、y_m，历史长度单位米 |
| matrix | JSON 须含 source_id、sampled_at、unit 为 °C、coordinates 为 top-left-xy、reference_c 与 24 行 32 列 values。零起始 [x,y]，并列峰值取首个，温差为峰值减参照 |
| reading | JSON 的 channel、value、unit，支持 ch4、o2、co、h2s 及 smoke 布尔值。上传数据不触发报警 |
| attachment | 受控图片、UTF-8 TXT/Markdown、未加密 PDF。知识抽取只允许文档类型 |

### 03 遥测、通道事项与蜂鸣

1. `GET /api/telemetry/latest` 读取实际来源及代次。`POST +/bindings` 的 `bind` 使用
   `mission_id/target_id/source_id/generation`，代次为空时照传 null，不自造代次。
   `unbind` 传绑定编号和版本。按来源、代次、轮次、点位以及 `[start,end)` 保存归属。
   在途切换没有可靠设备时间时列为 `switch_pending`。晚到、重放、无可信时间或反馈不全不推进边沿。
   旧复核仍需同一事件原件、来源、任务、有效区间和原 300 秒窗口。
2. `GET +/alarms?mission_id=…` 可按源及点位筛选。`alert_ids` 是原通道事项，`events` 是气体、
   热异常与烟雾，`buzzers` 是独立鸣响段。`confirmed_count` 只计确认段。帧含接收顺序、
   设备时间、观察时间、有效测量、通道触发和控制反馈。无上游 ID 时依赖本轮已存静音状态和随后观测到的鸣响，
   同一段多路超限仅计一次。断线、故障或重启期间无法确认的边界保留待核实。
   同时刻不同值产生冲突，保留原审计，对应确认退出有效计数。扫描、归中过程与完成归中分别记录。
3. 下表是本机 V2.1 模拟器与展演规则，不能作为现场阈值。严格不等号，缺测和无效质量不参与判定。

| 通道 | 单位 | 演练触发依据 |
|---|---|---|
| ch4 | %LEL | 大于 25 |
| o2 | %VOL | 小于 19.5 或大于 23.5 |
| co | ppm | 大于 24 |
| h2s | ppm | 大于 10 |
| thermal | °C | exercise-peak-v1，有效整帧最高温严格大于 45.0，温差仅展示 |

4. `GET +/gas.csv?mission_id=…&source_id=…` 返回 UTF-8 长表。每行保留通道、单位、代次、
   绑定、采样与观察时间、质量、时效、缺口、开区间上下阈值、超限结果、规则和来源编号。
   `synthetic/measured/manual` 分列，未采集留空。候选仅接本地演练，因此实测列保留为空。
   原 V2.1 没有完整矩阵、可靠事件 ID 或完成归中证明。保留可见峰值，不从伪彩图推算温度。
   缺少复位依据时相关检查不能通过。停止模拟器后可查原记录，在线状态取当前链路。

### 04 检测与 05 研判

- `POST +/detections` 用 `create` 或 `batch`，批量每次 1–12 项。输入为本任务受管原件或矩阵，
  `stage` 区分 edge 与 central。`quality` 记录灰度均值、对比度、边缘方差、截断比例和
  `offline-contrast-v1` 增强前后结果。矩阵使用 `matrix-statistics-v1`。
  `model` 在本机记录 `failed/MODEL_UNAVAILABLE`。失败后可 `retry` 显式更换适配器。
  `fixture` 仅验证链路，`simulated=true`。`structured` 先等待 `receive` 提交模型版本、
  参数和实际处理输入的摘要。人工 `review` 记录更正及原因，原检测结果不变。
- 坐标 `pixel-xywh` 以左上为原点，整数框不得越界，confidence 在 0–1。
  仪表单位可为 V、A、°C、kPa、MPa、%、mA、kW。灯态可为 on、off、unknown、flashing。
  `GET +/detections?meter_id=…&target_id=…` 可对照同表历史。`POST +/evaluate` 接收
  annotation_set、label 和独立点位 cases，比较同一原件、模型、阶段和参数的单帧及增强输入。
  上报 n、tp、fp、tn、fn、precision 与 recall，分母为零返回 null。合成结果不代表现场精度。
- `POST +/assessments` 按 `create → submit → confirm`，资料不足走 `supplement → revise`，
  提交后可 `return → revise`，`invalidate` 留下历史。引用同任务同观察原件、已复核检测、
  已验证遥测以及同目录同点位早先事件。提交和确认重新检查证据，冲突后需要重新核实。
  原人工事件已存在时只关联匹配的原件和等级。新事件沿用原任务事务及审计，不重复上报。
- `exercise-review-v1` 风险分结构、环境、机电、通行、人员、趋势，按观察分类、有效事件和
  30 日同类复发给出核查建议。优先级分安全影响、业务影响、紧迫性、范围、复发性、复杂度。
  两套输出分开记录 basis、trigger、missing、suggestion 和调整前后值。调整须提交 group、
  dimension、level、reason。未核定权重，贡献和总分保留 null，未知不解释为低风险。

### 06 会商与 07 联动

`GET +/workflows` 提供登记的角色及工具。`create/revise` 选择 sense 的 original.read、
analysis 的 risk.read 与 citation.read、handle 的 order.read 或 summarize 的 verification.read。
每种工具最多一次，至少一处 `checkpoint=true`，最多重试 3 次。
`POST +/runs` 的 `start` 固定模板版本和已确认研判，按所选步骤传 citation_id、order_id。
使用原 Registry、LangGraph 和本地 SQLite 检查点。返回只读事实、建议、引用和调用记录。
`waiting_human` 时用当前 checkpoint_id 审批或拒绝。`fork` 使用历史等待版本中的
`from_version/checkpoint_id` 新建分支，重新校验事实摘要和发布状态，旧审批不会在新分支自动生效。
`GET +/runs/stream?id=…` 按 SSE v1 输出，可传 `after` 或 `Last-Event-ID`，`follow=true` 等待后续审批。
会商工具无发单、派发、装置执行或模型调用能力。

`POST +/procedures` 只接受原注册表内可用的模拟 set_indicator 设备和 off、green、amber。
步骤时限 1–300 秒。`POST +/drills` 按 start、authorize、dispatch 执行，每步仍需原
`/api/device-operations` 创建提案、submit 和 authorize。dispatch 传 operation_id 及 operation_revision，
设备、事件、参数、上下文和授权时间须同时匹配。仅原生回读验证成功才进入下一步。
未下发可 abort。失败或超时须按原规则核查，recover 只登记处置，不解除风险锁或重新投递。
原模拟指示灯只接受原本可用的事件范围，不把它映射到未经确认的五区点位。

`POST +/manual-devices` 按任务单独记录 `escape_light_6` 的 light、verify_direction、restore，
或 `tunnel_alarm_7` 的 activate、confirm_source、stop、verify_silence。每步有 method、note，
方向核实必须带 direction，声源与停响要求 audible 或 on_site。返回人工陈述和版本历史，
不提供设备读回，永不进入机载蜂鸣统计。预案与人工登记均需启用本机设备演练环境。

### 08 工单与核实

主单沿用 Swarm 及 `incident_id`，补充协作单在原人工入口用 `related_incident_id`。
`GET +/repairs?event_id=…` 汇总主单定位、关联工单与维修子单。`transfer` 引用原单版本，
创建原办公库内的协作子单。`feedback` 对人工单复用原流转和通知，传 after_id、attachment_ids、
处理说明与 order_version。反馈图必须为同一点位、同一事件新抓拍的受管 feedback 原件，
此前照片和普通附件不能代替。Swarm 仍按原动作办理，202 只表示已登记。

`GET +/verifications?event_id=…` 查现场状态。工单 resolved 只表示验收。
`inspect` 要求工单已验收，通过后仍须 `reinspect`，未通过则先 `rectify` 再复检。
各次反馈、核实、整改和复检须用新的抓拍编号。`close` 要求复检通过、相关维修子单已验收、
核对原件与附件无误并显式授权。共享席记录 `independent_reviewer_verified=false`，
无法证明异人复核，表单不接受自报身份。销号、验收和任务归档分别留痕。

### 09 知识与经验

`POST +/materials` 的 register 接受 title、scope 和 body 或 file_id。case 另需已经复检通过的
verification_id，写入 `ENG-CASE-…@版本`，保留工单、原件摘要与适用条件。
revise 固定资料编号，增加修订，保留原因和附件抽取状态。原 `EXP` 经验审核入口无法发布这些记录。
`GET +/materials?id=…&version=…` 区分登记时状态与当前 governance。
按原治理流程提交、审核、核验、发布、撤销。仅经授权的本地维护者使用现有
`python -m roadwatch_rag` CLI，指定本工作树同一知识库。HTTP 审核不开放管理员动作。
实际顺序和合成核验材料见 [B09](../tests/backend_next_case.py)。

`GET +/answers?q=…` 只给已发布、未撤销且有效的原文、段落编号、修订摘要和复检参考。
生成能力返回 unavailable。`POST +/citations` 传 target_type、target_id、target_version、
chunk_id、revision_digest 和 reason，引用时重新核对发布、范围及研判或在办工单的实际版本。
撤销后历史引用保留，不能再作为新回答或会商恢复依据。

## 存储、升级与回退

使用 `scripts.isolated_dev` 时根目录为当前工作树的 `data/development`。
普通后端用 `evidence/`，设备演练用 `device-exercise/`。
`--simulate-telemetry` 的单独开发演示使用临时目录，退出自动清理，不能用来验证跨次启动保留。
下表中前四个库位于当前证据目录，原件目录也必须保存。

| 权威库 | 新增内容与事务 |
|---|---|
| evidence.sqlite3 | 原任务和原件关联，新增计划实例、调度游标、媒体字节、七项复检映射、检测、研判、报告、跨库意图和回执。同库写入与回执同事务 |
| telemetry.sqlite3 | 在原唯一采集事务内记录绑定、测量、冲突、帧、水位和事件。原 samples、固定证据、断档、代次约束及清理机制保留 |
| dispatch.sqlite3 | 原工单、通知与新维修关系同事务，独立核实记录使用事件编号 |
| devices.sqlite3 | 预案、人工记录、步骤与原命令关联。原命令及预案回执在投递前同事务登记 |
| knowledge/knowledge.sqlite3 | 原受治理修订、原始资料和候选登记索引、引用同事务 |
| swarm/consultations.sqlite3 | 独立的只读会商历史、SSE、LangGraph 检查点和回执。保留原 operations.sqlite3 |

迁移只增表、索引和保护新增历史的触发器。领域修订使用 `next_versions`，
使用 `next_receipts` 固定首次结果。跨库先在证据库持久记录 `next_intents` 的目标、
操作号和请求摘要，再由目标库原子提交业务与回执，最后登记回执并移除意图。
单写入者在启动和回执查询时核对未完意图。目标库有回执就补登，没有提交则允许按原文重试。
目标不可用时不得认定操作失败或重发设备指令。知识库按需初始化，设备及遥测扩展按对应能力启用。

1. 在隔离演练环境中停止启动器和相关写入者，保留权限、SQLite 主库与可能存在的 WAL/SHM、
   原件、知识、Swarm 目录和设备锁状态。制作一致的只读备份，凭据不得随验收材料外传。
2. 按哈希锁安装后端依赖，启动同一目录的候选服务。检查 capabilities、原任务、报告、原件、
   未决回执和设备 hold。再启动一次确认编号、摘要和锁状态不变。
3. 回退优先停服并移除候选标志，继续使用相同数据目录。若需二进制回退，停写后从文首固定基线的
   独立检出启动旧服务，只办理其认识的业务。禁止删除新表、清库、强行删锁或用旧备份覆盖新记录。
   老版本不理解新模板，保留七项任务待重新启用时办理。
4. 重新升级后先查 `+/receipts`、核对原件及报告摘要和风险锁，再恢复办理。
   [B12 回退](../tests/backend_next_migration.py) 在临时目录运行固定基线的实际 Python 代码，
   通过同一套合成数据库验证旧版、升级、重复启用、旧版回读和重新升级。

## 验收与解冻清单

```bash
.venv/bin/python -m scripts.backend_acceptance
```

统一执行 B01–B12、两份实际会话、回退、MP4 和候选契约检查。服务和测试数据均临时创建。
`TRACE` 输出同一条链的任务、证据、通道、蜂鸣、研判、事件、工单、报告、经验和会商标识。
每次标识不同，临时数据库在执行结束后清理。以下命令独立运行。

```bash
.venv/bin/python -B contracts/backend-next/build.py
node contracts/backend-next/validate.cjs
.venv/bin/python -m scripts.check --module missions --module evidence --module spatial --module agent --module knowledge
.venv/bin/python -m scripts.check --group backend
.venv/bin/python -m scripts.check --changed main
.venv/bin/python -m scripts.check --changed origin/main
.venv/bin/python -m scripts.check --all
```

融合验收树还需分别执行原专项、候选专项和原模拟器复测，保持端口空闲。

```bash
.venv/bin/python -B -m unittest discover -s tests -p test_fusion01.py -v
node --test tests/fusion01.test.mjs
bash scripts/test-electron.sh fusion01
.venv/bin/python -m scripts.backend_acceptance
.venv/bin/python -m scripts.backend_acceptance --v21
```

候选与原分支 T01–T07 独立计数。失败、跳过、取消、缺少历史对象或未执行均不能计为通过。
前端解冻后按以下顺序联验。

1. 协调 `contracts/openapi.json`、`coverage.json`、`examples.json`、错误映射及稳定版本策略。
   保留历史指纹，审查操作、Schema 和示例数变化，显式评审 `frontend/dev/contracts.mjs`、
   `scripts/check.py` 和 Node Mock。候选文件不能直接覆盖主契约。
2. 在 `fusion01/web/api.mjs` 增加候选路由、按资源版本校验回执和丢回执恢复。
   沿用旧 `destination`、`verifyReceipt` 与抓拍请求头。首页对账 `overview.mjs`，
   任务页接计划、派发、检查和报告，数据页接绑定、时间线、CSV、文件与蜂鸣。
3. `detection.mjs`、`risks.mjs` 保留人工入口，另接结构化检测与研判。
   会商页处理 SSE 续读与检查点，设备页区分模拟和人工，工单页分开验收与销号，
   知识页按修订和段落引用。恢复后按持久化 ID 重新读取，不从表单或本地演示填入业务事实。
4. 同步 `packages/roadwatch-sdk/`、现有消费者、代理路径和浏览器测试，
   在 Python、Node Mock、bundled 和 external 上复测认证、权限、文件下载、断线恢复及跨模块流程。
   本轮没有更改上述文件，也没有完成新候选接口的双端或现场验收。
