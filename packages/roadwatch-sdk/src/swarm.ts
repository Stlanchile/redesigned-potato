import {requireInput} from './errors.js';
import {cursor} from './precision.js';
import {is, record, sessionPath, sessions} from './validation.js';
import type {Transport} from './transport.js';
import type {RoadWatchClient, StartSessionInput, SwarmTimeline} from './types.js';
import {subscribe} from './stream.js';

function startBody(input: StartSessionInput) {
  requireInput(record(input) && Object.keys(input).length === 1);
  if (Object.hasOwn(input, 'incidentId') && is('EventId', input.incidentId)) {
    return {incident_id: input.incidentId};
  }
  requireInput(Object.hasOwn(input, 'evidenceId') && is('EvidenceId', input.evidenceId));
  return {evidence_id: input.evidenceId};
}

function pageValid(page: SwarmTimeline, sid: string, after: bigint, limit: number) {
  if (page.session_id !== sid || page.items.length > limit ||
      page.next_after < after || (page.has_more && page.next_after <= after)) return false;
  let previous = after;
  for (const item of page.items) {
    if (item.sequence <= previous || item.sequence > page.next_after ||
        item.sequence > page.last_sequence) return false;
    previous = item.sequence;
  }
  return page.has_more ? page.next_after < page.last_sequence :
    page.next_after === (page.last_sequence > after ? page.last_sequence : after);
}

export function swarm(http: Transport): RoadWatchClient['swarm'] {
  const {request} = http;
  const overview: RoadWatchClient['swarm']['overview'] = async (sid, options) =>
    request({operation:'getSwarmOverview', path:sessionPath(sid) + '/overview', schema:'SwarmOverview',
      verify: v => v.session_id === sid}, options);
  return {
    list: options => request({operation:'listSwarmSessions', path:sessions, schema:'SwarmSessions'}, options),
    async start(input, options) {
      const data = startBody(input);
      return request({operation:'createSwarmSession', path:sessions, schema:'SwarmSession',
        body:JSON.stringify(data), verify: v => !data.incident_id || v.incident_id === data.incident_id}, options);
    },
    async get(sid, options) {
      return request({operation:'getSwarmSession', path:sessionPath(sid), schema:'SwarmSession',
        verify: v => v.session_id === sid}, options);
    },
    overview,
    async timeline(sid, options = {}) {
      const {after: input = 0n, limit = 20} = options;
      requireInput(Number.isInteger(limit) && limit >= 1 && limit <= 100);
      const after = cursor(input);
      return request({operation:'getSwarmTimeline', schema:'SwarmTimeline',
        path:sessionPath(sid) + '/timeline?after=' + after + '&limit=' + limit,
        verify: page => pageValid(page, sid, after, limit)}, options);
    },
    subscribe: (sid, handlers) => subscribe(http, overview, sid, handlers),
    async report(sid, options) {
      return request({operation:'getSwarmReport', path:sessionPath(sid) + '/report', schema:'SwarmReport'}, options);
    },
  };
}
