import { memo } from 'react';
import { chainage, MapDataProvider } from '../../adapters/demoMap';

function curvedPath(points) {
  const [first, ...rest] = points;
  return rest.reduce((path, next, index) => {
    const from = points[index];
    const before = points[index - 1] ?? from;
    const after = rest[index + 1] ?? next;
    const out = from.map((value, axis) => value + (next[axis] - before[axis]) / 6);
    const into = next.map((value, axis) => value - (after[axis] - from[axis]) / 6);
    return path + ` C${out.join(' ')} ${into.join(' ')} ${next.join(' ')}`;
  }, 'M' + first.join(' '));
}

function activate(event, action) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    action();
  }
}

function Label({ x, y, children, className, anchor = 'middle' }) {
  return (
    <g transform={`translate(${x} ${y})`} className={className} aria-hidden="true">
      <text className="rw-map-fixed rw-map-label" textAnchor={anchor}>{children}</text>
    </g>
  );
}

const RouteLayer = memo(function RouteLayer({ scene, showPaths, showAreas, showPatrol, showLabels, taskRouteId, selectRoute }) {
  return (
    <>
      {showAreas && scene.areas?.map(area => (
        <g key={area.name} className="rw-map-area" data-quiet={area.quiet}>
          <rect x={area.x} y={area.y} width={area.width} height={area.height} rx="22" />
          {showLabels && !area.quiet && <Label x={area.x + 10} y={area.y - 9} anchor="start">{area.name}</Label>}
        </g>
      ))}
      {scene.routes.map(route => {
        if (!(route.kind === 'patrol' ? showPatrol : showPaths)) return null;
        const d = scene.id === 'network' ? curvedPath(route.path) : 'M' + route.path.map(point => point.join(' ')).join(' L');
        const interactive = scene.id === 'network';
        const action = () => selectRoute(route);
        return (
          <g key={route.id} className="rw-map-line" data-kind={route.kind} data-task-route={route.id === taskRouteId}
            style={{ '--route-ink': route.color }} data-map-route={route.id}
            role={interactive ? 'button' : undefined} tabIndex={interactive ? 0 : undefined}
            aria-label={interactive ? (route.tunnel ? '打开' : '查看') + route.name : undefined}
            onClick={interactive ? action : undefined} onKeyDown={interactive ? event => activate(event, action) : undefined}>
            {interactive && <path d={d} className="rw-map-line-hit" vectorEffect="non-scaling-stroke" />}
            <path d={d} className="rw-map-line-case" vectorEffect="non-scaling-stroke" />
            <path d={d} className="rw-map-line-ink" vectorEffect="non-scaling-stroke" />
            {showLabels && route.label && <Label x={route.label[0]} y={route.label[1]} className="rw-map-line-label">{route.name}</Label>}
          </g>
        );
      })}
    </>
  );
});

function Node({ node, selected, showLabels, level, onSelect, onFocus }) {
  const { id, x, y, name, kind } = node;
  const mainLabel = node.label || (level !== 'network' && kind !== 'facility');
  const detailLabel = level === 'inspection' || (level === 'tunnel' && ['P04-VENT', 'P04-FIRE', 'P05-SIGN'].includes(id));
  const labelY = node.labelY ?? (kind === 'facility' && !(node.id === 'P04-CAB' && level !== 'network') ? -11 : 19);
  return (
    <g className="rw-map-node" data-location={id} data-active={selected} data-kind={kind} data-junction={node.junction}
      transform={`translate(${x} ${y})`} role="button" aria-label={name + ' · ' + id} aria-pressed={selected} tabIndex={0}
      style={{ '--node-ink': node.color }} onClick={() => onSelect(node)} onDoubleClick={() => onFocus(node)}
      onKeyDown={event => activate(event, () => onSelect(node))}>
      <g className="rw-map-fixed">
        <circle className="rw-map-hit" r={10} />
        <circle className="rw-map-node-dot" r={node.junction || kind === 'portal' ? 4.2 : 3} />
        {showLabels && (
          <g className="rw-map-node-label" data-label={mainLabel || detailLabel ? 'always' : level !== 'network' || node.zoomLabel ? 'zoom' : 'context'}>
            <text className="rw-map-label" y={labelY}
              textAnchor="middle">
              {level === 'tunnel' && mainLabel && node.chain != null ? id + ' · ' + chainage(node.chain) : name}
            </text>
          </g>
        )}
      </g>
    </g>
  );
}

const NodeLayer = memo(function NodeLayer({ scene, level, layers, selected, onSelect, onFocus }) {
  return scene.nodes.filter(node => node.kind === 'facility' ? layers.facilities : layers.stations).map(node => (
    <Node key={node.id} node={node} selected={node.id === selected} showLabels={layers.labels} level={level}
      onSelect={onSelect} onFocus={onFocus} />
  ));
});

function Incident({ node, task, level, selected, onSelect }) {
  const alert = MapDataProvider.alert(node.incidentId);
  const [dx, dy] = node.id === task.nodeId ? [0, -20] : node.id === 'P03-DRAIN' && level === 'network' ? [0, 19] : [0, -17];
  const tone = (node.id === task.nodeId && task.status === 'resolved') || alert.status === '演练已归档' ? 'resolved'
    : ['received', 'awaiting_acceptance'].includes(task.status) && node.id === task.nodeId ? 'review' : 'open';
  return (
    <g transform={`translate(${node.x} ${node.y})`} className="rw-map-incident" data-incident={node.incidentId}
      data-tone={tone} data-active={selected} role="button" tabIndex={0}
      aria-label={alert.title + ' · ' + node.incidentId} onClick={() => onSelect(node)}
      onKeyDown={event => activate(event, () => onSelect(node))}>
      <g className="rw-map-fixed">
        <path className="rw-map-pin-leader" d={`M0 0 ${dx} ${dy}`} />
        <g transform={`translate(${dx} ${dy})`}>
          <circle className="rw-map-hit" r="12" />
          <circle className="rw-map-incident-halo" r={node.id === task.nodeId ? 11 : 8} />
          <circle className="rw-map-incident-dot" r="6.4" />
          <path className="rw-map-incident-symbol" d={tone === 'resolved' ? 'm-2.5 0 1.7 1.7 3.1-3.3' : 'M0-2.6v2.3M0 2h.01'} />
        </g>
      </g>
    </g>
  );
}

function EvidenceLayer({ node, image, selected, open, level }) {
  if (!node || !image) return null;
  const [x, y] = level === 'network' ? [25, -22] : [27, -20];
  return (
    <g transform={`translate(${node.x} ${node.y})`} className="rw-map-evidence" role="button" tabIndex={0}
      aria-label={'打开图像证据 ' + image.evidence.id} data-evidence={image.evidence.id} data-active={selected}
      onClick={() => open(image)} onKeyDown={event => activate(event, () => open(image))}>
      <g className="rw-map-fixed">
        <path className="rw-map-pin-leader" d={`M0 0 ${x} ${y}`} />
        <g transform={`translate(${x} ${y})`}>
          <rect className="rw-map-evidence-tile" x="-9" y="-9" width="18" height="18" rx="5" />
          <path className="rw-map-evidence-icon" d="M-5-2.5h2l1-1.8h4l1 1.8h2v6h-10Zm7 2a2 2 0 1 0 0 .1Z" />
        </g>
      </g>
    </g>
  );
}

export function MapLayers({ scene, level, layers, task, selection, selectNode, focusNode, selectRoute,
  selectIncident, selectEvidence, selectedEvidenceId, taskRouteId }) {
  const taskNode = scene.nodes.find(node => node.id === task.nodeId);
  const image = task.images.find(item => item.evidence.id === selectedEvidenceId) ?? task.images.at(-1);
  return (
    <>
      <RouteLayer scene={scene} showPaths={layers.paths} showAreas={layers.facilities} showPatrol={layers.route} showLabels={layers.labels}
        taskRouteId={taskRouteId} selectRoute={selectRoute} />
      <NodeLayer scene={scene} level={level} layers={layers} selected={selection?.id} onSelect={selectNode} onFocus={focusNode} />
      {layers.incidents && scene.nodes.filter(node => node.incidentId).map(node => (
        <Incident key={node.id} node={node} task={task} level={level} selected={selection?.event === node.incidentId}
          onSelect={selectIncident} />
      ))}
      {layers.evidence && <EvidenceLayer key={image?.id} node={taskNode} image={image} open={selectEvidence}
        selected={selectedEvidenceId === image?.evidence.id} level={level} />}
      {taskNode && task.pulse && (layers.incidents || layers.evidence) &&
        <g key={task.pulse} transform={`translate(${taskNode.x} ${taskNode.y})`} aria-hidden="true" pointerEvents="none">
          <g className="rw-map-fixed"><circle className="rw-map-pulse" r="12" /></g>
        </g>}
    </>
  );
}
