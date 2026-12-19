# @roadwatch/sdk 0.10.8

私有 ESM 安装包，面向 RoadWatch V0.10.7 HTTP 与 SSE v1。使用 Node 26 或支持
JSON.parse 数字源文本、Fetch、Web Streams、AbortSignal.any 和 Web Crypto 的现代浏览器。
从交付目录执行 `npm install --offline --ignore-scripts --no-audit ./package/roadwatch-sdk-0.10.8.tgz`。

在同源页面先通过 `/auth/login` 登录。浏览器不会自行登录或持有服务端令牌。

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
`baseURL`、`auth: 'token'` 和服务端 `token`。仅本机回环允许 HTTP。
订阅在切换会话和卸载时调用 `close()`。人工动作必须先 `inspect` 并由操作员确认。
`check_result` 表示结果待核查，仅用原始句柄 `check`，禁止自动重发。
句柄仅在当前客户端内存中有效。完整步骤、错误恢复和兼容范围见随包交付的中文快速入门。
