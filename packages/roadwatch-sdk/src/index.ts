import {client, endpoint} from './client.js';
import {requireInput} from './errors.js';
import type {ClientOptions, RoadWatchClient} from './types.js';

export {RoadWatchError} from './errors.js';
export type * from './types.js';

export function createRoadWatch(options: ClientOptions = {}): RoadWatchClient {
  requireInput(options && typeof options === 'object');
  const {auth = 'session', baseURL = '/api'} = options;
  const origin = globalThis.location?.origin;
  requireInput(origin && (auth === 'session' || auth === 'local_trusted') && !('token' in options));
  const {base} = endpoint(baseURL, auth === 'local_trusted', origin);
  return client({base, credentials:auth === 'session' ? 'same-origin' : 'omit', headers:{}}, options);
}
