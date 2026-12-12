import test from 'node:test';
import assert from 'node:assert/strict';
import {loadMetric, pixels, project, sampleAt} from '../frontend/src/swarm/adapters/metric.js';

test('rotated fixture pose maps to ROS cell (72,36) and raster row 31', () => {
  const grid = {width:160,height:68,resolution:.125,origin:{x:-10,y:-4,yaw:.18}};
  const {cell, y, angle} = project(grid, {
    x:-10+9*Math.cos(.18)-4.5*Math.sin(.18),y:-4+9*Math.sin(.18)+4.5*Math.cos(.18),yaw:.18+Math.PI/2,
  });
  assert.deepEqual(cell, [72,36]);
  assert.equal(y,32);
  assert.equal(angle,-90);
  const cells = new Int8Array(160*68).fill(-1);
  cells[36*160+72] = 100;
  const rgba = pixels(grid, cells);
  assert.deepEqual([...rgba.slice(0,4)], [232,237,235,255]);
  const offset = (31*160+72)*4;
  assert.deepEqual([...rgba.slice(offset,offset+4)], [67,90,87,255]);
  assert.throws(() => pixels(grid, cells.slice(1)));
});

test('playback never selects future samples or skips invalid intervals', () => {
  const data = [{t:1,valid:true},{t:3,valid:false},{t:5,valid:true}];
  assert.deepEqual([0,1,2,3,4,5,6].map(t => sampleAt(data,t)), [-1,0,0,1,1,2,2]);
});

test('a superseded session cannot fetch a grid from late metadata', async t => {
  const controller = new AbortController();
  const calls = [];
  t.mock.method(globalThis,'fetch',async url => {
    calls.push(url);
    controller.abort();
    return Response.json({available:true});
  });
  assert.equal(await loadMetric('old', controller.signal), null);
  assert.deepEqual(calls,['/api/swarm/sessions/old/spatial']);
});
