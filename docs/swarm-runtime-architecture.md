# Runtime 与持久化

`server.py` 按配置加载 Live 运行时。HTTP 线程处理请求，运行时在线程池调度 StateGraph。每个工作目录使用 Linux flock 取得独占执行权，进程内按 session ID 串行调度。SSE 订阅者只读事件日志。

```mermaid
flowchart TD
    Start[已上报证据] --> Sense
    Sense --> Analysis
    Analysis -->|查询传感器| Sense
    Analysis -->|人工补拍| Human
    Analysis -->|知识请求| RAG
    RAG --> Analysis
    Analysis -->|通过业务校验的方案| Handle
    Analysis -->|无需处置、需复核或规则拦截| Human
    Handle -->|草案、签收、反馈或复核| Human
    Human -->|校验通过的工单操作| Handle
    Human -->|补拍或重新研判| Sense
    Human -->|登记复核结论| End[结束本次执行]
    Handle -->|已验收工单| Summarize
    Summarize --> Report[持久化报告]
    Report --> Lesson[登记待审经验]
    Lesson --> End
```

State 使用 TypedDict。节点根据当前 Message 的 recipient 和 kind 调用原有 Agent Core。人工操作进入 handle_turn 的业务状态机。人工登记的高风险、方案风险为高或未评估、观测冲突及方案仍有缺口均进入复核。no_action 也会等待人工判断。每次调用使用持久化历史重建 IncidentContext，Analysis 所需图像从 EvidenceStore 读取并校验长度和 SHA-256。未知的 ROS 时间保持空值。

节点串行更新 messages，采用默认替换语义。更新包含当前完整历史；没有并行追加 reducer。SQLite 业务表另以消息 ID 去重。状态中保留证据 ID、精确版知识摘录及公开业务摘要，图像字节仅存于读取和推理调用的短生命周期对象。图中只注册固定业务函数。模型输出接受 schema 和业务引用两层校验。

## 数据所有权

| 位置 | 持久化内容与约束 |
|---|---|
| evidence/evidence.sqlite3 和原图 | 原始证据、人工登记、原始事件。evidence_followups 以证据 ID 为主键绑定补证，绑定后登记锁定 |
| swarm/checkpoints.sqlite3 | SqliteSaver 保存 Graph snapshot、待执行节点和 Interrupt；thread_id 等于 session_id |
| swarm/operations.sqlite3 | sessions 保存生命周期、原始预算、累计用量；messages、orders、actions、reports 保存业务记录；turns 保存已提交的节点结果；events 保存每会话单调序号 |
| rag/knowledge.sqlite3 | 审核状态、来源、文档版本及 Embedding；候选经验以事件和工单组合键去重 |

## 崩溃窗口

- 节点输出、工单或报告、消息和业务事件在同一事务提交。若提交后 Checkpoint 尚未前进，重跑节点按「会话、输入消息、节点」读取原结果。尚未提交的外部模型请求在恢复时可能再次计费，每次发起请求前已计入持久化预算。
- 等待节点先 interrupt，恢复后才生成操作消息。服务端核对动作、interrupt ID、工单版本、授权、证据归属和幂等键。反馈动作通过 SQLite ATTACH 将补证关联与业务操作一同提交。部署应保持 operations 和 evidence 库的默认回滚日志模式。
- 操作登记后进程意外退出时，重启读取 Checkpoint，仅对仍匹配的中断发送 Command(resume)。若已越过该中断，从当前 snapshot 前进。
- 经验提交发生在独立数据库。报告先持久化；若提交经验成功后进程退出，同一候选调用 RagStore 的已有幂等接口取回原编号。审核和 Embedding 由知识库人工审核流程完成。
- 取消会话后运行中的模型请求可以返回，运行时在持久化输出前检查状态并丢弃取消后的结果。正常关停等待执行线程收尾。人工等待期间不累计节点执行时间。异常退出时按持久化开始时间保守计入未结束节点的用时。
- 默认每个事件一个会话，重复创建返回已有 ID。归档或取消状态保留历史。高并发多实例、跨主机恢复、逐用户权限和复核后的新方案版本属于后续部署工作。

图执行使用 `graph.stream(..., stream_mode='updates', durability='sync')`。Graph 更新记录为 graph.updated，业务事件与工具完成状态进入业务日志。客户端从日志游标追赶和去重。模型重试只在 Provider 层执行，避免与节点级自动重试叠加。

版本依据与语义参考见 [Graph API 与 Reducer](https://docs.langchain.com/oss/python/langgraph/graph-api)、[中断与 Command](https://docs.langchain.com/oss/python/langgraph/interrupts)、[持久化](https://docs.langchain.com/oss/python/langgraph/persistence)、[Streaming](https://docs.langchain.com/oss/python/langgraph/streaming) 和 [故障处理](https://docs.langchain.com/oss/python/langgraph/fault-tolerance)。
