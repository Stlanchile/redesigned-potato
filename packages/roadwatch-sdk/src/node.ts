import {client, endpoint} from './client.js';
import {requireInput} from './errors.js';
import type {ClientSettings, RoadWatchClient} from './types.js';

export {RoadWatchError} from './errors.js';
export type * from './types.js';

export type NodeClientOptions = ClientSettings & {baseURL: string} & (
  | {auth: 'token'; token: string}
  | {auth: 'local_trusted'; token?: never}
);

export type ClientOptions = NodeClientOptions;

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
