import {createRoadWatch, RoadWatchError} from '@roadwatch/sdk/node';

export function showError(error) {
  if (error instanceof RoadWatchError) {
    const {kind, status, requestId, code, recovery} = error;
    console.error({kind, status, requestId, code, recovery});
  } else console.error('请检查本地环境与输入。');
}

export async function run(fn) {
  const {RW_SDK_URL: baseURL, RW_SDK_AUTH: auth, RW_SDK_TOKEN: token} = process.env;
  let rw;
  try {
    if (!baseURL || !['token', 'local_trusted'].includes(auth) ||
        (auth === 'token' ? !token : token !== undefined)) {
      console.error('请设置 RW_SDK_URL 和 RW_SDK_AUTH。仅 token 模式需要 RW_SDK_TOKEN。');
      process.exitCode = 1;
      return;
    }
    rw = createRoadWatch({baseURL, auth, ...(auth === 'token' && {token})});
    await fn(rw);
  } catch (error) {
    showError(error);
    process.exitCode = 1;
  } finally {
    rw?.close();
  }
}
