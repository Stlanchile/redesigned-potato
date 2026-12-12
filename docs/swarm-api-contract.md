# Swarm API

V0.9.2 沿用 SSE v1。`knowledge_result` 支持 `contract="2"` 的不可变摘录和独立匹配结果。审批、验收时引用失效返回 409，可转人工复核。[知识接口与引用约定](knowledge-v0.9.2.md)

基础路径为 `/api/swarm/sessions`。所有 Swarm 接口使用配置的 local_trusted、session 或 token 认证，包括 SSE。token 客户端使用 Authorization Bearer 请求头。JSON 请求体上限为 16 KiB。默认关闭 Live，此时返回 503。

| 方法 | 相对路径 | 响应 |
|---|---|---|
| POST | 空 | 201，会话快照。传 incident_id 或已上报的 evidence_id，可选 mode=live |
| GET | 空 | 会话列表，按创建顺序倒序 |
| GET | /{sid} | 当前执行状态、当前中断、工单及版本、报告和经验编号 |
| GET | /{sid}/messages | Incident Agent Message 的顺序历史 |
| GET | /{sid}/stream | text/event-stream，支持 Last-Event-ID 数字序号或 after 游标 |
| POST | /{sid}/actions | 202，已登记的人工操作与最新会话快照 |
| POST | /{sid}/cancel | 202，停止继续调度。传空 JSON 对象 |
| POST | /{sid}/retry | 202，恢复失败节点。传空 JSON 对象 |
| GET | /{sid}/report | 已持久化的 report_markdown 及 lesson_candidate，尚未生成返回 404 |
| GET | /{sid}/spatial | 绑定记录的历史快照与回放数据，缺失时返回 `{"available":false}` |
| GET | /{sid}/spatial/grid | 对应的栅格字节，缺失时返回 404 |

独立的公开接口 `GET /api/spatial/replay` 和 `GET /api/spatial/replay/grid` 只返回固定合成演练数据。四个空间接口均不接受查询参数。JSON 中的 grid 包含 width、height、resolution、origin，samples 和 path 分别描述观测与计划。栅格响应类型为 `application/octet-stream`，长度为宽乘高。按 Int8Array 读取，-1 表示未知，0 至 100 表示占用概率百分比。详见[空间数据约定](spatial-v0.9.0.md)。

创建请求示例：

```json
{"incident_id":"EVT-API-0123456789AB","mode":"live"}
```

人工操作必须来自当前 `pending_action.actions`。客户端从该中断复制 interrupt_id、work_order_id 和 expected_version。后两项只在中断提供时回传。传输重试使用相同 action_id 和相同正文。

```json
{
  "action_id":"operator-submit-0001",
  "action":"approve",
  "interrupt_id":"从当前会话读取",
  "work_order_id":"WO-EVT-API-0123456789AB",
  "expected_version":1,
  "note":"已核对现场观测与方案",
  "evidence_refs":[]
}
```

工单操作包括 approve、reject、acknowledge、feedback、return_for_followup、accept、request_review。补证和复核中断可以提供 supply_photo、reassess、record_review。feedback 与 supply_photo 必须附同源、同任务、同点位的新证据 ID。服务端写入操作席位、UTC 时间和演练标记。状态冲突返回 409，权限错误返回 403，非法输入返回 400，缺少模型配置返回 503。异步执行错误记录在会话 error 及事件日志内。

## SSE

每条 SSE 帧有数值 id，data 是一个 JSON 对象。schema_version 为 1，event_id 格式为 session_id/sequence，其余字段为 session_id、incident_id、sequence、timestamp、type、provenance 和 payload。空闲期间发送注释心跳。重连时重新携带令牌，传最后已消费的数字序号。每个订阅拥有独立游标。

- session.created / started / failed / completed / cancelled 描述执行生命周期。
- agent.started / message / handoff / completed / failed 和 graph.updated 描述真实业务节点与 Graph 的进展。agent.message.payload 就是现有 Message，包括 id、reply_to、sender、recipient、kind、text 与领域 payload。
- tool.started / completed / unavailable / failed / rejected 描述只读证据、检索和归档工具。model.started / completed / failed 记录实际 Provider 尝试、模型名称和可用的 Token 用量。
- [V0.9.1 传感工具](sensors-v0.9.1.md) 沿用 SSE v1。按 call_id 合并工具状态。data.observations 是有数量上限的观测，data.comparisons 和 data.gaps 记录支持编号和待核查项。evidence_bundle 中的 sensor_result 描述查询结果。含有传感记录的报告增加 sensor_refs 和 sensor_fusion。只有 source 为 photo 的观测可访问原图接口。没有传感上传或原批次下载接口。
- evidence.loaded / requested / unavailable / created、knowledge.requested / retrieved / unavailable 携带证据来源、缺口或精确版本摘录。evidence.created 表示本次人工操作登记了新抓拍关联。
- approval.required / received、workorder.created / updated、report.created、lesson.pending_review 对应中断与业务落库。
- 会话可为 queued、running、waiting_human、waiting_evidence、needs_review、failed、completed、cancelled。resolved 是工单验收状态。实体设施是否恢复还需现场证据和工程确认。

```bash
curl -N -H "Authorization: Bearer $SWARM_OPERATOR_TOKEN" \
  -H 'Last-Event-ID: 12' "http://127.0.0.1:8765/api/swarm/sessions/$SESSION_ID/stream"
```
