import {useEffect, useMemo, useState} from 'react';
import {GlassButton} from '@/components/liquid-glass/glass-button';
import {loadMetric, sampleAt} from '../../adapters/metric';
import {Icon} from '../Icon';

export const sources = {demo: '合成演练', simulation: '模拟记录', recording: '离线录制'};

export function useSpatialMap(scope) {
  const [data, setData] = useState(null);
  useEffect(() => {
    setData(null);
    if (!scope) return;
    const ctl = new AbortController();
    loadMetric(scope, ctl.signal).then(result => {
      if (!ctl.signal.aborted) setData(result);
    }).catch(() => { /* Optional export missing or unsupported. Keep the schematic. */ });
    return () => ctl.abort();
  }, [scope]);
  return data?.scope === scope ? data : null;
}

export function useRecordedClock(data, active) {
  const duration = data?.trajectory.duration_s ?? 0;
  const [position, setPosition] = useState(null);
  const [playing, setPlaying] = useState(false);
  const t = position ?? duration;
  const index = data ? sampleAt(data.samples, t) : -1;
  const sample = data?.samples[index];
  const status = !sample?.valid ? '定位不可用' : t - sample.t > data.freshness_s ? '定位过期' : '定位估计';
  useEffect(() => {
    if (!active || !playing) return;
    const start = performance.now() - t * 1000;
    const timer = setInterval(() => {
      const next = (performance.now() - start) / 1000;
      setPosition(Math.min(next, duration));
      if (next >= duration) setPlaying(false);
    }, 80);
    return () => clearInterval(timer);
  }, [playing, active, duration]);
  useEffect(() => { if (!active) setPlaying(false); }, [active]);
  return {
    t, duration, index, sample, status, playing,
    seek(value) { setPlaying(false); setPosition(value); },
    toggle() {
      if (t >= duration) setPosition(0);
      setPlaying(value => !value);
    },
  };
}

export function MetricControls({data, clock}) {
  return <div className="rw-metric-controls">
    <GlassButton size="sm" material="tinted" className="rw-square bg-white" onClick={clock.toggle}
      aria-label={clock.playing ? '暂停轨迹' : '播放轨迹'} disabled={!clock.duration}>
      <Icon name={clock.playing ? 'pause' : 'play'}/>
    </GlassButton>
    <div className="rw-metric-track">
      <div><strong>{sources[data.source]} · 历史</strong>
        <span>{clock.status}{clock.sample?.valid && ' ±' + clock.sample.uncertainty_m + ' m'}</span>
        <output title={clock.sample?.stamp}>{clock.t.toFixed(1)} s</output>
      </div>
      <input type="range" aria-label="轨迹时间" min="0" max={clock.duration} step="any"
        value={clock.t} disabled={!clock.duration} onChange={e => clock.seek(+e.target.value)}/>
    </div>
  </div>;
}

function action(handler) {
  return {role: 'button', tabIndex: 0, onClick: handler, onKeyDown(e) {
    if (['Enter', ' '].includes(e.key)) { e.preventDefault(); handler(); }
  }};
}

export function MetricLayers({data, clock, layers, selected, onSelect, onEvidence}) {
  const {grid, nodes, samples, evidence, planned, raster} = data;
  const {sample, index, status} = clock;
  const trail = useMemo(() => {
    let line = '', previous;
    for (let i = 0; i <= index; i++) {
      const p = samples[i];
      if (p.valid) line += (previous?.valid && p.t - previous.t <= data.freshness_s ? 'L' : 'M') + p.x + ',' + p.y;
      previous = p;
    }
    return line;
  }, [data, index]);
  const scale = 10 ** Math.floor(Math.log10(grid.width * grid.resolution * .2));
  const bar = scale / grid.resolution;
  return <>
    <image className="rw-grid-raster" href={raster} width={grid.width} height={grid.height} />
    {layers.paths && planned && <polyline points={planned} className="rw-metric-plan" vectorEffect="non-scaling-stroke" />}
    {layers.route && <path d={trail} className="rw-metric-trail" vectorEffect="non-scaling-stroke" />}
    {layers.facilities && nodes.map(p => <g key={p.id} transform={`translate(${p.x} ${p.y})`}>
      <g className="rw-map-fixed rw-map-node" data-asset={p.id} data-active={selected === p.id}
        aria-label={p.name} {...action(() => onSelect(p))}>
        <title>{p.name}</title><circle className="rw-map-hit" r="13"/><circle className="rw-map-node-dot" r="5"/>
        {layers.labels && <text className="rw-map-label" textAnchor="middle" y="-10">{p.id.replace(/^P\d+-/, '')}</text>}
      </g>
    </g>)}
    {layers.evidence && evidence.map(p => <g key={p.evidence_id} transform={`translate(${p.x} ${p.y})`}>
      <g className="rw-map-fixed rw-metric-evidence" data-metric-evidence={p.evidence_id}
        aria-label={'历史证据 ' + p.evidence_id} {...action(() => onEvidence(p))}>
        <title>{p.evidence_id} · {p.acquisition_time}</title>
        <circle r="3" fill="#b36624"/><path d="M2 0h14" stroke="#b36624" strokeDasharray="2 1"/>
        <rect x="16" y="-9" width="21" height="18" rx="5" fill="#a75b24"/>
        <path d="M20 5v-10h13V5z M20 4l5-5 3 3 2-2 3 3" fill="none" stroke="white" strokeWidth="1.4"/>
      </g>
    </g>)}
    {sample?.valid && <g transform={`translate(${sample.x} ${sample.y}) rotate(${sample.angle})`}
      data-robot-cell={sample.cell.join(',')} opacity={status === '定位过期' ? .45 : 1} pointerEvents="none">
      <circle r={sample.uncertainty_m/grid.resolution} fill="#287cb342" />
      <g className="rw-map-fixed"><circle r="13" fill="#287cb324"/>
        <path d="M11 0L-8 -8L-4 0L-8 8Z" fill="#17699e" stroke="white" strokeWidth="1.6" /></g>
    </g>}
    <g transform={`translate(${grid.width*.08} ${grid.height*.82})`} pointerEvents="none">
      <path d={`M0 0h${bar}`} stroke="#425b52" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
      <g className="rw-map-fixed"><text y="-4" className="rw-map-label">{scale} m</text></g>
    </g>
  </>;
}
