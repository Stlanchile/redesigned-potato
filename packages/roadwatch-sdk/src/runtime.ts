import type {Transport} from './transport.js';
import type {RoadWatchClient} from './types.js';

export function runtime({request}: Transport): RoadWatchClient['runtime'] {
  return {
    health: options => request({operation:'getHealth', path:'/health', schema:'Health'}, options),
    capabilities: options => request({
      operation:'getCapabilities', path:'/runtime/capabilities', schema:'RuntimeCapabilities',
    }, options),
    ready: options => request({operation:'getReadiness', path:'/ready', schema:'LiveReadiness'}, options),
    status: options => request({
      operation:'getRuntimeStatus', path:'/runtime/status', schema:'RuntimeStatus',
    }, options),
  };
}
