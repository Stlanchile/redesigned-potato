import {client, endpoint} from './client.js';
import {requireInput} from './errors.js';
import type {ClientOptions, RoadWatchClient} from './types.js';

export {RoadWatchError} from './errors.js';
export type * from './types.js';

/** 创建浏览器同源客户端。默认使用已登录的 session，禁止传入 token。
 * 创建时不联网，离开站点时调用 close()。本机直连需后端明确启用。
 * @example const rw = createRoadWatch({baseURL:'/api'}); */
export function createRoadWatch(options: ClientOptions = {}): RoadWatchClient {
  requireInput(options && typeof options === 'object');
  const {auth = 'session', baseURL = '/api'} = options;
  const origin = globalThis.location?.origin;
  requireInput(origin && (auth === 'session' || auth === 'local_trusted') && !('token' in options));
  const {base} = endpoint(baseURL, auth === 'local_trusted', origin);
  return client({base, credentials:auth === 'session' ? 'same-origin' : 'omit', headers:{}}, options);
}
