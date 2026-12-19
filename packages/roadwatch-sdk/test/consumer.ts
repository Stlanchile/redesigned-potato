import {createRoadWatch, RoadWatchError, type ActionResult, type Readiness, type SwarmOverview} from '@roadwatch/sdk';
import {createRoadWatch as nodeClient, type ClientOptions as NodeOptions} from '@roadwatch/sdk/node';
const rw = createRoadWatch({baseURL:'/api'});
const serviceOptions: NodeOptions = {baseURL:'https://example.invalid', auth:'token', token:'synthetic'};
const service = nodeClient(serviceOptions);
const sid = 'SWARM-' + '1'.repeat(32);
const view: SwarmOverview = await rw.swarm.overview(sid);
const cursor: bigint = view.last_sequence;
const ready: Readiness = await service.runtime.ready({onTrace(t) { t.requestId?.toLowerCase(); }});
if (ready.ready) {
  const code: 'OK' = ready.reason_code;
  console.log(code);
} else {
  // @ts-expect-error an unavailable service cannot have reason OK
  const code: 'OK' = ready.reason_code;
}
await rw.swarm.start({evidenceId:'EV-' + 'F'.repeat(32)});
await rw.swarm.start({incidentId:'EVT-API-0123456789AB'});
// @ts-expect-error both selectors
await rw.swarm.start({incidentId:'a',evidenceId:'b'});
// @ts-expect-error neither selector
await rw.swarm.start({});
await rw.swarm.timeline(sid,{after:cursor,limit:100});
// @ts-expect-error low
await rw.swarm.timeline(sid,{limit:0});
// @ts-expect-error high
await rw.swarm.timeline(sid,{limit:101});
// @ts-expect-error browser has no token auth
createRoadWatch({auth:'token',token:'test'});
// @ts-expect-error node needs a trusted base and token
nodeClient({auth:'token'});
const decision = await rw.actions.inspect(sid);
if (decision && decision.pending_action.actions.includes('approve')) {
  // @ts-expect-error immutable basis
  decision.evidence.photos.pop();
  // @ts-expect-error unknown action
  await rw.actions.submit(decision, {action:'force',note:'ok'});
  // @ts-expect-error feedback needs a new photo
  await rw.actions.submit(decision, {action:'feedback',note:'ok'});
  // @ts-expect-error empty supply list
  await rw.actions.submit(decision, {action:'supply_photo',note:'ok',evidence_refs:[]});
  await rw.actions.submit(decision, {action:'feedback',note:'ok',evidence_refs:['id']});
  const result: ActionResult = await rw.actions.submit(decision,{action:'approve',note:'ok'});
  if (result.state === 'check_result') {
    const e: RoadWatchError = result.error;
    console.log(e.kind, result.submission.id);
    await rw.actions.check(result.submission);
    // @ts-expect-error explicit confirmation is required
    await rw.actions.replay(result.submission,{confirmed:false});
    await rw.actions.replay(result.submission,{confirmed:true});
  } else if (result.state === 'stale') {
    // @ts-expect-error no submission for a stale decision
    await rw.actions.check(result.submission);
  }
}
rw.swarm.subscribe(sid, {onUpdate: v => console.log(v.summary)}).close();
rw.close();
service.close();
