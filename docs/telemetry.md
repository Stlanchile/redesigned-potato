# RoadWatch V0.11.2 实时传感与异常复核

本说明供上位机集成人员、外置站点开发者和共享操作席使用。中台新增一个默认关闭的采集服务和四个原生 HTTP 操作。它记录中台实际看到的快照、状态变更和人工复核依据。没有完整序列号、巡检轮次或断点回传，断连期间可能漏掉样本和短促联动。请勿用这些条数推算全量采样率、事故总数或现场安全结论。综合态势的全量统计留待来源、时效和去重在现场核实后再实施。

## 先用合成数据验收

在独立任务工作树按[开发指南](development.md)准备 Python 3.11 环境、锁定依赖和 Node 26。只用回环，不开 SSH、相机、设备模拟、模型或 Swarm Live。两个终端均从工作树根目录执行。

**终端一**启动中台和一条合成快照源。模拟转发时，在同一命令末尾加 `--telemetry-provider go2`。切换前先停掉前一次演练。

```bash
.venv/bin/python -m scripts.isolated_dev backend --port 18876 \
  --auth session --dashboard-mode external --simulate-telemetry 18877
```

**终端二**启动[独立站点](external-dashboard.md)。前端代理只指向中台。

```bash
node docs/external-dashboard/build.mjs
node docs/external-dashboard/proxy.mjs --port 15196 --backend http://127.0.0.1:18876
```

在两个独立浏览器配置中打开 [传感复核](http://127.0.0.1:15196/#/telemetry)，各自登录。开发密码仅从本工作树 `data/development/session` 的第二行读取。登录沿用原跳转，回到首页可从“消息中心”旁点“传感复核”。不要复制第一行密钥，不把凭据写入 URL、工单或验收日志。直访后端首页应为 404。外置站点不用构建旧看板或 React 工作台。

| 每轮约 48 秒 | 可观察结果 |
| --- | --- |
| 0–9 秒 | 四气体、热像峰值、两路 RGB 各有时钟。切换近期曲线，氧气显示 %VOL，甲烷显示 %LEL |
| 10–13 秒 | 仅气体缺测，卡片隐藏数值，热像继续变化 |
| 14 秒 | 恢复之前的气体样本，保留首次接收时刻。重复拉取不增加样本数 |
| 15–24 秒 | CO 模组高报和联动只形成一个 CO 事项 |
| 26–31 秒 | 热像最高温联动，形成独立事项 |
| 33–44 秒 | 烟雾联动，37 秒起蜂鸣器未鸣响，40–42 秒快照服务返回 503。恢复后同一事项继续 |
| 45–47 秒 | 先观察到撤回，随后上游仅预览、控制信息缺失。三项仍待人工复核 |

触发时刻受轮询相位和退避影响。两页都关掉后等待几秒再打开，采集仍在继续。点击“更早记录”或展开明细，检查缺口和采集时间。标读、补充意见、完成复核分别观察独立计数。演练没有登记任务和原图，不会自动出现可关联事件。需要完整合法关联时用下文的隔离测试。按 Ctrl+C 停止两个终端。启动器为该轮创建的临时业务库随进程清理，勿把它当作持久审计库。

[原始合成快照](../scripts/telemetry_snapshot.json)中的时间为示例值。[回环模拟服务](../scripts/telemetry_fixture.py)以运行时刻重建时间，单独运行可用 `python3 -m scripts.telemetry_fixture --source tunnel --port 18877`。同一端口不要再启动第二个服务。模拟器只接受所选的 GET 状态路由。

## 对接已授权的本机入口

推荐上位机与中台同机，沿用机器人团队已有的 SSH 转发。树莓派本机仍监听自身回环 8765。上位机本地的 8765 是转发入口，应用只向该端口请求 `GET /snapshot`。若只有上位机服务，明确选择本地 8000 的 `GET /api/v1/live?channel=snapshot`。后一条读取在对方启用可选原件同步时会续期后台同步。两种模式都不启动、修复或切换隧道，不操作设备。分机时先确认已授权转发在哪一台主机落地，每台机器的 127.0.0.1 都只指向自身。

以下两个配置片段**二选一**，按[部署说明](deployment.md)放在对应部署的私有配置文件 `config/<profile>.toml` 中，或使用等价的 `ROADWATCH_TELEMETRY_*` 进程变量。示例登记为物理来源上的演练。替换为实际登记的来源及机器人标识，保留既有身份认证配置。不要复制到合成启动器。

**已有 SSH 本地转发**

```toml
[telemetry]
enabled = true
provider = "tunnel"
local_port = 8765
source_id = "registered-station"
origin = "physical"
purpose = "exercise"
robot_id = "registered-robot"
```

**已有上位机转发服务**

```toml
[telemetry]
enabled = true
provider = "go2"
local_port = 8000
source_id = "registered-station"
origin = "physical"
purpose = "exercise"
robot_id = "registered-robot"
```

这两个例子假设已有共享操作席。独立站点要求后端启用 `session`，由受保护的环境提供登录密码和会话密钥。配置检查只做本地校验。授权后启动时指定中台端口 8876，前端代理同步改用 `--backend http://127.0.0.1:8876`。若保留中台默认 8765，转发须另选空闲端口，并同步更新所有依赖该转发的服务。不要公开带控制能力的服务或把上游交给浏览器。

```bash
.venv/bin/python -m roadwatch_config check
ROADWATCH_SERVER_DASHBOARD_MODE=external .venv/bin/python server.py --host 127.0.0.1 --port 8876
```

- `telemetry.enabled` 默认 false，与 `sensors.enabled` 的 V1 批次开关完全独立。内置/外置看板和 Swarm Live 均不决定采集生命周期。每个启用的监听实例一条循环，不同实例请用独立证据目录和端口。相同遥测库有单写入者锁。
- `provider` 仅允许 `tunnel` 或 `go2`，`local_port` 为 1–65535。目标固定为本机 IPv4 回环和对应路径，只用 GET，忽略环境代理，不跟随重定向，不带身份或控制头。响应必须为未压缩的 JSON 对象，最多 65,536 字节。拒绝重复 JSON 键、非法常量和非状态响应。
- `interval_seconds` 默认 1 秒（0.2–60），`timeout_seconds` 默认 2 秒（0.1–10）。失败后从轮询间隔开始指数退避，最大为 30 秒或所配间隔中的较大者。关停打断等待和在读连接。恢复后重新按正常间隔读取。
- `source_id` 启用时必填。`generation` 默认空，只在有可信的来源代次依据时登记。重连、重启、上游停录与任务切换都不生成新代次。来源、代次、机器人、点位标识以 ASCII 字母或数字开头，最长 64 位，可含连字符和下划线。不要用 IP、URL、密钥作标识。
- `origin` 区分 physical 和 synthetic，`purpose` 区分 exercise 和 field。物理演练仍保留 physical。合成数据只能在非 production 演练中使用。ESP32 设备模拟、相机帧和 V1 批次都没有向本接口注入数据的入口。
- `robot_id`、`mission_id`、`target_id` 默认空。若确有授权关系，在中台配置中登记三者及任务用途，重启监听实例生效。任务编号格式为 `MIS-` 加 32 位小写十六进制字符。不要将界面上的当前任务、最近一张照片、同名点位或快照文字当成授权。

### 可选只读探针

仓库提供[标准库探针](../roadwatch_sensor_probe.py)，与本仓库的 `roadwatch_telemetry/client.py`、`snapshot.py` 一起使用，支持 Python 3.10+。它不加载服务配置，不写业务库。仅在本机已授权对应入口后选择一条命令。与采集并行运行会额外产生两次 GET，统计单循环时不要同时运行。

```bash
python3 roadwatch_sensor_probe.py --source tunnel --port 8765
python3 roadwatch_sensor_probe.py --source go2 --port 8000
```

间隔默认 6.5 秒，`--interval` 可调整。退出码 0 表示七个通道两次均可用且时间推进，RGB 不要求有帧率。1 表示连接或快照契约失败，2 表示需核对配置、数据、时钟或采样周期。该检查无法确认现场安全、校准、控制进程健康或烟雾输入健康。

## 字段、时间与状态

所有时间均带时区。界面按浏览器本地时间显示时刻，明细保留原文。上游的 `images.time` 是汇总时间，不能代替独立帧的时钟。图像内容、连接地址、原始错误和自由文本提示不会出现在公开快照或历史中。

| 通道 | 上游字段 | 解释 |
| --- | --- | --- |
| `ch4` | `gas.time` 与 `gas.readings.ch4` | 甲烷 %LEL，不能当作体积百分比 |
| `o2` | `gas.time` 与 `gas.readings.o2` | 氧气 %VOL |
| `co` | `gas.time` 与 `gas.readings.co` | 一氧化碳 ppm，与 CO₂ 分开 |
| `h2s` | `gas.time` 与 `gas.readings.h2s` | 硫化氢 ppm |
| `thermal` | `images.thermal`、`images.times.thermal`、`images.maximum_c` | MLX90640 热像帧最高温 °C。不能据此识别热源、环境温度或某台设备的温度 |
| `rgb1`、`rgb2` | `images.<key>`、`images.times.<key>`、`images.fps.<key>` | 可用性、帧时间、可选 fps。状态快照 `image=null` 正常。只维护内存状态，不保存帧、不授予照片资格 |
| 烟雾 | `controls.alarms` 含 `smoke` | 只能说明上游报告了联动。用中台首次和最后观察时间，无浓度、独立采样时间和健康状态 |

**连接与时效**

- `link` 为 disabled（关闭）、waiting（首轮等待）、connected（收到格式可读的快照）、offline（断开）、timeout（超时）、http_error（非 200）、invalid_response（响应不可解析）、too_large（超限）或 storage_error（存储或注册异常）。HTTP 200 仍可全部缺测。若出现存储异常，检查独占锁、可写目录及来源与机器人、用途的登记，旧任务、工单和消息不依赖这条链路。
- `as_of` 是这次展示时刻，`last_poll` 与 `last_success` 是最近一次处理和成功快照时刻。`original_time` 是上游原始带时区文本，`sampled_at` 为等价 UTC 采样时刻，`received_at` 为首次接收时刻，`lag_seconds` 为首次接收减采样。缺少可解析的采样时刻时，只能记录缺测或异常区间。
- `age_seconds` 每次从采样时刻计算。`freshness` 为 fresh、stale、future 或 unknown。`available` 仅在 fresh 且 `quality=ok` 时为真。失效时值和帧率为 null。大时延可能由链路、缓存或时钟偏差导致，无法仅凭时差归因。冻结帧自然过期，未来标量隔离，时钟赶上后同键仍不可用。
- 外置示例从发送请求时开始计时，用服务端返回的 `ttl_seconds - age_seconds` 扣减本次请求耗时。浏览器与中台之间的下一次请求若被阻塞，各卡片也会按自己的剩余时效失效。
- 四气体通常 5 秒一批，热像约每秒一帧，RGB 目标每秒 10 帧。`gas_ttl`、`thermal_ttl`、`rgb_ttl` 分别默认 15、5、2 秒，可设 0.2–3600 秒。与上游实际配置核对。重复样本保留首次时间，重启后用原窗口和当前窗口中较短的值。

| `quality` 或缺口原因 | 展示和处理 |
| --- | --- |
| ok | 有效单位和有限数值，气体可为十进制字符串或数字。零值按零展示 |
| missing / null_value / invalid_value | 缺通道、空值或非法数值，禁止补零 |
| warming / module_fault | 预热或异常，保留白名单内的原始模组状态 |
| unit_mismatch | 预期单位与报告单位不符，不猜换算关系 |
| invalid_time / clock_future | 缺时区、无效时间或未来时间，核对授时 |
| out_of_order / conflict | 时间回拨或同键异值。历史保留质量标记，当前隐藏该值，不覆盖新样本 |
| stale / interrupted / 链路错误 | 过期、进程中断或连接故障。图中留出缺口，不跨缺口补点 |
| status_only | 仅烟雾联动。复核事项的质量还可能是 fresh、unknown、future 或上述错误 |

**模组、提示和联动分开处理**

- `module_status` 保存 normal、warning、low_alarm、high_alarm、stel_alarm、twa_alarm、warming、data_error、sensor_fault、access_fault、over_range、calibration_required、timeout、reserved、communication_fault、read_error。其他值记 unknown。`reported_unit` 只保留已知单位。`hint` 仅表明上游 `message` 存在，避免暴露设备错误。氧气读数回升时模组仍可能低报，UI 不能根据中文文案或当前数值覆盖低报。
- `controls.alarms` 为已知联动来源，`alarms_complete` 标识列表是否完整。完整且为空也仅表示本次未列出来源。控制缺失、未知条目和停录时不能据此撤回原有联动。`buzzer`、`gimbal`、`pending`、`centering` 是独立布尔状态或 null。蜂鸣器未鸣响不代表解除报警。`recording` 是上游存档状态，false 时仍可收到预览，和任务是否执行分开。
- 每个来源代次、报警通道只保留一个持续事项。结构化 `module` 与 `linkage` 可以同时出现。新鲜的模组报警可保留，读数无效则标明其质量。明确正常的有效模组读数才能撤回模组信号。上游存档中且完整列表中不再出现，才撤回联动信号。失联或信息不足时进入 unknown，保留尚未确认撤回的信号。明确撤回后进入 cleared，再次出现才新建事项。持续报告为 reported，具体以最后观察时刻为准。
- 只持续推进 `last_seen` 不加版本。状态、来源、质量、存档或蜂鸣器的变化，以及人工动作均追加一条版本记录。重启、重连和重复轮询不重复开项。标读、复核、告警撤回、工单验收、隐患核实分别记录。

## 四项原生 HTTP 操作

沿用[共享操作席和恢复约定](api-integration.md)。外置站点只请求本域，用同源会话，不把令牌或源地址交给页面。脚本优先使用已授权的 Bearer。仅限本机独占的 `local_trusted` 仍须满足原回环直连及来源校验，不可用于代理。请求与响应均为 UTF-8 JSON。异常时查看 `X-Request-ID`、`X-RoadWatch-Error-Code` 和恢复头，避免打印正文、Cookie 或操作号。普通 GET 不抓拍、不改已读也不驱动采集。字段和成功、失败样例见 [OpenAPI](../contracts/openapi.json) 和 [examples](../contracts/examples.json)。

| 方法与路径 | 参数及返回 |
| --- | --- |
| `GET /api/telemetry/latest` | 无参数。每次投影监听实例缓存，含 `enabled`、`link`、`provider`、`source`、时钟、七路 `channels`、`recording` 和 `controls`。未配置时 `source=null`。服务端保留的任务、点位只随具体事项返回 |
| `GET /api/telemetry/history?channel=co` | 仅四气体或 thermal。可选 `start`、`end` 为带时区的 ISO 8601，含两端。未给结束时间取现在，未给开始时间向前取 24 小时。跨度须大于 0 且至多 24 小时。`limit` 默认 100，上限 500。按时间倒序，`kind=sample` 的 `at` 为采样时刻，`kind=gap` 的 `at` 和 `ended_at` 为中台观察到的缺口边界。缺口未结束时后者为 null |
| `GET /api/telemetry/alerts` | 可选 `pending=true` 或 `false`，不传查全部。`pending_count` 独立计数。列表按开项倒序，每项附最近五条 `changes`。改用 `alert_id=TEL-…` 查询单项并按版本倒序翻阅变更，与 `pending` 互斥。`limit` 默认 20，上限 50 |
| `POST /api/telemetry/alerts/{alert_id}/reviews` | 仅中台复核和回执操作。JSON 最多 8192 字节。`alert_id` 为 TEL- 加 32 位小写十六进制。成功返回 200，含 `alert_id`、本次不可变的 `change` 和当时的 `association` |

历史与列表均返回 `items`、`source` 和 `next_cursor`。有下一页时，保留首请求的筛选、时间写法和页长，附加 `cursor`。无下一页为 null。令牌限本监听实例，5 分钟过期，至多保存最近 512 个。重启、过期、错用或淘汰导致 `INVALID_CURSOR`，重新从第一页开始。带正时区偏移时应将加号编码为 `%2B`。历史首屏固定时间窗和新增行上界，冲突、缺口结束、保留清理及待复核状态可能继续变化。每次刷新以最新响应为准。

外置示例的“近期曲线”按采样时刻画点，每页 300 项。橙色标出无效记录和缺口。过期读数仅能作为历史查看。缺口可能起于查询窗口之前，绝不跨缺口补值。RGB 和烟雾不提供数值历史。Node Mock 在内存中提供独立合成样本、固定的历史缺口和三个演练事项，重启后重新生成。仅测试夹具使用 `telemetryExercise` 预置可核对的任务和原图。Mock 不访问机器人。

### 人工复核与丢响应恢复

1. 在消息中心旁打开 `/#/telemetry`，或用 `/#/telemetry?alert_id=TEL-…` 进入指定记录。先看上游信号、首次读数 `basis`、质量、存档、鸣响、时间和变更记录。最新读数不能替代首次依据。
2. `read` 只标读，不带意见。`note` 追加意见。`review` 明确完成人工复核。`link` 关联已存在的同一事件并记录人工复核，已经复核但未关联时也能补关联。后三种动作必须提交非空 `note`，最多 500 字。尚未核实可关联的事件时只补充意见，保留待复核。
3. 每次新意图生成独立 `action_id`，使用 1–100 位 ASCII 字母、数字或 `_.:-`。`expected_version` 取详情当前正整数版本。不要传操作人、上游地址或事件以外的扩展参数。同一来源代次内，动作号与原请求完全一致时返回最初回执，重放不会再次追加变更。
4. 响应丢失时，先在同一事项的同一路径提交 `lookup`，只带原操作号。核对回执中的事项、动作、版本、意见和关联。若尚无记录且确认仍有必要，再按相同动作号重放原请求。不要把请求追踪号、当前列表或另一次复核当成回执。示例在本标签页 `sessionStorage` 暂存未决复核，刷新后先核查，不自动重发。切勿在意见中填写凭据、上游地址或敏感日志。

同一事项以下四行是四次独立请求。版本号应取实际返回值。

```jsonl
{"action":"read","action_id":"check-01","expected_version":1}
{"action":"note","action_id":"check-02","expected_version":2,"note":"需核对点位和原图，保留待复核"}
{"action":"lookup","action_id":"check-02"}
{"action":"review","action_id":"check-03","expected_version":3,"note":"已人工核对演练记录，本次无需关联"}
```

- 403 时核对同源、会话和权限。400 时检查字段、时间窗或分页参数。404 `NOT_FOUND` 表示该来源及事项下没有对应记录。
- 409 `REVISION_CONFLICT` 时重读变化后重新确认。`ACTION_ID_CONFLICT` 时先对照原回执。`STATE_CONFLICT` 时检查是否已操作或当前处于只读模式。`EVIDENCE_CONFLICT` 时保留待复核，回到任务核查原始依据。
- 503、超时或回执内容不符时，按既有恢复头处理。写入结果不明确时先核查原动作号，避免盲目换号重试。

### 把复核关联到原任务的同一事件

使用已登记的 `source_id`、`generation`、`origin`、`purpose`、`robot_id`、`mission_id` 和 `target_id`。采集配置来自服务端，快照无权声明这些关系。切换入口、端口、任务或点位后，旧读数和旧事项不能重新归属。没有任务时可继续查看、补充意见和人工复核。

- 在原任务核对机器人、计划点位和时间。必须先有受管原图、未被更正取代的异常观察及同一任务的已上报事件。已有事件请直接选择。不得按时间最近、名称一致或目标相邻推测。
- 外置示例仅在已配置的合成演练、活动任务、计划点位、无该点位事件且相机能力开启时提供分步入口。先明确确认 `POST /api/missions/{mid}/captures`（`X-RoadWatch-Capture: 1`），核对返回的原图、摘要和接收时刻。独立填写实际观察与类别，再确认 `POST /api/missions/{mid}/observations`。选择风险等级后确认 `POST /api/missions/{mid}/incidents`。三个动作沿用任务版本、操作号和相机来源检查。原图不可读时停止。上报后仍需重新选择事件并单独确认关联。
- 复核路径仅验证已有事件。服务端复查任务活动或已结束、目录版本、计划点位、模式、机器人、异常观察、上报审计、原图文件及 SHA-256。关联前再次校验版本、初始采样和采集时的登记。时间必须在任务有效期内。本版保守要求首次看到、原图、异常观察和首次有效采样的最大跨度不超过 300 秒。烟雾只使用首次看到时间，不编造采样时刻。首次标量缺测、过期、冲突、乱序或已被清理均不允许关联。
- `synthetic + exercise` 只接受 `mock_robot` 演练原图，使用网关接收时刻 `received_at`。`physical + exercise` 仍是物理观测，不得挂接模拟事件。`physical + field` 要求有效现场目录、`real_robot` 及可核验的原图来源时刻 `source_capture_time`。`P04-SENSOR` 是演示资产。现有 TRON1 压缩帧链路没有提供可用于该校验的独立授时依据，因此缺少该时刻时拒绝关联。未改相机协议，也未开放现场使用。
- 关联成功后用 `GET /api/work-orders?incident_id=…` 查原会话及主单。`not_started` 表示尚未创建会话。复核服务不写工单、不启动 Swarm、不派单、不改变 V1 `sensor_pin`、审批、模型输入、检查点、设备授权或风险锁。

以下为关联请求形状。必须从任务详情复制原标识和观察时刻，示例值没有授权效力。

```json
{
  "action": "link",
  "action_id": "check-04",
  "expected_version": 4,
  "note": "已核对本次演练的任务、点位、原图及时间",
  "association": {
    "mission_id": "MIS-00000000000000000000000000000001",
    "mode": "exercise",
    "target_id": "P04-SENSOR",
    "incident_id": "EVT-API-000000000002",
    "observation_id": "OBS-00000000000000000000000000000003",
    "evidence_id": "EV-00000000000000000000000000000004",
    "observed_at": "2026-12-23T09:10:11.000Z"
  }
}
```

## 保留、备份与回退

**去重和时钟**　按照 `origin + source_id + generation` 隔离，代次内按通道和原始采样时刻对应的 UTC 瞬间去重。时区表示不同但同一瞬间的值只存一次。原文、首次接收时刻和首次有效期留在原行。重复观察时若配置窗口更短，则收紧当前时效上限。比较数值、质量、模组状态、报告单位和有无提示。相同键出现不同的归一化结果时标记冲突，原行保留，曲线和当前读数不再采用该值。较早的补到样本只保留乱序标记，未来样本单独隔离，不提高正常序列的最新时间。历史仅覆盖中台实际看到并保留的内容。

**存储**　启用时在 `evidence.data_dir` 下单独创建 `telemetry.sqlite3` 和写入者锁 `telemetry.lock`。只有获得锁的监听实例会访问上游。已有来源代次的机器人和用途必须与首次登记一致，冲突时报告 `storage_error`。不要通过随意改代次来消除冲突。检查登记与上游实物归属，新的来源代次必须有可确认的依据。因重启产生的中断从上次持久化轮询时刻开始标记。连接故障、缺测和质量变化分别保留区间。控制项未知时不能推断断连期间曾撤回。

**保留**　`retention_days` 默认 7，可设 1–365。当前启用来源首次落库和随后每小时检查一次。普通标量按采样时间、未来异常按首次接收时间、已结束缺口按结束时间清理。每通道保留最新非未来标量作为去重依据。关联时固定原样本、首次依据、关联快照和摘要。已固定记录、复核事项、操作回执、版本变更和未结束缺口不按普通曲线策略清理。已停用的来源不运行自动清理。请独立评估审计留存和磁盘容量，不用表行数推断设备总采样数。

**暂停和回退**

1. 停止新的复核写入，核对未决回执，正常停止中台，等待线程及锁释放。按[部署回退约定](deployment.md)备份同一时点的配置、遥测、证据数据库及伴随文件、受管原图、操作日志和其余业务库，限制备份访问。不要在线删锁、截断或局部改库。
2. 保留本版，设置 `telemetry.enabled=false` 后重启。无任何上游请求。保留同一来源代次、机器人与用途登记时，可只读查阅原曲线和复核记录，核对已存在的回执。新复核动作被拒绝。未配置来源时返回空列表。停采期间不自动解除未完成事项。
3. 回到 V0.11.1 时恢复匹配版本程序、站点、配置和兼容业务备份，移除旧版不识别的 `[telemetry]` 配置段及 `ROADWATCH_TELEMETRY_*` 变量。妥善保留新增库及关联原图，旧版无法显示新复核数据。重新启用本版前，在隔离副本校验来源登记、原图、回执和每通道最新时刻。不要用旧库覆盖新产生的业务记录。

## 本地回归与交接

完成[环境准备](development.md)并指定已校验的 `ELECTRON_ARCHIVE`。下列命令均在独立工作树执行。回归使用合成服务、临时库和隔离的浏览器配置。专项中的模拟相机和模型只用于验证旧链路及人工入口，最小链路不需要它们。

```bash
.venv/bin/python -m scripts.check --module evidence --module missions --module spatial
.venv/bin/python -m scripts.check --module frontend
bash scripts/test-electron.sh telemetry
bash scripts/test-electron.sh work-orders
.venv/bin/python -m scripts.check --changed main
.venv/bin/python -m scripts.check --all
```

| 验收 | 可复现证据 |
| --- | --- |
| T01、T02、T09 | [回环 HTTP 测试](../tests/test_telemetry_http.py)覆盖禁用、离线、锁交接、端口、两种路由、探针、退避、限时、限长、重定向、畸形响应及关闭 |
| T01、T02、T11 | [精简后端启动器](../tests/test_external_dashboard.py)在不含旧看板、前端工程和项目虚拟环境依赖的临时副本中检查两种合成入口、来源隔离、临时库清理和托管模式回切 |
| T03–T07 | [时钟和状态测试](../tests/test_telemetry.py)覆盖逐通道质量、时间、冲突、重启、独立过期、停录和持续报警。合成服务依次触发气体、发热和烟雾 |
| T08 | 上述两组含来源、模式、任务、点位、时间、受管原图、上报审计、争用和固定保留。现场分支仅在隔离库注入合成证据，不能据此认定现场可用 |
| T09、T11 | [外置双浏览器](../tests/telemetry_browser.cjs)首先禁用相机、模型和 Live，验证两页一条采集循环，再独立验证 Python、Node Mock 复核恢复及模拟相机的分步上报 |
| T10 | [旧链路隔离](../tests/test_telemetry_isolation.py)和[双入口工单](../tests/work_orders_browser.cjs)核对既有批次、回执、同一工单、模型隔离和设备状态 |
| T11 | [两端契约](../contracts/telemetry.mjs)、[Mock 测试](../tests/telemetry.test.mjs)、[兼容门禁](../frontend/dev/contracts.mjs)和[离线包验证](sdk-delivery.md)。保留旧 72 项，新合计 76 项。SDK 0.10.8 仍映射 14 项，其他 62 项直接用 HTTP，SSE v1 不变 |

**现场另验**　确认已授权的本地转发拓扑和唯一来源、授时及偏差、实际发布频率和淘汰期、模组校准与单位、联动来源及控制失联语义、真实目录和机器人映射、原图授时及摘要、数据保留容量与访问授权。确认上位机可选同步的续期影响。现场设备、现场安全、完整上位机应用、SSH、真实模型、负载长稳和发布部署均不属于本地合成验收。
