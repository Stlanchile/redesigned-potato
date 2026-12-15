# RoadWatch V0.9.3 巡检任务与运行历史

## 单机试用

使用 Python 3.11 或更高版本。在仅供操作员使用的本机上运行以下命令。示例关闭模型和相机，使用独立的演练数据目录。

```bash
export ROADWATCH_PROFILE=development
export ROADWATCH_SECURITY_MODE=local_trusted
export ROADWATCH_SWARM_ENABLED=false
export ROADWATCH_ROBOT_ENABLED=false
export ROADWATCH_EVIDENCE_DATA_DIR=data/mission-trial/evidence
export ROADWATCH_STORAGE_SWARM_DIR=data/mission-trial/swarm
export ROADWATCH_RAG_DB_PATH=data/mission-trial/knowledge.sqlite3
.venv/bin/python -m roadwatch_config check
.venv/bin/python server.py --host 127.0.0.1 --port 8765
```

打开 [巡检任务中心](http://127.0.0.1:8765/index.html#tunnel)，或在同一台机器的另一终端检查目录是否可读。

```bash
curl --fail -H 'Origin: http://127.0.0.1:8765' 'http://127.0.0.1:8765/api/missions/catalog?mode=exercise'
```

1. 选择「新建任务」，填写名称，选择演练或现场，勾选巡检点或设施并确认每项要求。计划可编辑或取消。启动任务后计划总数锁定。
2. 选择目标，核对观察时间，填写结果和说明。记录一次即计入覆盖。重复观察和更正保留原始记录。计划外观察单列。需要照片时，使用关联当前目标的「任务抓拍」。独立证据上报和页面下方的路线演示、统计、三维样例均不进入任务。
3. 只有演练任务可以使用 Mock 相机。现场任务只接受真实机器人来源，并排除目录内标为演示的设施。上报异常须选用该观察的已校验照片。上报后可单独启动 Swarm，每起事件复用自己的会话。启动前按[部署说明](deployment.md)构建前端并配置 Live。需要补拍时，在该会话中使用「任务补拍」并提交回执。
4. 展开「目标历史与原图对照」，选择本次观察、照片和历史照片。对照显示原图标识、来源、采集与接收时间。相同内容、原图缺失和校验失败分别提示。未知采集时间保留为空。
5. 结束任务时如有漏检，须填写原因。报告永久保留生成时的覆盖、原图摘要、漏检清单、工单版本、验收、报告与复检引用，后续状态见「关联事件与当前工单」。结束任务后可以继续处理原工单。工单验收只记录人工操作，现场隐患消除始终标为未核实。
6. 下次规划时展开「带入待复检要求」，选中要求后会自动勾选原目标。复检任务必须在原任务结束后创建，使用同一模式和目录。记录同一目标的新观察，选取它并填入人工复核结论后，原要求才移出待办列表。

## HTTP 契约

全部任务接口使用共享授权操作席。浏览器可使用仅限独占回环的 `local_trusted`，或登录 `/auth/login?next=missions` 使用 `session`。程序客户端在 `token` 模式传递 `Authorization: Bearer <token>`。禁止将令牌写入页面或 URL。写入遵循现有同源检查。未配置操作席的默认演示环境只提供原有演示功能。

下表省略 `/api/missions` 前缀。写入使用 JSON 对象，上限 64 KiB。每次操作均提供独立 `action_id` 和整数 `expected_revision`。创建时版本为 0，此后取最新响应中的 `revision`。相同请求重试得到原始回执，复用编号更改内容或提交过期版本返回 409。操作员、任务编号、登记时间与版本由服务端确定。

任务中心收到写入回执后，如果刷新失败，请点击“刷新任务”。页面会按回执中的任务编号重新读取记录，避免重复提交。切换统计周期或地图区域时，页面会保留当前任务的未提交内容。离开巡检页面前请保存草稿。

| 方法 | 路径 | 输入或返回 |
|---|---|---|
| GET | 根路径 | `missions`，含状态与覆盖 |
| GET | `/catalog?mode=exercise` | 目录版本、目标、异常类别及风险等级。现场使用 `field` |
| POST | 根路径 | `title`、`mode`、有序 `targets`，可选 `follow_up_ids` |
| GET | `/{id}` | 当前计划、观察、更正、照片、事件、会话、工单与关联复检 |
| POST | `/{id}/actions` | `action` 为 `edit`、`activate`、`cancel` 或 `close`。编辑提交完整目标和可选标题、复检选择。存在漏检时结束须传 `reason` |
| POST | `/{id}/captures` | 请求头 `X-RoadWatch-Capture: 1`，正文传 `target_id`。事件补拍另传 `event_id`，只能用于该事件 |
| POST | `/{id}/observations` | `target_id`、带时区的 `observed_at`、`note`、`result` 为 `normal` 或 `abnormal`。异常须传 `category`。可选 `evidence_ids` 和被更正的 `supersedes` |
| POST | `/{id}/incidents` | `observation_id`、`evidence_id`、可选 `risk_level`。使用返回的 `event_id` 作为独立 Swarm 创建请求的 `incident_id` |
| GET | `/{id}/history` | `target_id`、可选 `observation_id` 和 `offset`。每页 50 条。对照另传 `current_evidence_id` 与该页的 `previous_evidence_id` |
| GET | `/{id}/report` | 原始 `snapshot` 与规范化 JSON 的 `sha256` |
| GET | `/follow-ups` | 尚未人工复核的要求及后续任务关联 |
| POST | `/follow-ups` | 传后续任务 `mission_id`、该任务预期版本、`follow_up_id`。使用 `associate` 关联计划，或 `review` 另传有效的 `observation_id` 和 `outcome` |

创建任务的最小请求示例

```json
{
  "action_id": "example-plan-01",
  "expected_revision": 0,
  "title": "入口日巡",
  "mode": "exercise",
  "targets": [{"target_id": "P01", "requirement": "核对外观并登记观察"}]
}
```

## 时间、权限与引用

- 任务关联只认关系表。旧照片中的同名自由文本继续可读，升级不自动归属。任务照片在首次写入时就与目标一起提交。旧证据列表及两类事件流在 SQL 分页前排除任务记录，浏览器本地事件缓存不接收它们。直接读取任务照片或原图须有授权，旧登记和上报接口不能更改它们。已启用操作席的现场相机帧、视频流及独立抓拍也需认证。
- 运行历史按目标原始编号、目录版本和演练或现场模式精确匹配。以所选观察的 UTC 时间为截止点，默认选择最新有效观察。操作员可分页查看更早的记录。查询同时检查观察时间和登记时间，更正只在登记后生效。没有观察时，操作员查询使用当前时间。原图读取核对文件大小和 SHA-256。
- 30 天窗口包含起止时刻。同一具体异常类别涉及至少两个任务时显示重复出现。当前任务只计选中观察，其他任务按有效观察逐条计数，同一观察的多张照片只计一次。日期按 UTC 去重。历史每页 50 条，复发统计独立于分页。正常观察和 `other` 的 `recurrence` 为 `null`。照明设施与机柜指示灯、环境与设备温度分别统计。次数无法证明恶化、因果、设备现状或工程处置依据。
- 当前事件的 Sense 只接受 Analysis 通过 `evidence_request` 发出的 `{"operation":"mission.history"}`。服务端复核会话、事件、照片、目标和来源。摘要最多含 12 条历史观察分类和日期、重复统计、工单及复检指示。工单按事件日志截止时间读取，超过核查上限且无法确认时保留未知。结果仅存入 `operational_result`，不进入当前观察、传感融合或知识引用。旧会话保留 `incident.history`，该查询排除任务事件。
- `privacy.allow_operational_history` 默认为 `false`。只有显式开启 `ROADWATCH_PRIVACY_ALLOW_OPERATIONAL_HISTORY=true` 且 `model.trusted_base_url` 与当前 `model.base_url` 匹配时，才向模型发送受限结构化历史摘要。每次发送和重试都重新投影，包含恢复后的调用。历史原图、笔记、其他会话消息及历史业务编号不进入摘要。原有图像、知识版本、向量服务授权和人工审批仍独立生效。知识检索使用本地 FTS5，RRF 仅用于离线评测。
- 空间和传感引用来自会话创建时固定的版本。空间文件被替换或缺失时不可用。历史传感读数用事件编号、批次摘要和读数编号联合标识。仅对照相同设施、来源、量测和单位的有效读数，保留时间、来源和不确定度。

## 升级、备份与回退

新增巡检类别无需迁移，旧记录保持原值。旧程序可能无法读取新分类，回退须整体恢复同一时间点的代码和数据。

1. 记录当前代码版本、配置和实际存储路径。暂停提交，等待正在运行的操作结束，停止服务以及导入、审核等所有写入进程。
2. 在同一停写窗口复制完整的 `evidence.data_dir`、`storage.swarm_dir`、`rag.db_path` 所在知识库及其资料原件、`spatial.dataset_path` 指向的导出与配套文件。包括 SQLite 配套日志、证据原图、传感原始批次及索引、`operations.sqlite3` 与 `checkpoints.sqlite3`。保留权限及路径映射，私密配置单独受控保管。
3. 在隔离副本上核对文件摘要与 SQLite 完整性，先使用新版本打开副本。证据库按需建表，新增表带 `_v1` 后缀。核对旧事件、原图、待审批中断、固定引用及新建任务。不改写旧检查点，不自动迁移旧标签。
4. 升级失败时先停写并保存新版数据，再将旧代码与同一时间点的升级前备份整体恢复到独立路径。旧版缺少受管数据访问保护，严禁直接连接已写入任务记录的新版库。回退后的旧库不含升级后新增记录，须另行核对。

## 验证

```bash
.venv/bin/python -m unittest discover -s tests
.venv/bin/python -m roadwatch_evaluation run
.venv/bin/python -m roadwatch_evaluation run --suite missions
PYTHONPATH=. .venv/bin/python tests/spatial_recovery.py
node --test tests/*.mjs
npm --prefix frontend run build
export PYTHON="$PWD/.venv/bin/python"
for suite in swarm swarm_live robot_camera missions; do
  xvfb-run -a -s '-screen 0 2200x1300x24' electron --disable-gpu "tests/${suite}_browser.cjs"
done
```

默认离线评测包括 `missions` v1 的 25 个固定场景，记录覆盖准确率、关联完整性、历史范围违规、历史传输违规和复检正确率。恢复脚本从 V0.8.3、V0.8.4、V0.9.0、V0.9.1 和 V0.9.2 创建隔离数据并恢复同一会话。浏览器使用 Mock 摄像头和注入模型，验证桌面、390 和 320 像素布局。真实设备、商业模型、专业文档验证、自主移动及设施控制均未纳入本版验收。
