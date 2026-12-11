# RoadWatch Swarm Workspace V0.7

V0.7 从 `49703c7` 的 React 工作台演进。桌面工作区由机器人视角、隧道地图和 Agent Swarm 组成。三个区域共用事件上下文，右侧保留从接收机器人上报到工单验收、事件报告和候选经验的完整记录。

## 运行方式

```bash
npm --prefix frontend ci
npm --prefix frontend run build
python3 server.py
```

打开 [Swarm Workspace](http://127.0.0.1:8765/swarm.html)。默认启动会显示配电柜演练样本。热更新可在 Python 服务运行时使用 `npm --prefix frontend run dev`，访问 Vite 的 `/swarm.html`。Python 使用其他端口时，通过 `ROADWATCH_SERVER_URL` 指定代理目标。直接打开仓库根目录的 `swarm.html` 可继续进行原有的离线回放。服务端在缺少构建产物时也使用该入口。

### Mock 摄像头

在两个终端分别启动 Mock 与中台，避免和已运行服务使用同一个端口。

```bash
python3 tests/mock_robot.py --port 18765 --scenario jpeg
```

```bash
ROBOT_ENABLED=true ROBOT_SOURCE=mock ROBOT_ID=MOCK-TRON1 \
ROBOT_BASE_URL=http://127.0.0.1:18765 python3 server.py
```

打开工作台后确认画面标为「Mock 测试流」。设备状态展开后可核对编码、FPS 和帧龄。停止 Mock 可观察离线状态，在同一端口重新启动可观察恢复。验收实机时，按网关文档加载 `.env.robot.example` 并替换为现场桥接地址。核对状态接口和连续的新鲜图像后再确认接入成功。参见 [Robot Gateway V0.2](robot-gateway-v0.2.md) 与 [巡检证据 V0.3](inspection-evidence-v0.3.md)。

## 信息架构

| 入口 | V0.6 | V0.7 |
| --- | --- | --- |
| 机器人视角 | 静态示例与来源字段 | 网关画面、演练样本和原图证据在同一视口切换。设备指标按需展开。 |
| 空间上下文 | 点位以文本显示 | 团山隧道纵向示意图。CAB-01 与消息、证据和工单状态关联。 |
| 智能体 | 角色卡片、选中消息详情、历史列表 | 紧凑成员栏和连续交接。消息按送达顺序累积。 |
| 证据与知识 | 独立引用面板 | 在对应消息内展开证据结果、查询条件和版本化知识。 |
| 工单与报告 | 集中在独立面板 | 工单、状态回执、报告和待审经验随业务阶段出现。 |
| 回放 | 控件与阶段常驻展示 | 紧凑回放控件。人工节点给出当前模拟操作和可核对材料。 |

## 组件与数据边界

| 组件 | 职责 |
| --- | --- |
| `main.jsx`、`SwarmWorkspace.jsx` | 页面入口与跨区域协调。保存选中证据、消息定位请求和地图定位请求。 |
| `adapters/replay.js`、`useSwarmSession` | 转换 `assets/swarm-replay.js` 的 19 条原始消息，生成稳定回放编号。集中维护回放位置、播放状态与人工门控。 |
| `AgentSwarm`、`AgentRoster`、`AgentThread` | 组织成员、消息与焦点。只在回放确实运行并进入对应智能体的下一步时动画提示。 |
| `Artifacts.jsx`、`ReplayControls` | 渲染查询请求、证据、知识、工单状态历史和报告。上下文操作栏支持查看对应材料及单步推进。 |
| `CameraViewport`、`useRobotCamera` | 将设备状态交给 React。解码后的帧直接刷新图像元素。抓拍、证据登记和手工上报复用 `InspectionEvidence`。 |
| `assets/robot-camera.js` | `RobotCameraStream` 供传统中台和 React 工作台共用。处理帧协议、超时、重试、新鲜度及 Blob URL 生命周期。 |
| `TunnelMap`、`adapters/demoMap.js` | 将演练设施与里程编排为二维示意图。适配层的位姿为空，等接入经验证的现场坐标系与方向后再显示机器人标记。 |

三个区域各自标注来源。案例 `EVT-26002`、样本 `PHOTO-01` 和复核样本 `RETURN-01` 属于既有演练。地图站点和设备里程沿用中台的团山隧道演练台账，图面间距为示意。现场或 Mock 视频来自同源 Robot Gateway。现场抓拍记录使用网关返回的设备、原图 URL 和接收时间。现场证据点位由操作员标注，演练联动使用案例中的证据和设施编号。

回放只展示已有的执行摘要和参考资料。原数据缺少执行时间和回复 ID，界面显示回放顺序及「前序交接」。后续接入真实消息时，`fromContract()` 可转换 Python `Message` 的 `incident_id`、`reply_to` 与 `payload`，由调用方提供实际消息。现有后端和消息契约保持原有实现。

## 设计系统与交互

- L0 为低饱和灰绿画布，L1 为实色面板、时间线及证据内容。L2 复用现有 Liquid Glass 按钮与分组，只用于返回、全屏、画面、地图和演练操作。
- 采用系统中文字体、语义和智能体色彩令牌、26px 面板圆角、桌面 24px 外边距和 18px 间距。桌面 55/45 分列，左列按 54/46 分行。窄屏依次排列画面、地图和消息区。
- 新消息淡入并跟随最新位置。向上浏览可维持当前位置，后续消息到达时出现「返回最新消息」。焦点停在消息标题时，方向键按顺序浏览，Home/End 跳转已送达消息的首尾。
- 地图可拖动、缩放、筛选图层及全屏。地图获焦时方向键平移，Home 恢复全图。图像引用可打开原图并定位已知位置。CAB-01 地图标记可回到首轮证据消息，并随工单进入待处置、待验证和已验收状态。
- 自动回放在四个操作节点停止。模拟审批、签收、提交回执和验收须依次触发。操作结束后保留回执消息。复盘报告在第 19 条到达时出现，候选经验保持待审核。
- 控件过渡约 160–260ms，地图聚焦约 400ms。系统要求减少动态效果时压缩动效时长。Liquid Glass 组件由现有实现提供 CSS 降级。

## 回归验证

```bash
python3 -m unittest discover -s tests
xvfb-run -a -s '-screen 0 2200x1300x24' electron --disable-gpu tests/swarm_browser.cjs
xvfb-run -a electron --disable-gpu tests/robot_camera_browser.cjs
```

设置 `SWARM_SCREENSHOTS=artifacts/swarm-v0.7` 可在 Swarm 浏览器测试中输出截图。

| 检查 | 结果 |
| --- | --- |
| `npm --prefix frontend ci --offline --cache /tmp/roadwatch-npm-cache` | 通过。当前环境的 npm registry DNS 请求失败，使用本机已有缓存按锁文件安装。 |
| `npm --prefix frontend run build` | 通过。 |
| `python3 -m unittest discover -s tests` | 41 项通过。 |
| Electron Swarm 回归 | 通过。覆盖 19 条消息、播放与暂停、键盘与焦点、全程人工门控、证据与空间联动、工单、报告、重置、320px 与离线入口。 |
| Electron 无 WebGL2 和减少动态效果 | 通过。检查 CSS 工具栏和单步推进。WebGL 开关使用 Electron 窗口设置。 |
| Electron Mock 机器人 | 通过。覆盖 JPEG、PNG、原图抓拍、离线、重连、模式切换，以及原中台的证据登记与人工上报。 |

- 布局预览 [1920×1080](../artifacts/swarm-v0.7/desktop-1920x1080.png)、[1280×900](../artifacts/swarm-v0.7/desktop-1280x900.png)、[320px 移动端](../artifacts/swarm-v0.7/mobile.png)。
- 协作预览 [智能体消息流](../artifacts/swarm-v0.7/agent-thread.png)、[展开证据](../artifacts/swarm-v0.7/tool-invocation-expanded.png)、[工单待审批](../artifacts/swarm-v0.7/workorder-approval.png)、[事件完成](../artifacts/swarm-v0.7/incident-completed.png)、[Mock 机器人离线](../artifacts/swarm-v0.7/robot-offline.png)。

## 当前限制与下一版本

实机联调需有可访问的 TRON1。SLAM、现场机器人的位姿和真实智能体消息订阅尚未接入。V0.7 的地图为二维演练示意图。当前工作台只回放配电柜样例，其他事件继续使用中台已有入口。

下一版本优先以实际任务 ID 串联工单、证据、经校准的位姿和事件消息。实时消息通道可从现有 `Message` 契约出发，补充游标、回复关系、来源及异常恢复。随后用真实巡检与重新连接场景校验新鲜度和空间对齐。三维视图可在既有 WebGL 模型与真实地图共享坐标后评估。

设计资料：[Apple Materials](https://developer.apple.com/design/human-interface-guidelines/materials)、[Adopting Liquid Glass](https://developer.apple.com/documentation/TechnologyOverviews/adopting-liquid-glass)、[Liquid Glass UI](https://liquidglass.onemorethink.dev/docs)、[Designing Grok Bot](https://grok.com/news/designing-grok-bot)。

浏览器测试参考 [Electron WebPreferences](https://www.electronjs.org/docs/latest/api/structures/web-preferences)。
