# RoadWatch V0.10.8 版本与回退

| 层级 | 兼容范围 |
|---|---|
| 应用 | V0.10.8，综合态势、智能体工作台和全局助手共用一个监听实例 |
| SDK | 私有 ESM 0.10.8，使用 version.json 中的 build 与 sdk.sha256 唯一识别本轮交付 |
| HTTP | V0.10.7，62 项操作，其中 SDK 封装 14 项，保留 48 项原 HTTP 入口，见[完整清单](sdk-quickstart.md) |
| 事件流 | SSE v1。连续原始序号与时间线 next_after 分开，按 bigint 或无损十进制处理 |
| 消费 | Node 26.2.0、npm 12.0.1，浏览器需支持 Fetch、Web Streams、AbortSignal.any、Web Crypto 和 JSON.parse 数字源文本 |
| 维护验证 | Python 3.11.16、TypeScript 5.9.3、Vite 8.4.2、Electron 45.7.0 |

浏览器用已登录的同源 session。服务端 token 仅由安全配置提供。本机 local_trusted 只允许授权的独占回环直连，禁止转发。
公开能力只描述配置。只读自检不调用模型、不抓拍、不审批。设备核验、工单验收和隐患核实分别确认。

保留原归档、消费工程及其 package-lock.json。升级时在新目录解压，核对独立 SHA-256 和内层清单，按快速入门重新安装。
同版本内容变化时不得沿用旧目录。需要回退时先停止工具，保留未决操作的授权记录，恢复旧交付目录、原 SDK 和对应锁文件，
在隔离工程中按旧锁文件离线安装，再运行旧版只读综合态势。不得清库、回滚业务回执、重发指令或解除风险锁。
