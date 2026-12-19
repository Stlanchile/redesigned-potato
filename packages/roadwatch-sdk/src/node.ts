import {client, endpoint} from './client.js';
import {requireInput} from './errors.js';
import type {ClientSettings, RoadWatchClient} from './types.js';

export {RoadWatchError} from './errors.js';
export type * from './types.js';

/** Node 服务端必须指定固定绝对地址。远端用 HTTPS 和安全注入的 token，本机直连禁止携带令牌。 */
export type NodeClientOptions = ClientSettings & {baseURL: string} & (
  | {auth: 'token'; token: string}
  | {auth: 'local_trusted'; token?: never}
);

export type ClientOptions = NodeClientOptions;

/** 创建 Node 服务端客户端。仅支持 token 或回环 local_trusted，不读取浏览器 Cookie。
 * 创建时不联网。完成后用 finally 调用 close()。
 * @example const rw = createRoadWatch({baseURL:'http://127.0.0.1:8899', auth:'local_trusted'}); */
export function createRoadWatch(options: NodeClientOptions): RoadWatchClient {
  requireInput(options && (options.auth === 'token' || options.auth === 'local_trusted'));
  const {base, origin} = endpoint(options.baseURL, options.auth === 'local_trusted');
  const headers: Record<string,string> = {};
  if (options.auth === 'token') {
    requireInput(typeof options.token === 'string' && /^[\x21-\x7e]+$/.test(options.token));
    headers.Authorization = 'Bearer ' + options.token;
  } else {
    requireInput(!('token' in options));
    headers.Origin = origin;
  }
  return client({base, credentials:'omit', headers}, options);
}
