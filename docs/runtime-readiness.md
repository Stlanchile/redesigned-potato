# RoadWatch V0.10.5 运行状态与接入指南

综合态势发起 Live 前先查接单条件，协同工作台按需读取组件及处置建议，全局助手可复用同一组接口。三者共用一个监听实例内的 Runtime。现有会话继续走 Swarm API 和 SSE v1。接单结果不会修改会话权限、人工审批、设备授权或重试流程。

| GET 路径 | 权限 | 结果与用途 |
|---|---|---|
| `/api/health` | 公开 | 200 和 `{"status":"ok"}` 表示 HTTP 可以响应 |
| `/api/runtime/capabilities` | 公开 | 既有配置声明，可用于选择 Replay |
| `/api/ready` | 操作席 | 200 允许尝试新建 Live 会话，503 给出首要阻塞原因 |
| `/api/runtime/status` | 操作席 | 200 包含 UTC 时间、同一判定、五个组件和有序建议。无法判定时返回 503 和 `CHECK_FAILED` |

三个新接口只返回 JSON，带 `Cache-Control: no-store`。受保护接口先鉴权，失败返回 403。查询参数一律返回 400。每次读取独立采样，跨请求可能看到状态变化。客户端按原因码分支，中文建议用于展示。详见 [OpenAPI](../contracts/openapi.json)。

## 接入方式

浏览器使用 session 部署，先在同源 `/auth/login` 登录。Vite 开发代理只接回环 session 后端，浏览器无需持有服务端令牌。

```js
const response = await fetch('/api/runtime/status', {
  credentials: 'same-origin', cache: 'no-store'
})
const result = await response.json()
if (response.status === 403) console.log('请先登录操作席')
else if (response.ok) console.log(result.readiness.ready, result.readiness.reason_code, result.next_steps)
else console.log('暂时无法获取运行状态')
```

中台服务端使用 token 部署。下例从客户端环境读取与服务端配置相同的操作席令牌，仅访问本机。禁止将令牌放入 URL、前端构建或日志。

```python
import json
import os
from http.client import HTTPConnection

conn = HTTPConnection("127.0.0.1", 8885, timeout=2)
try:
    conn.request("GET", "/api/ready", headers={
        "Authorization": "Bearer " + os.environ["ROADWATCH_OPERATOR_TOKEN"]
    })
    response = conn.getresponse()
    print(response.status, json.loads(response.read()))
finally:
    conn.close()
```

本机演练可用 local_trusted。要求直连回环，Host 和端口匹配，Origin 或 GET Referer 同源，不能经转发代理。Node 开发替身的三个接口带 `X-RoadWatch-Mock: true`。测试工厂可设置 `operatorToken` 或 `readinessFault`，URL 无法更改场景。

## 比赛现场排查顺序

先查 health。连接失败时检查进程退出信息和监听端口。遇到 403 先核实认证模式、来源和会话有效期。ready 返回 503 时可切换 Replay，查看 status，按下表从上往下处理并复查。

| 原因码 | 处理 |
|---|---|
| LIVE_DISABLED | 核实是否需要开启 swarm.enabled |
| DEPENDENCY_MISSING | 恢复锁定的 Python 环境，重启服务 |
| MODEL_CONFIG_INVALID | 核对服务地址、必要密钥及 analysis、summarize 模型名 |
| RUNTIME_CLOSED | 查明关闭原因后受控重启 |
| KNOWLEDGE_UNINITIALIZED | 按[知识库维护指南](knowledge-v0.9.2.md)核对备份、迁移版本和 FTS5 |
| MODEL_POLICY_DENIED | 管理员核对推理端点信任绑定和证据传输授权。保留隐私限制 |
| STORAGE_UNAVAILABLE | 停止写入，核查路径、权限和数据库完整性，按备份流程恢复 |
| CHECK_TIMEOUT | 等待事务释放，复查锁竞争和存储延迟 |
| RUNTIME_NOT_CREATED | 修复启动条件后重启 |
| CHECK_FAILED | 查看脱敏服务诊断，保持人工处理 |
| OK | 可尝试接单，具体事件仍需核验证据和依据 |

每个监听实例最多一个在途存储检查，可共享未完成的读取。只读 SQLite 锁等待上限 10 ms，共享预算 60 ms，协调锁等待上限 5 ms。检查不缓存完成结果，不发起网络请求、抓拍、模型调用或设备状态推进。关闭服务会等待在途读取结束。读成功仅代表必要结构可读，无法保证后续写入成功或所有内容完整。

首次空场的 EVIDENCE_UNINITIALIZED 和空知识库的 NO_REVISIONS 均允许接单。证据库曾被本实例观察、已初始化或已有会话时，丢失会阻塞接单。跨重启且没有会话和可识别痕迹时，无法区分丢失与首次使用。SCHEMA_READABLE 只核对 v2 结构，资料有效期、冲突和传输许可仍由原治理流程处理。向量服务、机器人、传感器及模拟设备均为可选能力。机器人只读缓存，无法获得锁时返回 ROBOT_UNKNOWN。

## 智能体离线验证

```bash
.venv/bin/python -m unittest discover -s tests -p 'test_runtime_smoke.py' -v
PYTHONPATH=.:tests .venv/bin/python tests/runtime_readiness_perf.py --samples 100 --concurrency 1 5 --output /tmp/runtime-performance.json
```

冒烟通过真实 HTTP 登录、上报演练事件、启动 LangGraph，并从会话读取每一步人工中断。四个角色均已用本地模型替身实测。

| 角色 | 实测依据 | 异常交接 |
|---|---|---|
| Sense | 合成原图、传感记录、evidence.loaded、evidence_bundle | 原图缺失时补证或复核 |
| Analysis | 模型替身、knowledge.retrieved、agent.validated、plan | 缺依据或冲突转复核，超时后显式 retry |
| Handle | 工单及审批、签收、新照片反馈、验收各版本 | 拒绝未授权提交，冲突时重读当前中断 |
| Summarize | 报告正文、传感与知识引用、待审经验 | 仅验收后总结，经验另行审核 |

Analysis 和 Summarize 调用模型。模型状态始终为 unknown，NO_RECENT_RESULT 表示没有可靠的近期结果，MOCK_MODEL 表示本地替身。失败会话由原会话接口展示和恢复。商业推理、实机、现场网络与生产授权均需另行验证。

## 回退

停止隔离服务，等待线程和事务结束，保留日志、数据库和 WAL 等伴随文件。恢复 V0.10.4 基线 `8321382`，调用方停用三个新入口。复核 Replay、已有会话、证据、引用、人工中断和设备风险锁。不要清库、清锁或重发命令。
