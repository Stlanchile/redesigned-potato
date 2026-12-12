# RoadWatch V0.9.2 专业知识库

操作席在「维护知识库」核对提取结果、查看版本历史、报告冲突并审核经验。管理员通过本机 CLI 导入、核验、发布、撤回和管理传输权限。下方的浏览器演练区只读写本机数据。Replay 保持离线演练模式。

本地检索需要带 FTS5 的 SQLite。以下命令从仓库根目录执行，使用已安装 `requirements-swarm.txt` 的 Python 3.11 虚拟环境。可用 `. .venv/bin/activate` 激活。首次试用请按 [README 的临时目录示例](../README.md#维护知识库) 操作。

## 升级前备份和恢复

1. 查明当前配置中的 `rag.db_path`、`evidence.data_dir`、`storage.swarm_dir`、空间数据和传感批次路径。停掉服务及所有管理、索引进程，确认写入已停止。保存对应的代码版本、配置和依赖清单，凭据由原有密钥管理方式保管。
2. 在受限目录做同一时间点的完整快照。知识库连同同名 `-wal`、`-shm`、`-journal`（如有）和 `.originals/` 一并保存。复制完整证据目录、Swarm 业务库、检查点、地图和已绑定的传感记录，保留文件名、目录关系及权限。校对文件数、SHA-256 和可读性，保留一份只读备份。知识库和会话中都有摘录，全部按私有数据管理。
3. 从备份恢复到新的隔离目录。下面假定副本位于 `$COPY/rag/knowledge.sqlite3`，另有 `evidence` 和 `swarm` 子目录。在隔离配置中关闭设备和外部服务，核对其余引用均指向副本。先盘点，再迁移。除 `migrate --dry-run` 外，RAG CLI 打开数据库时会初始化或迁移，勿指向原库。

```bash
export ROADWATCH_RAG_DB_PATH="${COPY:?请先设置副本根目录}/rag/knowledge.sqlite3"
export ROADWATCH_EVIDENCE_DATA_DIR="$COPY/evidence"
export ROADWATCH_STORAGE_SWARM_DIR="$COPY/swarm"
test -f "$ROADWATCH_RAG_DB_PATH" || exit 1
python -m roadwatch_rag migrate --dry-run
python -m roadwatch_rag migrate
python -m roadwatch_rag index
python -m roadwatch_config check
python -m roadwatch_diagnostics knowledge
```

4. 检查 `version=2`、原有 `documents` 和 `embeddings` 数量、`lifecycle`、`conflicts`、`integrity_failures`、`lexical_synchronized` 和已发布工程依据数 `guidance`。`ready` 表示本地可检索性，演练库也可能就绪。没有合格工程依据时现场研判须转人工。`vector_synchronized` 仅针对已配置端点和模型，缺失不影响本地检索。核对历史引用、经验编号、工单、原图和会话恢复，再运行一次迁移确认无重复记录。`knowledge` 诊断只在本地执行，`all` 会调用外部服务，需要另行授权。
5. 生产切换需另行授权。若演练或切换失败，停止写入，单独保留失败现场，使用匹配的旧版程序和升级前整套备份恢复到新的空目录。重新核对摘要、文件权限、SQLite 完整性和历史会话后切换路径。不可将新旧业务库、检查点和原件混用。若切换后已有新业务，须先核对差异并安排人工对账，避免丢失已提交操作。

迁移是增量的。原 `documents` 和 `embeddings` 保留，旧工程记录登记为待重新审核的草稿，原有审核经验仍是先例。没有旧原件时摘要只覆盖旧库存储的正文。`文档@版号#1` 仍指旧标题和完整正文，新分段使用 `#s1`、`#s2` 等。SSE v1、旧会话消息和检查点继续按原契约读取。只有新建现场会话启用新版逐项核验。

## 登记和审核

以下 `sample.json` 仅用于独立演练库。`fixture` 明确标记合成来源。实际登记时使用获准的资料和真实的来源说明，未知字段留空为 `null`，不要推测标准编号、日期或技术指标。

```json
{
  "document_id": "ENG-EXAMPLE",
  "version": 1,
  "category": "inspection",
  "title": "演练设备图像核对",
  "source": "内部合成样本 A",
  "identifier": null,
  "edition": "演练版",
  "publisher": null,
  "published": null,
  "effective_from": null,
  "effective_until": null,
  "authority": "演练编写组",
  "scope": {"asset_ids": ["P04-CAB"]},
  "fixture": true,
  "retain": false,
  "body": "## 标识\n演练图像包含设备标识和记录时间。"
}
```

```bash
python -m roadwatch_rag import sample.json --actor 登记员
python -m roadwatch_rag inspect ENG-EXAMPLE@1
python -m roadwatch_rag submit ENG-EXAMPLE@1 --actor 登记员 --reason 已对照演练原文
```

- 必填元数据为 `document_id`（`ENG-` 前缀）、正整数 `version`、`category`、`title` 和 `source`。`edition` 是来源版次，`version` 是内部修订号。`source` 填可核查的出处，避免放入私有路径和凭据。相同输入重复导入返回原版本，正文、原件或元数据变动须用新版本。弃用命令 `import-reviewed` 仅登记待审资料。
- UTF-8 的 `.md`、`.markdown`、`.txt` 或有文字层的 `.pdf` 可用 `python -m roadwatch_rag import manual.pdf --metadata metadata.json --actor 登记员`。元数据文件省去 `body`。JSON 也可拆分元数据，禁止重复字段。上限为 16 MiB、200 万字符、500 页 PDF、1 万段。
- 仅在有留存权时设置 `retain=true`。原始字节以 SHA-256 命名，保存在数据库旁的 `<库文件名>.originals/`，目录和文件仅限所有者访问。原件不提供静态下载。关闭留存仍会保存提取文本及摘要，导入前也需确认文本使用权限。
- 文字层用 [pypdf 7.3.1](https://pypdf.readthedocs.io/en/stable/user/extract-text.html) 提取。空页、无法识别的替代字符会使该版进入 `incomplete`，无法送审。扫描件须另行 OCR 或转录后登记新版本。**操作席必须逐页核对原件**，尤其是表格、公式、分栏、阅读顺序、页码和单位。可提取文字不代表提取完整。
- 按标题、条款、段落和页边界切分，每段最多 800 字符。页码从 1 起，偏移按提取正文的 Unicode 码点从 0 起，包含起点、排除终点。PDF 页间插入一个换页符。源文件、修订和每段均记录摘要。

操作席打开服务端资料列表，确认本版、摘要、来源及适用范围，翻页核对分段，在待审状态填写原因并通过或驳回。`draft → pending_review → approved → verified → released` 中的后两步由本机管理员分别完成。驳回状态 `rejected` 不参与检索。CLI 的 `--actor` 由本机操作者填写，权限依赖部署账户的文件系统访问控制。操作席使用服务端认证身份。审计记录含动作、操作者、时间、原因和版本摘要。

```bash
python -m roadwatch_rag verify ENG-EXAMPLE@1 --actor 核验员 --reason 已核对演练来源和适用范围
python -m roadwatch_rag release ENG-EXAMPLE@1 --actor 管理员 --reason 仅供演练
printf '%s\n' '{"asset_ids":["P04-CAB"]}' > context.json
python -m roadwatch_rag search 'P04-CAB 标识' --context context.json --demo
python -m roadwatch_rag resolve-citation 'ENG-EXAMPLE@1#s1'
```

核验人须确认来源真实性、专业资质、适用范围和有效期。`authority` 与 `scope` 缺失时可在 `verify` 增加 `--attestation checked.json`，仅补充经确认的未知字段，必要时为旧分类补充 `category`。核验后封存确认内容及摘要。已知字段须另建版本修正。生效起止日期使用 UTC 的 `YYYY-MM-DD`，含首尾两日，未知边界不做日期筛除。

| 分类 | 可用于现场研判的角色 |
|---|---|
| `standard`、`specification`、`manufacturer`、`inspection`、`sop`、`maintenance`、`emergency` | 已发布且有效、适用的标准、规范、厂商资料、检查准则、作业规程、维护程序或应急预案，可作为工程依据 |
| `asset` | 设备事实背景 |
| `case`、`experience` | 历史案例和经审核的复盘经验，仅供参考。经验经工单验收后提交，保留工单、证据与原始知识引用，同一事件工单重复提交返回原编号 |

## 冲突和撤回

操作席可报告相互矛盾的两个版本。发布同一文档的另一版却未指定替代关系时，系统记录冲突并拒绝发布。未解决前两个版本都被排除。管理员调查并记录处理依据。下例分别展示解决已登记冲突、用已核验新版替代旧版和撤回已发布版本，仅在满足相应条件时执行。

```bash
python -m roadwatch_rag resolve ENG-EXAMPLE@2 --other ENG-EXAMPLE@1 --actor 管理员 --reason 已完成两版差异核验
python -m roadwatch_rag release ENG-EXAMPLE@2 --supersedes ENG-EXAMPLE@1 --actor 管理员 --reason 新版接替旧版
python -m roadwatch_rag withdraw ENG-EXAMPLE@2 --actor 管理员 --reason 暂停使用并复核来源
```

发布、替代和撤回在同一事务内更新检索资格。替代版本必须在操作当天（UTC）有效。未生效或已过期的新版会被拒绝，旧版状态保持不变。待新版生效后须重新执行替代命令。已替代或撤回的版本不能支持新决策。历史报告始终展示原引用。模型报告矛盾时走人工复核，只有操作席和管理员能改变资料治理状态。

## 检索、传输与研判

本地 [SQLite FTS5 的 BM25](https://www.sqlite.org/fts5.html) 检索使用标题、章节、设备编号、中文双字和技术词，按 `rag.limit` 限制结果（默认 3 条）。先过滤发布状态、冲突、完整性、适用范围和同事件经验。`scope` 可明确声明 `{"all":true}`，或使用 `asset_ids`、`categories`、`locations`、`spatial_ids` 列表。多个维度须同时满足，每个维度至少匹配一项。模型输入的设备编号只能作为检索词。现场范围来自已校验的事件证据、巡检类别、登记设备，以及确实存在的绑定传感观测和已核对的空间关联。CLI 的 `--context` 仅用于本地核查。`--demo` 显式允许演练结果，生产配置仍排除演练资料。

`knowledge.search` 的 `knowledge_result` 契约 `"2"` 将原文快照 `excerpts` 和本次排名、适用理由 `matches` 分开。`no_match`、`no_corpus`、`insufficient_applicability`、`wrong_equipment`、`conflict`、`integrity_failure` 分别说明没有命中、没有可用资料、适用信息不足、设备或范围不符、冲突和完整性错误。索引不可用返回 `index_not_ready`，传输受限标记 `knowledge_transmission_denied`。受限摘录仍可由授权席位在本机核对。

**传输授权必须分用途、分版本办理。** 常规上传开关无法单独放行受管资料。按[配置参考](configuration.md)分别绑定 `ROADWATCH_MODEL_TRUSTED_BASE_URL` 与 `model.base_url`、`ROADWATCH_RAG_TRUSTED_BASE_URL` 与 `rag.embedding_base_url`。每次授权固定到当前受信端点和修订摘要。切换端点或版本后须重新授权。模型重试和复盘请求也核对引用及授权，只传必要摘录和有限字段。原件、来源路径和整份资料不作为知识附件发送。下列命令仅供已取得相应授权的管理员参考。

```bash
python -m roadwatch_rag permit ENG-EXAMPLE@1 --purpose model --actor 管理员 --reason 已获该模型端点使用许可
python -m roadwatch_rag permit ENG-EXAMPLE@1 --purpose embedding --actor 管理员 --reason 已获该索引端点使用许可
python -m roadwatch_rag index --vectors
python -m roadwatch_rag revoke ENG-EXAMPLE@1 --purpose embedding --actor 管理员 --reason 索引授权终止
python -m roadwatch_rag revoke ENG-EXAMPLE@1 --purpose model --actor 管理员 --reason 模型授权终止
```

复盘时只将方案版本、演练标记、风险等级和引用编号传给模型，完整研判文字和步骤保留在本地工单及报告中。旧会话的受管全文引用（`#1`）须与迁移原文一致，且原修订已核验、发布、适用并获当前端点授权。核对通过后只传该引用的编号和演练标记。

只有 `index --vectors` 会从知识 CLI 调用向量服务。按端点要求配置模型和凭据，详见 `.env.rag.example`。每批发送前核对授权和代次，全部成功后按端点和模型原子发布。普通 `index` 重建本地全文索引。向量索引过期或缺失不会扩大可用范围，现场检索不向向量服务发送查询。

新现场会话中，每条发现（观测或推断）、每个建议步骤和无需处置结论都需引用已提供的可用证据和适用工程依据。步骤限于现场复核、补充取证、核对记录、提交专业评估、人工复测。资料中的指令无权增加工具或越过人工审批。缺少依据、权限不足、风险或矛盾未解决时转人工复核。审批、验收时重查引用，失效返回 HTTP 409，仍可选择转人工复核。刷新、重连或重新研判均保留已有快照。点击「核对当前状态」可对照当前版本的撤回、替代和冲突状态。

## 受保护的 HTTP 接口

沿用[部署认证](deployment.md)。浏览器使用 `session` 先访问 `/auth/login`，专用本机可在 development 或 presentation 使用仅回环的 `local_trusted`，程序客户端可用 `token` 模式的 `Authorization: Bearer`。写入须符合现有同源检查。前缀为 `/api/knowledge`，`{rev}` 形如 `ENG-EXAMPLE@1`。POST 请求体上限为 4096 字节。

| 方法与路径 | 参数与结果 |
|---|---|
| `GET /documents` | 可选 `after`，每页最多 25 条，后续使用 `next_cursor` |
| `GET /documents/{rev}` | 可选 `offset`，每页 10 段，返回 `next_offset`、摘要、完整性、最近 100 条版本历史和未解冲突 |
| `POST /documents/{rev}/review` | `action` 为 `approve` 或 `reject`，附预览所得 `digest` 和 `reason`。竞争决定或版本变化返回 409 |
| `POST /documents/{rev}/conflict` | `other` 为另一版本，另附 `digest` 和 `reason` |
| `POST /search` | `query` 最长 600 字符，仅供席位查阅，未核对具体事件的适用范围 |
| `GET /lessons` 与 `POST /lessons/{id}/review` | `after` 分页获取待审经验，提交 `action` 审核。审核身份取自服务端 |

## 离线验收与边界

```bash
python -m roadwatch_evaluation run --suite knowledge
python -m roadwatch_evaluation run
PYTHONPATH=. python tests/spatial_recovery.py
```

1. **实现验证** 覆盖 Python、Node、生产构建和三个 Electron 套件，包含认证、并发审核、权限变更、桌面及 390 和 320 像素布局、模拟相机和断点恢复。恢复夹具来自 V0.8.3、V0.8.4、V0.9.0、V0.9.1。新版另测已提交检索后中断、换版再恢复，核对旧事件和原文。
2. **夹具评测** 保留原 107 项（其中传感 42、空间 24），增加 30 条正例、16 条负例或对抗查询、18 项治理和工作流。工程资料为合成测试输入。以相同的资格过滤、语料和查询比较 `3dd1524` 整文余弦算法、本地词法检索和 RRF 融合。向量使用离线词元哈希替代，阈值 0.40，RRF 常数 60。正例按版本计算 Recall@3 和 MRR@3，另核对命中章节、来源、摘要和偏移。基线的 `#1` 代表模拟的整篇文档排名。
3. **专业文档验证待开展** 需要获准的原件和有资质的审核人员判断提取准确性、真实性、适用性及引用是否实质支撑每项结论。引用校验只能证明记录与引用的一致性。
4. **真实端点和现场验证待开展** 模型、向量服务和现场设备各自需要独立授权。离线得分不能推断真实检索质量、模型质量或现场可靠性。

本次离线比较的 Recall@3 / MRR@3 为整文基线 0.450 / 0.500、本地词法 1.000 / 1.000、融合 1.000 / 1.000。融合未达到任一指标至少提升 0.02 且另一指标与治理检查不退化的门槛，因此仅保留评测实现。46 条查询适用性标签全部吻合。79 次摘录核对全部通过。未出现不合格资料泄漏、伪造引用获准、未授权传输、无依据决策或静默接受冲突。

完整结果位于 `artifacts/evaluations/<运行编号>/`。`run-manifest.json` 记录工作区状态、`dataset_hashes.knowledge`、`profiles[].knowledge` 的比较配置和语料摘要，以及逐项 `results` 中的排名、耗时、失败和跳过情况。另有 `evaluation-summary.md` 和 `model-comparison.csv`。

| 数据 | SHA-256 |
|---|---|
| 知识评测集 v1 | `1232d10df1444dd97db0bdbf298246a4eb3d1558f7da79ba97898effd3efc90d` |
| 知识语料 | `7c3d45ef36e957c0cacfe1377748bac0e84117bfba32e4dd5f97a4899082beaa` |
