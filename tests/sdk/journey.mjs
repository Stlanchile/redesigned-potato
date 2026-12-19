// This module runs unchanged in the external Node project and the sandboxed
// browser. All business reads and writes use the public SDK. Setup and transport
// fault injection are supplied by the fixture.
function expect(value, message) {
  if (!value) throw Error(message);
}
async function waitFor(read, label) {
  for(let i=0;i<200;i++){
    const value=await read();
    if(value) return value;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw Error('Timeout waiting for '+label);
}
export async function expectError(promise, properties) {
  try { await promise; }
  catch(error) {
    expect(Object.entries(properties).every(([k,v])=>error[k]===v),'Unexpected SDK error '+error.kind+' '+error.code);
    return;
  }
  throw Error('Unexpected SDK success');
}

export function audit() {
  const traces=[], requests=[], ids=new Set();
  return {
    traces, requests,
    fetch(url,init) {
      const path=new URL(url).pathname.replace(/SWARM-[a-f0-9]{32}/,'{sid}');
      requests.push({path,method:init.method});
    },
    trace(t){traces.push(t);},
    summary() {
      const operations={};
      for(const t of traces) {
        expect(t.requestId && !ids.has(t.requestId),'Missing or duplicated request ID');
        ids.add(t.requestId);
        const counts=operations[t.operationId]??={};
        const key=String(t.status)+(t.code?' '+t.code:'');
        counts[key]=(counts[key]??0)+1;
      }
      expect(traces.length===requests.length,'SDK request/trace count mismatch');
      const paths={};
      for(const {path,method} of requests) {
        const key=method+' '+path;
        paths[key]=(paths[key]??0)+1;
      }
      return {operations,paths,requests:requests.length};
    },
  };
}

export async function probes(rw, mode) {
  expect((await rw.runtime.health()).status==='ok','HTTP health');
  const caps=await rw.runtime.capabilities();
  expect(caps.authentication.mode===mode,'Authentication mode');
  const ready=await rw.runtime.ready();
  const status=await rw.runtime.status();
  expect(ready.ready && status.readiness.ready,'Live not ready');
  expect(status.components.model.state==='unknown','Model availability must stay unknown');
  const directory=await rw.agents.list();
  expect(directory.agents.map(a=>a.id).join()==='sense,analysis,handle,summarize','Agent roster');
  return rw.agents.status();
}

export async function dashboard(rw, auth, mode) {
  if (mode==='empty') {
    const team=await probes(rw,auth);
    expect(team.total_sessions===0 && team.human_pending_count===0,'Expected an empty team');
    return;
  }
  expect((await rw.runtime.health()).status==='ok','Unreachable service');
  expect((await rw.runtime.capabilities()).authentication.mode===auth,'Authentication mismatch');
  const ready=await rw.runtime.ready();
  expect(!ready.ready && (await rw.agents.list()).agents.length===4,'Unavailable Live or missing roster');
  if (mode==='disabled') {
    expect(ready.reason_code==='LIVE_DISABLED','Unexpected disabled reason');
    const status=await rw.runtime.status();
    expect(status.readiness.reason_code==='LIVE_DISABLED','Unexpected runtime status');
    await expectError(rw.agents.status(),{status:503,code:'LIVE_DISABLED'});
  } else {
    expect(mode==='outage' && ready.reason_code==='CHECK_FAILED','Unexpected probe failure');
    await expectError(rw.runtime.status(),{status:503,code:'SERVICE_UNAVAILABLE'});
  }
}

export async function journey(rw, auth, provider, setup, audit, extra) {
  const initial=await probes(rw,auth);
  const result={initialSessions:initial.total_sessions};
  expect(initial.human_pending_count===initial.total_sessions &&
    initial.session_counts.needs_review===initial.total_sessions,'Seed not ready on first read');
  expect(initial.total_sessions===(provider==='python'?1:0),'Unexpected seed count');
  expect(audit.traces.every(t=>t.attempt===1),'Initial probe was retried');
  if(initial.total_sessions) {
    const review=initial.pending_items[0].session_id;
    const view=await rw.swarm.overview(review);
    expect(audit.traces.at(-1).attempt===1 && view.status==='needs_review','Seed overview race');
    expect(view.assessment.finding==='conflict' && view.assessment.severity==='unassessed' &&
      view.evidence.sensors.filter(s=>s.usage==='conflict').map(s=>s.id).join()==='SN-A1,SN-A2' &&
      !view.pending_action.actions.includes('approve'),'Conflict lost or elevated');
    result.conflict={sources:2,severity:view.assessment.severity};
    if(extra) result.storage=await extra.history(review);
  }
  const seed=await setup.seed();
  const before=audit.requests.length;
  const {session_id:sid}=await rw.swarm.start({incidentId:seed.incident});
  expect(audit.requests.length===before+1,'Creation issued additional calls');
  expect((await rw.swarm.start({evidenceId:seed.evidence})).session_id===sid,'Evidence reuse');
  expect((await rw.swarm.list()).some(s=>s.session_id===sid),'Session not listed');
  expect((await rw.swarm.get(sid)).incident_id===seed.incident,'Incident mismatch');
  await expectError(rw.swarm.report(sid),{status:404,code:'NOT_FOUND'});
  const decide=action=>waitFor(async()=>{
    const d=await rw.actions.inspect(sid);
    return d?.pending_action.actions.includes(action)?d:null;
  },action);
  const first=await decide('supply_photo');
  const old=await decide('supply_photo');
  const baseline=audit.requests.length;
  const view=await rw.swarm.overview(sid);
  result.assistant=audit.requests.length-baseline;
  expect(result.assistant===1 && view.next_step.owner==='operator','Assistant request count');
  const team=await rw.agents.status();
  expect(team.pending_items.some(i=>i.session_id===sid),'Missing team pending item');
  const updates=[], errors=[], states=[];
  const sub=rw.swarm.subscribe(sid,{
    onUpdate:v=>updates.push(v), onError:e=>errors.push(e.kind), onState:s=>states.push(s),
  });
  try {
    const snapshot=await sub.ready;
    expect(snapshot.session_id===sid && snapshot.status==='waiting_evidence','Initial snapshot');
    await waitFor(()=>sub.state==='open','authenticated SSE');
    const firstPage=await rw.swarm.timeline(sid,{limit:1});
    expect(firstPage.has_more && firstPage.items.length===1,'First timeline page');
    const photo={action:'supply_photo',note:'同点位补拍',evidence_refs:[await setup.photo(seed)]};
    const sending=rw.actions.submit(first,photo);
    await expectError(rw.actions.submit(first,photo),{kind:'input'});
    const lost=await sending;
    expect(lost.state==='check_result' && lost.error.status===202,'Expected a truncated success');
    const checked=await rw.actions.check(lost.submission);
    expect(checked.state==='registered','Exact approval.received not found '+checked.error?.kind);
    await expectError(rw.actions.replay(lost.submission,{confirmed:true}),{kind:'input'});
    if(auth==='token') await waitFor(()=>states.includes('recovered'),'SSE resume');
    const approval=await decide('approve');
    const stale=await rw.actions.submit(old,photo);
    expect(stale.state==='stale','Stale interrupt was reused');
    const second=await rw.actions.submit(approval,{action:'approve',note:'操作员已核对依据'});
    expect(second.state==='check_result' && second.error.status===202,'Second lost reply');
    const uncertain=await rw.actions.check(second.submission);
    expect(uncertain.state==='check_result' && uncertain.error.kind==='network','Missing event became proof');
    expect(audit.requests.filter(r=>r.path.endsWith('/actions')).length===2,'Read-only check sent a POST');
    await expectError(rw.actions.replay(second.submission,{confirmed:false}),{kind:'input'});
    const replay=rw.actions.replay(second.submission,{confirmed:true});
    await expectError(rw.actions.replay(second.submission,{confirmed:true}),{kind:'input'});
    expect((await replay).state==='registered','Explicit replay');
    await expectError(rw.actions.replay(second.submission,{confirmed:true}),{kind:'input'});
    result.reconciliation={checked:checked.state,unproven:uncertain.state,replay:'registered',stale:stale.state,
      proofId:lost.submission.id,replayId:second.submission.id,after:String(lost.submission.after),
      replayAfter:String(second.submission.after)};
    for (const action of ['acknowledge','feedback','accept']) {
      const decision=await decide(action);
      const fields={action,note:'已人工核对'};
      if(action==='feedback') fields.evidence_refs=[await setup.photo(seed)];
      const response=await rw.actions.submit(decision,fields);
      expect(response.state==='registered','Action failed '+action+' '+response.error?.code);
    }
    const last=await waitFor(()=>updates.find(v=>v.status==='completed'),'subscription final snapshot');
    expect(last.work_order.accepted && last.report_available && last.status==='completed','Unverified order');
    expect((await rw.actions.inspect(sid))===null,'Completed incident still has a decision');
    const report=await rw.swarm.report(sid);
    expect(report.report_markdown && report.citations.length>0 && report.lesson_candidate.status==='pending_review',
      'Report and citations');
    result.citations=report.citations.length;
    const items=[...firstPage.items];
    let page=firstPage;
    for(let i=0;page.has_more && i<100;i++) {
      page=await rw.swarm.timeline(sid,{after:page.next_after,limit:5});
      items.push(...page.items);
    }
    expect(!page.has_more && items.some(i=>i.type==='report.created'),'Pagination lost the report');
    const receipts=items.filter(i=>i.type==='approval.received').map(i=>i.action);
    expect(receipts.join()==='supply_photo,approve,acknowledge,feedback,accept','Duplicate or missing side effect');
    result.receipts=receipts;
    result.timelineItems=items.length;
    result.actionPosts=audit.requests.filter(r=>r.path.endsWith('/actions')).length;
    expect(result.actionPosts===6,'Write count');
    expect(errors.join()===(auth==='token'?'network':''),'Subscription errors '+errors.join());
    result.subscription={updates:updates.length,states,last:last.status};
  } finally {
    sub.close();sub.close();
  }
  expect(sub.state==='closed','Subscription not released');
  if(extra) result.restart=await extra.restart(sid,result.reconciliation,result.receipts);
  return result;
}
