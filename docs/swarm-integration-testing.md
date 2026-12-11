# V0.8.0 集成验收记录

2026-12-11，基于 `feature/swarm-workspace-v0.7` 的 `705b040` 工作区。系统 Python 为 3.14.4，Live 验收使用项目虚拟环境 CPython 3.11.16、LangGraph 1.3.2 和 SQLite Checkpointer 3.2.0。浏览器使用 Electron 38.3.0 + Xvfb。数据库、证据和浏览器 profile 均使用测试临时目录。

| 检查 | 实测结果 |
|---|---|
| 激活项目虚拟环境后执行 python3 -m unittest discover -s tests | 62 项通过，11.253 秒。包括 21 项新增 Swarm 测试 |
| 锁定依赖一致性 | uv pip check 检查 41 个包，通过 |
| 前端依赖及构建 | npm ci 安装完成，Vite 8.4.2 构建通过 |
| tests/swarm_live_browser.cjs | 已上报 Mock 抓拍、动态补证与检索、已知点位地图、SSE 历史、刷新去重、审批、签收、新抓拍回执、验收和报告通过 |
| tests/swarm_browser.cjs | 19 条回放、键盘、自动播放、人工门控、证据、三级地图、320px 布局、离线页及玻璃材质降级通过 |
| tests/robot_camera_browser.cjs | Mock 摄像头、抓拍、证据草稿、失败重试、事件详情及仪表盘回归通过 |

[Live 工作台验收截图](../artifacts/swarm-v0.8/live-session.png)

## 测试路径与证据

- Graph 测试直接构建 StateGraph 并使用 Command 恢复。覆盖五种研判输出、知识检索无结果、传感器缺口、重复补证、预算耗尽、无效结构、超时、拒绝、退回和 no_action 后的人工复核。
- Provider 测试检查未授权图像上传、超时重试和严格契约校验。另一个本机 HTTP 服务接收实际 JSON 请求，解码 JPEG 并与输入原图逐字节比较，返回结构化测试结果及 usage。
- 完整闭环使用真实 EvidenceStore 和 RagStore、注入式测试模型、测试 Embedding。模型根据已有观测和已返回知识选择下一步。索引实际参与检索。另测真实资料模式排除 fixture 并保留精确文档版本。
- 使用 Python spawn 子进程创建会话并运行至审批中断，子进程退出后，另一个进程重新打开同目录，使用同一 thread 恢复。重复提交人工动作，最终数据库查询确认只有一个工单、一份报告及一条待审经验。
- 故障注入覆盖业务写入成功但节点尚未写入 Checkpoint、报告已落库时经验提交失败、模型请求进行中取消，以及恢复后仍受原预算限制。补证事务测试验证批次内混入其它事件证据会整体回滚。损坏回执原图会阻止验收。
- API 测试通过真实回环 HTTP 连接订阅多个 SSE 客户端，断开一个客户端并从游标追赶，另一个客户端持续收到人工审批后的工单更新。并发恢复同一中断取得一个成功和一个版本冲突。另测经验审核的部署令牌及服务端身份。

## 复现

```bash
. .venv/bin/activate
python3 -m unittest discover -s tests
npm --prefix frontend ci
npm --prefix frontend run build
xvfb-run -a electron tests/swarm_browser.cjs
xvfb-run -a electron tests/robot_camera_browser.cjs
SWARM_LIVE_SCREENSHOT=/tmp/roadwatch-live.png xvfb-run -a electron tests/swarm_live_browser.cjs
```

Electron 需预先安装；本次使用环境中已有的二进制。本机测试需要创建回环端口。Live 浏览器脚本仅在测试夹具里注入模型和 Embedding。部署服务不会加载该夹具。

## Git 变动与交付边界

本次修改 18 个原有文件，覆盖 HTTP 服务、证据关联、Agent Core 契约、已审核知识导入和过滤、知识审核授权，以及 React 工作台的模式入口、地图和样式。新文件包括 agent_runtime 下的编排、持久化、策略、证据和 Provider 实现，Live React 组件和订阅 Hook，依赖锁、部署模板、测试、四份文档及浏览器截图。原工作区的 demoMap.js 和 MapLayers.jsx 修改属于此前的地图开发。

真实商业模型推理质量、部署供应商的视觉和 Schema 兼容性、外部 Embedding 排名、实体 TRON1 图像以及现场维修结果尚待联调。首轮现场验收应选择一个可核验的上报事件，检查图像发送授权、来源、RAG 版本、真实模型 usage（如有）、人工回执和报告。随后再按现场职责扩展个人身份、专业审核授权及运营监控。LiDAR、IoT、机电、水务等尚未接入的数据源会报告缺口，地图继续使用演练拓扑。
