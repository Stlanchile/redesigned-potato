# V0.8.3 TRON1 现场交接

先前现场人员已报告物理网络连通、ROS 压缩图像连续传输和证据抓拍成功。本次维护只验证本地模拟环境。十分钟实机稳定性、实机摄像头浏览器验收、新实机事件上报、实机 Live Swarm 和实机回执拍摄与验收均待恢复现场后执行。

## 恢复条件

保持 Windows 和 WSL 网络配置不变。先确认机器人相机、ROS 压缩图像话题和 HTTP 桥已启动，桥提供 /api/status、/stream 和 /api/frame 接口（见 [桥协议](robot-gateway-v0.2.md)）。核对 .env.robot.example 中的桥地址、TRON1-01、ROBOT_SOURCE=robot、帧龄上限和可写证据目录。使用同一运行环境、原持久化目录、单一服务进程。裸启动默认关闭机器人。

经现场授权后，在项目根目录运行以下命令。network 会访问外部网络，field 合并网络与机器人检查。robot 只检查 TCP、HTTP 与相机状态，不抓拍。

```bash
source .venv/bin/activate
set -a
source .env.robot.example
set +a
python -m roadwatch_diagnostics robot
python -m roadwatch_diagnostics network
python -m roadwatch_diagnostics field
python server.py
```

稳定性检查也会访问外网。另一个加载相同配置的终端可运行 `python -m roadwatch_diagnostics stability --duration 600 --interval 30`。核对桥 fresh、age_s 和话题，再检查中台 http_reachable、camera_fresh、gateway_frame_fresh 均为 true、stream_state 为 streaming、帧数递增且 age_s 在阈值内。用 tests/field_camera_browser.cjs 传入已启动的本地服务地址观察双窗口和刷新。网络可达本身无法证明图像有效。

经授权后方可抓拍。按[证据流程](inspection-evidence-v0.3.md)核对原图字节数、SHA-256、real_robot 来源、任务和人工登记点位。验收回执使用中断后同机器人、同任务和点位的新图。Live 还需操作席授权、模型配置和已建索引的审核知识库。模型图像和 Embedding 文本分别核准可信地址或外发权限，商业提供方验证另行授权。参见 [V0.8.2](swarm-v0.8.2.md)。
