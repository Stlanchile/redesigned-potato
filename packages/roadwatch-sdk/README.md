# @roadwatch/sdk 0.10.8

RoadWatch V0.10.8 私有 ESM 安装包，适配 HTTP V0.10.7 与 SSE v1。
在交付根目录先运行 `node verify.mjs`，对照 version.json 的 build 与 sdk.sha256 区分同版本 QoL 构建。
SDK 封装 14 项操作，其余 48 项沿用原 HTTP。使用 Node 26 或支持
JSON.parse 数字源文本、Fetch、Web Streams、AbortSignal.any 和 Web Crypto 的现代浏览器。
首次从全新交付目录执行 `npm init -y` 和
`npm install --offline --ignore-scripts --no-audit --no-fund ./package/roadwatch-sdk-0.10.8.tgz`。
按交付说明配置身份，运行 `node examples/doctor.mjs --summary`。

浏览器使用同源 session。先通过 `/auth/login` 登录。浏览器不会自行登录或持有服务端令牌。

```js
import {createRoadWatch} from '@roadwatch/sdk';
const rw = createRoadWatch({baseURL:'/api'});
try {
  const view = await rw.swarm.overview(sid);
  render(view.summary, view.next_step);
} finally {
  rw.close();
}
```

Node 服务端从 `@roadwatch/sdk/node` 导入 `createRoadWatch`，传入固定的 HTTPS
`baseURL`、`auth: 'token'` 和服务端 `token`。仅本机回环允许 HTTP。local_trusted 只供本机直连，禁止携带令牌或通过代理。
订阅在切换会话和卸载时调用 `close()`。人工动作必须先 `inspect` 并由操作员确认。
`check_result` 表示结果待核查，仅用原始句柄 `check`，禁止自动重发。
句柄仅在当前客户端内存中有效。完整步骤、错误恢复和兼容范围见随包交付的中文快速入门。
