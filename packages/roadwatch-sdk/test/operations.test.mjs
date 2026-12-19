import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import spec from '../../../contracts/openapi.json' with {type:'json'};
import {client, failure, incident, recovery, reply, sid, view} from './vectors.mjs';
import {RoadWatchError} from '@roadwatch/sdk';

const invoke={
  getHealth:rw=>rw.runtime.health(),
  getCapabilities:rw=>rw.runtime.capabilities(),
  getReadiness:rw=>rw.runtime.ready(),
  getRuntimeStatus:rw=>rw.runtime.status(),
  listAgents:rw=>rw.agents.list(),
  getAgentTeamStatus:rw=>rw.agents.status(),
  listSwarmSessions:rw=>rw.swarm.list(),
  createSwarmSession:rw=>rw.swarm.start({incidentId:incident}),
  getSwarmSession:rw=>rw.swarm.get(sid),
  getSwarmOverview:rw=>rw.swarm.overview(sid),
  getSwarmTimeline:rw=>rw.swarm.timeline(sid),
  getSwarmReport:rw=>rw.swarm.report(sid),
  async getSwarmStream(rw) {
    const {promise,reject}=Promise.withResolvers();
    const sub=rw.swarm.subscribe(sid,{onUpdate(){},onError:reject});
    try { await promise; }
    finally { sub.close(); }
  },
  async postSwarmAction(rw) {
    const decision=await rw.actions.inspect(sid);
    const outcome=await rw.actions.submit(decision,{action:'record_review',note:'核查'});
    assert.equal(outcome.state,outcome.error.status===503?'check_result':'rejected');
    throw outcome.error;
  },
};

// Injected responses exercise client handling of declared failures. They are
// deliberately separate from actual provider status and route coverage.
test('T04 verify all declared error statuses through their public method and trace', async()=>{
  const codes={400:'INVALID_REQUEST',403:'AUTH_REQUIRED',404:'NOT_FOUND',409:'EVIDENCE_CONFLICT',
    413:'BODY_SIZE_INVALID',415:'UNSUPPORTED_MEDIA_TYPE',503:'SERVICE_UNAVAILABLE'};
  const injected={};
  for (const [route,methods] of Object.entries(spec.paths)) {
    for (const [method,{operationId:name,responses}] of Object.entries(methods)) {
      if (!Object.hasOwn(invoke,name)) continue;
      injected[name]={};
      for (const key of Object.keys(responses)) {
        const status=Number(key);
        if(status<400) continue;
        const code=method==='post' && status===503?'WRITE_RESULT_UNKNOWN':codes[status];
        const calls=[],traces=[];
        const rw=client(async(url,init)=>{
          const path=new URL(url).pathname;
          if((name==='postSwarmAction'||name==='getSwarmStream') && path.endsWith('/overview')) {
            return reply(view);
          }
          calls.push([init.method,path]);
          if(status===503 && name==='getRuntimeStatus') {
            return reply(spec.components.schemas.RuntimeStatusError.const,status,code);
          }
          if(status===503 && name==='getReadiness') {
            return reply({scope:'live_intake',ready:false,reason_code:'CHECK_FAILED'},status,code);
          }
          return failure(status,code);
        },{onTrace:t=>traces.push(t)});
        try {
          if(status===503 && name==='getReadiness') {
            assert.equal((await invoke[name](rw)).reason_code,'CHECK_FAILED');
          } else {
            await assert.rejects(invoke[name](rw),e=>e instanceof RoadWatchError &&
              e.status===status && e.code===code && e.recovery===recovery[code],name+' '+key);
          }
          assert.deepEqual(calls,[[method.toUpperCase(),route.replace('{sid}',sid)]]);
          const matched=traces.filter(t=>t.operationId===name);
          assert.equal(matched.length,1);
          assert.equal(matched[0].status,status);
          assert.equal(matched[0].code,code);
          assert.equal(matched[0].recovery,recovery[code]);
          injected[name][key]=code;
        } finally { rw.close(); }
      }
    }
  }
  assert.equal(Object.keys(injected).length,14);
  assert.equal(Object.values(injected).flatMap(Object.keys).length,46);
  if (process.env.RW_CHECK_DIR) {
    writeFileSync(join(process.env.RW_CHECK_DIR,'injected.json'),JSON.stringify(injected,null,2)+'\n',{flag:'wx'});
  }
});
