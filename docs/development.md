# RoadWatch V0.9.4 开发与验证

## 创建独立工作树

`main` 是集成主干。`refactor/architecture-v0.9.4` 是本里程碑的临时集成分支。开始任务前确认约定的集成提交，再从该提交创建短期任务分支。

```bash
git rev-parse refactor/architecture-v0.9.4
git worktree add -b task/<task-name> ../roadwatch-<task-name> <agreed-commit>
```

将示例中的占位符替换为任务名和已确认的提交。每个工作树只有一位写入者。同步集成分支前保存本任务的提交，检查集成分支的更新，解决冲突后再次验证。在合入里程碑分支前运行组合检查。共享 API 契约由集成负责人协调，涉及接口变更的任务应同时更新契约、Python 提供端和前端消费者验证。

每棵工作树单独创建 `.venv`、`frontend/node_modules` 和 `frontend/dist`。使用新工作树，从环境中移除已有的部署配置和凭据。工作树及其 `frontend/` 目录只保留版本库中的 `.env*.example` 文件。

```bash
mkdir -p data/development/home
env -i PATH="$PATH" HOME="$PWD/data/development/home" python3.11 -m venv .venv
env -i PATH="$PATH" HOME="$PWD/data/development/home" \
  .venv/bin/python -m pip install --require-hashes -r requirements-swarm-linux-cp311.txt
env -i PATH="$PATH" HOME="$PWD/data/development/home" npm --prefix frontend ci --no-audit
```

按 [V0.9.3 基线说明](baseline-v0.9.3.md)准备锁定的 Python、Node 和 Electron 依赖。新工作树的纯前端模式只需 Node 依赖。运行历史恢复或组合检查时，使用有完整 Git 历史的本地验证克隆。共享分支、源码快照、浅克隆以及缺少历史提交的导出包无法提供完整恢复验证。验证克隆须包含待验证代码和基线历史。

前后端共用空间目录 `roadwatch_spatial/catalog.json`、合成证据 `assets/demo-evidence/` 和 `roadwatch_evaluation/fixtures/grate.jpg`，以及根目录看板和 `assets/` 下的脚本、样式。修改这些输入时需要验证两端。模拟知识库中的待审核资料与已发布资料分开，审核通过后仍需核验和发布才能用于检索。模拟接口不提供核验和发布操作。

## 启动与隔离

为每个工作树分配不同的端口。以下端口仅为示例。

| 模式 | 命令 |
|---|---|
| 纯前端模拟 | `python3 -m scripts.isolated_dev mock --port 5173` |
| 前端代理至同工作树的 Python 后端 | `.venv/bin/python -m scripts.isolated_dev dev --port 5174 --backend-port 8874` |
| Python 直接提供应用和 API | `.venv/bin/python -m scripts.isolated_dev backend --port 8875` |
| 直接测试回环本机认证 | `.venv/bin/python -m scripts.isolated_dev backend --port 8875 --auth local_trusted` |
| 打开该工作树的独立 Chromium 配置 | `python3 -m scripts.isolated_dev browser --port 5174 --executable chromium` |

纯 Node 工作可直接运行 `npm --prefix frontend run dev:mock -- --port 5173 --strictPort`。从干净的工作树和环境启动。模拟状态保存在当前 Vite 进程，重启后恢复初始数据。代理模式会启动同工作树的后端，使用回环地址及会话认证。打开前端地址下的 `/auth/login`，按启动器提示从 `data/development/session` 第二行读取该工作树的开发密码。浏览器 Cookie 不按端口隔离。每棵工作树使用独立浏览器配置，避免同一主机上的会话互相覆盖。

模拟页面右下角标有“模拟数据”。访问 `/swarm.html?mode=live`，选择首条事件并启动会话。首次事件流会主动断开，浏览器会从上次序号继续。按提示补拍时，在看板相机抓拍后登记任务 `M-04` 和点位 `P04`，将新证据编号填入会话。现场回执需要另一张新抓拍。任务内的事件可使用“任务补拍”。

在 `frontend/` 目录运行 `npm exec --offline -- vite --mode mock-session` 可演练登录。访问 `/auth/login`，使用页面显示的模拟密码。将模式改为 `mock-retry` 可演练首个会话失败与重试。这两种模式与 `dev:mock` 均不转发至后端。

启动器检测端口冲突，并在任一服务退出时关闭同次启动的其他服务。它通过独立环境启动进程，工作树数据位于 `data/development/`，其中包含证据、知识库、操作日志、检查点、开发密码、用户目录和浏览器配置。可将合成空间记录放在 `data/development/spatial/recording.json`。评测报告位于当前工作树的 `artifacts/evaluations/`。保持各工作树的这些路径独立，禁止链接到其他目录或复制现场数据。开发启动默认关闭 Live Swarm、机器人、传感器和外部传输。需要验证这些交互时使用合成 HTTP 和浏览器测试夹具。

若需手动启动 Vite 代理，在干净的环境中为 `npm --prefix frontend run dev` 显式设置 `ROADWATCH_SERVER_URL`，指向该任务自己的会话认证后端。启动时 Vite 会读取回环后端的 `/api/runtime/capabilities`，仅接受声明 `session` 的服务。`local_trusted` 应直接访问 Python 端口。独立后端验证在未生成 `frontend/dist` 的新工作树中执行。

## 运行验证

```bash
ELECTRON_ARCHIVE=/path/to/electron-v45.7.0-linux-x64.zip \
  .venv/bin/python -m scripts.check --module frontend
.venv/bin/python -m scripts.check --module agent --module knowledge
.venv/bin/python -m scripts.check --changed refactor/architecture-v0.9.4 --dry-run
ELECTRON_ARCHIVE=/path/to/electron-v45.7.0-linux-x64.zip \
  .venv/bin/python -m scripts.check --all
```

- `--module` 可重复指定。模块为 `frontend`、`agent`、`evidence`、`spatial`、`knowledge` 和 `missions`。后端模块检查使用 Python。前端模块检查涵盖 Node 回归、模拟契约、模拟浏览器及构建。
- `--changed [BASE]` 默认以 `main` 为基线，覆盖分支提交、暂存改动、未暂存改动和未忽略的未跟踪文件。检查受影响模块及其依赖方。共享基础设施、API 契约、未知路径或无法确定的基线触发组合检查。
- `--all` 检查已安装 Python 依赖、配置、全部 Python 测试、离线评测、历史恢复、Node、模拟契约、Python HTTP 契约、生产构建和 Electron 套件。提前从官方发行版取得 Electron 压缩包并通过 `ELECTRON_ARCHIVE` 指定路径，可离线运行浏览器检查。Electron 脚本校验压缩包 SHA-256。
- `--dry-run` 展示所选命令。自动化 HTTP 测试使用临时数据和回环端口，浏览器测试为每次运行创建独立配置。设备网关是未来的适配器边界，本里程碑未实现。

合入前在相同提交上记录 Python 模块、契约、模拟浏览器、集成浏览器、离线评测和历史恢复结果。真实设备、商业模型供应商、专业资料核验、外部数据传输和生产权限需要单独验证。
