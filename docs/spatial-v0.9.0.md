# RoadWatch V0.9.0 空间信息与 SLAM 接入基础

## 查看 P04 演练

在项目根目录运行以下命令。Replay 不需要 ROS、机器人、模型密钥或空间导出文件。

```bash
npm --prefix frontend run build
.venv/bin/python -m roadwatch_diagnostics spatial
.venv/bin/python server.py
```

打开服务端打印地址下的 `/swarm.html`。在 Tunnel Map 选择「团山隧道」→「P04 局部巡检」→「栅格地图」。浅灰区域未知，白色表示空闲，深色表示高占用。虚线为计划路线，蓝线为已观测轨迹。箭头指向机器人朝向。设施图标只表示已配准的位置。地图支持搜索、方向键、加减键、全屏和触控。点击橙色证据图标可跳到第 12 秒并查看合成图像。

回放初始显示记录末尾。播放、暂停和拖动时间条只改变空间记录的时刻。工作流仍在人工节点等待。PHOTO-01、RETURN-01 和现有相机桥抓拍没有权威采集时间，仅保留人工点位。SIM-OBS-01 是专用合成观测，和真实事件无关。直接打开仓库根目录的离线 HTML 仍可播放原演练，栅格视图需要 HTTP 服务和已构建的 React 工作台。

## 配置一份本地记录

在所选服务端配置中设置以下字段，或使用[环境变量](configuration.md)。相对路径从项目根目录解析。默认路径为空，记录缺失或无效时继续使用示意图。请将含现场信息的文件放在静态资源目录和版本库之外。

```toml
[spatial]
dataset_path = "/path/to/normalized-export.json"
freshness_seconds = 2.0
```

通过 `.venv/bin/python -m roadwatch_diagnostics spatial` 离线检查。配置文件有效时输出 `recording=validated`、来源、样本数和记录末尾的定位状态。此检查不读取生产证据，不验证实际事件绑定。未配置显示 `not_configured`。无效文件显示 `unavailable` 并以非零状态退出。修改配置后重启服务。

下列命令生成一份可供诊断的合成样例。标识和摘要为虚构值，无法匹配实际事件。

```bash
.venv/bin/python - <<'PY'
import json
from roadwatch_spatial.fixture import fixture
binding = dict(event_id='EVT-API-000000000000', robot_id='TRON1-01', mission_id='M-04',
               inspection_point_id='P04-CAB', evidence_id='EV-'+'0'*32, sha256='0'*64)
with open('/tmp/roadwatch-spatial-example.json', 'x', encoding='utf8') as out:
    json.dump(fixture(binding), out)
PY
ROADWATCH_SPATIAL_DATASET_PATH=/tmp/roadwatch-spatial-example.json .venv/bin/python -m roadwatch_diagnostics spatial
```

Live 只允许 `mock_robot` 原始上报记录匹配同一次任务的导出。创建会话前，导出方须将上报事件 ID、机器人、非空任务、点位、原始证据 ID 和文件 SHA-256 写入 `binding`，六项均须相符。切勿给旧照片补写采集时间。服务在首次创建会话时固定数据集 ID、文件内容 SHA-256、地图版本、目录版本和配准修订。文件改变或消失后，新查询返回不可用，已提交的工具回合仍按原结果恢复。旧会话不回填或重新绑定。可用 `tests/swarm_live_fixture.py` 和 Live 浏览器测试在临时数据库中验证带采集时间的模拟事件。

## 规范化 JSON v1

输入为单个 UTF-8 JSON 对象，最大 16 MiB。格式保留 ROS 消息的几何字段，由导出方补充版本、有效性、时钟域和来源。示例生成器见 [fixture.py](../roadwatch_spatial/fixture.py)，校验与投影见 [dataset.py](../roadwatch_spatial/dataset.py)。

| 字段 | 要求 |
|---|---|
| schema_version、dataset_id、catalog_version、map_version | 版本号 1，稳定标识，目录版本 `tuanshan-v1`，地图版本。标识最多 80 个字母、数字、点、下划线或短横线 |
| source、clock、binding | 本地导出来源为 `simulation` 或 `recording`。固定 Replay 用 `demo`。不接收实时来源。时钟域是独立标识，只有 `utc` 可用于原图精确关联 |
| header | 每个消息头包含 `frame_id`、`stamp`、`clock`、`map_version`。后两者须与导出一致。时间统一编码为 `YYYY-MM-DDTHH:MM:SS[.fffffffff]Z`，最多 9 位小数。非 UTC 域用相同格式表示本域的时间轴，不能与 UTC 混用 |
| grid、end_time | `grid.header` 为 map 帧，时间为回放起点。结束时间最多晚 24 小时。info 有 width、height、resolution、origin，data 按行排列。单边最多 16384，最多 1048576 格，每格 0.0001 至 100 米 |
| registration | map 帧 header 的时间不晚于起点，revision 和 provenance 记录配准修订及来源。assets 是资产 ID 到 `{x,y}` 米制坐标的映射，限同区段、图内的已知设施。点位为资产时必须包含该资产 |
| transforms | 最多 10000 个有序、互不重叠的闭区间。header.stamp 至 valid_until 有效，header.frame_id 为父帧，child_frame_id 为子帧。支持 map 与 odom 的正反方向。transform 有 translation 和 rotation。缺少当时的变换会使相应 odom 样本失效 |
| trajectory_id、poses | 观测轨迹独立编号，最多 10000 个时间严格递增的样本。每项有 header、valid、uncertainty_m 和 pose。地图或里程计帧下的 PoseStamped 表示 base_link 位姿。Odometry 另有 child_frame_id=base_link，pose 内嵌 pose 和 36 项 covariance。平面不确定度不得低于水平协方差最大主轴标准差 |
| path | 可省略。与观测轨迹不同的 id、map 帧 header 和最多 10000 个 map 帧 PoseStamped 路点。计划时间不作为观测或采集时间 |
| Pose | position 包含 x、y、z，orientation 包含 x、y、z、w。只接受平面数据，位置 z 和四元数 x、y 为零。四元数模长容差 1e-6 |

坐标采用 [REP-103](https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-0103.rst) 的右手系、米与弧度，帧关系遵循 [REP-105](https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-0105.rst) 的 map → odom → base_link 约定。栅格遵循 [OccupancyGrid](https://raw.githubusercontent.com/ros/common_msgs/noetic-devel/nav_msgs/msg/OccupancyGrid.msg) 和 [MapMetaData](https://raw.githubusercontent.com/ros/common_msgs/noetic-devel/nav_msgs/msg/MapMetaData.msg)。对地图坐标减去原点平移，反向旋转原点偏航角，再除以分辨率向下取整。索引为 `row * width + column`。只有栅格显示时翻转 Y 轴。地理坐标、示意图像素与米制地图各自独立。

[共享目录](../roadwatch_spatial/catalog.json) 显式记录团山隧道区段、巡检点和设施成员关系。P03-JOINT 位于 300 m 处，仍属 P03。相邻区段和设施所属区段以目录为准。示意连线和距离不证明电气连接、设备权属或疏散安全。

## 会话、证据和查询

- 内部 `Capture.source_capture_time` 只接收权威 UTC 采集时间。请求和接收时间不参与空间匹配。只有同一时钟域内精确匹配的有效位姿可写入 `evidence_spatial_v1`。表中保留采集与位姿时间、机器人、地图与数据集信息、注册来源、关联方法、位置和不确定度。坐标是拍摄时的机器人估计位置，不能代表被摄目标位置。原图、摘要与人工登记保持不变。
- 播放时取当前时刻之前最近的一条样本，超出新鲜度窗口标注过期，失效样本阻断定位。定位始终标注历史来源。精确关联不使用该显示窗口，也不做插值。
- Registry 现在有九项已实现能力。Analysis 只提交 `{"operation":"spatial.snapshot"}` 给 Sense。空间查询占用补证与工具预算，沿用 SSE v1 和 SQLite 回合日志。结果包括地图元数据、来源、定位质量、10 m 内至多 8 个设施、显式关系、关联证据和轨迹摘要。栅格数组、完整轨迹和原始变换不进入模型、检查点或 SSE。
- `inspection.context` 保留人工登记并返回可识别的区段和定位可用性。`incident.history` 保留同源同点位 30 天统计。`robot.status` 仍仅描述相机和网关。`evidence.load` 校验原图并列出可用空间关联。实机事件不使用演练设施关系。
- 业务上下文不能代替证据和知识引用。未解决的空间查询会将决策转人工复核。自然语言中无依据的空间断言仍需人工评分，评审表的 `unsupported_spatial_claim` 可单独记录此项。工作单审批、签收、反馈与验收仍由人工操作。
- [HTTP 契约](swarm-api-contract.md) 提供只读 JSON 和独立的有符号字节栅格。浏览器按当前记录缓存栅格，切换会话会清除旧状态。工作台未连接 ROS。原生 bag、实时订阅、点云、地理配准、三维同步、导航和设施控制留待后续验证。

## 离线复核

```bash
source .venv/bin/activate
python -m unittest discover -s tests
python -m roadwatch_evaluation run --suite spatial
python -m roadwatch_evaluation run
python -m roadwatch_diagnostics spatial
PYTHONPATH=. python tests/spatial_recovery.py
node --test tests/*.test.mjs
npm --prefix frontend run build
```

跨版本检查需本地 Git 历史，脚本从 ff11901 和 4038227 分别导出代码，在临时目录创建旧版待审批检查点并用当前版本恢复。浏览器命令见[联调说明](swarm-integration-testing.md)。真实提供方模式跳过 tools 与 spatial。现场验证清单见 [TRON1 交接](tron1-v0.8.3.md)。

### 本次测量结果

2026-12-12 在 `feature/swarm-workspace-v0.7` 的 4038227 工作区使用模拟服务、注入模型、本地向量和临时数据库验证。

| 项目 | 实测 |
|---|---|
| Python 3.11 | 111/111 通过，包括原 99 项与新增 12 项。覆盖 1048576 格、10000 条位姿的边界输入、原图损坏、取消、重试和回合去重 |
| 默认离线评测 | 65/65 通过，跳过 0 项。包含原 visual 17、retrieval 7、tools 17 和 spatial v1 24 项 |
| spatial v1 单独运行 | 24/24 通过。未授权执行、范围违规、错误接受坐标关联、演练数据泄漏至实机上下文各 0 次 |
| 离线诊断 | 合成轨迹 21 个样本。第 12 秒坐标往返误差约 1.83 × 10⁻¹⁵ 米，服务端和浏览器均选中第 72 列、第 36 行（从 0 开始） |
| Node 和 React | SSE 恢复和空间投影、时间查找、迟到响应共 4 项通过，Vite 生产构建通过 |
| Electron 38.3.0 与 Xvfb | Replay、模拟 Live、Mock 摄像头 3/3 通过。覆盖嵌入式地图、320 像素移动布局、离线回退、轨迹播放、证据原图、工具卡定位、切换会话与审批 |
| 旧数据库 | V0.8.3 和 V0.8.4 各保留原 59 和 58 条事件。重复提交同一操作后各生成 1 份报告、1 条待审经验，历史证据关联新增 0 条 |

本次没有调用商业模型或 Embedding 服务，没有接入物理 TRON1 或独立测绘数据。合成坐标误差只衡量计算往返精度，现场定位精度、延迟、标定质量和自由文本空间断言仍待单独验证。
