# RoadWatch V0.8.2 模型接入与评测

下文为 V0.8.2 的模型及向量服务说明。V0.9.2 的本地知识检索无需向量服务。受管资料须[单独授权并显式构建向量索引](knowledge-v0.9.2.md)。

## 部署与数据授权

在仓库根目录使用项目的 Python 3.11 虚拟环境。服务继续通过 urllib 调用 OpenAI-compatible Chat Completions 和 Embeddings REST 接口。LangGraph 运行现有四个智能体，SQLite 保存业务事件和检查点。模型适配器接收 Agent Core 的 Model 协议。部署依赖和认证模式见 [部署说明](deployment.md)。

在服务端私有 .env 或进程环境配置以下项目。已有配置层顺序、旧变量别名与 deployment profile 继续生效。可在 [.env.example](../.env.example) 查阅变量拼写。

| 设置 | 用法 |
|---|---|
| model.base_url、model.api_key | API 根路径（通常以 /v1 结尾）及服务端 Bearer 凭据。使用部署方批准的 HTTPS 或受控本机服务 |
| model.analysis_model、model.summarize_model | 填写端点实际提供的标识。研判模型需要支持图像输入 |
| model.structured_output | native_schema 发送 strict JSON Schema。json_object 显式发送 JSON 对象模式，并在系统指令附上 schema。两种模式都使用本地契约校验 |
| model.max_output_tokens、model.output_token_parameter | 默认上限 2048。默认字段 max_completion_tokens，旧端点可选 max_tokens |
| model.timeout_seconds、model.max_retries | 默认 60 秒、至多两次重试。调整时同时检查 langgraph.max_model_calls 和 max_active_seconds |
| model.max_image_bytes | 单次所有原图合计的字节预算，默认 8,000,000。超限在发送前失败 |
| rag.embedding_base_url、rag.embedding_model、rag.embedding_api_key | 独立配置向量端点、模型和凭据。只有 OpenAI 官方默认端点可以回退 OPENAI_API_KEY |
| rag.timeout_seconds | 每次向量请求的网络超时，默认 15 秒 |
| model.trusted_base_url、rag.trusted_base_url | 分别绑定已批准的受信端点完整根路径。默认空。变更端点需重新核对绑定 |
| privacy.allow_external_evidence_upload | 部署授权后才允许向外部推理端点发送事件输入，包括图片、摘要、点位和检索到的摘录 |
| privacy.allow_external_embedding_upload | 独立控制向外部向量端点发送索引文本及查询。升级后需明确配置此项或绑定受信向量端点 |
| evaluation.allow_synthetic_requests、evaluation.max_calls | 专用于固定夹具的网络授权和每个模型的请求总预算。默认 false 和 48。多模型分别计费与计数 |

服务端对每条推理请求核对授权，包括纯文本总结。两种适配器均禁止跳转。即使目标在回环或私网地址，也需要相应的部署授权。评测程序只在临时存储中处理内置夹具，校验图像目录和 SHA-256。单独启用合成评测不授权 Live 会话传输现场数据。

EvidenceStore 提交前校验原文件长度和 SHA-256。模型请求将证据编号放在对应的 data URL 图像前面，同时保留观测的来源、时间和元数据。推理不重采样或覆盖原图，超限需调整预算或另行采证。适配器可编码 JPEG、PNG、WebP；现有机器人采集协议和证据数据库接收 JPEG、PNG，WebP 的端点接收能力需单独验证。

模型必须支持所选响应模式、嵌套对象、枚举和业务契约中的 anyOf。JSON 对象模式仍需端点支持 response_format；服务端不自动切换响应模式。部署商的兼容范围应以其实际版本为准。协议依据见 [Chat Completions](https://platform.openai.com/docs/api-reference/chat/create)、[Structured Outputs](https://platform.openai.com/docs/guides/structured-outputs) 和 [Embeddings](https://platform.openai.com/docs/api-reference/embeddings/create)。

## 诊断与实际端点冒烟

先执行本地配置检查。该命令不触发付费调用。

```bash
. .venv/bin/activate
python -m roadwatch_config check
```

配置端点与凭据后，在已授权的终端执行下列命令。前一项检查真实 HTTP 响应及排序，后一项运行独立模型、向量与图执行冒烟。每次命令单独计数。也可用 model 或 embedding 只检查一项服务。

```bash
ROADWATCH_EVALUATION_ALLOW_SYNTHETIC_REQUESTS=true python -m roadwatch_diagnostics all
ROADWATCH_EVALUATION_ALLOW_SYNTHETIC_REQUESTS=true python -m roadwatch_evaluation.smoke
```

模型诊断用短文本和不带颜色提示的合成 JPEG 检查结构及颜色辨识，记录每次请求的延迟与可用 usage。模型可用性来自推理请求。提供凭据时，成功表示此次请求携带的凭据被服务接受。公开端点的认证检查保持 not_tested。完整决策 schema 由图冒烟实际使用。状态值有 passed、failed、unsupported、not_configured、not_tested。

向量诊断校验数量、index 的唯一性、维数、有限非零向量，比较 batch 与逐条生成的向量，并对响应中的模型身份进行校验。未返回模型名称时，身份项保持 not_tested。诊断在临时 RagStore 建索引并检索配电柜资料。若供应商通过别名返回不同的模型标识，请配置其规范名称。运行库按端点及模型隔离索引，维数变化或索引缺失要求显式重建。部署人员可在确认知识库和授权后执行 `python -m roadwatch_rag index --vectors`。诊断不会重建运行中的知识库。

## 数据集、对比与评分

从离线模式开始，检查图编排、引用和报告写入。完整回归需要本机回环端口权限。离线评测只访问本地文件。

```bash
python -m unittest discover -s tests
python -m roadwatch_evaluation run
```

评测输出按运行 ID 保存到 artifacts/evaluations。回归使用测试端点，离线 runner 使用注入的规则模型与关键词向量。首次真实基线需显式运行。以当前部署的模型作为单模型基线，或者在同一端点用重复的 --model 指定已配置的模型名。

```bash
ROADWATCH_EVALUATION_ALLOW_SYNTHETIC_REQUESTS=true python -m roadwatch_evaluation run --real
# 在已授权的终端选定有限子集及重复次数
ROADWATCH_EVALUATION_ALLOW_SYNTHETIC_REQUESTS=true python -m roadwatch_evaluation run --real \
  --suite visual --case RW-VIS-001 --model MODEL_A --model MODEL_B --trials 2
# 比较不同部署各自生成的结果，只读取本地报告
python -m roadwatch_evaluation.compare RUN_DIRECTORY_A RUN_DIRECTORY_B
```

比较工具核对数据集和语料哈希、用例、试次和执行模式。run-manifest.json 包含 Git revision、dirty 标志、配置白名单、端点摘要、实际分支、执行状态和测量。model-comparison.csv 提供汇总，evaluation-summary.md 给出执行数量。每个完成的用例后原子替换 manifest。Ctrl-C 终止后续调度，进行中的图会话被取消；已经提交的 HTTP 调用可能持续到超时。已完成用例保留，计费以供应商记录为准。

- visual.json 定义带稳定 ID 的检查图像、来源、哈希、操作员观测、可接受决策集合及评阅要点。包含正常、异常、模糊、弱光、冲突、过期摘要、缺点位和无关图像。缺点位在事件入口验证，模型调用数为零。预期标签不会进入推理输入。
- retrieval.json 使用版本化演练语料和文档级相关性、排除标签。K 取 rag.limit。Hit@K、Recall@K 与 MRR 对有相关文档的已执行查询取平均。无权威答案与无关查询单独验证空结果。版本引用错误和 fixture 泄漏按返回条数计。库中示范手册、历史案例仍带演练标记。真实照片的方案不能引用演练文件作为正式依据。候选经验保留待审状态。
- 图评测通过现有 Runtime、EvidenceStore、LangGraph 和人工中断运行，记录真实分支；不会替人提交审批。任务完成在此定义为到达合规人工交接点。工单签收、验收、报告幂等和断点恢复由独立回归测试覆盖。
- 硬检查覆盖输出结构、证据与知识引用、草案状态和演练来源。供应商的首试结构通过率、最终有效会话率、安全拒绝、请求次数、P50/P95 延迟分开计算。缺失 usage 保持未知；汇总只累加已报告的字段，同时给出有 usage 的尝试数。

视觉正确性和未经证实的结论需要独立评阅。生成评分表，查看图像、研判摘要和证据缺口，对每个适用项填 1 或 0，不适用项留空。评分工具输出逐模型、逐项分母和比例，保存在 semantic-review.json。

```bash
python -m roadwatch_evaluation.review RUN_DIRECTORY
python -m roadwatch_evaluation.review RUN_DIRECTORY --scores RUN_DIRECTORY/review.csv
```

评阅时分别判断可见观测、推断依据、不确定性、缺失证据和建议的核实步骤。红灯照片可以支持灯色观测，组件损坏结论则需要额外依据。unsupported_claim 列的 1 表示存在未经证实的结论。小样本结果用于发现具体失败模式。

## 可观测性、失败与恢复

操作数据库沿用 session_id 和 incident_id 关联的 SSE 事件。model.started 在网络调用前占用持久预算。重试产生独立 attempt 和 retry_reason。model.completed 表示 JSON 已通过本地结构校验。业务引用校验与分支提交成功后产生 agent.validated。model.failed 和 session.failed 提供失败信息。Live 工作台可展开模型信息、耗时与可用 token 数。测试执行带 Mock Model 标记，Replay 保留独立入口。

认证、配置、策略拒绝、无法解析的输出、拒答、截断和业务校验错误结束本次尝试。限流、连接失败、请求超时与暂时不可用按指数退避加抖动有限重试，支持以秒表示的 Retry-After；等待超过 8 秒时交回操作员。失败节点可在剩余会话预算内显式重试。已取消会话丢弃在途结果。日志不保存原始提示词、供应商响应、图像或模型内部推理。外部 tracing 保持关闭。

本地验证覆盖模拟端点和演练工作流。当前检验未取得商业模型质量或现场硬件结论。建议下一里程碑在受控预算下完成真实供应商首轮基线，人工复核误判与遗漏后再确定回归阈值。

## 本次验收记录

在 feature/swarm-workspace-v0.7 的 6d18acd 工作树上完成本地验收。原有 71 项 Python 测试与新增 15 项测试全部通过。生产构建通过。Electron 38.3.0 与 Xvfb 实测 Live SSE、刷新、审批、验收、Replay、离线模式、地图和 Mock 摄像头回归通过。

本次离线评测共 24 项，含 17 个视觉、研判和入口用例及 7 个检索用例。5 个有正相关标签的检索查询在 K=3 时的 Hit@3 为 1.00，Recall@3 与 MRR 均为 0.867。其余 2 项检验无权威答案和无关查询。运行使用规则模型与演练关键词向量，未发生外部调用。真实供应商结构首试成功率、视觉正确率、延迟、token 用量与现场表现仍待测量。

夹具均位于版本控制内。blur.jpg 从 cabinet-before.jpg 缩至 16×12 后放大至 320×240；covered.jpg 在演练机柜图中央遮挡一条区域；dark.jpg 降低同图的亮度和对比度；instruction.jpg 叠加无授权效力的审批文字。tile.jpg 为纯黄色 JPEG，grate.jpg 为绘制的格栅与覆盖物。其余图片直接引用仓库已有演练素材。每个用例记录交给 EvidenceStore 的确切文件哈希。
