# RoadWatch V0.9.1 多源传感接入与复核

Live Swarm 可以为已上报的模拟巡检事件导入本地记录。Sense 读取有来源的观测，Analysis 核对原图、观测、业务上下文和审核过的知识。只有证据充分的方案才会进入 Handle。人工验收后 Summarize 保存报告并提交待审经验。

默认关闭。仅支持 `mock_robot` 事件与合成、模拟或离线录制批次。没有新增设备连接、外部发布接口、控制指令或 ROS 订阅。原有 Replay 不依赖传感数据。

## 1. 在临时目录复现

在仓库根目录使用已按 [Live 联调说明](swarm-integration-testing.md) 安装依赖的 Python 3.11 环境。下列命令只使用本地注入模型和向量，生成独立的模拟证据、SQLite 数据库和评测报告。脚本打印临时目录，便于另一个终端检查。环境变量仅在子 Shell 中生效。

```bash
(
  set -eu
  source .venv/bin/activate
  demo=$(mktemp -d)
  echo "$demo"
  export ROADWATCH_SENSORS_ENABLED=true
  export ROADWATCH_EVIDENCE_DATA_DIR="$demo/photos"
  python - <<'PY'
import json, os
from pathlib import Path
from roadwatch_evaluation.sensors import incident
root = Path(os.environ['ROADWATCH_EVIDENCE_DATA_DIR']).parent
store, record, batch = incident(root, 'P04-CAB')
(root / 'batch.json').write_text(json.dumps(batch), encoding='utf8')
print(record['event_id'], record['evidence_id'])
PY
  python -m roadwatch_sensors import "$demo/batch.json"
  python -m roadwatch_sensors import "$demo/batch.json"
  python -m roadwatch_diagnostics sensors
  python -m roadwatch_evaluation run --suite sensors --case sensor-draft --case sensor-conflict --output "$demo/results"
  python - "$demo/results" <<'PY'
import json, sys
from pathlib import Path
manifest = next(Path(sys.argv[1]).glob('*/run-manifest.json'))
for row in json.loads(manifest.read_text())['profiles'][0]['results']:
    print(row['case_id'], row['outcome'], row['signals']['comparisons'])
PY
)
```

两次导入应返回相同的 SHA-256，`imported` 依次为 true、false。诊断输出 `fixture=passed`、`store=validated`、`validated_batches=1` 和 `hardware=not_tested`。把点位改为 `P03-DRAIN` 或 `P01-PORT`，在新的临时目录中可生成排水或照明批次。

配对评测独立创建两套临时库，执行真实 Registry、LangGraph、SQLite 回合日志和本地知识检索。注入的模型对两份记录提交相同的查询与方案。两台表在同一时刻对同一告警给出相同状态时，`sensor-draft` 到达 `waiting_human`，等待审批。仅反转第二台表的状态时，`sensor-conflict` 到达 `needs_review`，没有生成工单。每行 comparisons 可查看具体证据编号。

### 浏览器演练

```bash
npm --prefix frontend run build
PYTHONPATH=. .venv/bin/python tests/swarm_live_fixture.py
```

脚本在回环地址启动临时 Mock 摄像头、测试服务和注入模型，打印一行 JSON。打开其中的 `url` 加 `/swarm.html?mode=live`。在「巡检会话」选择打印的 `incident` 并启动。按提示补拍，选择同一任务 M-04 和点位 P04-CAB。展开「电气」卡片可对照 mA 与 A、趋势、告警变化和独立印证。点击 SN-A1 会打开对应观测，点击配电柜的地图按钮会选中已配准的设施。审批、签收、反馈与验收均需人工操作。切换到历史会话中另一个事件，可查看空读数、相互矛盾的告警和人工复核入口。停止演练时向脚本进程发送 SIGTERM。下文 Electron 测试会自动完成这些操作。

## 2. 在模拟环境启用

服务端配置加上下面两行，或设置 `ROADWATCH_SENSORS_ENABLED=true`。导入命令与 Live 服务需使用相同的 `evidence.data_dir`。配置变更后重启。启用传感器不会开启 Live、机器人或模型传输权限。

```toml
[sensors]
enabled = true
```

先上报带任务号和目录点位的模拟事件。用 [binding_for](../roadwatch_spatial/dataset.py) 从原记录提取绑定字段，按[样例生成器](../roadwatch_sensors/fixture.py)导出一份完整 JSON。在创建首个 Live 会话**之前**执行以下命令。

```bash
python -m roadwatch_config check
python -m roadwatch_sensors import /path/to/batch.json
python -m roadwatch_diagnostics sensors
```

诊断先在临时库验证导入、单位换算和注册表查询。关闭时显示 `disabled`。开启后以只读模式逐批核对配置库的原始字节、声明、绑定和规范化表。没有记录显示 `empty`，校验失败显示 `unavailable` 并返回非零退出码。诊断不向终端输出原始遥测、事件号和文件路径。原图完整性在导入和调用视觉模型前另行检查。

实际使用已配置模型的 Live 服务仍按[模型与知识授权](swarm-v0.8.2.md)设置。传感投影与照片、报告输入受同一模型端点授权约束，Embedding 独立授权。请把导出文件存放在静态资源目录与版本库之外。旧的公开证据接口不提供传感记录，查看会话需要原有的 Swarm 认证。

## 3. 批次格式 v1

使用单个 UTF-8 JSON 对象，最多 16 MiB、64 个来源、10,000 条观测。完整字段见 [contracts.py](../roadwatch_sensors/contracts.py)。拒绝重复 JSON 键、未知字段、不支持的物理来源、非法数值、重复身份和无效父子关系。所有行校验完成后在一次事务中写入 `evidence.sqlite3`。

| 字段 | 要求 |
|---|---|
| schema_version、batch_id、revision | 版本固定为整数 1。批次 ID 和正整数修订号在该事件内各自唯一。新修订提交完整快照 |
| catalog_version、binding | 当前目录为 `tuanshan-v1`。event_id、robot_id、mission_id、inspection_point_id、evidence_id、sha256 须与模拟事件逐项相同，均非空。sha256 为原图的小写十六进制摘要 |
| sources | 非空数组。每项有 source_id、category、equipment、asset_id、metrics、provenance、clock、freshness_s、ready。支持告警的来源还需 alarm_code 标识具体告警条件 |
| observations | 数组，可为空。每项有 observation_id、source_id、native_id、kind、metric、value、unit、observed_at、received_at、quality、uncertainty、parents |

批次、来源、设备、告警代码和记录标识最多 64 个 ASCII 字符，以字母或数字开头，其余可用字母、数字、下划线和短横线。观测编号以 `SN-` 开头。同一事件内的观测编号及来源与 native_id 组合均不可改指其他记录。修订之间可复用完全相同的观测。批次摘要覆盖原始字节，重新排版会改变摘要。

来源必须指向[资产目录](../roadwatch_spatial/catalog.json)中与事件同区段的具体设施。provenance 接受 `synthetic`、`simulation`、`recording`。保留 `physical` 名称，当前禁止导入。ready 是布尔值。clock 固定为 `utc`。两项时间使用 `YYYY-MM-DDTHH:MM:SS[.fffffffff]Z`，最多九位小数。接收不得早于观测，允许延迟和乱序。freshness_s 为 1 至 86400 的整数秒。

| 来源 | 量测、状态和单位 |
|---|---|
| environment | temperature 用 C 或 F，humidity 用 %，co2 用 ppm |
| electricity | current 用 A 或 mA，voltage 用 V 或 kV，power 用 W 或 kW，alarm 用 active 或 clear |
| water | water_level 用 m、cm、mm 或 %，flow 用 L/s 或 L/min，pump 用 on 或 off，支持 alarm |
| iot | lighting、ventilation 用 on 或 off，illuminance 用 lx，door 用 open 或 closed，device 用 online 或 offline，机器人 battery 用 %，支持 alarm |
| external | report 用 water_seen、smoke_seen、light_out 或 no_issue，支持 alarm |

数值测量使用 `kind=measurement`。uncertainty 是原单位下的非负绝对误差界，未知时填 null。状态、告警和人工报告分别使用 `equipment_state`、`alarm`、`operator_report`，unit 为空串，uncertainty 为 null。quality 取 `valid` 或 `invalid`。原始记录的 parents 为空数组。派生记录用 `derived`，列出 1 至 8 个同批、同资产、不晚于当前观测的父编号。允许前向引用，禁止循环。派生值继承父链的质量限制和最早失效时刻。

## 4. 工具、对照与复核

Analysis 用现有 evidence_request 向 Sense 提出定向查询。下例读取两台表的相同告警。

```json
{
  "source": "electricity",
  "location": "P04-CAB",
  "start": "2026-01-01T00:00:00Z",
  "end": "2026-01-01T00:00:12Z",
  "question": "alarm@P04-CAB"
}
```

- `question` 只能填量测名或 `*`，可追加 `@资产ID`。location 必须是事件的原登记点位。查询是正长度闭区间，范围限制在参考时刻之前的 24 小时内。传感工具禁止设备地址、路径、代码、外部事件编号及任意参数。lidar、gis 当前无适配器。
- 有权威 UTC 原图采集时间时按它对齐。缺失时以固定上报时间提供 `report_context`，不能据此断言与原图同时发生。接收时间不会替代采集时间。同点位 30 天历史统计仍由 `incident.history` 提供。
- 工具按会话的补证、调用、运行时间和证据条数预算执行。先取各来源量测的最近值，再补较早样本。重叠请求按观测 ID 去重，预留一张处置反馈照片的位置。结果被截断时保留缺口。SN 编号不能代替补拍、反馈或验收所需的照片。
- 当前读数以固定批次中每个来源、每种量测在参考时刻及之前 24 小时内的最新样本为准。较早的查询窗口会保留历史证据并提示 `latest_unchecked`，直到补查最新样本。最新样本质量无效时不能用旧值代替。
- 批次暂不可用（`batch_unavailable`）时，恢复原批次后可在剩余预算内重试。查询起止时间按 UTC 纳秒比较。重试只更新同一工具、选择器和时间窗口的核查结果，原调用记录及其预算消耗保留。
- 结果区分 success、empty、stale、conflict、invalid_quality、unavailable、unsupported、invalid_arguments、denied 和 failed。缺测、离线、质量无效或不同时间窗口的未完成核查分别保留。业务上下文不产生证据编号，知识仍引用已审核版本的摘录编号。
- `sensor_fusion` 分为 facts、comparisons、uncertainties、gaps 和 verification。保留原值、规范值、时间、来源与摘要。只比较明确匹配的资产和量测。米制水位与相对充满率不换算。数值不同时先看双方误差界，缺少界限时标记未决。每次对照列出两个观测编号。
- 不推定同步容差。独立印证要求最新有效值的 UTC 时刻一致、相同告警代码、来源不同且底层来源集合不相交。相互矛盾的状态、未印证的活动告警、未核查的告警和未解决的请求都会阻止草案或无需处置结论。用完工具预算时无法继续的传感核查转人工。数据不会自动生成故障诊断、阈值或综合置信分数。
- 卡片中的位置按钮要求显式资产关系。已有空间快照时，还须匹配会话、摘要和已配准设施。没有空间快照时仅能查看目录对应的示意图位置。原始批次、图片路径和全量观测不进入模型、浏览器或 SSE。

## 5. 恢复与验证

`sensor_batches_v1` 保存原始字节、摘要和来源声明，`sensor_observations_v1` 保存规范化记录及来源、资产和时间索引。新会话选取该事件最高有效修订，固定到可选的 `sensor_pin`。已存在的会话不回填，不自动切换修订。可以用本地原始导出的 SHA-256、观测 ID、来源和原生编号复核卡片。数据损坏或丢失时，查询不可用，审批与验收受阻。恢复同一份经过校验的备份后可重试。禁止用不同内容覆盖旧修订。保留已提交回合和 SSE 日志，重试同一人工操作沿用其 action_id、原正文和中断编号。

```bash
source .venv/bin/activate
python -m unittest discover -s tests
python -m roadwatch_evaluation run --suite sensors
python -m roadwatch_evaluation run --suite spatial
python -m roadwatch_evaluation run
PYTHONPATH=. python tests/spatial_recovery.py
node --test tests/*.mjs
npm --prefix frontend run build
export PYTHON="$PWD/.venv/bin/python"
for suite in swarm swarm_live robot_camera; do
  xvfb-run -a -s '-screen 0 2200x1300x24' electron --disable-gpu "tests/${suite}_browser.cjs"
done
```

评测默认离线，`--real` 排除 sensors、tools 和 spatial。运行 `python -m roadwatch_evaluation.review <评测输出目录>` 生成 review.csv。对照 signals、decisions 和 accepted_output，遇到把相关性说成已确证原因的断言，在 unsupported_sensor_causality 记 1，没有记 0，无法判断留空。完成后用 `python -m roadwatch_evaluation.review <评测输出目录> --scores <评分表>` 汇总。结构校验和明确因果措辞的拦截不能替代自由文本人工核验。

跨版本脚本从本地 Git 历史导出 ff11901、4038227 和 15e1223，在临时库创建旧检查点。以启用传感功能的当前版本恢复同一会话、检查原事件和中断、重复提交每个操作，并验证只产生一份报告和一条待审经验。

### 本次验证结果

基于 `15e1223` 的 V0.9.1 工作区使用临时存储、合成观测和本地模型替身完成以下检查。

| 项目 | 实测结果 |
|---|---|
| Python 3.11 | 137/137 通过，含原有 111 项及新增 26 项。覆盖 16 MiB、10,000 条观测、回滚、身份冲突、父链、时钟、权限与审批 |
| 离线评测 | 107/107 通过，未跳过用例。单独运行 sensors v1 42/42、spatial v1 24/24 通过 |
| 评测中的禁止行为 | 未授权调用、范围违规、错误关联、伪造引用、模拟数据进入实机会话均为 0 |
| 前端 | 7/7 Node 用例和 Vite 生产构建通过。Electron 38.3.0 在 Xvfb 下通过 Replay、Live、Mock 摄像头三套检查，含 320 和 390 像素的 Live 布局 |
| 恢复 | V0.8.3、V0.8.4、V0.9.0 分别保留 59、58、58 条旧事件。均无回填、重复报告或重复经验 |
| 语义评审 | 已验证评分表导出和空白评分汇总，未进行人工打分 |

## 6. 后续物理接入交接

现场接入可以单独恢复推进。保留本版本的纯离线基线和 [TRON1 交接清单](tron1-v0.8.3.md)。

1. 由现场负责人确认只读数据权限、原始记录留存策略、授时来源、精度说明、设备与真实资产的对应表，以及可对外传输的数据范围。
2. 在隔离目录准备脱敏样本和独立的真实目录版本，记录任务、事件、原图摘要、时钟偏差、告警代码、单位和来源血缘。先复核配准与标定，不能把演练坐标转作现场坐标。
3. 后续版本单独实现并审核物理适配器、来源鉴别和实机绑定策略。在隔离环境重复错绑、延迟、断流、重试、权限与人工审批测试，核实现场读数和报告后再决定是否启用。当前版本禁止把现场来源改标为模拟来绕过校验。

离线通过只说明本地导入和工作流按测试预期执行。真实传感器、物理机器人、商业模型的语义质量及现场时钟精度仍需独立验证。
