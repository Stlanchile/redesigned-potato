import {readFileSync} from 'node:fs';
import {check, digest, send} from './mock-http.mjs';

export const catalog = JSON.parse(readFileSync(new URL('../../roadwatch_spatial/catalog.json', import.meta.url), 'utf8'));
const start = Date.UTC(2026, 0, 1);
const stamp = t => new Date(start + t * 1000).toISOString();
const origin = {x: -10, y: -4, yaw: .18};
const width = 160;
const height = 68;
const grid = {width, height, resolution: .125, origin};
const cells = Buffer.alloc(width * height);

for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const inside = (x >= 3 && x <= 156 && y >= 5 && y <= 34) ||
      (x >= 46 && x <= 117 && y >= 34 && y <= 63);
    const wall = [3, 156].includes(x) || [5, 63].includes(y) ||
      (y >= 34 && [46, 117].includes(x)) || (y === 34 && (x < 66 || x > 80)) ||
      (y >= 55 && y <= 59 && [[53, 64], [78, 89], [100, 110]].some(([lo, hi]) => x >= lo && x <= hi)) ||
      (y >= 9 && y <= 12 && x % 30 < 4);
    cells[y * width + x] = inside ? (wall ? 100 : 0) : 255;
  }
}

const world = (x, y) => ({
  x: origin.x + x * Math.cos(origin.yaw) - y * Math.sin(origin.yaw),
  y: origin.y + x * Math.sin(origin.yaw) + y * Math.cos(origin.yaw),
});
const samples = Array.from({length: 21}, (_, t) => ({
  t, stamp: stamp(t), valid: true, uncertainty_m: .08, yaw: origin.yaw + (t < 8 ? 0 : Math.PI / 2),
  ...(t < 8 ? world(2 + .875 * t, 2.5) : world(9, 2.5 + .5 * Math.min(8, t - 8))),
}));
const assets = [
  ['P04-CAB', 10.5, 7.1], ['P04-CABLE', 7.3, 7.1], ['P04-VENT', 13, 7.1],
  ['P04-FIRE', 11.6, 1.3], ['P04-SENSOR', 15.3, 1.3], ['P04-ROOM', 6.5, 4.8],
].map(([id, x, y]) => ({id, name: catalog.assets.find(asset => asset.id === id).name, ...world(x, y)}));

export function spatial(record) {
  const source = record ? 'simulation' : 'demo';
  const point = samples[12];
  const sha256 = digest(Buffer.concat([cells, Buffer.from(source)]));
  return {
    available: true, dataset_id: 'p04-demo', sha256, map_version: 'P04-v1',
    catalog_version: catalog.version, registration_revision: 'sim-v1', registration_provenance: 'synthetic',
    section_id: 'SEC-P04', source, historical: true, clock: 'utc', frame: 'map', grid,
    localization: {status: 'available', age_s: 0, ...samples.at(-1)},
    nearby_assets: assets.map(asset => ({id: asset.id, name: asset.name, distance_m: +Math.hypot(
      asset.x - samples.at(-1).x, asset.y - samples.at(-1).y).toFixed(3)})),
    relationships: assets.map(({id}) => ({source: id, kind: 'in_section', target: 'SEC-P04'})),
    associated_evidence: [{
      evidence_id: record?.evidence_id ?? 'SIM-OBS-01',
      image_url: record?.image_url ?? '/assets/demo-evidence/spatial-grate.jpg',
      acquisition_time: point.stamp, pose_time: point.stamp, method: 'exact_source_time',
      x: point.x, y: point.y, yaw: point.yaw, uncertainty_m: .08,
      dataset_id: 'p04-demo', sha256, map_version: 'P04-v1', catalog_version: catalog.version,
      registration_revision: 'sim-v1', registration_provenance: 'synthetic', source, clock: 'utc', frame: 'map',
    }],
    trajectory: {id: 'observed-01', samples: samples.length, valid_samples: samples.length,
      duration_s: 21, planned_id: 'planned-01'},
    assets, samples, path: {id: 'planned-01', points: [world(2, 2.5), world(9.25, 2.5), world(9.25, 6.5)].map(p => ({...p, yaw: origin.yaw}))},
    freshness_s: 5,
  };
}

export function serveSpatial(res, url, snapshot) {
  check(!url.search, '不支持查询参数');
  if (!url.pathname.endsWith('/grid')) return send(res, 200, snapshot ?? {available: false});
  check(snapshot, '栅格不可用', 404, 'NOT_FOUND');
  return send(res, 200, cells, 'application/octet-stream');
}

export function sensorData(point, spatialDigest) {
  const asset = 'P04-CAB';
  const batch_digest = digest('synthetic P04 sensor readings');
  const observations = [
    ['A0', 'alarm', 'clear', '', 'clear', '', 12, null, null],
    ['A1', 'alarm', 'active', '', 'active', '', 0, null, null],
    ['I0', 'current', 1100, 'mA', 1.1, 'A', 12, 20, .02],
    ['I1', 'current', 1200, 'mA', 1.2, 'A', 0, 20, .02],
  ].map(([native_id, metric, value, unit, normalized_value, normalized_unit, age_s, uncertainty, normalized_uncertainty]) => ({
    id: 'SN-' + native_id, source: 'electricity', source_ref: native_id, status: 'available', location: point, observed_at: stamp(12 - age_s),
    text: '合成电气观测', fixture: true,
    metadata: {schema_version: 1, clock: 'utc', roots: [native_id], reference_time: stamp(12),
      time_basis: 'capture', alarm_code: metric === 'alarm' ? 'A' : null, native_id, metric, value, unit, normalized_value, normalized_unit, age_s, uncertainty, normalized_uncertainty,
      source_id: 'M1', asset_id: asset, equipment: 'meter', provenance: 'synthetic', quality: 'valid',
      kind: metric === 'alarm' ? 'alarm' : 'measurement', freshness: 'fresh', freshness_s: 60,
      received_at: stamp(12 - age_s), parents: [], revision: 1, batch_digest, catalog_version: catalog.version},
  }));
  return {
    observations, reference_time: stamp(12), time_basis: 'capture',
    assets: [{id: asset, catalog_version: catalog.version, spatial_digest: spatialDigest}],
    comparisons: [{kind: 'transition', evidence_refs: ['SN-A0', 'SN-A1']}],
    gaps: [{kind: 'alarm_unchecked', evidence_refs: ['SN-A1']}],
  };
}
