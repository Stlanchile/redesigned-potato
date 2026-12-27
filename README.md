# RoadWatch · 路域智巡

**短隧道智能巡检与联动处置中台** · 本地候选 V0.11.2 · 基于 [V0.11.1](https://github.com/Stlanchile/redesigned-potato/pull/17)

RoadWatch 把一次巡检的原图、点位、研判依据、工单和复检记录关联起来。巡检员可以从异常点位上报事件，值班人员在同一事件下核对证据、审批工单、查看现场反馈。验收后，班组可以把审核过的经验带到下一次巡检。

[实时传感与复核](docs/telemetry.md) · [工单与消息中心](docs/work-orders-inbox.md) · [快速开始](#快速开始) · [演练路线](#演练路线) · [运行诊断](#运行诊断) · [接口与开发](#接口与开发) · [部署指南](docs/deployment.md)

![RoadWatch 协同工作台，左侧显示配电柜原图和隧道点位，右侧展示智能体协同研判过程](artifacts/swarm-spatial-map/map-agent-interaction.png)

*图为配电柜指示灯异常回放，使用演练数据。[查看模拟补证界面](docs/device-workspace/01-live.png) · [查看设备核验界面](docs/device-workspace/05-verified.png)*

## 选择联调入口

应用 V0.11.2 使用私有 SDK 0.10.8（QoL 构建见交付包 `version.json`）、HTTP V0.11.2 和 SSE v1。
[接口对照](docs/sdk-quickstart.md#接口对照)列出 SDK 封装的 14 项和仍沿用 HTTP 的 62 项。
综合态势只读团队状态。工作台按事件或证据创建或复用会话，人工确认才提交动作。助手按同一服务的 sid 只读概览。

| 你手头的任务 | 第一步 |
|---|---|
| 用 01 原型完成一轮巡检 | 按 [fusion01 启动与回切](fusion01/README.md)登录同源操作席，可选 TRON1 模拟器 |
| 办理工单、查看站内消息 | 按[接入手册](docs/work-orders-inbox.md)选择独立办公、Python 双入口演练或纯 Node Mock |
| 只有离线交付包 | 按[前端接入单](docs/sdk-delivery.md)核对外层摘要，解压后运行 `node verify.mjs` |
| 开发前端 | 启动[前端模拟](#前端模拟)或选择[七个本机场景](docs/sdk-scenarios.md)，无需真实模型和设备 |
| 联调 Python | 见[本地联调](#本地联调)。隔离开发默认关闭 Live，本机直连 local_trusted 不能经代理 |
| 同源浏览器登录 | 用开发实例的 `/auth/login` 登录 session，运行[只读自检](docs/sdk-examples/doctor-browser.mjs)。服务端 token 禁止进入页面 |
| 定位失败 | 先在原工作台输入 `summary` 保留当次请求编号，再按[排障说明](docs/sdk-troubleshooting.md)判断是否需要重新采样 |
| 维护、打包和验收 | 按[开发指南](docs/development.md#v0108-轻量-sdk)准备锁定依赖，运行 SDK 验收和组合检查 |

回放使用固定演练数据。Mock 的模拟 Live 只在本机运行。真实 Live 还需操作席读取接单条件，并单独核对授权与外部能力。

## 快速开始

| 你的目标 | 运行方式 | 可以验证什么 |
| --- | --- | --- |
| 离线讲解巡检流程 | 用 Chrome 或 Edge 打开根目录的 `index.html`，保留同目录的 `assets/` | 三维巡检、出洞补传、联动推演和模拟工单。直接打开 `swarm.html` 可看回放 |
| 体验交互和异常分支 | [前端模拟](#前端模拟) | 模拟抓拍、智能体补证、设备授权和回读。无需 Python、机器人或模型密钥 |
| 联调前后端 | [本地联调](#本地联调) | 会话登录、任务和证据存储、模拟设备操作。默认关闭模型、相机和外部传输 |
| 接入 TRON1 或模型服务 | [部署与配置](docs/deployment.md) · [实机交接](docs/tron1-v0.8.3.md) | 分别核验相机桥、证据上报、模型端点和传输授权 |

以下命令从仓库根目录执行。两种开发模式任选一种，切换前用 Ctrl+C 停止旧服务。使用干净的工作树和独立的浏览器配置，避免不同端口共用登录 Cookie。

### 前端模拟

项目验证环境使用 Node.js 26.2.0 和 npm 12.0.1。启动器只需 Python 3.11 标准库。纯 Node 环境可在安装后执行 `npm --prefix frontend run dev:mock -- --host 127.0.0.1 --port 5183 --strictPort`。

```bash
npm --prefix frontend ci --ignore-scripts --no-audit
python3.11 -m scripts.isolated_dev mock --port 5183
```

打开 [巡检任务中心](http://127.0.0.1:5183/index.html#tunnel) 或 [协同工作台](http://127.0.0.1:5183/swarm.html?mode=live)。右下角的「模拟数据」表示请求由本地模拟服务处理。即使地址含有 `mode=live`，也不会连接真实模型。重启服务后模拟接口数据重置。

### 本地联调

以下依赖锁适用于 Linux x86_64、CPython 3.11。Node.js 和 npm 版本同上。

```bash
python3.11 -m venv .venv
.venv/bin/python -m pip install --require-hashes -r requirements-swarm-linux-cp311.txt
npm --prefix frontend ci --ignore-scripts --no-audit
.venv/bin/python -m scripts.isolated_dev dev --port 5184 --backend-port 8883 --simulate-devices
```

1. 打开 [本机登录页](http://127.0.0.1:5184/auth/login)，使用本工作树 `data/development/session` **第二行**的开发密码。请勿分享或提交该文件。
2. 从同一端口进入 [任务中心](http://127.0.0.1:5184/index.html#tunnel) 或 [协同工作台](http://127.0.0.1:5184/swarm.html?mode=live)。首次打开「设备操作」时，服务会初始化一条独立的 `P04-SENSOR` 演练事件，手动选中它即可。
3. 仅调试任务、知识库和回放时，可去掉 `--simulate-devices`。该参数只开启模拟设备，开发启动器仍会关闭服务端 Live 会话。

开发数据保存在本工作树的 `data/development/`。需要启用服务端 Live 时，请按[配置参考](docs/configuration.md)和 [Live Swarm 联调指南](docs/swarm-langgraph-v0.8.md)单独部署，先运行 `.venv/bin/python -m roadwatch_config check` 核对配置。

## 演练路线

### 从机柜指示灯异常到回读核验

使用**前端模拟**可以从头操作。演练时，先观察正常回读，再制造一次偏差。

1. 在「巡检任务中心」新建演练任务，选中 `P04-SENSOR`，保存并启动。选择「机柜指示灯异常」，填写说明，依次点击「任务抓拍」「记录观察」「上报事件」。
2. 从「关联事件与当前工单」进入「设备操作」。核对点位和原图，选择「正常回读」和「琥珀色」，创建提案并提交授权。人工授权后核对目标，确认下发。
3. 查看[核验通过的操作时间线](docs/device-workspace/05-verified.png)。换成「状态偏差」再试一次，目标为琥珀色、回读为绿色时，应显示[核验未通过](docs/device-workspace/06-mismatch.png)。可以追加核查意见，系统会保留原始回读。

**设备回读、工单验收和现场隐患核实分别记录。** 设备确认接收后仍需核对实际回读。结果未知或超时时保留锁定，人工核查不会解锁或重发。详见[模拟设备演练](docs/device-workspace.md)。

### 从证据上报到下一次巡检

服务端 Live 需要已上报的证据事件和单独启动的会话。四个角色通过 LangGraph 协作，操作席可以查看引用、补证并在关键步骤作出决定。

| 角色 | 工作内容 | 人工参与 |
| --- | --- | --- |
| Sense · 感知 | 关联原图、任务点位和已绑定的传感记录 | 缺少原图时补拍或转人工复核 |
| Analysis · 研判 | 检索适用的知识版本，引用证据生成方案 | 依据不足或证据冲突时复核，阻止缺乏依据的关联设备操作 |
| Handle · 处置 | 跟踪工单审批、签收、反馈和验收 | 工单退回后重新抓拍，设备提案单独授权 |
| Summarize · 复盘 | 验收后生成报告和待审经验 | 审核后，下一次同点位巡检可选择是否采纳建议 |

Analysis 和 Summarize 调用配置的模型。任务登记和报告可在关闭模型、相机时使用。[联合演练指南](docs/incident-closed-loop.md)提供证据冲突、旧授权、工单退回和跨任务复用的离线验证步骤。

### 离线汇报

在「巡检任务中心」可播放施工隧道和吉坑隧道两条路线。需要逐步讲解时，在「联动处置」切换场景。

| 场景 | 建议观察 |
| --- | --- |
| 施工隧道 · 离线巡检 | 洞内保存证据，出洞后补传，中台签收后再研判。可直接打开 `index.html#dispatch/offline/gas` |
| 吉坑隧道 · 车辆火灾 | 在三维地图上查看火点、入口和横通道，跟随演练时间线核对各岗位回执 |
| 常规照明线路故障 | 对照 A04 应急灯组的模拟请求、回执与地图状态 |
| 团山隧道 · K0+335 | 对比实时回传和出洞补传，演练信息牌超时后的人工核验与复检 |

吉坑场景参考公开事故背景。设备布置、演练测值、照片、通知和处置时间线均用于教学演示，不代表真实事故经过。静态演练不会向真实应急部门发送消息。TRON1 接入限于视频预览、状态读取和抓拍取证，模拟设备操作不会控制实机或现场设施。

## 运行诊断

先确认 HTTP 服务可达，再判断能否新建 Live 会话。使用上面的本地联调端口时，可运行 `curl -fsS http://127.0.0.1:8883/api/health`。

| GET 接口 | 访问条件 | 如何解读 |
| --- | --- | --- |
| `/api/health` | 公开 | 返回 `{"status":"ok"}` 表示 HTTP 服务能响应 |
| `/api/runtime/capabilities` | 公开 | 查看配置声明和认证模式 |
| `/api/ready` | 操作席 | 200 表示可尝试新建 Live 会话。503 时查看首要阻塞原因 |
| `/api/runtime/status` | 操作席 | 查看组件状态、原因码和处理建议 |

遇到 403，先核对登录状态和请求来源。隔离开发环境返回 `LIVE_DISABLED` 符合预期，可切换到 Replay。就绪检查不会请求模型、抓拍或推进设备状态。实机和模型可用性需要分别验证。详见[运行状态与接入指南](docs/runtime-readiness.md)。

## 接口与开发

后端由 Python HTTP 服务装配各业务模块，使用 SQLite 保存业务记录和会话检查点，通过 SSE 推送进度。根目录看板使用本地脚本和 Three.js，协同工作台使用 React、Vite 和 Tailwind CSS。V0.11.2 的 [OpenAPI](contracts/openapi.json) 收录 76 个 HTTP 操作。参见[第三方接入与错误恢复](docs/api-integration.md)和[契约说明](contracts/README.md)。

| 开发方向 | 主要代码 | 文档 |
| --- | --- | --- |
| 看板与协同工作台 | [index.html](index.html) · [assets](assets/) · [frontend](frontend/) | [开发与代理](docs/development.md) · [模块边界](docs/adr/094-modules.md) |
| 视频与原图证据 | [robot_gateway.py](robot_gateway.py) · [evidence_store.py](evidence_store.py) | [相机桥](docs/robot-gateway-v0.2.md) · [取证上报](docs/inspection-evidence-v0.3.md) |
| 工单与消息 | [roadwatch_work_orders](roadwatch_work_orders/) · [独立示例](docs/external-dashboard/) | [接入与回退](docs/work-orders-inbox.md) · [事实来源](docs/adr/0111-work-orders-inbox.md) |
| 任务、空间与传感 | [roadwatch_missions](roadwatch_missions/) · [roadwatch_spatial](roadwatch_spatial/) · [roadwatch_sensors](roadwatch_sensors/) | [任务历史](docs/missions-v0.9.3.md) · [空间回放](docs/spatial-v0.9.0.md) · [传感批次](docs/sensors-v0.9.1.md) |
| 智能体与知识检索 | [agent_runtime](agent_runtime/) · [incident_agents](incident_agents/) · [roadwatch_rag](roadwatch_rag/) | [运行时](docs/swarm-runtime-architecture.md) · [模型评测](docs/swarm-v0.8.2.md) · [工具](docs/swarm-v0.8.4.md) · [资料治理](docs/knowledge-v0.9.2.md) |
| 设备与事件联动 | [roadwatch_devices](roadwatch_devices/) · [roadwatch_app](roadwatch_app/) | [设备契约](contracts/devices.md) · [跨模块约束](contracts/incident-closed-loop.md) · [回读核验](docs/adr/0102-execution-verification.md) |

### 维护知识库

在干净的开发工作树中，使用临时 SQLite 数据库试用内置演练资料。以下命令依赖 SQLite FTS5，无需向量服务或模型密钥。先停止其他开发服务。

```bash
(
  set -e
  export ROADWATCH_PROFILE=development
  export ROADWATCH_RAG_DB_PATH="$(mktemp -d)/knowledge.sqlite3"
  export ROADWATCH_SECURITY_MODE=local_trusted
  .venv/bin/python -m roadwatch_rag seed
  .venv/bin/python -m roadwatch_rag index
  .venv/bin/python -m roadwatch_rag search '配电柜红灯亮了，需要核对什么？' --demo
  .venv/bin/python -m roadwatch_diagnostics knowledge
  .venv/bin/python server.py --host 127.0.0.1 --port 8765
)
```

从本机直连 [指挥中心](http://127.0.0.1:8765/)，打开「维护知识库」。浏览器演练区与服务端资料分开保存。演练资料不能用于现场研判。正式资料须经过核验、发布，向模型或向量服务传输前还需按版本和用途分别授权。

### 验证与协作

从完整 Git 历史创建独立工作树。安装联调依赖后，按[开发指南](docs/development.md)准备 Electron 45.7.0 的 Linux x64 压缩包，将 `ELECTRON_ARCHIVE` 设为它的绝对路径。

```bash
.venv/bin/python -m scripts.check --changed main --dry-run
.venv/bin/python -m scripts.check --changed main
.venv/bin/python -m scripts.check --all
```

[GitHub Actions](.github/workflows/roadwatch.yml) 分别运行后端、前端和集成检查，最后核对提交与前端构建摘要。离线测试使用合成数据和本地服务。商业模型、真实机器人、现场网络与生产授权需要单独验收。

## 附录

<details>
<summary>图片上报和图表 API 示例</summary>

受保护的写入需要操作席认证。下列图片示例用于兼容旧看板，持久化上报请走[证据登记流程](docs/inspection-evidence-v0.3.md)。

### 图片上报 API

`POST /api/events`，Content-Type: `application/json`。

```json
{
  "source": "TRON1-01",
  "location": "ST-01 · P03 排水设施",
  "title": "新上报图片 · 待分析",
  "image": "data:image/jpeg;base64,<完整图片Base64>"
}
```

- `image` 为有效 JPEG、PNG 或 WebP data URL，解码后大小不超过 3,200,000 字节。
- `source`、`location`、`title` 可省略，使用服务默认值。
- 成功返回 HTTP 201，含 `id`、`status` 和 `mode`。
- `GET /api/events` 同时返回持久化的巡检证据事件及旧图片接口最近 20 条进程内上报。页面按游标增量轮询。证据库不可读时，旧图片上报仍可查询。
- `send_image.py` 为图像上传测试脚本。执行 `python send_image.py --help` 查看参数。
- 真实上报图像仅登记证据和上报元数据，不自动伪造检测分类、模型置信度或风险等级。

### 指挥中心图表 API

`GET /api/charts` 返回 `{"revision": 0, "charts": {}}` 格式的快照。`charts` 存放已上传的数据，缺少的图表使用内置示例。通过本地服务打开指挥中心后，页面约每 2.5 秒读取一次。

`POST /api/charts` 接收 `application/json`，成功返回 HTTP 200 和新快照。以下是更新请求体示例。

```json
{
  "action": "update",
  "revision": 0,
  "charts": {
    "day": {
      "labels": ["00:00", "04:00", "08:00", "12:00", "16:00", "20:00", "24:00"],
      "inspections": [0, 4, 11, 18, 15, 22, 16],
      "anomalies": [0, 1, 3, 5, 4, 8, 5]
    },
    "radar": {
      "labels": ["识别质量", "证据完整", "任务完成", "处置及时", "经验沉淀", "风险关注"],
      "current": [88, 83, 91, 78, 74, 80],
      "previous": [72, 77, 82, 67, 58, 64]
    }
  }
}
```

- `day` 和 `week` 分别对应折线图的“24小时”和“近7日”。各提交 7 个标签与两组整数，范围为 0–1,000,000。`radar` 提交 6 个标签与两组 0–100 的整数评分。标签最长 20 字符。
- `"action": "update"`（默认）覆盖上传的整组图表数据，其他图表保留当前值。
- `"action": "reset"` 清除当前图表上传数据，再应用本次提交的 `charts`。省略 `charts` 可恢复全部图表的内置示例。
- `revision` 可填入上次读取的版本号。版本冲突返回 HTTP 409 和当前快照。加上 `"force": true` 可强制提交旧版本请求。省略 `revision` 时直接提交。
- 无效图表返回 HTTP 400，整次请求不生效。上传状态在服务进程内共享，重启服务后恢复内置示例。页面上的“重置演示”处理浏览器本地数据，图表上传状态由 API 管理。

</details>

<details>
<summary>离线讲解脚本、七类施工风险及场景来源</summary>

### 施工隧道离线巡检

1. 在「联动处置」选择「施工隧道 · 离线巡检」，再从地图上方选择风险。施工洞口、施工台架、初期支护和候选横通道参考施工现场结构布置，1.8 km 场地及各点位为虚构演练。可用 `index.html#dispatch/offline/gas` 直接打开有毒气体场景。
2. 洞内展示机器人本机证据与现场先期处置。紧急场景中的停工、撤离、清点和隔离由现场按预案执行，中台四智能体等待补传。候选横通道在现场验证贯通和接收侧条件前保持待核验。
3. 机器人取证后从已核验方向返回洞外。恢复链路、批次补传和中台签收分开显示。签收后，工程决策工作流展开证据校验、两类专家知识、综合研判、预案匹配和权限校验。知识卡链接原规范，RW-CON 为演练预案编号。
4. 模拟工单由对应岗位签收，现场状态保持待复核。下一次巡检带入复测项。证据、预案命中、工单和回执均为本地演练。
5. 场景照片区提供一张共用施工洞口图和当前风险的独立拟真照片。切换风险会同步切换照片，点击缩略图可放大。气体和低氧场景用不同仪表及检测位置体现。

| 场景 | 主要证据 | 联动回执 |
|---|---|---|
| 渗漏积水 | 水痕、历史水面、排水沟 | 水位、来源和排水状态复核 |
| 有毒气体 | CO 通道、仪器自检、原始时间 | 独立仪器复测、通风与人员清点 |
| 氧气不足 | 独立 O₂ 通道、点位和仪器自检 | 分区测氧、供风与现场确认 |
| 突涌水 / 突泥 | 连续水情、夹泥、区段影像 | 危险区隔离、撤离清点与水文地质复核 |
| 掉块 / 坍塌 | 拱架、初支、收敛趋势与落石影像 | 结构评估、监控量测与封控复核 |
| 通风中断 | 风机、风管、末端送风 | 供风核实与环境复测 |
| 撤离通道受阻 | 设备占位、通道位置与现场核验 | 清障、通道及接收侧核验、人员清点 |

演练参考 [《隧道施工安全九条规定》](https://www.mem.gov.cn/gk/gwgg/xgxywj/jtys/201409/t20140924_234761.shtml)、[《公路隧道施工技术规范》](https://xxgk.mot.gov.cn/jigou/glj/202006/t20200623_3313246.html)、[公路水运工程重大事故隐患判定标准](https://xxgk.mot.gov.cn/2020/jigou/aqyzljlglj/202504/t20250421_4167302.html)和[关于进一步加强隧道施工安全工作的通知](https://www.mem.gov.cn/gk/zfxxgkpt/fdzdgknr/202609/t20260903_710301.shtml)。实际现场按项目专项方案及现场应急指挥处置。

### 吉坑隧道车辆火灾与照明演练

1. 打开「联动处置」。感知智能体自动接入证据，随后依次演练火情定位、入口禁入、对外通知、路径核验、分区引导、搜救和复通。可用上一步与下一步查阅状态，点击「回到自动值守」回到自动循环。
2. 点智能体的工具卡查看调用输入、预案编号及输出。每轮调用完成时，线路从智能体流向对应地图区段。左侧「三维联动」自动切换监看、火点、洞口、烟区、横通道和复通镜头。放大 3D 后可手动走查。
3. 切到「常规照明线路故障」。主回路故障经核验后，执行协调智能体请求本地控制器切换 A04 应急灯组。反馈核验智能体获得回执后，地图和 3D 才显示应急灯点亮。
4. 预案库在本地匹配演练条件。流式输出、专家模型结果、现场授权、设备回执和第三方终端签收均由本地情景脚本驱动。
5. 火灾场景按已确认阶段切换演练照片，也可从「全部阶段照片」直接查阅八张图。照明故障使用一张 A04 主灯熄灭画面。右侧执行记录在同一轮累计输出接力、核验范围、工具请求、模拟返回、研判摘要和下一步。

### 团山隧道巡检联动

1. 打开「联动处置」，右侧联动研判智能体自动值守。实时回传演练从正常画面自动演进到 K0+335 接头温升、冒烟和方案生成，镜头自动指向异常接头。出洞补传时，先按提示模拟机器人采集与上传，再核实当前画面，智能体随后自动研判。
2. 通知电气值班人员核实带电情况及隔离范围，确认洞口指示灯、信息牌和对外通知方案。点击右侧联动对象可切换到洞内或洞口。可变信息牌超时后使用「人工核验」登记回读。
3. 观察消防灾情受理与交通管理部门反馈，完成班组签收并回传复核图。回执齐备后确认恢复，等待设备状态回读。
4. 班组回传复核照片后可查看烟雾消散效果。完成恢复、验收和经验审核，开启下一次巡检时检查是否带入柜号全景及信息牌状态核验要求。

24H 值守是浏览器演练里的持续状态展示。智能体使用本地流式脚本输出证据与建议，并随设备和人员回执更新。
既有团山隧道联动记录和已审核经验可继续查看。

### 浏览器演练中的工单与知识复用

1. 在「隧道总览」点击 P03，在 3D 窗口选择「D-03 右侧排水沟」。可拖动旋转、滚轮或双指缩放，拖动里程条沿区段移动。在洞内将焦点移到模型后可用方向键走查，点「定位」返回当前部件。对比异常图和复检图后，创建该点模拟事件。
2. 在事件处置页启动协同处置，观察图像扫描动画、检测框随感知阶段出现、决策工作流逐节点点亮（维护知识库与历史记录汇聚到工程研判、任务编排、权限校验）、复盘智能体历史关联与经验预研。协同工作流支持展开长摘要，工具记录标签页展示分阶段模拟调用。
3. 打开工单，查看现场位置、历史案例和往期模拟图片，点击「生成 AI 派工建议」。建议就绪后，在任务内容框内按 Tab 或点击「采用建议」。已有人工改动时可先看差异，再决定是否替换。确认接收方和任务正文后授权下发。
4. 模拟接收方签收，填写回执并上传本地照片，也可选择「使用模拟照片」，再登记回执并验收。高关注事件在审批后同时向运维负责人生成模拟通知。
5. 返回关联事件，观察工单及事件状态同步，复盘智能体根据工单内容、回执和历史记录生成候选经验。
6. 在维护知识库点击「AI 辅助复盘」查看证据摘要和建议。人工审核通过后，点击「创建下一次同类巡检」。
7. 新事件完成分析后，再生成派工建议。同一部件有匹配的已审核经验时，建议中会加入追加复检要求。采用并保留该要求、授权下发后，计入「已采纳工单」。
8. 在新工单登记照片回执，验收时勾选查验追加动作。回到来源经验查看引用次数、已采纳工单、已验收证据和区域异常率趋势。

消防队通信通知为独立模拟演练样本，不对应真实事故、火警或出动指令，不会向任何真实应急部门、团队或个人发送消息。

- [新华社报道的吉坑隧道事故地点](https://www.xinhuanet.com/20261205/aed67b22e7824ad484cea6699090f041/c.html)
- [湖北交通职业技术学院校区地址](https://www.hbctc.edu.cn/)
- [武汉城建集团东湖通道工程概况](https://www.whucg.cn/municipal-infrastructure/13034.html)
- [中建三局团山隧道结构与车道说明](https://3bur.cscec.com/zgjzdsgcj/xwzx11/gskx11/201404/2699223.html)
- [中国建筑业协会报道中的团山路与喻家湖路衔接](https://www.zgjzy.org.cn/menu21/newsDetail/6033.html)

</details>

<details>
<summary>演练照片与复检图对照</summary>

演练影像使用 AI 生成。三维视图使用 Three.js（MIT 许可），浏览器没有启用 WebGL2 时可使用简化预览。

| 点位 | 模拟异常图 | 模拟复检图 |
|---|---|---|
| P02 衬砌 | [细裂缝](assets/demo-evidence/crack-before.jpg) | [带尺复测](assets/demo-evidence/crack-after.jpg) |
| P03 排水 | [墙脚积水](assets/demo-evidence/water-before.jpg) | [清理后复拍](assets/demo-evidence/water-after.jpg) |
| P04 机电 | [柜组红灯](assets/demo-evidence/cabinet-before.jpg) | [复核后绿灯](assets/demo-evidence/cabinet-after.jpg) |

</details>

<details>
<summary>演练影像生成提示词</summary>

**V0.5.7 运营联动照片**

以下九张使用内置 imagegen 独立生成。

> Generate one 1536 by 1024 landscape, full-bleed documentary photograph for a fictional Chinese expressway tunnel emergency training sequence. Consistent ordinary site-camera appearance, realistic modern gray concrete tunnel, soft practical exposure, field-camera contrast, believable geometry and weathering, no magazine lighting, no captions, names, logos, watermark, injuries or human faces. Single uninterrupted photo, not a collage or rendered diagram. No depiction of a specific real accident.

**jikeng-standby.jpg**

> Routine A-direction tunnel monitoring view just outside a forested Chinese mountain twin-bore expressway tunnel with two arched portals, a gray concrete hillside retaining wall, two or three lane gantry indicators showing ordinary green down arrows above the active lanes, unlit overhead message board, road guardrails and empty approach. Shot from a roadside fixed traffic camera on an overcast day.

**jikeng-ignition.jpg**

> Interior wall-mounted CCTV view in a gray two-lane highway tunnel. A heavy dark brick-brown semitrailer stopped partway along the right lane has a localized small orange flame and gathering black smoke at its rear roof edge. One stopped light gray coach is visible further back. White lane markings, normal side lights and tunnel curvature, heavy vehicle equipment looks real. No explosion and no collision damage or people.

**jikeng-closure.jpg**

> Fixed roadside monitoring view outside a cloudy forested Chinese mountain twin-bore tunnel, gray retaining façade and two semicircular portals. The left approach lane is completely empty, with genuinely bright red X lane indicators above the closed incident bore; the opposing bore remains physically separate. An overhead black matrix board shows a subdued amber matrix glow with no readable words. Credible traffic cabinet, guardrails, road paint and ordinary cool color palette.

**jikeng-smoke.jpg**

> Low fidelity fixed interior traffic-camera photograph under constrained visibility. A silvery white coach stopped inside a gray highway tunnel, rear marker lamps faintly visible, darker thick smoke accumulates along the ceiling farther ahead and softens the actual concrete lights; lower portions are still legible, nearer pavement clear enough to locate the coach. A brick-brown freight trailer is only faintly detectable further ahead. No flame in foreground, no human distress, no legible labels.

**jikeng-passage.jpg**

> A site survey camera photo beside an unoccupied highway tunnel pedestrian cross passage with a closed light gray fire-rated steel door, emergency cabinet, bundling conduit and durable wall panel. Path under verification, guidance strip is not glowing; no green directional indicators. Slightly dusty concrete, practical white service luminaires, a separate dim traffic bore in the left background. Show clearly where the door is alongside the tunnel walkway.

**jikeng-guidance.jpg**

> After verification inside a gray expressway tunnel, a pale steel pedestrian cross-passage door in a recess and one modest illuminated green directional pictogram near it. A clearly lit narrow green low-level LED guidance strip along one side walkway leads toward the recess. Local clean visibility and ordinary overhead luminaires, modern gray concrete and an empty walking path. Uplifting clarity without a futuristic neon glow, no people and no readable text.

**jikeng-inspection.jpg**

> Post-fire tunnel engineering inspection photograph from a safe cleared roadway. A short section of soot-darkened gray tunnel arch and wall, cone-separated standing area and a portable inspection work light near heat-stained equipment; no flames, no smoke, no distressed people. Illuminated portions retain ordinary neutral concrete texture, distant tunnel lighting returning to normal. A realistic evidence image during structure and electrical checks.

**jikeng-reopen.jpg**

> Eye-level roadside operational photo looking toward a reopened twin-bore Chinese forested mountain tunnel on a dry overcast day, gray twin arched portals and familiar steel signaling gantry, a previously closed bore again shows green down-arrow availability and a single distant gray car approaches; no red X over the open bore. No incident imagery and no readable signs or logos. Natural muted color and plausible traffic spacing.

**lighting-a04-fault.jpg**

> Ordinary maintenance camera photograph of an unoccupied modern highway tunnel during a localized failure of the regular overhead lighting circuit. Centered single tunnel view with several adjacent overhead luminaire housings clearly dark in one contiguous foreground section while normal warm-white overhead lamps remain lit farther down in the adjacent section. Sidewall and road edge are dimly visible under the inspection camera lamp, emergency walkway fixtures in the affected zone are unlit. No split image, no cabinet foreground, no vehicle fire, no haze, no technicians, no dramatic blackness.


**V0.5.6 施工照片**

每张照片均使用内置 imagegen 独立生成。两张来图提供洞口台架、初支断面、临时照明和施工材质参考。界面使用「演练生成图」标签。

共用提示词

> Use case: photorealistic-natural. Generate one new landscape 3:2 documentary field photograph for a fictional Hubei road tunnel construction training demo, full-bleed single frame. Image 1 is a reference for tunnel portal, steelwork and unfinished construction materials. Image 2 is a reference for the photographed raw tunnel interior and lighting only. Do not reproduce reference people, incident, graphics, brands, captions, or watermarks. Credible worksite geometry and material texture, gray shotcrete, unfinished ground, believable site scale, restrained colors, imperfect ordinary camera exposure. No CGI appearance, no overlays, no posed people, no victims, no operating-highway markings.

**construction-portal.jpg**

> Scene: an eye-level worksite photo looking obliquely across a real-looking excavation approach into an unfinished arched entrance. Show rough gray sprayed slope protection outside, worn steel formwork trolley and chipped red-white side rails in front of the dark bore, electrical cable loops, crushed rock and tire tracks, ordinary soft cloudy daylight. Use a newly composed entrance and no people or readable signs.

**construction-seep.jpg**

> Scene: inside the rough unpaved bore, technical survey camera at knee height angled along the sidewall. Several narrow clear wet streaks run down shotcrete near a cold joint and drip into a shallow quiet puddle in a rough unfinished roadside drain. A dim work lamp grazing the damp wall reveals the wet-dry boundary. Leave most of the central gravel passage dry. Physically small seepage rather than a flood; emphasize legible wet streak and ditch. Center the main evidence for a UI preview.

**construction-gas.jpg**

> Scene: a realistic close inspection frame on a rugged black-and-yellow portable multigas detector fixed to a short metal sampling stand inside rough shotcrete tunnel. An amber alarm LED, small readable 'CO' channel on a modest instrument screen if possible, no requested number or safety threshold. Behind it show dim broad arch, suspended temporary ventilation duct and work lights, enough tunnel composition to establish the confined site. The air is visibly clear, with absolutely no colored gas, smoke, or haze used to represent gas. No identification marks or graphics outside the instrument.

**construction-oxygen.jpg**

> Scene: a clearly different three-quarter view inside the tunnel approaching the unfinished working face, worn gray rock and low illumination. A rugged handheld oxygen meter in a rubber protective case clipped to the inspection station at mid-frame, simple backlit 'O₂' channel if possible and a subdued red indicator, no requested number. One local work-light illuminates the equipment; the darker working face and ends of temporary ventilation hoses can be seen behind it. Clear colorless air throughout, physically ordinary independent instrument, no smoke, no glowing gas and no people.

**construction-inrush.jpg**

> Scene: ordinary field-camera wide view from an already clear upstream position, looking into an unoccupied under-construction tunnel at a localized surge of muddy brown sediment-bearing water spreading from the lower side of the face into the unfinished haul lane. Thin opaque surge, torn muddy gravel, visible waterline and believable shallow wave fronts with subdued reflection. Local temporary lamps and rough ribs stay legible. Static aftermath or emerging flow only, not a disaster-movie wave. No casualties or workers near the flow.

**construction-collapse.jpg**

> Scene: documentary evidence photo of localized rockfall or partial initial-support damage in an empty tunnel under construction. A small affected area of shotcrete and one steel arch rib with credible local deformation, pale fresh broken edges and a pile of angular fragments directly below it. Remaining surrounding arches visibly standing. Frame from an already clear position, use harsh but ordinary vehicle work-light and rough dark background. Moderate debris with concrete texture, not a complete cave-in or dramatic explosion. No workers beneath the arch.

**construction-ventilation.jpg**

> Scene: technical photo down the side of a wide unfinished tunnel showing a large rust-orange corrugated flexible construction ventilation duct visibly disconnected at a collar, the slack downstream duct folded and hanging down, one idle auxiliary fan and its small local control enclosure remaining legible in context. Cold site lamp, shotcrete and older support ribs, no smoke or invisible-gas effects. Photograph what can be seen physically; no staged controls or added text.

**construction-access.jpg**

> Scene: grounded ordinary construction survey photo at an oblique angle to a clearly identifiable small unfinished side cross-passage opening in a large rough tunnel. A parked compact steel work trolley and stacked material occupy the approach to that side opening; worn red-white rail and rubble clearly narrow the available clearance. The main tunnel is still visibly distinct. Neutral work lamps, realistic building-site clutter, no exit arrow or inference that the cross-passage connects, no people.

**早期演练素材**


**construction-views.png**

> Use case photorealistic-natural. Generate ONE landscape diptych asset for a RoadWatch tunnel robot offline inspection dashboard. Two independent documentary construction inspection photos of the SAME unfinished remote Chinese mountain road tunnel project, exact 50:50 vertical split with a straight border, NO text, logos, graphics, humans, or distressed people. Left half: outside of adit entrance in overcast damp pine mountains, rough excavated portal edged with concrete, temporary site power box, muddy tracked roadway, compact black and orange inspection rover near entrance. Right half: robot-onboard wide angle frame inside deep unfinished same tunnel, rough gray shotcrete and exposed rock, flexible orange ventilation duct suspended high on the right, temporary practical white work lights with dark gaps, shallow water collecting in the left drainage channel, muddy vehicle passage, yellow hard-shell inspection rover partially visible low in foreground. Light from robot allows inspection detail with restrained contrast, realistic industrial engineering imagery. Both halves must be independently cropped portrait-ish 4:5 site evidence compositions; decisive visual contrast outside daylight vs deep underground. No paved highway markings, no permanent traffic equipment, no accident injuries.

**jikeng-views.png**

> Use case photorealistic-natural. ONE landscape diptych for a Chinese road tunnel emergency operations DEMONSTRATION dashboard, explicitly invented location with no real signage. Exactly 50:50 vertical split with a clean straight seam and NO labels, letters, numbers, watermark, blood or people. Left half looks like a slightly elevated road-tunnel CCTV still, a heavy brown semi trailer in a highway tunnel with small fire near the trailer roof and a thick dark gray smoke layer starting to collect against the concrete roof, a white coach stopped behind at a safe enough visible distance, realistic physical detail and camera perspective. Right half looks like a daytime traffic management camera still outside a real-looking Chinese twin-bore mountain road tunnel, portal gantry with red X lane signals glowing and blank black amber electronic sign body, empty closed upstream lanes and forested slope. Both halves independently composed for cropping and UI thumbnails, restrained documentary industrial photography, no readable lettering.

</details>
