import assert from 'node:assert/strict';
import test from 'node:test';
import {basis, confirmation, manualSubmission, parse, parseError, registered, restore, verified} from '../docs/external-dashboard/receipts.mjs';
import {route} from '../docs/external-dashboard/dispatch-ui.mjs';

const session_id = 'SWARM-' + '3'.repeat(32);
const incident_id = 'EVT-API-123456ABCDEF';
const order_id = 'WO-' + incident_id;
const work_order = {order_id,version:1};
const pending_action = {actions:['approve'], interrupt_id:'i', expected_version:1, work_order_id:order_id};
const view = {session_id,incident_id,work_order,status:'waiting_human', pending_action, evidence:{photos:[]},
  mission_binding:{mission_id:'MIS-'+'0'.repeat(32)},assessment:{decision:'plan'}, last_sequence:9007199254740992n,
  next_step:{owner:'operator', required_inputs:{approve:['note']}}};
const order = {session_id,incident_id,...work_order, mission_binding:view.mission_binding, decision:basis(view)};
const submission = confirmation(order, view, 'approve', '核对完成', []);
const request = JSON.parse(submission.body);

test('dispatch confirms the displayed basis and preserves exact 64 bit watermarks', () => {
  assert(Object.isFrozen(submission));
  assert(!Object.hasOwn(request,'evidence_refs'));
  assert.equal(submission.after, '9007199254740992');
  assert.equal(parse('{"sequence":9223372036854775807}').sequence, 9223372036854775807n);
  for (const change of [{session_id:'other'}, {incident_id:'other'}, {mission_binding:null}, {status:'failed'},
    {assessment:{decision:'no_action'}}, {evidence:{photos:[{id:'another'}]}}, {work_order:{order_id,version:2}},
    {pending_action:{...pending_action,interrupt_id:'changed'}}, {next_step:{owner:'system'}},
    {next_step:{...view.next_step,required_inputs:{approve:['different']}}}, {last_sequence:2n**63n}]) {
    assert.throws(() => confirmation(order, {...view,...change}, 'approve','ok',[]));
  }
});

function frame(offset, payload, patch = {}) {
  const sequence = view.last_sequence + BigInt(offset);
  const event = {schema_version:1, session_id,incident_id,event_id:session_id+'/'+sequence,
    type:payload ? 'approval.received' : 'agent.message',payload:payload || {},...patch};
  return 'id: ' + sequence + '\ndata: {"sequence":' + sequence + ',' + JSON.stringify(event).slice(1) + '\n\n';
}
const update = {action:'approve',order_id,note:'核对完成',evidence_refs:[]};
const payload = {client_action_id:request.action_id,action:'approve',update};

test('only continuous raw SSE proves a specific registration, never a similar state, gap or internal ID', async () => {
  const good = frame(1) + frame(2, payload);
  for (const [source, expected] of [
    [': ping\n\n' + good,true], [frame(2,payload),false], [frame(1) + frame(3,payload),false],
    [good.slice(0,-1),false], [good.replace('9007199254740993','9007199254740992'),false],
    ...[{session_id:'other'},{incident_id:'other'},{event_id:'unrelated'},{type:'workorder.updated'},
      {schema_version:2}].map(patch => [frame(1,payload,patch),false]),
    ...[{client_action_id:'other',action_id:request.action_id}, {action:'reject'},
      ...[{action:'reject'},{order_id:'another'},{note:'changed'},{evidence_refs:['other']}].map(p => ({update:{...update,...p}}))]
      .map(change => [frame(1,{...payload,...change}),false]),
  ]) {
    let calls = 0;
    const response = async (url, options) => {
      calls++;
      assert.equal(url,'/api/swarm/sessions/' + session_id + '/stream?after=' + submission.after);
      assert.equal(options.credentials,'same-origin');
      assert.equal(options.body,undefined);
      const bytes = new TextEncoder().encode(source);
      return new Response(new ReadableStream({start(controller) {
        for (let i = 0; i < bytes.length; i += 19) controller.enqueue(bytes.subarray(i,i+19));
        controller.close();
      }}), {headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
    };
    assert.equal(await registered(submission,new AbortController().signal,response), expected);
    assert.equal(calls,1);
  }
});

test('manual confirmation binds receipt scope, identity, target, versions and selected IDs', () => {
  const id = 'WO-MAN-' + 'a'.repeat(32);
  const action = manualSubmission('order_action',{action:'approve',expected_version:1,note:'确认'},id);
  const receipt = {action_id:JSON.parse(action.body).action_id, order_id:id, action:'approve', actor:'部署授权操作席',
    scope:'order_action',at:'2026-12-12T00:00:00Z',previous_version:1,version:2,notification_id:'N-M-' + id.slice(7) + '-V2'};
  assert(verified(receipt,action));
  for (const patch of [{scope:'read'}, {action_id:'no'}, {order_id:'other'}, {version:3}, {previous_version:0}, {action:'reject'}]) {
    assert(!verified({...receipt,...patch},action));
  }
  const read = manualSubmission('read',{notification_ids:[receipt.notification_id]});
  const data = {...JSON.parse(read.body),scope:'read',at:receipt.at,actor:receipt.actor};
  assert(verified(data,read));
  assert(!verified({...data,notification_ids:['unselected']},read));
  assert.equal(parseError(null,{write:true}).recovery,'CHECK_RESULT');
  assert.equal(parseError(new Response('',{status:503,headers:{'X-RoadWatch-Error-Code':'STORAGE_BUSY',
    'X-RoadWatch-Recovery':'RETRY_LATER'}}),{write:true}).recovery,'CHECK_RESULT');
});

test('reload recovery rejects untrusted paths, identifiers and incomplete contexts', () => {
  const draft = manualSubmission('create_order',{title:'夜班交接',requirements:'整理资料',owner_role:'资料席'});
  for (const item of [submission,draft]) {
    const [,fresh] = restore({...item,path:'https://invalid.example'});
    assert(Object.isFrozen(fresh));
    assert.equal(fresh.path,item.path);
    assert.equal(fresh.body,item.body);
    assert.throws(() => restore({...item,body:'{}'}));
  }
  for (const patch of [{after:'-1'}, {session_id:'unknown'}, {incident_id:'other'}, {after:[submission.after]},
    {incident_id:[incident_id]}, {body:JSON.stringify({...request, action_id:[request.action_id]})}]) {
    assert.throws(() => restore({...submission,...patch}));
  }
  for (const patch of [{note:null},{action:'feedback'},{interrupt_id:undefined},{expected_version:0}]) {
    assert.throws(() => restore({...submission,body:JSON.stringify({...request,...patch})}));
  }
  assert.throws(() => restore(manualSubmission('create_order',{title:'夜班交接'})));
  assert.throws(() => restore(manualSubmission('read',{notification_ids:[]})));
  const lookup = JSON.stringify({scope:'order_action',order_id:['WO-MAN-' + '1'.repeat(32)]});
  assert.throws(() => restore({...draft,scope:'order_action',lookup}));
  assert.throws(() => restore({...draft,lookup:'{"scope":"read"}'}));
});

test('dashboard references allow only typed internal fragments', () => {
  assert.equal(route('#/work-orders/'+order_id).id,order_id);
  assert.deepEqual(route('#/work-orders?incident_id='+incident_id).preset,{incident_id});
  for (const suffix of ['https://example.invalid','%2e%2e','WO-1','#','toString=foo','incident_id='+incident_id+'&other=1']) {
    assert.equal(route('#/work-orders/'+suffix),undefined);
    assert.equal(route('#/notifications?'+suffix),undefined);
  }
});
