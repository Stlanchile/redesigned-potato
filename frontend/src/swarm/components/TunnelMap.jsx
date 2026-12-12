import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { MapDataProvider, networkRoutes, primaryTunnelId } from '../adapters/demoMap';
import { useFullscreen } from './controls';
import { Icon } from './Icon';
import { MapInspector, MapLayerMenu, MapSearch, MapToolbar } from './map/MapControls';
import { MetricControls, MetricLayers, useRecordedClock } from './map/MetricMap';
import { MapLayers } from './map/MapLayers';
import { useMapViewport } from './map/useMapViewport';
import './map/tunnel-map.css';

const initialMap = { level: 'network', tunnelId: primaryTunnelId, request: {} };
const initialLayers = { stations: true, facilities: true, paths: true, route: true, incidents: true, evidence: true, labels: true };
const labels = { network: '路网总览', tunnel: '隧道设施', inspection: '局部巡检' };
const network = MapDataProvider.scene('network');
const inspection = MapDataProvider.scene('inspection');
const localIds = new Set(inspection.nodes.map(node => node.id));

function closest(points, [x, y]) {
  return points.reduce((nearest, point) => {
    const distance = (x - point.x) ** 2 + (y - point.y) ** 2;
    return distance < nearest.distance ? { point, distance } : nearest;
  }, { point: null, distance: Infinity });
}

function nearestTunnel(position) {
  const tunnels = networkRoutes.filter(route => route.tunnel);
  const candidates = tunnels.flatMap(route => route.keys.map(id => {
    const point = network.nodes.find(node => node.id === id);
    return { ...point, tunnelId: route.id };
  }));
  return closest(candidates, position).point;
}

export function TunnelMap({ spatial, locationFocus, task, selectedEvidenceId, onEvidence, onMessage }) {
  const panel = useRef(null);
  const handledFocus = useRef(null);
  const handledPulse = useRef(task.pulse);
  const [map, setMap] = useState(initialMap);
  const [selection, setSelection] = useState(null);
  const [popup, setPopup] = useState(null);
  const [layers, setLayers] = useState(initialLayers);
  const [following, setFollowing] = useState(false);
  const { active, toggle } = useFullscreen(panel);
  const { level, tunnelId, request } = map;
  const metric = Boolean(map.metric && spatial);
  const clock = useRecordedClock(spatial, metric);
  const scene = metric ? spatial : MapDataProvider.scene(level, tunnelId);
  const taskNode = scene.nodes.find(node => node.id === task.nodeId);
  const tunnel = MapDataProvider.route(tunnelId);
  const onManual = useCallback(() => setFollowing(false), []);

  const navigate = useCallback((nextLevel, id, nextRequest = {}) => {
    setMap({ level: nextLevel, tunnelId: id, request: nextRequest });
    setSelection(null);
    setPopup(null);
  }, []);

  const overview = useCallback(() => {
    onManual();
    navigate('network', primaryTunnelId);
  }, [navigate, onManual]);

  function positionIn(nextLevel, id, nodeId, scale = 1, anchor) {
    const nextScene = MapDataProvider.scene(nextLevel, id);
    const node = nextScene.nodes.find(point => point.id === nodeId);
    navigate(nextLevel, id, { point: node ? [node.x, node.y] : nextScene.anchor, anchor, scale });
    return node;
  }

  function showMetric(nodeId) {
    const item = spatial.nodes.find(p => p.id === nodeId);
    onManual();
    setPopup(null);
    setLayers(current => ({ ...current, facilities: true }));
    setSelection(item ? { id: item.id, item } : null);
    setMap({ level: 'inspection', tunnelId: primaryTunnelId, metric: true,
      request: item ? { point: [item.x, item.y], scale: 1.3 } : {} });
  }

  function semanticZoom(scale, position, origin) {
    const { width, height } = viewport.bounds();
    const anchor = {
      x: Math.max(width * .24, Math.min(width * .76, origin.x)),
      y: Math.max(height * .30, Math.min(height * .70, origin.y)),
    };
    if (level === 'network' && scale >= 2.15) {
      const node = nearestTunnel(position);
      positionIn('tunnel', node.tunnelId, node.id, 1.03, anchor);
      return true;
    }
    if (level === 'tunnel' && scale >= 2.15 && tunnelId === primaryTunnelId) {
      const { point, distance } = closest(scene.nodes.filter(node => localIds.has(node.id)), position);
      if (distance > 215 ** 2) return false;
      positionIn('inspection', tunnelId, point.id, 1.06, anchor);
      return true;
    }
    if (level === 'tunnel' && scale < .74) {
      const pins = network.nodes.filter(node => tunnel.keys.includes(node.id));
      const point = pins[Math.floor(pins.length / 2)];
      positionIn('network', tunnelId, point.id, 1.17, anchor);
      return true;
    }
    if (level === 'inspection' && scale < .74) {
      positionIn('tunnel', tunnelId, task.nodeId, 1.13, anchor);
      return true;
    }
    return false;
  }

  const viewport = useMapViewport({ scene, request, onSemanticZoom: semanticZoom, onManual, onOverview: overview });

  const selectRoute = useCallback(route => {
    onManual();
    if (route.tunnel) {
      navigate('tunnel', route.id);
      viewport.svg.current.focus({ preventScroll: true });
    } else {
      setSelection({ id: route.id, item: route });
      setPopup(null);
    }
  }, [navigate, onManual, viewport.svg]);

  const selectNode = useCallback(node => {
    onManual();
    setSelection({ id: node.id, item: node });
    setPopup(null);
  }, [onManual]);

  const focusNode = useCallback(node => {
    selectNode(node);
    setMap(current => ({ ...current, request: { point: [node.x, node.y], scale: 1.42 } }));
  }, [selectNode]);

  function focusLocation(id, reveal = false) {
    const next = level === 'inspection' && localIds.has(id) ? 'inspection' : 'tunnel';
    if (!MapDataProvider.scene(next, primaryTunnelId).nodes.some(n => n.id === id)) return;
    const node = positionIn(next, primaryTunnelId, id, 1.12);
    if (node) setSelection({ id, item: node });
    if (reveal) {
      const rect = panel.current.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > innerHeight) panel.current.scrollIntoView({ block: 'nearest' });
    }
  }

  useLayoutEffect(() => {
    if (!locationFocus || handledFocus.current === locationFocus) return;
    handledFocus.current = locationFocus;
    if (locationFocus.asset && spatial) {
      showMetric(locationFocus.asset);
      if (locationFocus.reveal) panel.current.scrollIntoView({ block: 'nearest' });
      return;
    }
    onManual();
    if (locationFocus.facility) setLayers(current => ({ ...current, facilities: true }));
    focusLocation(locationFocus.facility || locationFocus.id, locationFocus.reveal);
  }, [locationFocus]);

  useLayoutEffect(() => {
    const previous = handledPulse.current;
    handledPulse.current = task.pulse;
    if (following && !popup && task.pulse && task.pulse !== previous) focusLocation(task.nodeId);
  }, [task.pulse, following, popup]);

  function follow(next) {
    setFollowing(next);
    if (next && task.nodeId) focusLocation(task.nodeId);
  }

  async function leaveMapFullscreen() {
    if (document.fullscreenElement === panel.current) await document.exitFullscreen();
  }

  async function selectEvidence(message, showTool = true) {
    onManual();
    await leaveMapFullscreen();
    onEvidence(message.evidence);
    onMessage(message.id, showTool && message.kind !== 'work_update' ? 'tool' : undefined);
  }

  async function openMessage(id, disclosure) {
    await leaveMapFullscreen();
    onMessage(id, disclosure);
  }

  function selectIncident(node) {
    onManual();
    setSelection({ id: node.id, item: node, event: node.incidentId });
    setPopup(null);
    if (node.incidentId === task.incidentId && task.images.length) selectEvidence(task.images.at(-1), false);
  }

  function openInspection(node) {
    onManual();
    // Fit the local diagram first, with the facility already selected.
    navigate('inspection', primaryTunnelId);
    const target = inspection.nodes.find(item => item.id === node.id);
    if (target) setSelection({ id: target.id, item: target });
    viewport.svg.current.focus({ preventScroll: true });
  }

  function searchSelect(item) {
    setPopup(null);
    onManual();
    if (metric && spatial.nodes.some(p => p.id === item.id)) {
      showMetric(item.id);
    } else if (item.keys) {
      selectRoute(item);
    } else if (item.tunnelId === primaryTunnelId) {
      setLayers(current => ({ ...current, [item.kind === 'facility' ? 'facilities' : 'stations']: true }));
      focusLocation(item.id);
    } else {
      const node = positionIn('network', item.tunnelId ?? primaryTunnelId, item.id, 1.26);
      setLayers(current => ({ ...current, [item.kind === 'facility' ? 'facilities' : 'stations']: true }));
      if (node) setSelection({ id: node.id, item: node });
    }
    viewport.svg.current.focus({ preventScroll: true });
  }

  function escape(event) {
    if (event.key !== 'Escape' || (!popup && !selection)) return;
    event.stopPropagation();
    if (popup) {
      const opener = popup === 'search' ? '[aria-label="搜索地图"]' : '[aria-label="图层"]';
      setPopup(null);
      panel.current.querySelector(opener)?.focus();
    } else {
      setSelection(null);
      viewport.svg.current.focus({ preventScroll: true });
    }
  }

  const taskArea = following ? '正在跟随' : '当前任务';
  const taskCaption = task.query?.label ?? (task.status ? task.statusLabel : (task.live ? task.nodeId : 'P04 · CAB-01'));

  return (
    <section ref={panel} className="rw-panel rw-map" aria-labelledby="map-title" data-level={level}
      data-metric={metric} data-provenance={metric ? spatial.source : task.provenance} data-tunnel={level === 'network' ? undefined : tunnelId}
      data-task-active={selection?.event === task.incidentId} onKeyDown={escape}>
      <header className="rw-panel-head">
        <div className="rw-panel-title"><Icon name="layers" /><h2 id="map-title">Tunnel Map</h2>
          {level !== 'network' && <span className="rw-map-tunnel-title">{tunnel.name}</span>}
        </div>
        {spatial && (level === 'inspection' || (level === 'tunnel' && tunnelId === primaryTunnelId && !localIds.has(task.nodeId)))
          ? <div className="rw-map-mode" role="group" aria-label="地图表示">
            <button aria-pressed={!metric} onClick={() => metric && navigate(
              localIds.has(task.nodeId) ? 'inspection' : 'tunnel', primaryTunnelId)}>示意图</button>
            <button aria-pressed={metric} onClick={() => !metric && showMetric()}>栅格地图</button>
          </div> : <span className="rw-map-level">{labels[level]}</span>}
      </header>
      <div className="rw-map-canvas">
        <svg ref={viewport.svg} className="rw-map-svg" tabIndex={0}
          aria-label={labels[level] + '，方向键平移，加减键缩放，Home 返回总览'} {...viewport.handlers}
          onClick={event => {
            if (event.target === event.currentTarget) { setSelection(null); setPopup(null); }
          }}>
          <g key={scene.id} ref={viewport.group} className="rw-map-scene">
            <g className="rw-map-content">
              {metric ? <MetricLayers data={spatial} clock={clock} layers={layers} selected={selection?.id}
                onSelect={selectNode} onEvidence={p => {
                  const photo = task.images.find(m => m.evidence.id === p.evidence_id);
                  const sample = spatial.samples.find(s => s.stamp === (p.pose_time ?? p.acquisition_time));
                  if (sample) clock.seek(sample.t);
                  if (photo) selectEvidence(photo, false);
                  else if (!task.live && p.image_url) {
                    selectNode({ id: p.evidence_id, name: '合成观测', reading: p.acquisition_time });
                    leaveMapFullscreen().then(() => onEvidence({
                      id: p.evidence_id, imageUrl: p.image_url, time: p.acquisition_time,
                      type: '合成观测', alt: '合成栅格板图像', location: 'P04 · 历史定位估计',
                    }));
                  }
                }}/> : <MapLayers scene={scene} level={level} layers={task.live ? {...layers,incidents:false} : layers} task={task} selection={selection}
                taskRouteId={task.live && !taskNode ? null : primaryTunnelId} selectedEvidenceId={selectedEvidenceId}
                selectNode={selectNode} focusNode={focusNode} selectRoute={selectRoute}
                selectIncident={selectIncident} selectEvidence={selectEvidence} />}
              {!metric && task.live && taskNode && layers.incidents && <g transform={`translate(${taskNode.x} ${taskNode.y})`}
                role="button" tabIndex={0} aria-label={'关联现场事件 ' + task.incidentId}
                onClick={() => selectNode(taskNode)} onKeyDown={e => {
                  if (['Enter',' '].includes(e.key)) {e.preventDefault(); selectNode(taskNode);}
                }}><circle r="7" fill="#267057" stroke="white" strokeWidth="2"/></g>}
            </g>
          </g>
        </svg>
        <MapToolbar zoom={factor => viewport.zoomBy(factor, undefined, 270)} overview={overview} locateRobot={() => {
          onManual();
          if (metric && clock.sample?.valid) {
            const { x, y } = clock.sample;
            setMap(current => ({ ...current, request: { point: [x, y], scale: 1.4 } }));
          } else focusLocation(task.nodeId);
        }} locateEvent={() => {
          onManual();
          if (metric && taskNode) return showMetric(task.nodeId);
          if (!task.nodeId || !MapDataProvider.scene('tunnel', primaryTunnelId).nodes.some(n => n.id === task.nodeId)) return;
          const node = positionIn(level === 'inspection' ? 'inspection' : 'tunnel', primaryTunnelId, task.nodeId, 1.12);
          setSelection({ id: node.id, item: node, event: task.live ? task.incidentId : node.incidentId });
        }} fullscreen={toggle} active={active} popup={popup}
          onPopup={name => {
            if (name === 'search') onManual();
            setPopup(current => current === name ? null : name);
          }} />
        {!metric && taskNode && (
          <button type="button" className="rw-map-task" aria-pressed={following} title="跟随当前任务"
            aria-label="跟随当前任务" onClick={() => follow(!following)}>
            <i data-query={Boolean(task.query)} /><span>{taskArea}</span><strong>{taskCaption}</strong>
          </button>
        )}
        {metric ? <div className="rw-metric-key"><span>计划</span><span>观测</span></div>
          : <div className="rw-map-provenance" aria-live="polite">
          <strong>{level === 'inspection' ? '局部演练示意' : '演练拓扑'}</strong>
          <span>{level === 'inspection' ? 'SLAM · 位姿未接入' : taskNode ? task.robotId + (task.live ? ' · 人工登记点位' : ' · 演练上报区域') : '示意坐标'}</span>
        </div>}
        {level === 'tunnel' && tunnelId === primaryTunnelId && taskNode && localIds.has(taskNode.id) && !selection && !popup && (
          <button type="button" className="rw-map-local" onClick={() => openInspection(taskNode)}>
            <Icon name="locate" size={15} />{task.live ? task.nodeId : 'P04'} 局部巡检<Icon name="right" size={13} />
          </button>
        )}
        {popup === 'search' && <MapSearch select={searchSelect} />}
        {popup === 'layers' && <MapLayerMenu metric={metric} layers={layers} following={following} onFollow={follow}
          onLayers={id => setLayers(current => ({ ...current, [id]: !current[id] }))} />}
        {!popup && selection && <MapInspector metric={metric} selection={selection} task={task}
          inspectionAvailable={level !== 'inspection' && localIds.has(selection.id)}
          onInspection={() => openInspection(selection.item)} onClose={() => {
            setSelection(null);
            viewport.svg.current.focus({ preventScroll: true });
          }} selectEvidence={selectEvidence} onMessage={openMessage} />}
      </div>
      {metric && <MetricControls data={spatial} clock={clock} />}
    </section>
  );
}
