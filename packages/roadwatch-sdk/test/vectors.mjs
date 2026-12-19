import examples from '../../../contracts/examples.json' with {type:'json'};
import spec from '../../../contracts/openapi.json' with {type:'json'};
import {createRoadWatch} from '@roadwatch/sdk/node';

export const recovery = spec['x-roadwatch-recovery'];
export const vector = schema => structuredClone(examples.find(e=>e.schema===schema && e.valid).value);
export const view = vector('SwarmOverview');
export const sid = view.session_id;
export const incident = view.incident_id;
export const session = {
  session_id:sid, incident_id:incident, mission_binding:null, status:'queued', pending_action:null,
  error:null, work_order:null, work_order_version:null, report_id:null, lesson_id:null,
};
export const origin = 'http://127.0.0.1:8889';
export const client = (fetch, options={}) =>
  createRoadWatch({baseURL:origin, auth:'local_trusted', fetch, ...options});
export function reply(value, status=200, code, headers={}) {
  return new Response(typeof value === 'string' ? value : JSON.stringify(value), {
    status, headers:{'Content-Type':'application/json', 'X-Request-ID':'a'.repeat(32),
      ...(code ? {'X-RoadWatch-Error-Code':code, 'X-RoadWatch-Recovery':recovery[code]} : {}),
      ...headers},
  });
}
export const failure = (status, code, headers) => reply({error:'private'}, status, code, headers);
export const stream = body => new Response(body, {headers:{
  'Content-Type':'text/event-stream; charset=utf-8', 'X-Request-ID':'b'.repeat(32)}});
export const frame = (seq, extra={}) => 'id: '+seq+'\ndata: '+JSON.stringify({
  session_id:sid, incident_id:incident, event_id:sid+'/'+seq, sequence:JSON.rawJSON(String(seq)),
  timestamp:view.as_of, schema_version:1, type:'session.started', payload:{}, provenance:view.provenance, ...extra,
})+'\n\n';
export const tick = () => new Promise(resolve=>setImmediate(resolve));
