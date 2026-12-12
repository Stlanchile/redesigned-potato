// Convert right-handed map metres to SVG grid units. Only the display flips Y.
export function project(grid, point) {
  const {origin, resolution, height} = grid;
  const dx = point.x - origin.x, dy = point.y - origin.y;
  const c = Math.cos(origin.yaw), s = Math.sin(origin.yaw);
  const snap = n => Math.abs(n - Math.round(n)) < 1e-10 ? Math.round(n) : n;
  const x = snap((c * dx + s * dy) / resolution);
  const row = snap((-s * dx + c * dy) / resolution);
  return {x, y: height - row, cell: [Math.floor(x), Math.floor(row)],
    angle: (origin.yaw - (point.yaw ?? 0)) * 180 / Math.PI};
}

export function sampleAt(samples, t) {
  let lo = 0, hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid].t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function pixels(grid, cells) {
  const {width, height} = grid;
  if (cells.length !== width * height || cells.length > 1048576) throw Error('栅格大小无效');
  const rgba = new Uint8ClampedArray(4 * cells.length);
  cells.forEach((cell, i) => {
    const j = ((height - 1 - Math.floor(i / width)) * width + i % width) * 4;
    if (cell < -1 || cell > 100) throw Error('栅格值无效');
    const value = cell / 100;
    rgba[j] = cell === -1 ? 232 : 254 - 187 * value;
    rgba[j + 1] = cell === -1 ? 237 : 254 - 164 * value;
    rgba[j + 2] = cell === -1 ? 235 : 251 - 164 * value;
    rgba[j + 3] = 255;
  });
  return rgba;
}

export async function loadMetric(scope, signal) {
  const url = scope === 'replay' ? '/api/spatial/replay'
    : '/api/swarm/sessions/' + encodeURIComponent(scope) + '/spatial';
  const response = await fetch(url, {signal});
  if (!response.ok) return null;
  const data = await response.json();
  if (!data.available || signal.aborted) return null;
  const gridResponse = await fetch(url + '/grid', {signal});
  if (!gridResponse.ok) return null;
  const cells = new Int8Array(await gridResponse.arrayBuffer());
  if (signal.aborted) return null;
  const {grid} = data;
  const canvas = document.createElement('canvas');
  canvas.width = grid.width;
  canvas.height = grid.height;
  canvas.getContext('2d').putImageData(new ImageData(pixels(grid, cells), grid.width, grid.height), 0, 0);
  const raster = canvas.toDataURL();
  if (raster === 'data:,') return null;
  const mapped = p => ({...p, ...project(grid, p)});
  const samples = data.samples.map(p => p.valid ? mapped(p) : p);
  return {...data, scope, raster, samples,
    id: scope + '/' + data.sha256, bounds: [grid.width, grid.height],
    nodes: data.assets.map(mapped), evidence: data.associated_evidence.map(mapped),
    planned: data.path?.points.map(mapped).map(p => p.x + ',' + p.y).join(' ')};
}
