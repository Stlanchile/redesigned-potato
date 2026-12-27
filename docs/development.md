# RoadWatch 开发与验证

## 创建独立工作树

从团队确认的 main 完整提交创建短期任务分支。例如，前端任务可以使用以下命令。

```bash
base=$(git rev-parse main)
git worktree add -b task/frontend/dashboard ../roadwatch-dashboard "$base"
cd ../roadwatch-dashboard
```

记录基线提交、唯一写入者、负责路径、预留端口和依赖的共享契约。工作树共享 Git 引用和仓库配置，仓库级操作由集成负责人协调。合入前检查 main 新提交，同步并解决冲突，重跑受影响检查和组合验证。不要长期保留模块分支或重写历史。提交、发布、合并和发行须分别获得明确授权，沿用 X.509/GPGSM 签名。

| 任务 | 范围 | scripts.check 参数 |
|---|---|---|
| 前端交互 | 独立样式与通用展示组件 | `--module frontend` |
| Agent 与模型质量 | 运行时、图、Agent Core、工具、离线评测 | `--module agent` |
| 设备网关 | 现有适配器、证据、能力边界 | `--module evidence` |
| 机器人与空间 | 空间快照、传感器绑定、合成数据 | `--module spatial` |
| 知识工程 | 检索、治理、引用、传输授权 | `--module knowledge` |
| 任务运营 | 生命周期、证据关联、历史 | `--module missions` |
| 集成与基础设施 | 装配、代理、认证、API 消费者、相机、契约、CI、共享工具 | `--all` |

共享接口变更先协调，由指定负责人维护模式、示例和覆盖清单。Python 提供端、模拟端和消费者一起通过验证。保持架构依赖方向、事务、检查点标识、认证和证据来源。模型和向量传输分别授权。本版未增加设备控制。

每棵工作树单独创建 `.venv`、`frontend/node_modules` 和 `frontend/dist`。使用新工作树，从环境中移除已有的部署配置和凭据。工作树及其 `frontend/` 目录只保留版本库中的 `.env*.example` 文件。

```bash
mkdir -p data/development/home
env -i PATH="$PATH" HOME="$PWD/data/development/home" python3.11 -m venv .venv
env -i PATH="$PATH" HOME="$PWD/data/development/home" \
  .venv/bin/python -m pip install --require-hashes -r requirements-swarm-linux-cp311.txt
env -i PATH="$PATH" HOME="$PWD/data/development/home" npm --prefix frontend ci --ignore-scripts --no-audit
env -i PATH="$PATH" HOME="$PWD/data/development/home" npm --prefix packages/roadwatch-sdk ci --ignore-scripts --no-audit
```

按 [V0.9.3 基线说明](baseline-v0.9.3.md)准备锁定的 Python、Node 和 Electron 依赖。独立前端检查只需 Python 3.11 标准库、Node 依赖和 Electron，无需创建虚拟环境或安装后端包。运行历史恢复或组合检查时，使用有完整 Git 历史的本地验证克隆。共享分支、源码快照、浅克隆以及缺少历史提交的导出包无法提供完整恢复验证。验证克隆须包含待验证代码和基线历史。

前后端共用空间目录 `roadwatch_spatial/catalog.json`、合成证据 `assets/demo-evidence/` 和 `roadwatch_evaluation/fixtures/grate.jpg`，以及根目录看板和 `assets/` 下的脚本、样式。修改这些输入时需要验证两端。模拟知识库中的待审核资料与已发布资料分开，审核通过后仍需核验和发布才能用于检索。模拟接口不提供核验和发布操作。

## 启动与隔离

独立看板团队请先看[同源接入与回切](external-dashboard.md)。`backend --dashboard-mode external`
只关闭旧看板托管，保留认证、API 和工作台。默认 `bundled` 继续提供旧首页。

[fusion01 操作席](../fusion01/README.md)复用 external 模式和会话代理。使用
`.venv/bin/python -m scripts.isolated_dev fusion01 --port 5196 --backend-port 8896 --simulate-devices`
启动，追加 `--with-sim` 可接入单独环境中的 TRON1 V2.1。仅此可选模拟源退出时，操作席继续提供文字登记。

为每个工作树分配不同的端口。以下端口仅为示例。

| 模式 | 命令 |
|---|---|
| 纯前端模拟 | `python3 -m scripts.isolated_dev mock --port 5173` |
| 前端代理至同工作树的 Python 后端 | `.venv/bin/python -m scripts.isolated_dev dev --port 5174 --backend-port 8874` |
| Python 直接提供应用和 API | `.venv/bin/python -m scripts.isolated_dev backend --port 8875` |
| 直接测试回环本机认证 | `.venv/bin/python -m scripts.isolated_dev backend --port 8875 --auth local_trusted` |
| 打开该工作树的独立 Chromium 配置 | `python3 -m scripts.isolated_dev browser --port 5174 --executable chromium` |

启动器先检查子进程，再用回环 GET 验证公开 health、能力声明和列出的页面。HTTP 可达只说明这些检查通过。
它不会自动登录或读取受保护的接单状态。缺少前端构建时，独立后端只列已验证的入口。
browser 模式打开独立配置，不代替服务启动。系统找不到 chromium 时用 --executable 指定本机已安装的兼容浏览器。
端口或工作树冲突时选择空闲端口或先在原终端 Ctrl+C，不删除锁文件。启动超时或提前退出时核对依赖与本工作树配置。

纯 Node 工作可直接运行 `npm --prefix frontend run dev:mock -- --port 5173 --strictPort`。从干净的工作树和环境启动。模拟状态保存在当前 Vite 进程，重启后恢复初始数据。代理模式会启动同工作树的后端，使用回环地址及会话认证。打开前端地址下的 `/auth/login`，按启动器提示从 `data/development/session` 第二行读取该工作树的开发密码。浏览器 Cookie 不按端口隔离。每棵工作树使用独立浏览器配置，避免同一主机上的会话互相覆盖。

模拟页面右下角标有“模拟数据”。访问 `/swarm.html?mode=live`，选择首条事件并启动会话。首次事件流会主动断开，浏览器会从上次序号继续。按提示补拍时，在看板相机抓拍后登记任务 `M-04` 和点位 `P04`，将新证据编号填入会话。现场回执需要另一张新抓拍。任务内的事件可使用“任务补拍”。

在 `frontend/` 目录运行 `npm exec --offline -- vite --mode mock-session` 可演练登录。访问 `/auth/login`，使用页面显示的模拟密码。将模式改为 `mock-retry` 可演练首个会话失败与重试。这两种模式与 `dev:mock` 均不转发至后端。

启动器检测端口冲突，并在任一服务退出时关闭同次启动的其他服务。它通过独立环境启动进程，工作树数据位于 `data/development/`，其中包含证据、知识库、操作日志、检查点、开发密码、用户目录和浏览器配置。可将合成空间记录放在 `data/development/spatial/recording.json`。评测报告位于当前工作树的 `artifacts/evaluations/`。保持各工作树的这些路径独立，禁止链接到其他目录或复制现场数据。开发启动默认关闭 Live Swarm、机器人、传感器和外部传输。需要验证这些交互时使用合成 HTTP 和浏览器测试夹具。

若需手动启动 Vite 代理，在干净的环境中为 `npm --prefix frontend run dev` 显式设置 `ROADWATCH_SERVER_URL`，指向该任务自己的会话认证后端。启动时 Vite 会读取回环后端的 `/api/runtime/capabilities`，仅接受声明 `session` 的服务。`local_trusted` 应直接访问 Python 端口。独立后端验证在未生成 `frontend/dist` 的新工作树中执行。

## 运行验证

```bash
ELECTRON_ARCHIVE=/path/to/electron-v45.7.0-linux-x64.zip \
  python3.11 -m scripts.check --module frontend
.venv/bin/python -m scripts.check --module agent --module knowledge
.venv/bin/python -m scripts.check --changed main --dry-run
ELECTRON_ARCHIVE=/path/to/electron-v45.7.0-linux-x64.zip \
  .venv/bin/python -m scripts.check --all
```

- `--module` 可重复指定。模块为 `frontend`、`agent`、`evidence`、`spatial`、`knowledge` 和 `missions`。后端模块检查使用 Python。前端模块检查涵盖 Node 回归、模拟契约、模拟浏览器及构建。
- `--changed [BASE]` 默认以 `main` 为基线，覆盖分支提交、暂存改动、未暂存改动和未忽略的未跟踪文件。检查受影响模块及其依赖方。Vite 代理、共享 API、会话、相机、共享基础设施、契约、未知路径或无法确定的基线触发组合检查。
- `--all` 检查已安装 Python 依赖、配置、全部 Python 测试、离线评测、历史恢复、Node、模拟契约、Python HTTP 契约、生产构建和 Electron 套件。运行含浏览器的检查前须从官方发行版取得 Electron 压缩包并通过 `ELECTRON_ARCHIVE` 指定路径。Electron 脚本校验压缩包 SHA-256。
- `--dry-run` 展示所选命令，不能与 `--report` 或 `--expected-revision` 同用。无变更时报告记为 `not_run`，指定预期提交时空选择返回失败。自动化 HTTP 测试使用临时数据和回环端口，浏览器测试为每次运行创建独立配置。

合入前在相同提交上记录 Python 模块、契约、模拟浏览器、集成浏览器、离线评测和历史恢复结果。真实设备、商业模型供应商、专业资料核验、外部数据传输和生产权限需要单独验证。

## 集成门禁与本地复验

[集成决策](adr/095-integration.md)要求面向 main 的 PR 和 main 推送运行全部三组检查。后端组不安装前端依赖，前端组只用 Python 标准库启动检查，集成组运行双端 HTTP 契约、生产构建和九套 Electron 测试（含独立看板、双入口工单与传感复核）。前端和集成组各自重新构建并独立验证 SDK。组合验证只构建一次，开发浏览器套件包含独立模拟流程。

`--report PATH` 输出 JSON，包含提交、工作树状态、命令、耗时（秒）、退出码、结果、执行计数、完成记录和构建摘要。报告放在工作树外。检查失败时停止，后续步骤标记为 `not_run`，SIGINT 和 SIGTERM 标记为 `cancelled`，崩溃标记为 `failed`。空套件、跳过、取消或未完整执行的回归都不能通过。只有所有必需步骤均为 `passed` 才能通过。普通本地检查允许未提交修改，评测清单保留实际 dirty 值。`--expected-revision` 要求完整 SHA-256 历史、干净工作树和指定提交。PR 使用事件合并提交。三个作业必须分别从验证后的报告导出同一预期提交，前端与集成的全新构建摘要必须一致。

托管检查失败时保留运行链接和失败日志。使用干净的 Linux x86_64 环境，准备支持 SHA-256 的 Git、CPython 3.11.16、Node 26.2.0、curl、OpenSSL、unzip、Xvfb、xauth 和支持沙箱的 Electron 系统库。使用无部署凭据的 shell。将 SOURCE 设为包含候选提交和完整历史的仓库地址或本地仓库路径，REV 设为待复验的 64 位提交 ID。若 PR 合并提交仅在临时引用上，先在来源克隆中获取该引用并保留为本地分支。

```bash
SOURCE="$SOURCE" REV="$REV" bash scripts/reproduce.sh
```

脚本打印临时证据目录，为每组创建独立的完整克隆，在指定提交上分离 HEAD。每组单独执行 `source scripts/ci-setup.sh "$group"` 和 `"$PYTHON" -m scripts.check --group "$group" --expected-revision "$REV" --report "$evidence/$group.json"`。每组保留日志，准备失败时可能没有报告。某组失败仍执行其余组，最后列出所有失败组并返回非零状态。三个报告均通过后再比较构建摘要。组合验收另用第四个干净克隆，按 integration 准备依赖，改用 `--all` 并将报告写到克隆外。

准备脚本按组安装哈希锁定的二进制轮包，校验 npm 12.0.1 的 SHA-512，执行锁文件安装并校验 Electron 45.7.0。测试阶段使用隔离环境和回环服务。构建摘要按路径排序，逐一写入相对路径和文件内容，两者均以八字节大端长度开头。记录三份报告、版本、提交和摘要，禁止上传数据库、原始评测、浏览器目录和可执行产物。托管复验仍须验证 SHA-256 检出、PR 合并提交、Electron 沙箱及历史恢复。

GitHub 托管的前端和集成作业在校验 Electron 压缩包后加载 `scripts/ci-electron.sh`。普通用户解压沙箱助手，作业通过非交互式 sudo 将副本写入 root 独占的临时目录，单独核对副本的 SHA-256 后才设置 4755 权限。启动器检查路径、所有者、权限和文件内容，再将 Electron 旁的助手链接到该副本。作业退出时清理副本和目录。Electron 始终以普通用户运行，开发浏览器流程检查渲染进程的 `process.sandboxed`。本地复验使用系统已有的沙箱支持，无需加载托管脚本。若沙箱不可用，保留失败记录，禁止关闭沙箱。

## V0.10.1 延迟设备演示与回退

在独立工作树完成上述依赖安装后，可以用临时数据库、合成抓拍和动态回环端口复现
[设备网关](adr/0101-device-gateway.md)的正常回读和 ACK 后中断。演示通过进程内控制对象释放反馈。
日常交互仍用即时模拟。手动启动时为本工作树使用端口 5181 和 8881。

```sh
PYTHONPATH=.:tests .venv/bin/python -m unittest test_device_gateway_http.GatewayHTTP.test_live test_device_gateway_http.GatewayHTTP.test_recovery
.venv/bin/python -m unittest discover -s tests -p 'test_*device*.py' -v
node --test tests/mock-api.test.mjs
.venv/bin/python -m scripts.check --changed main
.venv/bin/python -m scripts.check --all
```

按上文设置 ELECTRON_ARCHIVE。核对修订号 4 的下发回执、5 的确认、6 的回读和 7 的核验。
第二个场景在确认后关闭并重新创建监听服务，修订号 6 应为 unknown，投递总数保持一次。
访问详情、列表或 SSE 时推进超时，闲置期间没有后台扫描器。

回退前停止模拟服务，等待在途事务完成和独占锁释放。整体备份设备库、证据库、
SQLite 伴随文件和合成原图。在隔离副本用 V0.10.0 核对历史、私有诊断、原始请求重放和锁定状态，
确认没有重新投递后再切回旧代码。旧版本也必须单实例运行。禁止清库、手动清除占用或锁定、
恢复早于命令意图的快照，或删除锁文件来启动第二个监听服务。

## V0.10.2 核验摘要、核查及数据库回退

[决策记录](adr/0102-execution-verification.md)与[设备契约](../contracts/devices.md)说明核查边界。
本工作树的启动命令和独立验证命令如下。启动服务和专项验证分别执行。

```sh
.venv/bin/python -m scripts.isolated_dev dev --port 5182 --backend-port 8882 --simulate-devices
PYTHONPATH=.:tests .venv/bin/python tests/device_upgrade.py
PYTHONPATH=.:tests .venv/bin/python tests/test_device_gateway_http.py --demo
```

演示运行两条独立的 P04-SENSOR 合成任务。第一条在修订 7 得出 mismatch，
核查后 reported 仍为绿色。第二条在修订 5 后重启，核查及重放后仍为修订 6，
保持 hold。正常匹配路径由 GatewayHTTP.test_live 单独验证。
核查后重新读取详情，按 sequence 展示纯文本意见。不要等待生命周期流更新。

1. 停止监听并等待事务和旁路锁释放。整体备份当前设备库、SQLite 伴随文件、证据库和原图。
   只在独立副本演练。保留原有命令、幂等回执以及风险锁定。
2. 新版单实例启动时以 CREATE TABLE IF NOT EXISTS 增加 verification_summaries 和 device_reviews。
   不重写六张原表的历史 JSON。旧终态读取时显示 legacy，缺失依据为 legacy_unavailable。
   旧活动命令按重启中断处理并保存新摘要。再次启动核对详情、回执、事件及核查顺序。
3. 回退时再次停服并完整备份升级后的当前数据。在副本上用 V0.10.1 读取原操作和锁定，
   旧版看不到新增记录。保留新增表，切回新版核对摘要和核查回执。
   禁止清库、删除锁或回滚到意图提交前。独立验证脚本从完整 Git 历史导出合并基线，
   生成八种合成旧库，包含五种终态和三个活动阶段。此项单独运行，不计入原六项历史恢复。

## V0.10.3 设备操作

参见[模拟设备演练](device-workspace.md)和[决策记录](adr/0103-device-workspace.md)。

## Live 接单与运行状态

参见[运行状态与接入指南](runtime-readiness.md)，包括三种认证、现场排障、离线冒烟和性能测量。

## V0.11.2 实时传感与复核

[接入与复核演练](telemetry.md)使用独立回环服务、临时库和外置站点。变更涉及共享契约时运行全量检查。单跑双浏览器及复核用 `bash scripts/test-electron.sh telemetry`。

## V0.11.1 独立工单与消息中心

[接入手册](work-orders-inbox.md)给出 Live 关闭、联合演练和 Node Mock 三种启动方式及专项复验命令。[ADR 0111](adr/0111-work-orders-inbox.md)说明分界、事务和锁顺序。独立页面按 `node docs/external-dashboard/build.mjs` 构建。双入口用 `scripts/test-electron.sh work-orders` 验证。升级和回退脚本仅对临时副本执行，要求完整的 Git 历史。

## V0.10.6 智能体团队与会话概览

参见[接入指南](agent-team-overview.md)和[同源示例](agent-team-example.mjs)。双端旅程各校验 76 个 HTTP 操作。

## V0.10.7 请求追踪和错误恢复

查看[第三方接入指南](api-integration.md)、[独立动作示例](api-actions-example.mjs)和[契约说明](../contracts/README.md)。
应用请求记录脱敏 JSON 行。请将 HTTP 请求编号与业务动作编号分开。不要把 URL、凭据、备注、证据或原始异常写入日志。
增加拒绝分支时在判定处给出类型化原因，同时更新 Python、Node Mock、OpenAPI、独立消费者和契约样本。
对可能产生副作用的操作先核查结果，禁止自动补发。

在独立工作树内按顺序运行下列专项，再按上文执行模块和组合检查。

```bash
.venv/bin/python -m unittest discover -s tests -p 'test_api_errors*.py' -v
node --test tests/api-errors.test.mjs
npm --prefix frontend run test:mock-contracts
npm --prefix frontend run test:contracts
scripts/test-electron.sh parity
```

两个契约命令均使用回环夹具。检查报告的 `completion.branches` 记录实际收到的状态和原因。
手工调试时可将 `RW_CHECK_DIR` 指向本次检查独有的空目录以单独保存分支记录。Mock 无需 Python。
沙箱浏览器在各自独立的合成事件上测试页面和独立示例。存储故障、事务、重启恢复及投递次数以 Python 测试为准。

性能复测只使用合成夹具，每次选择新的输出目录。错误样本记录客户端往返、日志调用本身及独立 SQL 计数。

```bash
PYTHONPATH=.:tests .venv/bin/python tests/agent_team_perf.py --output data/development/perf/aggregates
PYTHONPATH=.:tests .venv/bin/python tests/api_errors_perf.py --output data/development/perf/rejections
```

## V0.10.8 轻量 SDK

应用 V0.11.2 使用私有 SDK 0.10.8（QoL 构建见交付包 `version.json`）、HTTP V0.11.2 和 SSE v1。
[前端接入单](sdk-delivery.md)与[完整清单](sdk-quickstart.md#接口对照)说明 14 项映射、62 项原 HTTP 操作及三个入口的共享会话。
浏览器使用已登录的同源 session，Node 使用服务端 token 或独占回环直连 local_trusted。

消费端请从[中文快速入门](sdk-quickstart.md)开始。包与应用分别使用锁文件，SDK 没有运行时依赖。
本地开发安装见上文。以下命令从工作树根目录运行，使用本包固定编译器。
构建会清空 SDK 自身的 dist，并从冻结的 OpenAPI 生成响应类型、相关校验规则和恢复映射。
前端应用 dist 保持独立。

```bash
SDK=packages/roadwatch-sdk
npm --prefix "$SDK" run build
npm --prefix "$SDK" run test:types
npm --prefix "$SDK" test
: "${ELECTRON_ARCHIVE:?Set verified Electron archive}"
node scripts/sdk_check.mjs --mock
: "${REPORT_DIR:?Set a new private directory outside the worktree}"
PYTHON="$PWD/.venv/bin/python" node scripts/sdk_check.mjs --integration --output "$REPORT_DIR"
```

前端组在 Node Mock 上运行。集成组和 --all 增加 Python 会话代理、回环令牌、
真实读锁、合成缺图和运行时重启。两组均从全新外部消费项目离线安装 npm pack 产物，
验证 Node、TypeScript、全部浏览器导出的生产 ESM 和独立 Electron 沙箱。
每端分别验证空场、Live 关闭、暂不可用和完整业务旅程。injected.json 单列 SDK 错误分支注入，
与 sdk.json 中真实请求的状态统计分开。
设置 --output 保留安装包、清单、体积、外部项目和 sdk.json。请勿提交这些输出。
运行单独检查时使用不含部署配置和凭据的环境。CI 按组准备并独立复核每项完成记录。
sdk.json 保留原门槛，qol.json 记录独立消费、IDE、诊断、场景与启动器结果。仅 --integration 使用双端夹具。
`firstReadMs` 从已启动的空场夹具安装到首次读取，`delivery.firstTeamMs` 覆盖接收归档、解压、校验、离线安装和 Doctor 受保护读取。
两项自动化门槛均为 900000 毫秒以内。真人接入另填[记录模板](sdk-troubleshooting.md)。
浏览器生产体积以 Vite 8.4.2 未裁去任何公开导出的全部块逐一 gzip -n -9 -c 后求和，上限 30720 字节。
只允许本地打包，禁止发布。切换或回退时按快速入门释放资源，保留待核查记录。

### 生成离线交付与复现场景

安装依赖后，在工作树外的已存在父目录下选择全新输出名。生成器需要完整 Git 检出、Node/npm 和 GNU tar、sha256sum。
默认以当前 HEAD 为基线，也可用已核实的完整祖先 `BASE`。version.json 记录实际 HEAD、dirty 和相关源文件摘要。
交付时核对 `qol.json` 中本次验收的包与归档摘要。直接分发验收目录中 delivery 下的归档及独立摘要即可。
单独生成时也会重新打包并独立验收，同版本的不同内容按构建标识区分。不要外发验收目录或内部报告。

```bash
: "${DELIVERY_DIR:?Set a new output directory outside the worktree}"
PYTHON="$PWD/.venv/bin/python" node scripts/sdk_delivery.mjs --output "$DELIVERY_DIR"
node scripts/sdk_scenarios.mjs list
node scripts/sdk_scenarios.mjs run S01
# Ctrl+C 停止本次演练后再运行
PYTHON="$PWD/.venv/bin/python" node scripts/sdk_scenarios.mjs verify --all
```

[七场景指南](sdk-scenarios.md)区分人工客户端与自动化模拟输入。仅合成回环夹具提供故障注入。
修改 SDK 源码后先重新构建。验收目录中的外部工程只用于验证，不得复制到交付包。
