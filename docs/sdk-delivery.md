# RoadWatch 前端接入单

应用 V0.11.2 · 私有 SDK 0.10.8 · HTTP V0.11.2 · SSE v1。用 `version.json` 中的 `build` 和 `sdk.sha256` 区分同版本构建。
消费端准备 Node 26.2.0、npm 12.0.1、tar 和 sha256sum。向维护者取得归档、独立摘要、已就绪的本机演练地址及授权。无需 Python、Electron 或 TypeScript。

## 从空目录接通

把一份归档及同名 `.sha256` 放在空目录。先与维护者提供的摘要核对，再解压。每次换包使用新目录，避免旧缓存和锁文件干扰。

```bash
sha256sum -c roadwatch-sdk-*.tar.gz.sha256
tar -xzf roadwatch-sdk-*.tar.gz
cd roadwatch-sdk-*-qol-*/
```

以下命令适用于本机直连演练。把 8899 替换为维护者公布的端口。校验失败立即停止。自检退出码 2 表示降级，确认服务允许接单后再进入工作台。

```bash
node verify.mjs
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ./package/roadwatch-sdk-0.10.8.tgz
export RW_SDK_URL=http://127.0.0.1:8899
export RW_SDK_AUTH=local_trusted
unset RW_SDK_TOKEN
node examples/doctor.mjs
node examples/doctor.mjs --summary --json
node examples/dashboard.mjs
```

看到四角色和团队数字后即已读到受保护状态。模型未知，实机未测。仅支持 session 的实例请在同源登录页登录并使用[浏览器示例](sdk-examples/doctor-browser.mjs)。服务端 token 仅由维护者安全注入，勿复制到网页或命令行。

## 让三个入口指向同一会话

综合态势只读。选择[演练场景](sdk-scenarios.md)，按启动信息配置地址和合成事件号 `INCIDENT_ID`。工作台按事件会创建或复用会话。已有会话用 `node examples/workbench.mjs --sid "$SID"`。助手只读。

```bash
node examples/workbench.mjs --incident "$INCIDENT_ID"
# 在另一终端进入同一交付目录，沿用同一实例和身份，将工作台显示的会话号赋给 SID。
node examples/assistant.mjs "$SID"
```

工作台用 `inspect` 核对，`submit` 后输入 `YES` 才发出动作。结果未知时先 `check`，授权交接用 `handoff`，分享诊断只用 `summary`。核查无结论且原客户端仍在时才可经 `replay` 和 `REPLAY` 同号原文重放。用 `quit` 退出，句柄随之失效。自动结束的命令会释放客户端。维护者用 Ctrl+C 结束场景。

[完整快速入门及 14 + 62 项接口](sdk-quickstart.md) · [版本与回退](sdk-compatibility.md) · [排障与首次接入记录](sdk-troubleshooting.md)
