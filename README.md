# 路域智巡 · 隧道巡检与联动 V0.6.0

### V0.9.4 模块化开发

[独立工作树、开发模式与组合验证](docs/development.md) · [HTTP 契约与覆盖范围](contracts/README.md) · [模块与存储边界](docs/adr/094-modules.md) · [兼容性决策](docs/adr/094-contracts.md)

在干净工作树中运行 `npm --prefix frontend ci` 和 `npm --prefix frontend run dev:mock` 即可使用合成数据开发看板和 Swarm，无需启动 Python。运行 `npm --prefix frontend run test:mock` 验证模拟服务，运行 `npm --prefix frontend run test:contracts` 验证临时 Python 服务。

### 巡检任务与 Live Swarm V0.9.3

「巡检任务中心」支持计划、逐点观察、原图对照、事件上报、任务报告和跨任务复检。启动 Live 会话需要单独操作。手工巡检和报告可在关闭模型与摄像头时使用。任务覆盖、工单验收和现场隐患核实分别显示。升级前请阅读[任务接口、历史授权与一致性备份](docs/missions-v0.9.3.md)。

维护知识库支持本地分段检索、提取预览和版本审核。现场研判须逐项引用可用证据和已发布、适用的工程依据。方案、工单和报告可展开查看引用时的原文。管理员升级前请先阅读[资料治理、备份和恢复](docs/knowledge-v0.9.2.md)。

Live 可为模拟事件绑定本地传感批次。智能体可核对原图、电气告警、环境与设备记录，冲突或缺少独立印证时转人工复核。默认关闭，运行 `.venv/bin/python -m roadwatch_diagnostics sensors` 可先做离线检查。[传感导入、研判演练与恢复](docs/sensors-v0.9.1.md)

Replay 的团山隧道 P04 局部巡检可切换示意图和栅格地图，按记录时间查看合成轨迹与证据。Live 仅为明确绑定本地导出的模拟事件提供空间快照，实机保留人工点位。运行 `.venv/bin/python -m roadwatch_diagnostics spatial` 可离线检查。[空间数据、试用与验收](docs/spatial-v0.9.0.md)

智能体可按需查询巡检记录、同点位上报次数、网关缓存和工单状态。展开消息中的工具卡片可查看来源、原图、知识版本和失败原因。[工具注册与离线验收](docs/swarm-v0.8.4.md) · [TRON1 现场交接](docs/tron1-v0.8.3.md)

模型和向量服务支持独立诊断。使用固定夹具运行离线评测或经授权的真实端点评测，检查结构、证据引用、检索排名与人工交接。[模型接入与评测](docs/swarm-v0.8.2.md)

单机展演和多席位部署使用服务端 Profile。配置可通过 `.venv/bin/python -m roadwatch_config check` 检查。[部署说明](docs/deployment.md) · [配置参考](docs/configuration.md)

已上报的机器人证据事件可通过 `/swarm.html?mode=live` 进入 LangGraph 工作台。模型授权、知识索引、人工审批和断点恢复的配置见 [Live Swarm 启动与联调](docs/swarm-langgraph-v0.8.md)。

### 两条演讲路线

打开「巡检任务中心」，选择「施工隧道 · 离线巡检」或「吉坑隧道 · 车辆火灾」。选中后自动从机器人巡检播到反馈核验。上方五个阶段按钮可直接跳转，下方进度条、暂停、倍速和全屏控制适合讲解时使用。「全貌地图」可查看这条路线的设备位置及演练状态。

施工演讲先展示机器人在洞内采集并保存记录，返抵洞口后才将批次送交中台。吉坑演讲展示在线值守机柜出动、途中上传和后续授权回读。吉坑路线是基于公开事故背景的假设推演。两条路线中的设备布置、演示测值、工作记录与岗位授权均为本地演练数据。

联动处置的全线三维地图支持点选设备、切换图层、分区聚焦和沿线拖动。里程沿纵向布置，设备和断面按可读性放大。展开「按线路查找设备」也可用键盘选择。页面下方的岗位卡按演练步骤展示各智能体使用的输入、工具和回执。

## 1. 快速运行

直接使用 Chrome 或 Edge 打开 `index.html`，并保留同目录的 `assets/`。演练照片随目录读取，页面不依赖 CDN。浏览器若禁止本地文件存储，仍可体验当前会话，建议使用下面的本地服务方式。

打开「联动处置」进入吉坑隧道车辆火灾场景。事故位置引用公开通报，节点布置、疏散路线、时间线和联动回执为演练配置。打开右上角「团山隧道巡检联动」可进入 K0+335 桥架接头案例。该演练以喻家湖路侧洞口为 K0+000，向团山路方向取 600 米。

- [新华社报道的吉坑隧道事故地点](https://www.xinhuanet.com/20261205/aed67b22e7824ad484cea6699090f041/c.html)
- [湖北交通职业技术学院校区地址](https://www.hbctc.edu.cn/)
- [武汉城建集团东湖通道工程概况](https://www.whucg.cn/municipal-infrastructure/13034.html)
- [中建三局团山隧道结构与车道说明](https://3bur.cscec.com/zgjzdsgcj/xwzx11/gskx11/201404/2699223.html)
- [中国建筑业协会报道中的团山路与喻家湖路衔接](https://www.zgjzy.org.cn/menu21/newsDetail/6033.html)

使用 Python 3.11+ 启动本地演示服务。

```bash
python server.py
```

浏览器打开 `http://127.0.0.1:8765/`。若操作端处于同一可信隔离局域网，按需指定 `--host 0.0.0.0`，从操作端打开工控机实际局域网地址。巡检任务、知识管理和 Live 接口需要认证。演练服务的其他接口和传输层仍需隔离，不应暴露公网。

TRON1 接入默认关闭。实时视频配置和验收见 [机器人接入 V0.2](docs/robot-gateway-v0.2.md)。抓拍、原图持久化、证据登记和事件上报见 [巡检证据 V0.3](docs/inspection-evidence-v0.3.md)。

[V0.9.3 隔离验证与升级检查](docs/baseline-v0.9.3.md)包含 Linux 依赖校验、离线回放和历史检查点恢复步骤。

### Swarm 工作台前端开发

Swarm 回放使用 React 19、Vite 和 Tailwind CSS 4，回放按钮使用 [Liquid Glass UI](https://liquidglass.onemorethink.dev/docs)。安装 Node.js 22.12 或更新版本后，在仓库根目录运行：

```bash
npm --prefix frontend ci
npm --prefix frontend run build
python3 server.py
```

打开 `http://127.0.0.1:8765/swarm.html` 查看构建结果。热更新使用本地资源。联调时执行 `.venv/bin/python -m scripts.isolated_dev dev --port 5173 --backend-port 8873`，通过前端的 `/auth/login` 登录。手动运行 `npm --prefix frontend run dev` 时必须显式指定会话后端地址 `ROADWATCH_SERVER_URL`。

未构建时，Python 仍会提供原有的 Swarm 回放；直接打开仓库根目录的 `swarm.html` 或 `index.html` 也可继续离线演示。

### 维护知识库

在项目 Python 3.11 虚拟环境中使用临时目录试用 12 份演练资料。以下示例适用于 development 配置，管理页面仅信任本机回环连接。退出子 shell 后恢复原配置。

```bash
(
  export ROADWATCH_RAG_DB_PATH="$(mktemp -d)/knowledge.sqlite3"
  export ROADWATCH_SECURITY_MODE=local_trusted
  .venv/bin/python -m roadwatch_rag seed
  .venv/bin/python -m roadwatch_rag index
  .venv/bin/python -m roadwatch_rag search '配电柜红灯亮了，需要核对什么？' --demo
  .venv/bin/python -m roadwatch_diagnostics knowledge
  .venv/bin/python server.py --host 127.0.0.1
)
```

打开「维护知识库」查看服务端资料、冲突和待审经验。下方本机演练区的计数和编辑仅保存在浏览器。SQLite FTS5 默认返回最多三条摘录，无需向量服务或密钥。演练资料不能用于现场研判。正式接入需完成[导入、审核、核验、发布与分项授权](docs/knowledge-v0.9.2.md)。

## 2. 工作页面

| 页面 | 功能 |
|---|---|
| 指挥中心 | 左侧为事件统计、三个智能体、工单调度概要、折线图、雷达图与风险关注提示；右侧为实时检测事件流。「机器人实时感知」显示 TRON1 摄像头视频和链路状态，支持现场抓拍和证据上报 |
| 巡检任务中心 | 支持按周、月、年对比与筛选指标。点击分区打开 WebGL 3D 窗口，切换剖切与洞内视角，查看部件、模拟温度和形变示意，并在部件侧栏对比异常图与复检图。支持 TRON1 实时预览与原有巡检演示入口。 |
| 联动处置 | 吉坑隧道火灾、常规照明故障及施工隧道离线巡检。全线里程轴上可查看八条线性设施轨与点位。三维现场、演练影像、机器人本地缓存和中台智能体依演练阶段联动。 |
| 事件处置 | 现场图像、延迟识别框、分阶段层叠动画、决策工作流、知识引用、历史关联、三个智能体的详细模拟研判摘要与工具记录、工单跳转 |
| 消息中心 | 决策智能体生成的工单及联动通知台账；筛选、搜索、接收方、消息内容、关联事件、状态及时间线 |
| 专属维护知识库 | 作业规程、设备知识、处置预案、历史案例、维护经验；分类搜索、审核、新增、人工知识编辑、历史版本及引用记录 |

## 3. 建议的展演路线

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

### 原有巡检和知识复用

1. 在「隧道总览」点击 P03，在 3D 窗口选择「D-03 右侧排水沟」。可拖动旋转、滚轮或双指缩放，拖动里程条沿区段移动。在洞内将焦点移到模型后可用方向键走查，点「定位」返回当前部件。对比异常图和复检图后，创建该点模拟事件。
2. 在事件处置页启动协同处置，观察图像扫描动画、检测框随感知阶段出现、决策工作流逐节点点亮（维护知识库与历史记录汇聚到工程研判、任务编排、权限校验）、复盘智能体历史关联与经验预研。协同工作流支持展开长摘要，工具记录标签页展示分阶段模拟调用。
3. 打开工单，查看现场位置、历史案例和往期模拟图片，点击「生成 AI 派工建议」。建议就绪后，在任务内容框内按 Tab 或点击「采用建议」。已有人工改动时可先看差异，再决定是否替换。确认接收方和任务正文后授权下发。
4. 模拟接收方签收，填写回执并上传本地照片，也可选择「使用模拟照片」，再登记回执并验收。高关注事件在审批后同时向运维负责人生成模拟通知。
5. 返回关联事件，观察工单及事件状态同步；复盘智能体根据工单内容、回执和历史记录生成候选经验。
6. 在维护知识库点击「AI 辅助复盘」查看证据摘要和建议。人工审核通过后，点击「创建下一次同类巡检」。
7. 新事件完成分析后，再生成派工建议。同一部件有匹配的已审核经验时，建议中会加入追加复检要求。采用并保留该要求、授权下发后，计入「已采纳工单」。
8. 在新工单登记照片回执，验收时勾选查验追加动作。回到来源经验查看引用次数、已采纳工单、已验收证据和区域异常率趋势。

消防队通信通知为独立模拟演练样本，不对应真实事故、火警或出动指令，不会向任何真实应急部门、团队或个人发送消息。

## 4. 图片上报 API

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

`POST /api/charts` 接收 `application/json`，成功返回 HTTP 200 和新快照。将以下示例保存为 `charts.json` 后即可上传。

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

```bash
curl -X POST http://127.0.0.1:8765/api/charts \
  -H 'Content-Type: application/json' --data-binary @charts.json
```

- `day` 和 `week` 分别对应折线图的“24小时”和“近7日”。各提交 7 个标签与两组整数，范围为 0–1,000,000。`radar` 提交 6 个标签与两组 0–100 的整数评分。标签最长 20 字符。
- `"action": "update"`（默认）覆盖上传的整组图表数据，其他图表保留当前值。
- `"action": "reset"` 清除当前图表上传数据，再应用本次提交的 `charts`。省略 `charts` 可恢复全部图表的内置示例。
- `revision` 可填入上次读取的版本号。版本冲突返回 HTTP 409 和当前快照。加上 `"force": true` 可强制提交旧版本请求。省略 `revision` 时直接提交。
- 无效图表返回 HTTP 400，整次请求不生效。上传状态在服务进程内共享，重启服务后恢复内置示例。页面上的“重置演示”处理浏览器本地数据，图表上传状态由 API 管理。

## 5. 数据及状态

- 巡检原图和证据元数据保存在 `data/evidence` 或 `EVIDENCE_DATA_DIR`，证据与事件的关联在重启服务后仍可查询。
- V0.4.3 沿用 V0.4.2 的浏览器存储，可继续查看同一个页面地址下已有的事件、工单、知识和照片回执。
- 主工单为每事件一个，通知可额外关联事件。工单授权后才能进入签收状态；签收后可登记回执，必须有回执才能验收闭环。
- 事件与主工单状态联动。复盘经验仅在已闭环且属于已知模拟场景时生成，防止从未知图片中虚构专业结论。
- 决策时保留匹配知识的版本快照。审核后的知识按已知模拟场景类别匹配，并非真实 RAG 检索；预置历史案例单独用于历史关联分析。人工历史案例暂作为知识条目保存，不计入自动异常频次。
- 每张工单可登记两张回执照片，支持 JPG、PNG、WebP，单张输入最多 12 MB。页面压缩照片后保存到当前浏览器。
- 总览用 2026 年 12 月 7 日前的完整周期演示。异常率为异常巡检次数除以总巡检次数，周期变化百分比以上一期异常率计算。经验复用次数来自当前浏览器的演示记录。
- 「重置演示」清除当前页面地址下的本地演示数据。服务端的证据事件和进程内旧上报记录可再次同步。

## 6. 原型边界

三智能体输出、检测样本、置信度、默认统计折线与雷达评分为演示数据；历史复盘采用同点位同类别历史记录及阈值规则，非真实预测模型。消息投递、团队签收、任务执行与审批均为本地模拟，不会调用真实通信或控制系统。图片上报和 TRON1 摄像头接入接口已实现。实际 LLM、专业视觉模型、向量检索、业务后台和多用户权限待开发。

## 7. 动画及展示说明

- 14 个阶段（感知 4、决策 6、复盘 4），总时长约 7 秒，决策阶段占用最多时间与空间。逐步输出为预先编写的演示摘要与模拟工具返回，不是真实 LLM 推理或内部思维链。
- 感知智能体在第三步产生示例识别框与置信度；新上传图片没有真实模型结果，不产生标注。
- 决策阶段匹配已审核知识、记录版本快照，工作流中的知识编号可以跳转独立维护知识库。工程工单含接收对象、复核事项及回执要求。
- 完成后可展开三智能体的全部阶段摘要。待审批事件可重新分析；已有下发或验收的事件保持原有工单记录。
- 支持浏览器减少动效设置；演示计时仍按阶段推进。
- 派工建议与经验复盘在点击后逐段展示模拟专家摘要和建议。3D、现场样本、历史照片、模拟回执和传感器读数均为演示素材与数据。
- 3D 使用内嵌的 Three.js（MIT 许可），断网可运行。浏览器未启用 WebGL2 时会显示简化预览，仍可点选部件和查看证据图。
- 现场图和复检图由内置 ImageGen 生成。生成提示要求按同点位、同机位配对，参考竞赛 PPT 里的附属通道、衬砌表观和配电柜，分别模拟墙脚积水与清理、细裂缝与带尺度复测、柜组红灯与复核后绿灯。图片中避免人员、标识和可读编号，页面标注为 AI 模拟素材。

| 点位 | 模拟异常图 | 模拟复检图 |
|---|---|---|
| P02 衬砌 | [细裂缝](assets/demo-evidence/crack-before.jpg) | [带尺复测](assets/demo-evidence/crack-after.jpg) |
| P03 排水 | [墙脚积水](assets/demo-evidence/water-before.jpg) | [清理后复拍](assets/demo-evidence/water-after.jpg) |
| P04 机电 | [柜组红灯](assets/demo-evidence/cabinet-before.jpg) | [复核后绿灯](assets/demo-evidence/cabinet-after.jpg) |

## 8. 验证范围

- 已在 Edge 文件模式验证日期切换、3D 定位、原有 14 步分析、派工建议与 Tab 采纳、照片回执、经验审核、下一轮复用和刷新后的存储恢复。
- 已在本地 Python 服务验证页面响应与图片上报 API。演练中的传感器、模型和联动设备状态使用模拟数据。
- 已在 Edge 验证 WebGL2 剖切旋转、洞内走查、里程跳转、温度及形变图层、异常与复检图切换，以及照片进入工单回执。另验证了 WebGL2 关闭时的简化预览。
- V0.5 已验证实时回传、出洞补传、洞内与洞口状态联动、信息牌超时和人工核验、设备恢复、刷新续接以及下一轮任务经验带入。
- V0.5.1 已验证实时场景无点击演进、接头烟雾动画、联动智能体自动研判、人工审批、刷新续接和出洞补传前的中台等待状态。
