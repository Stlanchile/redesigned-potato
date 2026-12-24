# 独立看板接入与回切

前端团队可以单独构建[示例页面](external-dashboard/)，通过同源会话读写任务、工单和站内通知，并独立查看[实时传感与复核](telemetry.md)。新团队可从[三种启动方式与操作步骤](work-orders-inbox.md)开始。下文说明部署路径、登录、回跳和旧链接兼容。

后端使用 HTTP V0.11.2 和 SSE v1，见 [OpenAPI](../contracts/openapi.json)。示例用浏览器原生 API。独立办公无需 SDK、旧看板、React、Live、相机或模型服务。双入口演练需构建原 React 工作台。

## 从空白工作树联调

按[开发指南](development.md)准备独立工作树、Python 3.11 虚拟环境和锁定依赖。示例只需 Node 26.2.0 标准库。下面两个终端均从本工作树根目录运行，使用同一台机器上的空闲回环端口。

**终端一**启动外置模式。启动器检查子进程、健康响应、能力声明、认证模式和登录页。此时 `http://127.0.0.1:8893/api/health` 应返回 200，直连 `8893` 的 `/` 和 `/index.html` 应返回 JSON 404。

```bash
.venv/bin/python -m scripts.isolated_dev backend \
  --port 8893 --auth session --dashboard-mode external
```

**终端二**独立构建并启动开发代理。也可以把 `docs/external-dashboard/` 整个复制到空目录，在其父目录运行 `node external-dashboard/build.mjs` 和对应的 `proxy.mjs` 命令。构建输出始终位于当前目录的 `data/development/dashboard/`。

```bash
node docs/external-dashboard/build.mjs
node docs/external-dashboard/proxy.mjs --port 5193 --backend http://127.0.0.1:8893
```

1. 用独立浏览器配置打开 [http://127.0.0.1:5193/](http://127.0.0.1:5193/)。可用 `python3.11 -m scripts.isolated_dev browser --port 5193 --executable chromium`。Cookie 在同一主机的不同端口间共享，请勿混用工作树的浏览器配置。
2. 点击“登录操作席”。只在本机读取后端工作树 `data/development/session` 第二行的开发密码，第一行是会话密钥。凭据只填入登录表单，勿写入 URL、日志、代码或浏览器存储。
3. 登录后，示例读取 `/api/runtime/capabilities`、`/api/missions/catalog?mode=exercise` 和 `/api/missions`。选择目录目标，填写任务名称，点击“创建任务”。标题和点位来自业务响应，详情地址包含服务端返回的 `mission_id`。
4. 刷新页面，核对编号、版本、目标和要求。详情取自 `GET /api/missions/{id}`。已结束任务可查看 `GET /api/missions/{id}/report` 的归档快照。示例不执行设备指令、任务激活或结束。

端口冲突时更换对应的监听端口、代理目标和浏览器入口。代理只接受显式的 `http://127.0.0.1:端口`，启动前读取能力声明并拒绝重定向及非 `session` 后端。代理在启动时载入[构建清单](external-dashboard/build.mjs)中的静态文件，更新页面后重新构建并重启代理。

## 同源入口和路径归属

| 浏览器路径 | 处理方与约束 |
|---|---|
| `/`、`/index.html` | 外部站点返回自己的 HTML，包括登录回跳及旧链接。 |
| `/dashboard-assets/` 内的样式、入口、工单、回执、传感、复核和演练取证模块 | 仅放行[构建清单](external-dashboard/build.mjs)列出的文件。换成正式产物时同步更新[代理白名单](external-dashboard/nginx.conf)。 |
| `/api/`、`/auth/` | 路径、查询、请求体和响应由 Python 处理。未知 API 保留原始 404 与 JSON。 |
| `/swarm.html`、`/swarm-assets/` | Python 优先使用 `frontend/dist/swarm.html` 和构建的 JS、CSS。缺少入口时沿用根目录经典页。 |
| `/assets/` 下的共享文件 | 只转发 `swarm.js`、`swarm.css`、`swarm-replay.js`、`robot-camera.js`、`robot-camera.css`、`inspection-evidence.js`、`inspection-evidence.css`。 |
| `/assets/demo-evidence/` | 只转发 `cabinet-before.jpg`、`cabinet-after.jpg`、`patrol-jk-launch.jpg`、`spatial-grate.jpg`。最后一张由 Python 映射到 `roadwatch_evaluation/fixtures/grate.jpg`。 |

不要把仓库根目录作为站点根目录，也不要把整个 `assets/` 暴露给浏览器。旧任务演示、调度、巡检任务和知识库专用脚本、样式、场景照片在外置模式下均返回 404。缺失文件和未知路径保持错误状态，禁止用 SPA 首页兜底。

需要 React 工作台时，在后端工作树另行执行 `npm --prefix frontend run build`，然后从前端入口打开 [/swarm.html?mode=replay](http://127.0.0.1:5193/swarm.html?mode=replay)。没有构建时可用经典回放。后端启动和独立页面构建均不依赖此步骤。

### 使用 Nginx 替代开发代理

[完整配置](external-dashboard/nginx.conf)是前台运行的回环示例。先停止占用 5193 的 Node 代理，保留构建产物和 Python 后端。以下命令从产物所在的工作目录执行。Nginx 的前缀是 `data/development/`，站点根是该目录中的 `dashboard/`。改变端口时同步修改 `listen`、Host 校验、`proxy_pass` 和预检目标。

```bash
node docs/external-dashboard/proxy.mjs --check-session --backend http://127.0.0.1:8893 &&
nginx -t -e stderr -p "$PWD/data/development/" -c "$PWD/docs/external-dashboard/nginx.conf" &&
nginx -e stderr -p "$PWD/data/development/" -c "$PWD/docs/external-dashboard/nginx.conf"
```

会话模式由启动前的预检确认。后端切换认证模式或地址前先停止代理，重新核对后再启动。两种示例都只用于本机联调。`local_trusted` 校验实际监听端口、浏览器来源与直连条件，只在本机直接访问 Python 时使用。

- 保留浏览器 Host（含端口）、Origin、Cookie、`Sec-Fetch-Site` 和 `X-RoadWatch-Capture`。透传 Set-Cookie、Location、状态码、`X-Request-ID`、`X-RoadWatch-Error-Code`、`X-RoadWatch-Recovery`。代理不跟随登录跳转，不重写来源，不注入操作员令牌或跨域许可。
- 开发启动器为回环 HTTP 使用非 Secure 会话。HTTPS 环境须保留 `security.secure_cookie=true` 和 HTTPS Origin。后端检查来源协议与 Host，Cookie 仍为 HttpOnly、SameSite=Strict、Path=/。不要直接将本地配置用于公网。
- SSE 和相机响应关闭代理缓冲、压缩及缓存，客户端退出时释放上游。保留 `Last-Event-ID`、查询游标和帧头。SSE 空行分隔记录，`: heartbeat` 注释不推进序号。重连使用最后完整处理的原始事件编号，非空 `Last-Event-ID` 优先于 `after`。相机按下文的二进制协议读取。

## 登录与旧链接

浏览器从同源 `/auth/login?next=missions` 登录。原表单 POST 成功后返回 303 和 Set-Cookie，只有精确的 `next=missions` 才回到 `/index.html#tunnel`。默认目标保持 `/swarm.html?mode=live`。登录成功不代表 Live 接单就绪。没有任意回跳 URL，登录过期后如需返回特定记录，请在登录后重新打开原链接。

片段只由[浏览器模块](external-dashboard/app.mjs)解析。示例使用 `history.replaceState` 转为站内链接。

| 兼容入口 | 示例站内路由 |
|---|---|
| `/index.html#tunnel` | `/#/missions` |
| `/index.html?mission=<id>#tunnel` | `/#/missions/<id>` |
| `/index.html?mission=<id>&view=report#tunnel` | `/#/missions/<id>/report` |
| `/index.html#event/<id>` | `/#/events/<id>` |

任务编号为 `MIS-` 加 32 位小写十六进制。事件编号兼容 `EVT-26002` 这类五位数字样例、`EVT-API-` 加 12 位大写十六进制，以及旧页面生成的八位大写三十六进制时间戳和三位后缀。事件页保留编号，持久事件可点击“定位事件主单”。已有主单直接打开详情，尚未出单先展示会话和当前阶段。确认前不会启动研判。缺失、重复、多余参数，未知视图或非法编号进入 `/#/invalid`，不请求业务数据或外部 URL。

## 工单、消息和传感入口

| 站内地址 | 页面行为 |
|---|---|
| `/#/work-orders`、`/#/work-orders/<order_id>` | 查询和创建，查看办理条件、版本及回执。工单详情可新建补充协作单 |
| `/#/work-orders?incident_id=<event_id>` | 核实持久事件和原会话，唯一主单自动定位。用 `related_incident_id` 查看关联协作单 |
| `/#/work-orders?mission_id=<mission_id>` | 从任务详情反查同一任务的工单 |
| `/#/notifications`、`/#/notifications/<notification_id>` | 查看未读、待办及历史事实，发布普通通知，显式标读 |
| `/#/notifications?order_id=<order_id>` | 查看工单相关消息。任务维度用 `mission_id` |
| `/#/telemetry`、`/#/telemetry?alert_id=<alert_id>` | 查看各通道状态、近期曲线和传感待复核。独立计数、核查回执及明确关联任务事件。合成演练可分步人工取证 |
| `/swarm.html?mode=live&session=<sid>` | 原工作台处理补证、复核、重新研判及查看会话报告 |

[页面控制](external-dashboard/dispatch.mjs)负责刷新、过期筛选和核查入口，[输入表单](external-dashboard/dispatch-forms.mjs)按现行可办理动作收集说明、证据和确认。[回执校验](external-dashboard/receipts.mjs)演示无损序号、原文重放和连续原始 SSE 核查。未确认写入暂存于本标签页，勿将工单或凭据放入 localStorage。登录失效时同标签重新登录，再打开中心查看待核查项。

## 三条数据规则

1. **受管事件和照片从任务详情读取。** 使用 `GET /api/missions/{id}` 的 `incidents` 和 `evidence`，按授权读取返回的 `image_url`。公共 `GET /api/events` 和旧 `GET /api/evidence` 列表排除受管记录，不能用于全量统计。自由文本中的同名任务编号不构成关联。
2. **事件上报有两种语义。** `POST /api/events` 直接传 `image` 数据 URL 创建演示事件，进程内只保留最近 20 条，重复发送会新增记录。传 `evidence_id` 和登记内容用于普通证据上报，首次 201，同证据同内容重试 200，内容冲突 409。受管任务走任务接口。增量读取从 `?after=0&limit=100` 开始，把 `next_cursor` 和非空 `legacy_cursor` 分别作为下一次的 `after` 和 `legacy_after`，按事件 ID 去重，`has_more` 为真时继续。只有持久记录受 limit 限制。遇到 `evidence_error` 保持证据游标，恢复后续读。`/api/charts` 仅保存进程内图表覆盖值和版本，不能作为真实巡检统计。
3. **相机帧和任务写入按各自协议处理。** `GET /api/robots/{robot_id}/stream` 返回二进制。每帧先读 5 字节，首字节为类型，后 4 字节为大端无符号长度。0 且长度 0 是心跳，1、2 分别是 JPEG、PNG，非空负载上限 32 MiB。一次网络读取可能只得到半个帧头或包含多帧。普通 `POST /api/robots/{robot_id}/capture` 用空正文。任务 `POST /api/missions/{id}/captures` 发 JSON，含 `target_id`，事件补拍另含 `event_id`。两者均须 `X-RoadWatch-Capture: 1`。所有任务写入还要带唯一 `action_id` 和整数 `expected_revision`，创建为 0，后续使用最新版本。结果不明先回读核实，确认重试时保留原编号和完整原文。

详见[任务契约](missions-v0.9.3.md)、[证据协议](inspection-evidence-v0.3.md)和[错误恢复指南](api-integration.md)。

## 排障与回退

| 现象 | 核对方法 |
|---|---|
| 403 | `AUTH_REQUIRED` 重新登录。`ORIGIN_REJECTED` 核对来源协议、主机和端口，避免混用 localhost 和 127.0.0.1。`CAPTURE_HEADER_REQUIRED` 检查抓拍头。 |
| 404 | 先看请求是否误发至后端首页。检查构建产物、静态清单、编号、登录状态和任务是否已结束。受保护的证据可能隐藏存在性。 |
| 409 | `REVISION_CONFLICT` 回读最新详情，重新核对操作。`ACTION_ID_CONFLICT` 检查原始请求和回执，不要用旧编号发送不同内容。 |
| 502、超时或流停顿 | 核对后端监听、代理目标、缓冲及连接空闲超时。先读 `/api/health` 和能力声明。写入连接中断时先查结果，禁止自动补发。 |

排障只记录状态、错误与恢复码和脱敏请求编号，不记录口令、Cookie、令牌、原始请求或证据。

1. 停止新写入，等在途请求结束。先在代理终端按 Ctrl+C，再停止后端启动器，等待端口和锁释放。保留本工作树 `data/development/` 整体，勿清库、删除锁文件或让两个实例共用写入目录。
2. 如果精简副本没有旧资源，先恢复同版本的旧首页和专用文件。启动默认模式，无需迁移业务数据。

   ```bash
   .venv/bin/python -m scripts.isolated_dev backend --port 8893 --auth session
   ```
3. 从 [旧看板登录入口](http://127.0.0.1:8893/auth/login?next=missions) 重新登录，按原任务编号回读，检查 `/swarm.html?mode=replay`。启动器使用同一 `data/development/evidence/evidence.sqlite3` 保存任务和证据关系，原图、知识库和既有检查点留在各自的数据目录。重启会丢失服务端会话、演示图片缓存和图表覆盖值。浏览器本地存储按来源隔离，不随端口切换迁移。

直接启动 `server.py` 时，可在 TOML 的 `[server]` 设置 `dashboard_mode`，或使用 `ROADWATCH_SERVER_DASHBOARD_MODE`。只接受 `bundled`（默认）和 `external`，改动后重启 Python。隔离启动器清理宿主环境，仅通过 `backend --dashboard-mode` 选择。原有 `mock` 与 `dev` 仍运行仓库前端。

## 交接边界

可在锁定依赖已安装的独立工作树复验以下专项。预先按开发指南设置 `ELECTRON_ARCHIVE`，使用独立浏览器配置。最后执行开发指南中的组合检查。

```bash
PYTHONPATH=.:tests .venv/bin/python -m unittest -v test_external_dashboard test_isolated_dev
node --test tests/external-dashboard.test.mjs tests/dispatch-receipts.test.mjs
npm --prefix frontend run build
scripts/test-electron.sh external-dashboard
scripts/test-electron.sh work-orders
```

旧页面的演示事件、模拟工单、已读记录、调度、示意地图和统计继续留在原浏览器。新中心不导入这些记录。已有 Swarm、知识、任务报告和空间回放沿用原接口。V0.11.1 新增工单和通知 10 项操作，V0.11.2 新增传感和复核 4 项，共 76 项 HTTP 操作。SDK 0.10.8 保持 14 项映射。全量巡检统计、通用附件管理和地图编辑未包含在本次接口内。换成团队实际页面后需重新验证登录、深链、错误恢复和流式连接。
