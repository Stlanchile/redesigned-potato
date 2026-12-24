# RoadWatch V0.11.2 部署与开发边界

应用 V0.11.2 使用私有 SDK 0.10.8（QoL 构建见交付包 `version.json`）、HTTP V0.11.2 和 SSE v1。
此处说明配置与历史升级路径。独立部署、长稳、现场硬件及商业模型仍需各自验证。
开发联调按[隔离启动](development.md#启动与隔离)进行。只拿到私有包时参阅[接入单](sdk-delivery.md)。
[独立遥测](telemetry.md)默认关闭。只允许读取本机既有转发或显式选择的上位机路由。不得在浏览器暴露上游地址。

[接口清单](sdk-quickstart.md#接口对照)区分 14 项 SDK 映射与 62 项原 HTTP 操作。升级 SDK 无需迁移数据库。
从含设备记录的版本升级或回退时，同时参照[设备库与风险锁](development.md#v0102-核验摘要核查及数据库回退)，
保留完整业务回执、数据库伴随文件及证据原图。仅在隔离副本演练。

## V0.9.3 历史迁移适用范围

以下备份提示适用于跨越 V0.9.3 任务历史访问保护的升级。

升级前请按[巡检任务与运行历史](missions-v0.9.3.md)整体备份证据、操作日志、检查点、知识、空间导出及传感记录。旧版缺少任务数据的访问保护，回退必须同时恢复对应的旧版备份。

受管知识的模型和向量传输均须绑定各自受信端点并按版本授权。配置迁移、诊断与评测命令见 [模型接入与评测](swarm-v0.8.2.md)。

## 当前环境准备

使用 Linux x86_64、Python 3.11.16、Node 26.2.0 和 npm 12.0.1。在独立部署副本的仓库根目录准备环境。

```sh
python3.11 -m venv .venv
.venv/bin/python -m pip install --require-hashes -r requirements-swarm-linux-cp311.txt
npm --prefix frontend ci --ignore-scripts --no-audit
npm --prefix frontend run build
(umask 077 && cp -n .env.example .env)
.venv/bin/python -m roadwatch_config check
.venv/bin/python server.py
```

配置检查会验证参数并在存储目录或其最近的现有父目录写入临时文件，不发出模型请求。默认端口 8765。公开能力接口 /api/runtime/capabilities 只报告部署选项，在线状态需读取实际设备状态、帧时间和模型执行结果。

## 单机展演

在 .env 填入 ROADWATCH_PROFILE=presentation，直接从本机浏览器访问 http://127.0.0.1:8765/swarm.html 。启用 Live 前按模型服务填写 base URL、analysis_model、summarize_model，以及服务要求的 Key。向模型发送图像需要现场数据授权后显式开启。依据 .env.robot.example 填写只读桥地址和机器人编号并启用 robot.enabled。模拟桥必须使用 mock 来源。

本地检索无需配置嵌入服务。升级前先[备份并在副本上演练迁移](knowledge-v0.9.2.md)。开发演练可在独立库中使用 `python -m roadwatch_rag seed` 和 `python -m roadwatch_rag index`。现场资料须逐版审核、核验和发布。`python -m roadwatch_diagnostics knowledge` 可在本机检查可用资料与索引。Live 配置缺失时可访问 /swarm.html?mode=replay。development 默认 Replay，/swarm.html?mode=live 始终指向 Live 页面。

local_trusted 专用于独占单机。服务检查回环绑定、对端、Host、转发头、读取请求的页面来源及写请求 Origin。不要向代理、端口转发、隧道或不可信本地进程开放该端口。去除所有代理标记并改写 Host 的透明转发与本地进程无法从 HTTP 层区分。

## 多席位

使用 production 和 session，生成独立随机的 ROADWATCH_SECURITY_SESSION_SECRET（至少 32 字符）和 ROADWATCH_SECURITY_LOGIN_PASSWORD（至少 16 字符），通过私有环境提供。production 模板默认将证据、知识库与运行状态隔离到 data/production 下，可按部署调整，单独开启 swarm.enabled。反向代理终止 HTTPS，保留浏览器的 Host，只允许代理访问后端。操作员先访问 /auth/login，通过独立的操作员口令登录。浏览器使用 HttpOnly、SameSite=Strict、Secure Cookie；每个请求验证会话，写操作验证 Origin。会话到期或进程重启后重新登录。非生产回环 HTTP 测试可显式关闭 secure_cookie。

从 V0.8.0 升级时关闭曾输入部署令牌的旧标签页，在服务端轮换曾交给浏览器的令牌。

token 模式适用于 API 客户端，使用 Authorization: Bearer 加服务端配置的随机令牌（至少 24 字符）。Swarm 页面使用浏览器会话或本机信任。不要把 API 凭据放入浏览器、URL 或构建变量。

## 运维边界

本版本提供共享操作席，未实现个人账号、分权、登录限速或多进程会话共享。正式部署需配置入口访问控制、登录限速、备份和审计；普通中台读取接口仍可读取现场数据，代理应保护整个站点。一个 Runtime 目录仅允许一个进程持有，保留 SQLite 数据库及配套日志进行一致性备份。生产模板本身不能证明部署安全。演练资料、真实设备连接和外部服务健康需分别验证。

完整的配置名、默认值及旧环境映射见 [配置参考](configuration.md)。
