# TRON1 机器人接入 V0.2

## 数据流

```text
TRON1 D435i → ROS /camera0/color/image_raw/compressed → Camera Bridge V0.1
                                                              ↑
                                       中台开发机主动 GET /stream、GET /api/status
                                                              |
                                      Robot Gateway → 中台同源 /api/robots/... API
                                                              ↓
                                                指挥中心 / 巡检任务中心
```

一个中台进程为一台机器人维护一条上游 `/stream` 长连接，并独立轮询 `/api/status`。网关保存最新有效帧及元数据。每个席位从中台读取最新可用帧，慢客户端会跳过中间帧。JPEG 和 PNG 压缩字节原样转发。网关检查帧类型、长度和图像结构，JPEG 检查帧头、首个扫描头与结束标记，PNG 检查分块及 CRC。浏览器按原编码解码。

上游断开、读取超时或报文异常时，网关按指数退避重连，收到有效帧后复位退避。暂时没有新图像时，下游保持心跳。停止中台时会中断上游读取并结束订阅。页面切走、切换模拟演示或触发 `pagehide` 时会取消组件请求、清除定时器并释放图像 Blob URL。

组件的「重新连接」重新建立当前席位的同源连接和状态轮询。网关自动恢复单条共享上游，其他席位可以继续查看。模拟演示显示已有巡检照片并提供演示回放入口。浏览器检测到离线、过期或上游断线重连时释放旧帧，恢复后等待新订阅送达图像。最近接收时间仍可在状态有响应时查看。

## 启动与部署

需要 Python 3.10+。省略配置时 `ROBOT_ENABLED=false`，运行 `python3 server.py` 可照常使用演示。直接打开 `index.html` 也可使用演示。

开发机可直达机器人时，从仓库根目录加载示例配置并启动服务。

```bash
set -a
. ./.env.robot.example
set +a
python3 server.py --host 127.0.0.1 --port 8765
```

浏览器打开 `http://127.0.0.1:8765/`，进入「指挥中心」或「巡检任务中心」的「机器人实时感知」。多席位部署在同一可信隔离局域网时，可在开发机绑定实际内网地址，并让所有席位访问同一个中台进程。现有中台服务没有鉴权或 TLS。反向代理部署需为 `/api/robots/*/stream` 保留流式响应，关闭缓冲、缓存和压缩。

如通过开发机上的 SSH 转发访问 V0.1，在第一个终端执行以下命令，将 `TRON1_USER` 替换为机器人 SSH 用户。示例适用于桥接服务在机器人上可通过回环地址访问的情况。若桥接服务仅绑定机器人网卡地址，将转发目标改为 `10.192.1.2:8765`。

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18765:127.0.0.1:8765 TRON1_USER@10.192.1.2
```

在第二个终端沿用示例配置，并将地址改为本地转发端口后启动中台。

```bash
set -a
. ./.env.robot.example
set +a
ROBOT_BASE_URL=http://127.0.0.1:18765 python3 server.py
```

| 变量 | 默认值 | 含义 |
|---|---|---|
| `ROBOT_ENABLED` | `false` | 启用上游摄像头接入 |
| `ROBOT_ID` | `TRON1-01` | 中台设备编号，使用字母、数字、下划线或连字符，首字符须为字母或数字 |
| `ROBOT_SOURCE` | `robot` | 数据标识，使用测试服务时设为 `mock` |
| `ROBOT_BASE_URL` | `http://10.192.1.2:8765` | V0.1 的 HTTP 源地址，或开发机上的 SSH 本地转发地址 |
| `ROBOT_STATUS_INTERVAL` | `2` | 状态请求结束后的轮询间隔，秒 |
| `ROBOT_CONNECT_TIMEOUT` | `3` | 连接超时，秒 |
| `ROBOT_READ_TIMEOUT` | `10` | 上游读超时，秒 |
| `ROBOT_MAX_FRAME_AGE` | `5` | 网关接收帧的有效期，秒 |
| `ROBOT_RECONNECT_MAX_DELAY` | `15` | 指数退避上限，秒。初始间隔取 0.5 秒与上限中的较小值 |

## 同源 API

以下路径使用默认编号 `TRON1-01`。所有接口均为 GET。未知编号或路径返回 `404`。

| 路径 | 响应 |
|---|---|
| `/api/robots` | `200`，JSON 对象 `{"robots":[状态对象]}`，包含已配置的机器人 |
| `/api/robots/TRON1-01/status` | `200`，状态对象。离线和未启用状态同样以 JSON 返回 |
| `/api/robots/TRON1-01/frame` | 有可用帧时返回 `200`、`image/jpeg` 或 `image/png`、原始字节，附带 `X-Frame-Sequence` 与 `X-Frame-Received-At`。接入未启用或暂无可用帧时返回 `503` |
| `/api/robots/TRON1-01/stream` | 启用时返回 `200 application/octet-stream` 并保持长连接。接入未启用时返回 `503` |

状态对象字段见下表。

| 字段 | 含义 |
|---|---|
| `id`, `name`, `enabled`, `source` | 设备标识、启用开关和 `robot` / `mock` 数据来源 |
| `http_reachable`, `status_checked_at`, `status_error` | 最近一次状态探测是否收到 HTTP 响应、探测完成时间及错误。首次探测前可达性为 `null`。HTTP 5xx 表示可达，同时记录探测错误 |
| `camera_fresh`, `topic`, `ros_version`, `source_status` | V0.1 报告的 ROS 图像有效性、话题、版本和来源指标。无有效状态时 `camera_fresh` 和 `source_status` 为 `null`，`source_status` 中包括 `frames`、`rejected`、`fps`、`codec`、`ros_format`、`frame_bytes`、`age_s`、`last_error` |
| `gateway_frame_fresh`, `max_frame_age_s` | 网关最近接收帧是否仍在本地有效期及有效期配置 |
| `fps`, `codec`, `frames`, `rejected`, `frame_bytes` | 网关近 2 秒接收 FPS、最近帧编码、进程内有效帧与非法帧累计数、最近帧字节数 |
| `received_at`, `age_s` | 网关最近接收时间和帧龄。时间采用 UTC ISO 8601，帧龄基于单调时钟，单位秒 |
| `stream_state`, `reconnects`, `retry_in_s`, `stream_error` | 上游连接状态、进入重试的累计次数、下次重试倒计时和最近视频错误 |
| `state` | 汇总态 `disabled`、`connecting`、`offline`、`live`、`stale`、`camera_unavailable`、`reconnecting` 或 `waiting` |

`live` 要求 HTTP 可达、ROS 图像有效、视频长连接已建立，且当前连接收到的网关帧仍有效。帧在本地有效期内时，`gateway_frame_fresh` 仍可能随断线保持为 `true`，供诊断使用。单帧与流接口在整条链路满足 `live` 条件时发送图像。

视频流沿用 V0.1 帧协议。每帧由 1 字节类型、4 字节网络序无符号长度、对应长度的图像字节组成。Python 可用 `struct.unpack("!BI", header)` 解析，最大图像负载为 32 MiB。类型 `0` 是零长度心跳，`1` 是 JPEG，`2` 是 PNG。订阅读取时须按协议边界累积字节，网络分片可跨越头部和载荷。连接暂时没有图像时，中台约每秒发送一次心跳。

## Mock 验证

在两个终端分别启动 Mock 服务和中台。

```bash
python3 tests/mock_robot.py --port 18765 --scenario jpeg
```

```bash
ROBOT_ENABLED=true ROBOT_SOURCE=mock ROBOT_ID=MOCK-TRON1 \
ROBOT_BASE_URL=http://127.0.0.1:18765 python3 server.py
```

打开两个中台页面，确认来源显示「Mock 测试流」。停止 Mock 服务，再用相同端口启动 `--scenario png`，可观察离线和自动恢复。Mock 支持 `idle`（HTTP 可达，ROS 无有效图）、`stale`（单帧后保持心跳）、`recover`（首次视频连接断开后恢复）及异常帧场景，运行 `python3 tests/mock_robot.py --help` 可查看全部选项。

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -v
electron tests/robot_camera_browser.cjs
```

Python 测试使用标准库和回环临时端口，覆盖分片、两种编码、心跳、断线、退避、恢复、超时、过期、异常帧、多连接分发、禁用模式和连接释放。浏览器测试需 Electron 38+，同样自行启动本机 Mock 和中台，覆盖双页面预览、模式切换、全屏、手动重连、页面切走、`pagehide`、离线、过期和 PNG 恢复。无显示器的 Linux 环境可用 `xvfb-run -a electron --disable-gpu tests/robot_camera_browser.cjs`。

## TRON1 实机验收

1. 在运行中台的开发机请求机器人 `/api/status`，确认 HTTP 200，核对现场的 `topic`、`ros_version`、`fresh` 和不断增长的 `frames`。使用 SSH 时从开发机请求本地转发地址。

   ```bash
   curl --noproxy '*' --connect-timeout 3 --max-time 5 http://10.192.1.2:8765/api/status
   ```

2. 启用 `ROBOT_SOURCE=robot` 和实际 `ROBOT_BASE_URL` 后启动中台。检查中台状态接口得到 `http_reachable=true`、`camera_fresh=true`、`gateway_frame_fresh=true` 和 `state=live`。确认 `/frame` 的 Content-Type 与 JPEG/PNG 对应，连续采样时中台帧数和接收时间前进。
3. 分别打开「指挥中心」与「巡检任务中心」，核对画面与现场摄像头一致，核对编号、FPS、编码、字节数、接收时间与全屏。需要四席验收时同时打开四张页面，在开发机侧确认到 V0.1 的视频连接只有一条，并允许独立的短状态请求。
4. 经现场人员同意后，在开发机临时断开转发或停用当前开发机到桥接服务的连接路径。检查前端停止显示实时画面、记录离线或重连状态。恢复原连接后，确认中台自动恢复。现场涉及原厂配置的异常分支可继续用 Mock 验证。
5. 切换模拟演示，核对来源标签和真实画面消失。返回实时接入后确认正常。关闭页面和中台，确认浏览器到中台以及开发机到机器人桥接的连接释放。
6. 留存设备编号、ROS 版本、直连或转发方式、状态 JSON 摘要、断开与恢复时间以及席位数。

## 本次验证

- Python 自动化测试通过 10 项，验证四个视频客户端共享一条上游连接。Electron 38.3.0 中的 Chromium 已通过双页面 Mock 验收。
- Python 编译、JavaScript 语法检查、两份新增 JavaScript 的 ESLint 检查及 `git diff --check` 通过。仓库没有独立的构建、Lint 或类型检查配置。
- 从当前开发环境直连 `10.192.1.2:8765/api/status` 时连接超时。TRON1 实机中台联调和 SSH 转发路径待现场验收。

## V0.3 复用接口

- Python 后端可复用 `RobotGateway.status()`、`latest()`、`wait_for_frame(after, timeout)` 和启停生命周期。帧为不可变的 `Frame` 对象，含原始字节、编码类型、单调接收时间、UTC 接收时间和进程内递增序号。
- 同源调用方可使用设备发现及状态接口了解链路质量，使用 `/frame` 进行按需取样，使用 `/stream` 进行预览。单帧响应的序号和接收时间可用于同一进程内的证据关联。录像、逐帧取证或有序推理需要独立的缓冲及持久化策略。
- 目前接入范围为只读状态和视频。视觉识别、事件入库、截图保存和机器人控制均属于独立接口范围。
