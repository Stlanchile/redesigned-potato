# TRON1 巡检证据接入 V0.3

```text
机器人 V0.1 的 /api/status 与 /api/frame
  → V0.2 Robot Gateway 主动读取
  → 原始 JPEG / PNG 文件 + SQLite 证据元数据
  → 操作员登记巡检点位、类别、描述和初步风险
  → 原有 POST /api/events + 证据关联事务
  → 指挥中心事件统计 / 事件详情 / 既有研判及工单入口
```

抓拍成功即保存原图。面板中的「保存证据」单独保存人工登记草稿。「上报事件」由操作员确认，成功后创建待研判事件，记录证据编号并保留原图。面板可选择最近 50 份证据，服务重启后仍可打开原先的记录。研判和工单仍使用既有浏览器端模拟流程。上报的类别和风险来自人工填写。

## 时间与采集语义

中台主动从已配置的 V0.1 `GET /api/frame` 获取最新压缩图像。请求前后均检查 `/api/status` 的 `fresh` 和 `age_s`，结合 `ROBOT_MAX_FRAME_AGE` 拒绝已过期及无法确认新鲜度的画面。帧响应需为 HTTP 200，MIME 和 JPEG／PNG 文件结构须对应，正文不得为空或超过 32 MiB。原始压缩字节保存至中台。

`capture_requested_at` 是中台发起抓拍的 UTC 时间，`received_at` 是中台读完图像的 UTC 时间。`source_capture_time` 保留为 `null`。话题来自抓拍前后报告一致的设备状态。V0.1 的帧接口提供最新图像，缺少可与状态接口逐帧对应的采集时间、序号和位姿。设备新鲜度检查据此校验图源的有效性；单帧的 ROS 原始时间及精确帧龄仍未知。

V0.1 的机器人本地 `POST /api/snapshot` 保持可独立调用，文件留在机器人端。其请求时点与中台抓拍独立。

## 部署与持久化

沿用标准库和 Python 3.10+。直接连接机器人或通过 SSH 本地转发的步骤见 [V0.2 网关文档](robot-gateway-v0.2.md)。启动时配置中台文件目录，例如：

```bash
set -a
. ./.env.robot.example
set +a
EVIDENCE_DATA_DIR=/srv/roadwatch/evidence python3 server.py --host 127.0.0.1
```

默认保存到项目目录 `data/evidence`。部署的目录需由中台服务账户可写，并支持 SQLite 文件锁及同目录硬链接。图像路径按 `设备编号/YYYY-MM-DD/YYYY-MM-DD-HH-MM-SS.jpg` 或 `.png` 命名，统一使用 UTC。同秒同格式重复抓拍递增后缀 `_01`、`_02`。完整文件先写临时路径并同步，再原子发布。SQLite 写入失败回滚证据登记，正常失败时清理本次文件。进程在文件发布与数据库提交之间突然结束时，可能留下未登记的文件。数据库查询和图像端点仅使用成功提交的记录。

`evidence.sqlite3` 和原图目录应一起备份。首次写入时自动执行幂等的 [evidence_schema.sql](../evidence_schema.sql)。`evidence` 表保存设备、源类型、时间、话题、MIME、相对文件路径、字节数、SHA-256 和人工登记字段。`evidence_events` 表用唯一外键记录证据与事件编号的关联。状态 `captured` / `reported` 由关联是否存在得出。点位来源为 `manual`。原图读取校验文件大小和 SHA-256。

事件登记、关联及原图在中台服务重启后可查询。既有研判进度和模拟工单仍保存于当前浏览器。仓库目前没有账户体系，`reported_by` 为可选的人工填写姓名。图像访问沿用中台同源 API 的权限边界，部署于可信隔离网络。

## API

| 请求 | 成功响应 |
|---|---|
| `POST /api/robots/{robot_id}/capture` | 空请求体，携带 `X-RoadWatch-Capture: 1`。HTTP 201 返回完整证据记录 |
| `GET /api/evidence?limit=50&offset=0` | HTTP 200，按接收时间倒序的 `evidence` 列表和 `categories`、`risk_levels` 字典。每页 1–100 条 |
| `GET /api/evidence/{evidence_id}` | HTTP 200 返回证据记录 |
| `GET /api/evidence/{evidence_id}/image` | HTTP 200 返回原始 JPEG／PNG 字节和相应 Content-Type |
| `PATCH /api/evidence/{evidence_id}` | JSON 人工登记字段，允许部分更新。HTTP 200 返回保存后的证据 |
| `POST /api/events` | JSON 中传 `evidence_id` 及人工登记字段。首次返回 HTTP 201，重复提交同一登记内容返回 HTTP 200，均含原事件 `id`、`status`、`mode` 和 `event` |
| `GET /api/events` | 合并持久化证据事件与旧接口的进程内上传事件。证据事件含 `image_url`、`received_at`、`evidence_id`，初始 `status` 为 `pending_review` |
| `GET /api/events?after=0&limit=100` | 增量读取证据事件及最近旧图片上报。将响应的 `next_cursor` 和 `legacy_cursor` 分别作为下次请求的 `after` 和 `legacy_after`。`has_more` 为 `true` 时继续翻页 |

抓拍请求缺少标记头或跨源访问时返回 `403 capture_origin`。反向代理需保留浏览器访问的 `Host`。接入关闭或设备离线返回 `503`，图像过期或无有效图像返回 `409`，上游状态或图像响应无效返回 `502`，连接或读取超时返回 `504`。存储失败返回 `500`。

事件初次上报时校验原图。文件缺失或校验失败返回 `409 evidence_image_invalid`。非法业务字段返回 `400`，未知证据返回 `404`。已上报证据编辑、同证据用不同登记内容再次上报返回 `409`。完全相同内容的重试保留同一个事件编号和原始登记。

证据库不可读时，事件接口仍返回当前可读取的旧图片上报，并附带 `evidence_error: "storage_error"`。增量请求的证据游标保持原位，恢复后继续读取。界面中的事件时间统一显示为上海时间，原图接收时间保留显式 UTC 标记。

抓拍记录示例字段包括 `evidence_id`、`robot_id`、`source_type`、`source_topic`、`capture_requested_at`、`received_at`、`source_capture_time`、`mime_type`、`file_size`、`sha256`、`file_path`、`image_url` 和 `status`。当 `ROBOT_SOURCE=mock` 时，`source_type` 为 `mock_robot`，页面明确显示 Mock 来源。

上报证据事件：

```json
{
  "evidence_id": "EV-0123456789ABCDEF0123456789ABCDEF",
  "mission_id": "MISSION-026",
  "inspection_point_id": "P02-LIN",
  "category": "lining_crack",
  "description": "右侧衬砌边墙发现疑似裂纹，待现场复核。",
  "risk_level": "medium",
  "reported_by": "值班员"
}
```

巡检点位、异常类别、异常描述和初步风险等级为上报必填项。点位输入框可选择现有总览的点位参考，也可填写现场点位编号。任务编号和上报人员可选。类别包括衬砌裂缝、渗漏水、衬砌破损、路面障碍物、消防设施异常、照明设施异常、疏散通道异常、环境异常、设备温度异常、电气异常、仪表读数异常、机柜指示灯异常和其他异常。风险选项为未评估、低、中、高。

`send_image.py` 仍可向同一接口提交 `image` data URL 及 `source/location/title`。旧协议响应和进程内最近 20 条记录的保留规则继续适用。

## Mock 和浏览器验收

终端一运行 `python3 tests/mock_robot.py --port 18765 --scenario jpeg`，终端二启动中台：

```bash
ROBOT_ENABLED=true ROBOT_ID=MOCK-TRON1 ROBOT_SOURCE=mock \
ROBOT_BASE_URL=http://127.0.0.1:18765 EVIDENCE_DATA_DIR=./data/evidence/mock \
python3 server.py
```

页面上可从「现场抓拍」打开居中的证据面板。保存登记后检查事件总数，确认上报后核对新增事件及详情中的原图。将 Mock 场景换成 `png`、`capture-stale`、`capture-invalid` 或 `capture-too-large` 可复验对应分支。

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -v
xvfb-run -a electron --disable-gpu tests/robot_camera_browser.cjs
```

Python 自动化测试包含 23 项。覆盖视频回归、原图字节、同秒并发抓拍、请求来源、过期、异常图像、原图校验、存储故障隔离、增量游标、并发去重和旧客户端兼容。Electron 38.3.0 中的 Chromium 验收覆盖断线后的新帧等待、双席位增量同步、事件时区、草稿和工单流程。

仓库没有独立的构建、Lint 或类型检查配置。本次完成 Python 编译、JavaScript 语法检查、改动脚本的 ESLint 检查、四个应用 Python 文件的 mypy 检查和 `git diff --check`。

## TRON1 实机步骤

1. 在中台开发机请求 V0.1 的 `/api/status`。直连地址为 `http://10.192.1.2:8765/api/status`，经 SSH 时使用本地转发端口。确认 ROS 话题、`fresh` 和有效 `age_s`。
2. 设置 `ROBOT_ENABLED=true`、`ROBOT_SOURCE=robot`、实际机器人编号和 `ROBOT_BASE_URL`。打开指挥中心或巡检任务中心，确认「实时接入」有现场画面。
3. 点击「现场抓拍」。核对原图、证据编号、UTC 接收时间和 `source_capture_time=null`。用 `sha256sum` 对照证据记录与中台原图的校验值。在同一证据上先保存草稿，确认没有新增事件。
4. 人工选择现场点位、类别、描述及初步风险后上报。核对事件编号、待研判状态、指挥中心统计和详情原图。用同样请求复验幂等性。重启中台后用证据编号重新查询。
5. 在现场许可下临时停止开发机的转发连接，复验抓拍失败反馈和原有证据仍可查询。恢复连接后复验抓拍。保留测试证据编号和事件编号。

本次从开发环境直连 `10.192.1.2:8765` 的只读状态探测超时，真实中台抓拍和 SSH 转发待现场验收。

## V0.4 视觉分析接口边界

推理模块可按证据编号调用 `EvidenceStore.read_image(evidence_id)`，或者通过同源 `GET /api/evidence/{evidence_id}/image` 读取带完整性校验的原始字节。调用前可用元数据核对 `source_type`、`mime_type` 和 `sha256`。建议把推理记录独立于人工登记保存，允许同一证据按模型及版本复跑，并由人工确认后流入事件中心。

检测记录建议包含 `evidence_id`、`model_name`、`model_version`、`analyzed_at`、`findings` 和 `review_status`。`findings` 的每项可包含 `category`、`confidence` 和原图像素坐标 `bbox_xyxy`。人工复核状态可采用 `pending`、`confirmed` 和 `rejected`。V0.3 的证据及事件接口保存实际人工登记结果，供该接口后续关联。
