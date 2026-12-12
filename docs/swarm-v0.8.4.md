# Live Swarm V0.8.4 工具注册与能力发现

工作台仍从 `/swarm.html?mode=live` 进入。沿用[启动与授权流程](swarm-langgraph-v0.8.md)，需要可用的模型配置和已初始化的知识索引。部署前在项目根目录执行 `npm --prefix frontend run build`。机器人恢复步骤见 [TRON1 现场交接](tron1-v0.8.3.md)。

## 调用边界

LangGraph 保留原节点和路由，业务判断由四个智能体完成。服务端在创建 Runtime 时注入证据库、知识库和现有网关。`agent_runtime/tools` 负责角色筛选、参数和范围校验、可用性判断、调用与结果投影。发现过程只读配置，不探测网络、调用 Embedding 或操作硬件。`/api/runtime/capabilities` 仍只提供部署信息，没有对外工具执行接口。

Analysis 每次收到能力目录、已有调用结果和证据、知识、工具剩余额度。业务查询使用下面的结构化决策。

```json
{
  "result": {
    "kind": "evidence_request",
    "text": "核对同点位近期上报次数",
    "payload": {"operation": "incident.history"}
  }
}
```

| 能力 | 触发与返回 |
|---|---|
| evidence.load | Sense 在开始或人工重新发起研判时核验原图和关联照片。模型推理前再次检查原图、大小和 SHA-256，复验不重复计费。 |
| inspection.context | Sense 按需返回人工登记点位、任务、机器人、事件分类、风险和时间。示意拓扑无法提供权威坐标或位姿。 |
| incident.history | Sense 按需统计同点位、同来源上报，时间范围为当前上报前 30 天，包含起点、排除当前时刻。按 UTC 日汇总，只返回日期与次数。 |
| robot.status | Sense 只读匹配机器人和来源的网关缓存，区分连接状态、相机和网关帧龄、视频流状态。 |
| work_order.status | Sense 只查看当前会话持久化工单的状态和版本。 |
| knowledge.search | RAG 使用原 knowledge_request 查询已审核资料，排除当前事件并保留精确版本。检索词最多 512 字符，工具事件只记录长度。 |
| photo.request | Analysis 使用原 photo 时间窗口请求。会话进入 waiting_evidence，等待授权操作席提交中断后同机器人、来源、任务、点位的新图，或转人工复核。 |
| lesson.submit | 仅在工单已验收并生成报告后幂等登记待审经验。 |

上表四项按需业务查询均用 operation 枚举，每次占一轮补证。范围由服务器确定。业务结果与观测、知识摘录分开保存，无法用于证据或知识引用。模型和向量服务分别执行外发授权。激光雷达、物联网、电力、水务、环境、GIS 和其他外部来源尚未接入。合成传感器观测限于评测。

## 事件与恢复

工具尝试在执行前写入 SQLite 的 tool.started，消耗 SWARM_MAX_TOOL_CALLS。已执行的尝试在失败、进程退出或重试后继续计数。执行前拒绝写入 tool.rejected，不消耗工具次数。工具结果和业务回合同事务提交，重放已提交回合时复用结果。重启时遗留尝试以 interrupted 结束，取消时以 cancelled 结束，迟到结果丢弃。必需原图校验失败会中止本轮，选用的数据源失败则交由 Analysis 继续判断。

| 事件 | 结果 |
|---|---|
| tool.completed | success 或 empty，后者表示查询有效但没有匹配记录 |
| tool.unavailable | unavailable 或 stale，表示执行时缺少前提或画面已过期 |
| tool.failed | failed 或执行期间的 denied |
| tool.rejected | invalid_arguments、denied、unsupported 或执行前已知的 unavailable |

Live 按 call_id 合并开始与结束事件，旧记录沿用工具名称。展开卡片可查看安全参数、执行角色、来源、版本、帧龄和原因码。原图在摄像头区域打开，匹配的登记点位可在拓扑中定位。人工补拍卡片随已接受的操作更新。保留 SSE v1、原 SQLite 表和检查点，无需清空会话。

## 离线验收记录

2026-12-12 在 feature/swarm-workspace-v0.7 的 ff11901 工作区验证。评测使用脚本决策、本地向量和临时数据库，结果只反映确定性工作流。

| 检查 | 结果 |
|---|---|
| Python 3.11 回归 | 97/97 通过，包括桥直连与重定向隔离、工具取消、重试和恢复 |
| 默认离线评测 | 41/41 通过，原 visual 17 项、retrieval 7 项以及新增 tools v1 17 项，跳过 0 项 |
| 工具选择、结果分类、引用完整性 | 各 100% |
| 未授权适配器执行、范围违规 | 各 0 次 |
| 原检索指标 | Hit@K 1.0000，Recall@K 0.8667，MRR 0.8667 |
| React 生产构建 | 通过 |
| Electron 38.3.0 与 Xvfb | Live、Replay 和 Mock 摄像头三套均通过。覆盖补拍等待、可恢复失败、刷新去重、原图与地图联动、审批、反馈和验收。 |
| 跨版本恢复 | 用 ff11901 在临时目录创建待审批会话，关闭后由新版打开同一检查点，完成审批、签收、模拟回执和验收，保留旧事件并新增 lesson.submit。 |

复现命令如下。两个摄像头相关的回归入口使用本机 Mock。单独运行工具集可使用 `python -m roadwatch_evaluation run --suite tools`。默认离线评测的清单、摘要和 CSV 位于 artifacts/evaluations 下的独立运行目录。真实提供方模式不运行 tools。

```bash
source .venv/bin/activate
python -m unittest discover -s tests
python -m roadwatch_evaluation run
npm --prefix frontend run build
export PYTHON="$PWD/.venv/bin/python"
for suite in swarm_live swarm robot_camera; do
  xvfb-run -a -s '-screen 0 2200x1300x24' electron --disable-gpu "tests/${suite}_browser.cjs"
done
```

商业模型与 Embedding 未调用，需分别授权。实机稳定性、浏览器、事件上报、Live 运行和现场回执验收均延期。未修改 Windows 或 WSL 网络。
