import { useEffect, useRef, useState } from 'react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from '@/components/liquid-glass/glass-button-group';
import { chainage, MapDataProvider } from '../../adapters/demoMap';
import { Icon } from '../Icon';

const layerLabels = {
  stations: '点位与交汇', facilities: '设施', paths: '路网与洞体', route: '演练巡检路线',
  incidents: '事件', evidence: '图像证据', labels: '地图标签',
};

export function MapToolbar({ zoom, overview, locateRobot, locateEvent, fullscreen, active, popup, onPopup }) {
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 540px)').matches);
  useEffect(() => {
    const query = matchMedia('(max-width: 540px)');
    const resize = () => setCompact(query.matches);
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, []);
  const fullscreenLabel = active ? '退出地图全屏' : '地图全屏';
  return (
    <>
      <GlassButtonGroup aria-label="地图导航" orientation={compact ? 'horizontal' : 'vertical'} size="sm" className="rw-map-nav rw-map-tools bg-white">
        <GlassButtonGroupItem aria-label="放大地图" title="放大地图" onClick={() => zoom(1.3)}><Icon name="plus" size={17} /></GlassButtonGroupItem>
        <GlassButtonGroupItem aria-label="缩小地图" title="缩小地图" onClick={() => zoom(1 / 1.3)}><Icon name="minus" size={17} /></GlassButtonGroupItem>
        <GlassButtonGroupSeparator />
        <GlassButtonGroupItem aria-label="返回路网总览" title="返回路网总览" onClick={overview}><Icon name="network" size={17} /></GlassButtonGroupItem>
        <GlassButtonGroupItem aria-label="聚焦机器人所属区域" title="聚焦机器人所属区域" onClick={locateRobot}><Icon name="locate" size={17} /></GlassButtonGroupItem>
      </GlassButtonGroup>
      <GlassButton size="sm" material="tinted" pull={false} className="rw-map-search-button rw-map-tools rw-square bg-white"
        aria-label="搜索地图" title="搜索地图" aria-expanded={popup === 'search'} aria-controls={popup === 'search' ? 'map-search' : undefined}
        onClick={() => onPopup('search')}><Icon name="search" size={17} /></GlassButton>
      <GlassButtonGroup aria-label="地图显示" size="sm" className="rw-map-view-tools rw-map-tools bg-white">
        <GlassButtonGroupItem aria-label="聚焦事件" title="聚焦事件" onClick={locateEvent}><Icon name="pin" size={17} /></GlassButtonGroupItem>
        <GlassButtonGroupItem aria-label="图层" title="图层" aria-expanded={popup === 'layers'}
          aria-controls={popup === 'layers' ? 'map-layers' : undefined} onClick={() => onPopup('layers')}><Icon name="layers" size={17} /></GlassButtonGroupItem>
        <GlassButtonGroupItem aria-label={fullscreenLabel} title={fullscreenLabel} onClick={fullscreen}
          disabled={!document.fullscreenEnabled}><Icon name={active ? 'collapse' : 'expand'} size={17} /></GlassButtonGroupItem>
      </GlassButtonGroup>
    </>
  );
}

export function MapLayerMenu({ metric, layers, onLayers, following, onFollow }) {
  return (
    <div className="rw-map-pop rw-map-layers" id="map-layers" role="group" aria-label="地图图层">
      {Object.entries(metric ? { facilities: '配准设施', paths: '计划路线', route: '观测轨迹', evidence: '关联证据', labels: '设施标签' } : layerLabels).map(([id, label]) => (
        <label key={id}><input type="checkbox" checked={layers[id]} onChange={() => onLayers(id)} />{label}</label>
      ))}
      {!metric && <label className="rw-map-follow"><input type="checkbox" checked={following} onChange={event => onFollow(event.target.checked)} />跟随当前任务</label>}
    </div>
  );
}

function searchKey(value) {
  return value.toLowerCase().replace(/[\s\-·]/g, '');
}

export function MapSearch({ select }) {
  const field = useRef(null);
  const [query, setQuery] = useState('');
  const term = searchKey(query);
  const results = term ? MapDataProvider.search.filter(item => {
    const label = [item.name, item.id, item.type, item.chain == null ? '' : chainage(item.chain)].filter(Boolean).join(' ');
    return searchKey(label).includes(term);
  }).sort((a, b) => Number(searchKey(b.id) === term) - Number(searchKey(a.id) === term)).slice(0, 8)
    : MapDataProvider.search.filter(item => item.tunnel).slice(0, 3);
  useEffect(() => field.current.focus(), []);

  return (
    <form id="map-search" className="rw-map-pop rw-map-search" role="search" aria-label="搜索隧道和设施"
      onSubmit={event => { event.preventDefault(); if (results[0]) select(results[0]); }}>
      <label><Icon name="search" size={16} />
        <input ref={field} type="search" aria-label="搜索隧道、设备或巡检点" placeholder="隧道、设备或巡检点"
          value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (results[0]) select(results[0]);
          }} />
      </label>
      <ul aria-label="搜索结果">
        {results.map(item => (
          <li key={item.id}><button type="button" onClick={() => select(item)}>
            <Icon name={item.keys ? 'road' : 'pin'} size={15} />
            <span>{item.name}<small>{item.chain == null ? item.id : item.id + ' · ' + chainage(item.chain)}</small></span>
            <Icon name="right" size={14} />
          </button></li>
        ))}
      </ul>
      {!results.length && <p role="status">没有匹配的点位或线路</p>}
    </form>
  );
}

export function MapInspector({ metric, selection, task, inspectionAvailable, onInspection, onClose, selectEvidence, onMessage }) {
  const { item, event } = selection;
  const alert = task.live ? null : MapDataProvider.alert(item.incidentId);
  const relatedIncident = task.live ? (item.id === task.nodeId && task.incidentId) : item.incidentId;
  const isTask = item.id === task.nodeId;
  const tunnel = MapDataProvider.route(item.tunnelId);
  const image = !metric && isTask && task.images.at(-1);
  const reading = !metric && isTask && (task.reading?.evidence ?? image?.evidence);
  const derived = item.provenance === 'existing';
  return (
    <section className="rw-map-pop rw-map-inspector" aria-label="地图点位详情" key={item.id}>
      <div className="rw-map-inspector-head">
        <div><span>{event ? '关联事件' : item.type ?? (item.keys ? '路网线路' : '拓扑点位')}</span>
          <h3>{event ? (alert?.title ?? relatedIncident) : item.name}</h3>
        </div>
        <button type="button" className="rw-map-close" aria-label="关闭地图详情" title="关闭地图详情" onClick={onClose}><Icon name="close" size={17} /></button>
      </div>
      <dl>
        <div><dt>编号</dt><dd>{item.id}{item.chain != null && ' · ' + chainage(item.chain)}</dd></div>
        <div><dt>状态</dt><dd>{isTask ? task.statusLabel : alert?.status ?? (item.keys ? '演练线路' : '无现场状态')}</dd></div>
        {tunnel && <div><dt>所属隧道</dt><dd>{tunnel.name}</dd></div>}
        {!item.keys && <div><dt>最近记录</dt><dd>{reading ? reading.type + ' · ' + reading.id : item.reading ?? '暂无现场数据'}</dd></div>}
        {relatedIncident && <div><dt>关联事件</dt><dd>{relatedIncident}</dd></div>}
      </dl>
      {isTask && task.query && <button type="button" className="rw-map-inspector-link"
        onClick={() => onMessage(task.query.messageId, 'tool')}><Icon name="signal" size={15} />{task.query.label}<Icon name="right" size={14} /></button>}
      <div className="rw-map-inspector-actions">
        {image && <button type="button" onClick={() => selectEvidence(image)}><Icon name="image" size={15} />图像证据</button>}
        {inspectionAvailable && <button type="button" onClick={onInspection}><Icon name="locate" size={15} />局部巡检</button>}
        {isTask && task.work && <button type="button" onClick={() => onMessage(task.work.id, 'order')}><Icon name="doc" size={15} />工单</button>}
        {isTask && task.report && <button type="button" onClick={() => onMessage(task.report.id, 'report')}><Icon name="doc" size={15} />最终报告</button>}
      </div>
      <details>
        <summary>档案与数据来源</summary>
        <p>{metric ? '历史空间记录，位置为估计值。' : derived ? 'RoadWatch 演练台账，图面坐标为示意。' : 'DemoMap 演练拓扑，无现场台账。'}</p>
        {(reading || item.reading) && <p>{(isTask && task.reading?.text) || reading?.summary || item.reading}</p>}
        {!metric && isTask && task.images.length > 1 && task.images.map(entry => (
          <button type="button" className="rw-map-inspector-link" key={entry.id} onClick={() => selectEvidence(entry)}>{entry.evidence.id} · {entry.evidence.type}</button>
        ))}
      </details>
    </section>
  );
}
