import test from 'node:test';
import assert from 'node:assert/strict';
import {active,actions,deviceProblem,evidenceProblem,mergeDetail,mergeRegistry,reasons,reviewable,
  scopeProblem,states,validNote} from '../frontend/src/swarm/device/model.js';

test('review notes count trimmed Unicode code points and reject malformed text',()=>{
  for (const note of ['一','😀'.repeat(500),' \t甲\r\n乙 ','<b>复查</b>']) assert(validNote(note));
  for (const note of [' ','😀'.repeat(501),'a\0','\ud800','\udfff','a\x7f','\x9f','a\vb','a\fb']) assert(!validNote(note));
});

test('only lifecycle actions or explicitly reviewable terminals can write',()=>{
  assert.equal(Object.keys(states).length,14);
  assert.deepEqual(Object.keys(states).filter(active),['proposed','pending_authorization','authorized','dispatched','acknowledged','readback_received']);
  assert.deepEqual(Object.keys(states).filter(reviewable).sort(),['failed','timed_out','unknown','verification_failed']);
  assert.deepEqual(Object.values(actions).flat(),['submit','authorize','reject','dispatch','revoke']);
  assert.equal(new Set(Object.values(reasons)).size,20);
});

const point = 'P04-SENSOR';
const incident = 'event', device = 'sim-success', operation = 'operation';
const base = {incident,event:{id:incident,evidence_id:'img',location:point},photo:{status:'reported',event_id:incident,
  evidence_id:'img',sha256:'abc',source_type:'mock_robot',inspection_point_id:point}};
test('independent evidence must be exact and reported by the simulator',()=>{
  assert.equal(evidenceProblem(base),'');
  for(const change of [{inspection_point_id:'P04'},{inspection_point_id:'P04-CAB'},{source_type:'real_robot'},
    {status:'captured'},{managed:true},{event_id:'other'},{evidence_id:'other'}])
    assert(evidenceProblem({...base,photo:{...base.photo,...change}}));
});

test('mission scope rejects corrections, swapped images and stale bindings',()=>{
  const keys = {mission_id:'m',target_id:point,observation_id:'o'};
  const input = {...base,mid:'m',photo:{...base.photo,managed:true,mission_id:'m'},
    event:{...keys,event_id:incident,evidence_id:'img'},mission:{mission_id:'m',mode:'exercise',catalog_version:'v',
      observations:[{...keys,result:'abnormal'}],evidence:[{...keys,evidence_id:'img',sha256:'abc',purpose:'observation'}]}};
  assert.equal(evidenceProblem(input),'');
  assert(evidenceProblem({...input,binding:{...keys,evidence_id:'img',catalog_version:'old'}}));
  input.mission.observations[0].superseded_by='other';
  assert.match(evidenceProblem(input),/更正/);
  input.mission.observations[0].superseded_by=null;
  input.mission.evidence[0].sha256='wrong';
  assert(evidenceProblem(input));
});

test('device revision is independent of command revision and holds stay local',()=>{
  const d = {revision:5,asset_id:point,device_id:device,provenance:'simulation',available:true,capability:{action:'set_indicator'}};
  for(const change of [{hold:true},{outstanding:'command'},{available:false},{provenance:'live'},{capability:null}])
    assert(deviceProblem({...d,...change}));
  assert.equal(deviceProblem(d),'');
  assert.equal(mergeRegistry([d],[{...d,revision:3}])[0],d);
  assert(scopeProblem({proposal:{context:base.photo,expected_revision:3}},d,base));
});

function snapshot(revision=7) {
  const path = ['proposed','pending_authorization','authorized','dispatched','acknowledged','readback_received','verification_failed'];
  const common = {operation_id:operation,device_id:device,incident_id:incident,provenance:'simulation'};
  return {...common,revision,state:path[revision-1],proposal:{...common,capability:'set_indicator',parameters:{indicator:'amber'}},
    command:{...common,command_id:'cmd',authorization_id:'auth',desired:{indicator:'amber'}},
    authorization:{authorization_id:'auth',consumed_by:'cmd'},reviews:[],
    events:path.slice(0,revision).map((state,i)=>({...common,state,previous:path[i-1]??null,
      action_id:'a'+i,command_id:i>=3?'cmd':null,sequence:i+1,event_id:operation+'/'+(i+1)}))};
}
const selection = {incident,device,operation,first:'a0'};
test('late dispatch and old same-revision reviews cannot erase newer facts',()=>{
  let current;
  for (const n of [4,5,6,7]) {
    current = mergeDetail(current,snapshot(n),selection);
    assert.equal(current.revision,n);
  }
  const review={operation_id:operation,command_id:'cmd',sequence:1,terminal_revision:7};
  const reviewed=mergeDetail(current,{...current,reviews:[review]},selection);
  assert.equal(mergeDetail(reviewed,current,selection),reviewed);
  assert.equal(mergeDetail(reviewed,snapshot(4),selection),reviewed);
});

test('reject reused operation numbers, discontinuous journals and unrelated commands',()=>{
  for (const patch of [{first:'new'},{device:'other'},{incident:'other'},{operation:'other'}])
    assert.throws(()=>mergeDetail(null,snapshot(),{...selection,...patch}));
  for (const change of [{sequence:2},{command_id:'different'},{previous:'verified'},{incident_id:'different'}]) {
    const op = snapshot();
    Object.assign(op.events[4],change);
    assert.throws(()=>mergeDetail(null,op,selection));
  }
});
