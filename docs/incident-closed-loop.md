# V0.10.4 联合演练指南

使用 Linux x86_64、Python 3.11、Node、npm、Xvfb、unzip 和支持沙箱的 Electron。只在本地回环地址运行。标准开发入口保持默认相机、模型和传感配置。

```bash
python3.11 -m venv .venv
.venv/bin/python -m pip install --require-hashes -r requirements-swarm-linux-cp311.txt
npm --prefix frontend ci
.venv/bin/python -m scripts.isolated_dev dev --port 5186 --backend-port 8884 --simulate-devices
```

## 重跑

在完整 Git 历史的独立工作树根目录执行。先下载脚本锁定的官方压缩包。每次运行都会核对 SHA-256。

```bash
set -eu
export REPORT_DIR=$(mktemp -d /tmp/roadwatch-v0104.XXXXXXXX)
export ELECTRON_ARCHIVE="$REPORT_DIR/electron-v45.7.0-linux-x64.zip"
curl -fsSL https://github.com/electron/electron/releases/download/v45.7.0/electron-v45.7.0-linux-x64.zip -o "$ELECTRON_ARCHIVE"
.venv/bin/python -m unittest discover -s tests -p 'test_incident_closed_loop*.py' -v
PYTHONPATH=.:tests .venv/bin/python tests/device_upgrade.py
.venv/bin/python -m scripts.check --all --report "$REPORT_DIR/all.json"
for n in 01 02 03; do
  export RW_CLOSED_LOOP_REPORT_DIR="$REPORT_DIR/round-$n"
  bash scripts/test-electron.sh closed-loop
done
```

联合夹具启动临时认证服务，使用独立证据库、运行日志、检查点、知识库、设备库与浏览器配置。MockRobot 提供标有 SIM 的三张合成图。采集时刻固定用于双路观测匹配，任务和工单时间使用实际演练时间。模型替身只申请证据和知识，融合由生产规则完成。Node Mock 独立验证合同及交互，无法验证 SQLite、传感导入和 LangGraph 恢复。

## 验收证据

每轮目录包含 manifest.json、timeline.md、assertions.json、screenshots、传感原始导出和 logs/deliveries.json。清单依次记录一致、下次任务、冲突、独立、旧授权、P04、P04-CAB 七个事件。原始演练数据仅供本地核对。退出时服务自动关闭并清理临时数据库和浏览器配置。检查结束后保留报告，停止标准开发入口使用 Ctrl+C。失败轮次另存，修复后重新连续执行。

| 场景 | 核查入口 |
| --- | --- |
| 01 错目标 | test_mission_device_flow 和 contracts/journeys.mjs 分别验证 P04 与 P04-CAB |
| 02 冲突 | test_incident_closed_loop 的普通 HTTP 提案和旧授权，Electron 冲突按钮及零命令、零投递 |
| 03 依据变化 | 更正、撤销、新批次先提交、命令先提交及回执重放 |
| 04 回读偏差 | test_device_verification 和 development_browser 的 sim-mismatch |
| 05 未知结果 | test_device_gateway、device_upgrade 的超时、重启、锁定及投递计数 |
| 06 连接恢复 | development_browser 的断流、丢失响应、跨页和重复点击 |
| 07 退回 | 检查同一工单七个版本、三张不同原图、设备 r4 到 r7 及隐患未核实 |
| 08 下次巡检 | 经验审核后在目标历史查看退回原因，采纳或不采纳，刷新核对选择 |

设备侧遇到 assessment_blocked 时先核对批次、绑定、原图及会话状态。人工备注无法恢复执行权。工单退回后必须重新抓拍，原图编号或内容重复会被拒绝。已审建议仅供参考，正式复检仍由任务结束规则生成。

## 回退

停止全部写入进程并等待事务和设备独占锁释放。整体备份证据、设备、运行日志、检查点、知识库、原图和 SQLite 伴随文件。在隔离副本验证旧版读取，保留新增登记及采纳记录。旧版本缺少联动约束时保持模拟执行关闭。逐条核对命令、回执、占用和风险锁定，禁止删除数据库、清锁或恢复到命令提交前的快照。不得重发未知结果的命令。
