import type {Transport} from './transport.js';
import type {RoadWatchClient} from './types.js';

export function agents({request}: Transport): RoadWatchClient['agents'] {
  return {
    list: options => request({operation:'listAgents', path:'/agents', schema:'AgentDirectory'}, options),
    status: options => request({
      operation:'getAgentTeamStatus', path:'/agents/status', schema:'AgentTeamStatus',
    }, options),
  };
}
