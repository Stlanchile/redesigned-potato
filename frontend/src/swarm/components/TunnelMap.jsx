import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from '@/components/liquid-glass/glass-button-group';
import { chainage, demoMap } from '../adapters/demoMap';
import { incident, order } from '../adapters/replay';
import { useFullscreen } from './controls';
import { Icon } from './Icon';

const base = { x: 0, y: 0, scale: 1 };
const map = demoMap;
const bounds = { min: .75, max: 2.8 };
const sceneCenter = { x: map.width / 2, y: map.height / 2 };

function Marker({ point, active, tone, onSelect }) {
  const { id, x, y, incidentId } = point;
  function key(event) {
    if (!['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    onSelect(point);
  }

  return (
    <g className="rw-map-marker" data-location={id} data-active={active} data-tone={tone}
      role="button" aria-label={[id, point.name, tone].filter(Boolean).join(' · ')} aria-pressed={active}
      tabIndex={0} transform={`translate(${x} ${y})`}
      onClick={() => onSelect(point)} onKeyDown={key}>
      {incidentId ? <>
        <path className="rw-marker-stem" d="M0 0v25" />
        <circle className="rw-marker-halo" r="14" />
        <circle className="rw-marker-incident" r="7" />
        <rect className="rw-marker-label" x="-56" y="-43" width="112" height="25" rx="8" />
        <text className="rw-incident-label" textAnchor="middle" y="-26">CAB-01</text>
      </> : id.includes('-') ? <>
        <rect className="rw-marker-target" x="-17" y="-17" width="34" height="34" />
        <rect className="rw-marker-facility" x="-5" y="-5" width="10" height="10" rx="2" />
      </> : <>
        <circle className="rw-marker-target" r="21" />
        <circle className="rw-marker-station" r="5" />
        <text className="rw-station-label" y="30" textAnchor="middle">{id}</text>
        <text className="rw-station-chain" y="45" textAnchor="middle">{chainage(point.chain)}</text>
      </>}
    </g>
  );
}

function MapToolbar({ zoom, locate, fullscreen, active, layersOpen, onLayers, scale }) {
  return (
    <GlassButtonGroup aria-label="地图控制" size="sm" material="tinted" className="rw-map-tools bg-white">
      <GlassButtonGroupItem aria-label="图层" title="图层" aria-expanded={layersOpen} onClick={onLayers}><Icon name="layers" /></GlassButtonGroupItem>
      <GlassButtonGroupItem aria-label="聚焦事件" title="聚焦事件" onClick={locate}><Icon name="locate" /></GlassButtonGroupItem>
      <GlassButtonGroupSeparator />
      <GlassButtonGroupItem aria-label="缩小地图" title="缩小地图" disabled={scale <= bounds.min} onClick={() => zoom(-.25)}><Icon name="minus" /></GlassButtonGroupItem>
      <GlassButtonGroupItem aria-label="放大地图" title="放大地图" disabled={scale >= bounds.max} onClick={() => zoom(.25)}><Icon name="plus" /></GlassButtonGroupItem>
      <GlassButtonGroupItem aria-label={active ? '退出地图全屏' : '地图全屏'} title={active ? '退出地图全屏' : '地图全屏'} onClick={fullscreen}
        disabled={!document.fullscreenEnabled}><Icon name={active ? 'collapse' : 'expand'} /></GlassButtonGroupItem>
    </GlassButtonGroup>
  );
}

export function TunnelMap({ onSelectIncident, locationFocus, workStatus, run }) {
  const panel = useRef(null);
  const svg = useRef(null);
  const drag = useRef(null);
  const suppressClick = useRef(false);
  const marker = map.facilities.find(point => point.incidentId === incident.id);
  const [point, setPoint] = useState(marker);
  const [view, setView] = useState(base);
  const [moving, setMoving] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [layers, setLayers] = useState({ stations: true, facilities: true, route: true });
  const [highlight, setHighlight] = useState(null);
  const { active, toggle } = useFullscreen(panel);
  const workTone = workStatus === 'resolved' ? '已验收' : workStatus === 'awaiting_acceptance' ? '待验证' : workStatus ? '待处置' : '事件点位';

  function focus(target) {
    const scale = 1.25;
    setPoint(target);
    setView({ x: sceneCenter.x - target.x * scale, y: 146 - target.y * scale, scale });
    setHighlight({ x: target.x, y: target.y, key: performance.now() });
  }

  useLayoutEffect(() => {
    if (!locationFocus) return;
    const target = [...map.points, ...map.facilities].find(entry => entry.id === locationFocus.id);
    if (!target) return;
    focus(target);
    const rect = panel.current.getBoundingClientRect();
    if (locationFocus.reveal && (rect.top < 0 || rect.top >= window.innerHeight)) panel.current.scrollIntoView({ block: 'nearest' });
  }, [locationFocus]);

  useEffect(() => {
    setPoint(marker);
    setView(base);
    setHighlight(null);
    setLayersOpen(false);
    setLayers({ stations: true, facilities: true, route: true });
  }, [run, marker]);

  function zoom(delta, center = sceneCenter) {
    setView(current => {
      const scale = Math.min(bounds.max, Math.max(bounds.min, current.scale + delta));
      const factor = scale / current.scale;
      return { x: center.x - (center.x - current.x) * factor, y: center.y - (center.y - current.y) * factor, scale };
    });
  }

  function coordinates(event) {
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.current.getScreenCTM().inverse());
  }

  function down(event) {
    if (event.button !== 0) return;
    drag.current = { start: coordinates(event), view, pointer: event.pointerId, moved: false };
    suppressClick.current = false;
  }

  function move(event) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const position = coordinates(event);
    const dx = position.x - current.start.x, dy = position.y - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < 6) return;
    if (!current.moved) {
      svg.current.setPointerCapture(event.pointerId);
      current.moved = true;
      suppressClick.current = true;
      setMoving(true);
    }
    setView({ x: current.view.x + dx, y: current.view.y + dy, scale: current.view.scale });
  }

  function end() {
    drag.current = null;
    setMoving(false);
  }

  function select(target) {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (target.incidentId) {
      focus(target);
      onSelectIncident();
    } else setPoint(target);
  }

  function navigate(event) {
    if (event.target !== svg.current) return;
    if (event.key === 'Home') {
      event.preventDefault();
      setView(base);
      return;
    }
    const offset = { ArrowLeft: [35, 0], ArrowRight: [-35, 0], ArrowUp: [0, 35], ArrowDown: [0, -35] }[event.key];
    if (!offset) return;
    event.preventDefault();
    setView(current => ({ ...current, x: current.x + offset[0], y: current.y + offset[1] }));
  }

  return (
    <section ref={panel} className="rw-panel rw-map" aria-labelledby="map-title">
      <header className="rw-panel-head">
        <div className="rw-panel-title"><Icon name="layers" /><h2 id="map-title">{incident.tunnel}</h2><span className="rw-panel-subtitle">空间地图</span></div>
        <span className="rw-chip">演练地图</span>
      </header>
      <div className="rw-map-canvas">
        <svg ref={svg} className="rw-map-svg" viewBox={`0 0 ${map.width} ${map.height}`}
          aria-label="团山隧道二维示意图，方向键平移，Home 恢复全图" tabIndex={0} data-moving={moving}
          onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
          onPointerLeave={() => { if (!drag.current?.moved) end(); }} onKeyDown={navigate}>
          <g className="rw-map-scene" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})` }}>
            <path className="rw-map-outline" d="M77 178 737 128" />
            <path className="rw-map-road" d="M77 178 737 128" />
            <path className="rw-map-edges" d="M78 163 736 113M78 193 738 143" />
            {layers.route && <path className="rw-map-route" d="M77 178 737 128" />}
            {layers.stations && map.points.map(entry => <Marker key={entry.id} point={entry} active={point.id === entry.id} onSelect={select} />)}
            {layers.facilities && map.facilities.filter(entry => !entry.incidentId).map(entry => (
              <Marker key={entry.id} point={entry} active={point.id === entry.id} onSelect={select} />
            ))}
            {highlight && <circle className="rw-map-pulse" key={highlight.key} cx={highlight.x} cy={highlight.y} r="18" />}
            <Marker point={marker} tone={workTone} active={point.id === marker.id} onSelect={select} />
          </g>
        </svg>
        <div className="rw-map-status"><span />机器人位姿未接入</div>
        <div className="rw-map-bottom">
          <div className="rw-map-selection" aria-live="polite">
            <div><Icon name="pin" size={16} /><strong>{point.name}</strong></div>
            <small>{chainage(point.chain)}{point.incidentId && ' · ' + (order[workStatus] ?? point.incidentId)}</small>
          </div>
          <MapToolbar zoom={zoom} scale={view.scale} locate={() => focus(marker)} fullscreen={toggle} active={active}
            layersOpen={layersOpen} onLayers={() => setLayersOpen(value => !value)} />
        </div>
        {layersOpen && (
          <div className="rw-map-layers">
            {Object.entries({ stations: '巡检点位', facilities: '已知设施', route: '巡检路线' }).map(([key, label]) => (
              <label key={key}><input type="checkbox" checked={layers[key]} onChange={event => {
                const checked = event.target.checked;
                setLayers(current => ({ ...current, [key]: checked }));
              }} />{label}</label>
            ))}
            <button className="rw-link" onClick={() => { setView(base); setLayersOpen(false); }}>恢复全图</button>
          </div>
        )}
      </div>
    </section>
  );
}
