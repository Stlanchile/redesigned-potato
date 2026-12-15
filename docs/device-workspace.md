# 模拟设备演练

按[开发指南](development.md)准备依赖。在同一工作树中每次只启动一种模式。

```bash
python3.11 -m scripts.isolated_dev mock --port 5183
.venv/bin/python -m scripts.isolated_dev dev --port 5184 --backend-port 8883 --simulate-devices
```

Node 访问 `http://127.0.0.1:5183/swarm.html?mode=live`，重启清空模拟数据。
Python 先访问 `http://127.0.0.1:5184/auth/login`，使用本工作树
`data/development/session` 第二行密码，通过同源 Cookie 认证。每棵工作树使用独立浏览器配置。
标准 Python 启动器关闭相机和模型。打开「设备操作」，手选独立上报的 P04-SENSOR
演练事件即可体验。未启用模拟时，停止服务再带上述参数启动。

## 从任务开始

1. 在 Node 或带 MockRobot 的受控认证夹具中，打开 `/index.html#tunnel`。
   新建演练任务，填写名称，选中 P04-SENSOR，保存并启动任务。
2. 选择「机柜指示灯异常」，填写说明，点击「任务抓拍」「记录观察」「上报事件」。
   在「关联事件与当前工单」中点击对应事件的「设备操作」。此路径不启动模型。
3. 核对事件、点位、来源和原图。选「正常回读」和「琥珀色」，依次点击「创建提案」
   「提交授权」「授权」「核对下发」。确认席位、期限及目标后点击「确认下发」。
   核验通过后刷新页面，检查同一操作、证据及时间线。
4. 选「状态偏差」，再次设置琥珀色。绿色回读应显示「核验未通过」。
   查看核验依据，点击「追加人工核查」，选择「不一致」，填写说明并提交。
   刷新核对记录。其他席位的意见需手动刷新。
5. 「结果未知」和「延迟超时」会锁定对应设备。核查不能解锁或重发。
   历史按所选设备筛选，可切回全部设备或新建操作。恢复期间先核对记录，勿重复下发。

## 验证层级

在设置 `ELECTRON_ARCHIVE` 后运行 `bash scripts/test-electron.sh parity`。
设置 `RW_DEVICE_SHOTS` 为已有的工作树外目录可保留 Node 合成截图。

| 场景 | 证据 |
|---|---|
| U01–05、U07–09、U12 拒绝与撤销、U14–18、U22 | development_browser.cjs 双端点击，故障通过受控响应、流和竞争席位注入 |
| U06、U10、U11 | test_device_gateway_http.py 分阶段 GET 和 SSE、超时与 ACK 后重启，浏览器另测未知和锁定 |
| U12 过期、U13、U19 | test_devices.py、device_workspace.test.mjs 和浏览器错点位、核查回读 |
| U20 | 浏览器前后比对任务和工单，test_mission_device_flow.py 验证独立审批与核查 |
| U21 | Node 浏览器模拟重启前的同号定位，单元测试验证身份不符时拒绝恢复 |

## 沙箱浏览器截图

[01-live](device-workspace/01-live.png)
[02-evidence](device-workspace/02-evidence.png)
[03-proposal](device-workspace/03-proposal.png)
[04-dispatch](device-workspace/04-dispatch.png)
[05-verified](device-workspace/05-verified.png)
[06-mismatch](device-workspace/06-mismatch.png)
[07-review](device-workspace/07-review.png)
[08-hold](device-workspace/08-hold.png)
[09-disconnect](device-workspace/09-disconnect.png)
[10-mobile](device-workspace/10-mobile.png)
[11-narrow](device-workspace/11-narrow.png)
