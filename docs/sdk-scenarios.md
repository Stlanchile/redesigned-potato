# 七个本机演练场景

## 维护者在源码工作树启动

按开发指南准备锁定依赖。在项目根目录运行以下命令。每次启动一个独立 Node Mock，监听系统分配的 127.0.0.1 端口。
等“场景可用”及连接参数出现，再把演练地址、合成事件或会话交给已授权的本机接入者。验证命令会额外运行 Python HTTP 夹具。
这些脚本只随仓库提供，不在交付归档中。

```bash
node scripts/sdk_scenarios.mjs list
node scripts/sdk_scenarios.mjs run S01
# 停止后再选择其他场景
node scripts/sdk_scenarios.mjs run S06 --case race
node scripts/sdk_scenarios.mjs run S07 --case pending
PYTHON="$PWD/.venv/bin/python" node scripts/sdk_scenarios.mjs verify --all
```

## 接入者在解压目录连接

按[快速入门](sdk-quickstart.md)完成安装，使用启动器实际打印的地址替换端口。使用自己的客户端时同样选择独占回环直连。
S01 的合成事件可用于工作台创建会话。S05 至 S07 已准备会话，用输出的 SID 连接。切勿用现场事件或外部凭据。

```bash
export RW_SDK_URL=http://127.0.0.1:8899
export RW_SDK_AUTH=local_trusted
unset RW_SDK_TOKEN
node examples/doctor.mjs --summary
# S05 至 S07
node examples/workbench.mjs --sid "$SID"
```

| 场景与启动参数 | 操作 | 可观察结果 |
|---|---|---|
| `run S01` | 先运行 Doctor 和综合态势 | 四角色、零会话、零待办，退出码 0 |
| `run S02` | 自检，打开启动地址的 `/swarm.html?mode=replay` | HTTP 可达，LIVE_DISABLED，退出码 2，回放可打开 |
| `run S03` | 对服务地址和另列的无监听地址分别自检 | 前者接单 503 CHECK_FAILED，后者 health 连接失败。均返回 1，失败不能当作空场 |
| `run S04` | 自检，夹具模拟来源被拒 | 两项公开读取通过，首个受保护请求 403 后停止，退出码 3。自动验证另测错误令牌 |
| `run S05` | 等订阅 open，输入 page 翻页，再人工提交 request_review | 第一帧后断流，interrupted 后 recovered。新概览可见，续传按连续原始事件，翻页独立 |
| `run S06` | 两个工作台均 inspect，再由 A 先确认 request_review，B 之后确认旧决定 | B 返回 stale 且不发动作 POST。重启为 `run S06 --case race`，两席都停在 YES 提示，4 秒内先后确认，夹具暂缓第一席的 POST，后到的先登记，第一席收到真实 409 并应重读 |
| `run S07` | 人工提交 request_review，输入 summary、handoff、check | 已登记的 202 被截断，进入 check_result，精确回执证实 registered。改用 `run S07 --case pending` 暂扣证明，check 后仍未知，核对后可显式 replay 并再次输入 REPLAY |

人工提交步骤为 `inspect`、`submit`、输入允许的动作和说明、确认 `YES`。S06 竞争模式超时请退出并重新启动演练。
未决操作先保留授权记录，分享时只复制 `summary`。各工作台输入 `quit`，维护者 Ctrl+C 停止服务并释放本次数据和端口。
自动化只在合成夹具模拟操作席输入，分别验证 Node Mock 和 Python HTTP。断流、截断和暂扣回执是受控传输故障。
