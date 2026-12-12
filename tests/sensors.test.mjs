import test from 'node:test';
import assert from 'node:assert/strict';
import catalog from '../roadwatch_spatial/catalog.json' with {type:'json'};
import {sensorIndex, sensorTargets, sensorTrends} from '../frontend/src/swarm/adapters/sensors.js';

const point = 'P04-CAB';
const sample = (id, age, changes = {}) => ({
  id, location:point, source:'electricity', metadata:{batch_digest:'batch', asset_id:point,
    catalog_version:catalog.version, source_id:'meter', metric:'current', quality:'valid',
    normalized_unit:'A', normalized_value:age, age_s:age, ...changes},
});
const reading = sample('SN-1',4);

test('sensor evidence navigation is rebuilt from current typed tool results only', () => {
  const event = {type:'tool.completed',payload:{tool:'sensor.electricity',call_id:'call-1',
    data:{observations:[reading,{...reading,id:'photo',source:'photo'}]}}};
  assert.deepEqual([...sensorIndex([event])], [['SN-1',{record:reading,call:'call-1'}]]);
  assert.equal(sensorIndex([{...event,type:'agent.message'}]).size,0);
  assert.equal(sensorIndex([]).size,0);
});

test('location actions require matching asset, session point, catalog and recording registration', () => {
  const asset = {id:point,catalog_version:catalog.version};
  const data = {observations:[reading],assets:[asset]};
  const target = (d, spatial) => sensorTargets(d,point,catalog,spatial);
  assert.equal(target(data)[0].metric,false);
  assert.deepEqual(target({...data,observations:[]}),[]);
  assert.deepEqual(target({...data,assets:[{...asset,catalog_version:'old'}]}),[]);
  assert.deepEqual(target({...data,assets:[{...asset,id:'P04-VENT'}]}),[]);
  assert.deepEqual(sensorTargets(data,'P03-DRAIN',catalog,null),[]);
  assert.deepEqual(target({...data,spatial_required:true}),[]);
  const spatial = {sha256:'valid',catalog_version:catalog.version,nodes:[{id:point}]};
  assert.deepEqual(target(data,spatial),[]);
  const registered = {...data,assets:[{...asset,spatial_digest:'valid'}]};
  assert.equal(target(registered,spatial)[0].metric,true);
  assert.deepEqual(target(registered,{...spatial,nodes:[]}),[]);
  assert.deepEqual(target(registered,{...spatial,sha256:'other'}),[]);
  assert.deepEqual(target(registered,null),[]);
});

test('trends use chronological comparable numeric observations only', () => {
  const groups = sensorTrends([sample('SN-2',1),reading,sample('x',5,{quality:'invalid'}),
    sample('y',4,{normalized_unit:'%'}),sample('z',3,{source_id:'other'}),
    sample('w',3,{metric:'voltage'}),sample('s',2,{normalized_value:'off'})]);
  assert.deepEqual(groups.map(series => series.map(r=>r.id)),[['SN-1','SN-2']]);
  assert.deepEqual(sensorTrends([reading,sample('SN-2',4)]),[]);
});
