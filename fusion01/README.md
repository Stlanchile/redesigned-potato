# 巡联智枢 AI · fusion01

在 01 的原有九个模块完成一轮团山隧道演练。使用 RoadWatch 的任务、受管原件、事件、工单、通知、遥测和知识接口。旧看板仍是仓库默认入口。新入口只用于本机开发。

## 准备与启动

从独立工作树的仓库根目录运行。按[开发指南](../docs/development.md)准备该树的 `.venv`、Node 26.2.0 和前端依赖，避免使用部署配置或现场数据。构建一次已有的 Swarm 工作台，供 06 样例回放使用。

```bash
npm --prefix frontend run build
```

需要模拟相机时，给附件的 TRON1 V2.1 单独准备依赖。后端沿用仓库的哈希锁定环境。

```bash
python3.11 -m venv .venv-fusion01
.venv-fusion01/bin/python -m pip install -r fusion01/simulator/requirements.txt
.venv-fusion01/bin/python -m pip check
```

启动操作席、后端、只读适配器和模拟器。

```bash
.venv/bin/python -m scripts.isolated_dev fusion01 \
  --port 5196 --backend-port 8896 --simulate-devices --with-sim
```

1. 在本工作树的独立浏览器配置里打开[操作席登录页](http://127.0.0.1:5196/auth/login?next=missions)。使用 `data/development/session` 的第二行，不要复制到命令、截图或日志。Cookie 按主机生效，不按端口隔离。可另开终端运行 `python3 -m scripts.isolated_dev browser --port 5196 --executable chromium`。
2. 登录回跳到「巡检管理」。首次运行是空库。在「终端管理」分别确认相机和读数。启动器检查监听、页面、认证声明和模拟源。最终采集就绪以登录后的预览与实时状态为准。
3. 用[模拟器控制页](http://127.0.0.1:18796/)切换气体、设备发热、烟雾、通信故障和正常。这里是 V2.1 自己的模拟控制页。请只用合成数据。`--sim-port`、`--live-port` 可调整默认的 `18796`、`18797`。操作席仅向同源服务请求数据。控制页与订阅端口不经代理公开。
4. 按 Ctrl+C 停止这一组进程。保持 `--simulate-devices` 选项一致即可重启后继续查看原有任务。该选项使用 `data/development/device-exercise/`，普通开发数据在 `data/development/evidence/`。知识库、会话密钥、运行记录和前端产物也都在本工作树的 `data/development/` 下。不要提交这些文件。

只用文字观察时，去掉 `--with-sim`。相机默认关闭，抓拍禁用。若模拟源离线，旧画面和读数会清空，恢复后重新取样。文字异常可以留档，但无原件不能上报事件。设备开关和模拟相机开关彼此独立。

### 分开启动与复用模拟器

需要单独停启模拟器做断连演练时，用三个终端分别运行以下三条命令。在同一工作树使用这组命令前，先停止一键启动的实例。已有 V2.1 时省略第一条，调整 `--fusion-sim` 为现用的回环控制端口。

```bash
.venv-fusion01/bin/python -B fusion01/simulator/run.py --port 18796 --live-port 18797
.venv/bin/python -m scripts.isolated_dev backend --port 8896 --auth session \
  --dashboard-mode external --simulate-devices --fusion-sim 18796
node fusion01/proxy.mjs --port 5196 --backend http://127.0.0.1:8896
```

代理固定监听 `127.0.0.1`，只接受明确声明 `session` 的回环后端。沿用[同源看板代理](../docs/external-dashboard.md)的登录、原图权限、流式响应和静态白名单。Python 的 external 端口不托管首页。`--fusion-sim` 只用于隔离开发，不能叠加 `local_trusted`、其他模拟遥测源或 Go2。只读适配器从 `/rgb1` 和 `/sim` 取样，交给 RobotGateway 和主线的 tunnel 遥测采集。浏览器不依赖交接包的 `/fusion/telemetry.json`。服务端仍以 `mock_robot` 和 `synthetic` 标识来源。

### 可选的演练知识索引

新工作树没有索引时，09 会提示初始化。只在空的演练库中按需执行。已有资料库应按[知识治理说明](../docs/knowledge-v0.9.2.md)核对状况。下面只构建本机全文索引，不调用模型或向量服务。

```bash
(
  export ROADWATCH_PROFILE=development
  export ROADWATCH_RAG_DB_PATH="$PWD/data/development/knowledge/knowledge.sqlite3"
  .venv/bin/python -m roadwatch_rag seed
  .venv/bin/python -m roadwatch_rag index
)
```

## 走一轮演练

1. **02 巡检管理**　新建任务，在目录中勾选 `P04-SENSOR`，填写巡检要求并创建。点「下发任务」确认启动。选中点位，点「抓拍并复核」。这里只改变演练任务状态，不控制机器人行走。
2. **03 数据中心与 04 智能检测**　打开任务原件，核对证据编号、来源、接收时间和 SHA-256。回看、下载或切换到检测。增强、病害、仪表和灯态在本机处理，允许无候选。选择异常类别，按需填入带采样时间的模拟读数，填写人工意见后确认复核。处理图不会覆盖原件。
3. **05 风险研判**　按点位或类别找到异常，查看依据并选择该观察的原件。选择初步风险等级并确认上报。记下事件 ID。无图时先在同一点位采集并登记带图观察。取消确认不会提交。
4. **08 工单闭环**　从「核对事件并建单」定位事件主单，并先检查协作单清单。无主单且服务允许时展开「创建补充协作单」。核对内容并确认，打开新单，依次审批、签收、反馈、退回补充、再反馈、验收。每次填写意见并核对确认。按服务要求引用证据。相关消息、原任务和历史回执均可反查。验收只记录办理进度，设备回读、现场隐患核实均需单独核对。
5. **02 归档与复检**　从工单返回所属任务，点「结束并归档」。漏检必须写说明。查看归档快照、打印或导出 JSON / CSV。异常及漏检产生的复检要求在「待复检」中办理。后续事件补拍单独归类，原报告和观察原件保持不变。

可按服务端编号重开 `/#/missions/<任务ID>`、`/#/missions/<任务ID>/report`、`/#/data/<任务ID>/<证据ID>`、`/#/risk/<任务ID>/<证据ID>` 和 `/#/work-orders/<工单ID>`。把尖括号部分替换为完整编号。登录前打开有效记录链接会在同一标签页保存回跳目标。换浏览器须重新登录。

### 未确认的操作

任务请求携带 `action_id` 和 `expected_revision`，抓拍另带 `X-RoadWatch-Capture: 1`。工单动作沿用 `action_id` 和 `expected_version`。响应中断时先核对任务、原件或工单，使用「核对原请求」或「核查原回执」。确认原样重试会保留操作号、版本和正文。如果上次没有写入，这次可能执行原操作。收到版本冲突时刷新、重新核对再确认。不要更换操作号盲目重试。Swarm 的 202 只证明登记，仍须核实原始事件和工单版本。

同一标签页只保留待确认请求与必要的回跳目标，不缓存业务台账。禁用浏览器存储时待确认请求只保留在当前文档。换浏览器后以服务端记录为准。离线脚本不会重放操作席的请求。

## 离线演示与回切

- 在页头点「后端演练」再选「进入离线演示」。演示中的 XL、GD、预置影像、案例和签字留在本机。点「返回后端」重新读取服务端。网络错误、未登录或空库都不会自动载入演示数据。
- 独立文件可用 `node fusion01/build.mjs` 生成，打开 `data/development/fusion01-site/offline.html` 即可使用。视频、点云、图像和脚本已内嵌。保留原型手动启用在线路网的选项，离线使用时保持默认概化图。直接打开文件时隐藏返回操作席链接。
- 回切旧看板时停止本次代理和后端，在同一工作树运行下列命令，打开[旧看板登录页](http://127.0.0.1:8896/auth/login?next=missions)。连接原模拟源时可追加 `--fusion-sim 18796`。再次切回 fusion01 时停止旧后端并按上面启动。

```bash
.venv/bin/python -m scripts.isolated_dev backend --port 8896 \
  --dashboard-mode bundled --auth session --simulate-devices
```

## 代码与验证

- `prototype/` 保存提取后的布局、样式、图标、二维与三维场景、点云和原图处理函数。`offline-*.js` 保留离线演示业务。`media/` 保存按原始字节拆分的视觉资源。运行时不读取压缩包，也不按 HTML 偏移替换代码。
- `web/` 负责同源会话、九个模块及页面状态，`build.mjs` 只输出显式列出的资源。代理启动时重新构建并加载白名单，修改源码后重启代理。工单、消息、回执和环境数据复用 `docs/external-dashboard/` 的客户端。
- `bridge.py` 和 `simulator/` 仅用于本地演练。正式接口、旧首页和现有锁定依赖保持原状。
- [模块范围、浏览器场景与追溯记录](../docs/fusion01-acceptance.md)列出每项验证及限制。需要先按开发指南准备 `ELECTRON_ARCHIVE`，运行浏览器专项还要有独立的模拟器环境。

```bash
.venv/bin/python -B -m unittest discover -s tests -p test_fusion01.py -v
node --test tests/fusion01.test.mjs
export RW_FUSION_SHOTS="$(mktemp -d)"
bash scripts/test-electron.sh fusion01
printf '%s\n' "$RW_FUSION_SHOTS"
```
