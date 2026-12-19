import assert from 'node:assert/strict';
import {once} from 'node:events';
import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRoadWatch, RoadWatchError} from '@roadwatch/sdk/node';
import * as browser from '@roadwatch/sdk';
import {audit, dashboard, journey, expectError} from './journey.mjs';
import {fixtures, withholdReceipt} from './fixtures.mjs';
import {interruptStream,truncate} from './cut.mjs';

for(const [path,name] of [['','index'],['/node','node']]) {
  const local=resolve('node_modules/@roadwatch/sdk/dist/'+name+'.js');
  assert.equal(realpathSync(fileURLToPath(import.meta.resolve('@roadwatch/sdk'+path))),local);
}
assert.equal(browser.RoadWatchError,RoadWatchError);
assert.equal(typeof browser.createRoadWatch,'function');
assert.throws(()=>import.meta.resolve('@roadwatch/sdk/dist/client.js'),{code:'ERR_PACKAGE_PATH_NOT_EXPORTED'});

async function control(command,id) {
  process.send({command,id});
  const [response]=await once(process,'message');
  return response;
}

function storage(rw, setup, record) {
  return {
    async history(review) {
      const items=[];
      let page=await rw.swarm.timeline(review,{limit:1});
      const first=page.last_sequence;
      assert(first>255n);
      await control('append');
      for(let i=0;i<100;i++) {
        items.push(...page.items);
        if(!page.has_more) break;
        page=await rw.swarm.timeline(review,{limit:1,after:page.next_after});
      }
      assert(!page.has_more);
      assert.equal(page.last_sequence,first+1n);
      const conflict=items.find(item=>item.type==='evidence.conflict');
      assert(conflict.sequence>200n);
      const empty=await rw.swarm.timeline(review,{after:first});
      assert.deepEqual(empty.items,[]);
      assert.equal(empty.next_after,first+1n);
      for(const n of [2n**53n-1n,2n**53n,2n**53n+1n,2n**63n-1n]) {
        assert.equal((await rw.swarm.timeline(review,{after:n})).next_after,n);
      }

      const held=[];
      let release;
      await control('lock');
      try {
        await assert.rejects(rw.agents.status(),{status:503,code:'STORAGE_BUSY'});
        await assert.rejects(rw.swarm.timeline(review),{status:503,code:'STORAGE_BUSY'});
        await rw.swarm.overview(review,{onTrace(t){
          held.push({attempt:t.attempt,status:t.status,code:t.code,ms:Math.round(performance.now())});
          if(t.attempt===2) release=control('unlock');
        }});
      } finally { await (release ?? control('unlock')); }
      assert.deepEqual(held.map(t=>t.status),[503,503,200]);
      assert(held[1].ms-held[0].ms>=245 && held[2].ms-held[1].ms>=495);

      const mission=await setup.managed();
      await control('hide',mission.evidence);
      const before=record.requests.length;
      try {
        await assert.rejects(rw.swarm.start({incidentId:mission.incident}),{status:409,code:'EVIDENCE_CONFLICT'});
      } finally { await control('restore'); }
      assert.equal(record.requests.length,before+1);
      return {historicalEvents:Number(first),appended:1,emptyAdvanced:true,lateConflict:Number(conflict.sequence),
        int64:4,held,missingOriginal:409};
    },
    async restart(sid,proof,receipts) {
      const before=await rw.swarm.get(sid);
      const {approvals,...counts}=await control('restart',sid);
      assert.deepEqual(counts,{actions:5,'approval.received':5,'report.created':1,'session.completed':1});
      assert.deepEqual(await rw.swarm.get(sid),before);
      assert((await rw.swarm.overview(sid)).work_order.accepted);
      assert.deepEqual(approvals.map(r=>r.action),receipts);
      assert.equal(new Set(approvals.map(r=>r.client_action_id)).size,5);
      assert.equal(approvals[0].client_action_id,proof.proofId);
      assert.equal(approvals[1].client_action_id,proof.replayId);
      assert(BigInt(approvals[0].sequence)>BigInt(proof.after));
      assert(BigInt(approvals[1].sequence)>BigInt(proof.replayAfter));
      return {...counts,approvals};
    },
  };
}

async function run({url,token,provider,mode}) {
  const record=audit(), writes=[], accepted=[], after=[];
  const auth=token ? {auth:'token',token} : {auth:'local_trusted'};
  const setup=fixtures(url,token?{Authorization:'Bearer '+token}:{Origin:url});
  const rw=createRoadWatch({baseURL:url,...auth,onTrace:record.trace,
    async fetch(target,init){
      assert.equal(new URL(target).origin,url);
      assert.equal(init.credentials,'omit');
      assert.equal(init.redirect,'error');
      assert(init.headers.get('authorization')===(token?'Bearer '+token:null),'Unexpected authorization');
      record.fetch(target,init);
      if(target.includes('/stream?after=')) {
        after.push(new URL(target).searchParams.get('after'));
        const response=await fetch(target,init);
        if(writes.length===2) return withholdReceipt(response);
        return after.length===1 ? interruptStream(response,after[0]) : response;
      }
      if(target.endsWith('/actions')) {
        writes.push(init.body);
        if(writes.length<=2) return truncate(target,init,accepted);
      }
      return fetch(target,init);
    }});
  const result={provider,mode,auth:auth.auth};
  try {
    if(mode!=='token') {
      await dashboard(rw,'local_trusted',mode);
      result[mode]=true;
    } else {
      const wrong=createRoadWatch({baseURL:url,auth:'token',token:'invalid',onTrace:record.trace,
        fetch(target,init) {record.fetch(target,init);return fetch(target,init);}});
      await expectError(wrong.agents.status(),{status:403,code:'AUTH_REQUIRED'});
      wrong.close();
      result.business=await journey(rw,'token',provider,setup,record,
        provider==='python' ? storage(rw,setup,record) : null);
      assert.equal(accepted.length,2);
      assert.deepEqual(record.traces.filter(t=>t.operationId==='postSwarmAction' &&
        t.recovery==='CHECK_RESULT').map(t=>t.requestId),accepted);
      assert(writes[1]===writes[2],'Replay body changed');
      assert.equal(new Set(writes.map(body=>JSON.parse(body).action_id)).size,5);
      assert.equal(result.business.reconciliation.proofId,JSON.parse(writes[0]).action_id);
      assert.equal(result.business.reconciliation.replayId,JSON.parse(writes[1]).action_id);
      const resumed=String(BigInt(after[0])+1n);
      assert.equal(after.length,4,'Expected initial stream, two read-only checks and one reconnect');
      assert(after.slice(1,3).includes(resumed),'Subscription skipped the first undispatched event');
      result.resume={after:after[0],consumed:resumed,reconnected:resumed};
      result.truncated202=accepted;
      result.sameBytes=true;
    }
  } finally {rw.close();}
  result.sdk=record.summary();
  result.fixtureRequests=setup.count;
  return result;
}

const [input]=await once(process,'message');
const result=await run(input);
process.send(result);
process.disconnect();
