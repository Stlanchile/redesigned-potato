import {sensorTargets, sensorTrends} from '../adapters/sensors';
import {ExistingTunnelProvider} from '../adapters/demoMap';

const families = {electricity:'电气', environment:'环境', water:'排水', iot:'设施与机器人', external:'外部报告'};
const metrics = {temperature:'温度', humidity:'湿度', co2:'二氧化碳', current:'电流', voltage:'电压',
  power:'功率', alarm:'告警', water_level:'水位', flow:'流量', pump:'水泵', lighting:'照明',
  illuminance:'照度', ventilation:'通风', door:'门状态', device:'设备', battery:'电量', report:'人工报告'};
const values = {active:'触发', clear:'解除', on:'开启', off:'关闭', open:'打开', closed:'关闭',
  online:'在线', offline:'离线', water_seen:'发现积水', smoke_seen:'发现烟雾', light_out:'灯具熄灭', no_issue:'未观察到异常'};
const origins = {synthetic:'合成', simulation:'模拟', recording:'录制'};
const comparisons = {transition:'状态变化', conflict:'观测冲突', incompatible:'量纲不兼容',
  unresolved:'缺少可比较的误差范围', unaligned:'观测时刻不同', shared_source:'来源重叠', corroborated:'独立来源印证'};
const gaps = {...comparisons, stale:'读数已过期', invalid:'观测质量无效', alarm_unchecked:'待核查告警',
  uncorroborated_alarm:'告警缺少独立印证', item_limit:'证据额度不足，读数未全部返回',
  latest_unchecked:'尚未核对最新读数', sensor_unavailable:'来源不可用', no_samples:'没有匹配的读数'};
const label = m => metrics[m.metric] || m.metric;
const reading = m => (values[m.normalized_value] ?? m.normalized_value) + (m.normalized_unit ? ' ' + m.normalized_unit : '');
const freshness = m => m.quality !== 'valid' ? '质量无效' : m.freshness === 'fresh' ? '有效期内' : '已过期';

export function SensorRef({id, index}) {
  const target = index.get(id);
  if (!target) return id;
  const reveal = () => {
    const entry = document.getElementById('sensor-' + target.call + '-' + id);
    if (!entry) return;
    entry.closest('details').open = true;
    entry.focus({preventScroll:true});
    entry.scrollIntoView({block:'center'});
  };
  return <button type="button" className="rw-sensor-ref" data-sensor-ref={id} onClick={reveal}>{id}</button>;
}

function Trend({items}) {
  const start = items[0].metadata;
  const end = items.at(-1).metadata;
  const numbers = items.map(o => o.metadata.normalized_value);
  const low = Math.min(...numbers), high = Math.max(...numbers);
  const points = items.map(({metadata:m}) => [
    4 + 132 * (start.age_s - m.age_s) / (start.age_s - end.age_s),
    low === high ? 16 : 28 - 24 * (m.normalized_value - low) / (high - low),
  ]);
  return <figure className="rw-sensor-trend">
    <figcaption>{start.source_id} · {label(start)}<br/>{reading(start)} → {reading(end)}</figcaption>
    <svg viewBox="0 0 140 32" role="img" aria-label={label(start) + '历史趋势'}>
      <polyline points={points.map(p => p.join(',')).join(' ')} stroke="currentColor" fill="none" strokeWidth="1.8"/>
      {points.map(([x,y],i) => <circle key={items[i].id} cx={x} cy={y} r="2.6" fill="currentColor">
        <title>{items[i].observed_at} · {reading(items[i].metadata)}</title></circle>)}
    </svg>
  </figure>;
}

export function SensorCard({event, status, index, point, spatial, onTarget}) {
  const {tool, call_id:call, outcome, data = {}, summary, arguments:args} = event.payload;
  const records = data.observations ?? [];
  const last = records.at(-1)?.metadata;
  const family = tool.split('.')[1];
  const targets = sensorTargets(data, point, ExistingTunnelProvider.catalog, spatial);
  return <li className="rw-live-tool rw-call rw-sensor" data-call={call} data-tool={tool} data-outcome={outcome}>
    <details><summary>{families[family] || family} · <strong>{status}</strong>
      {last && <small> · {records.length} 条{data.gaps?.length > 0 && ' · 待核实'}</small>}
      <span>{last ? [last.source_id, label(last) + ' ' + reading(last), freshness(last)].join(' · ') : summary}</span>
    </summary>
    {args?.start && <p>{args.start} — {args.end}</p>}
    {data.reference_time && <p>{data.time_basis === 'capture' ? '原图采集' : '上报背景，原图采集时间未知'} · {data.reference_time}</p>}
    {sensorTrends(records).map(items => <Trend key={items[0].id} items={items}/>)}
    {data.comparisons?.filter(c => comparisons[c.kind]).map(c =>
      <div className="rw-sensor-pair" key={c.evidence_refs.join('/')} data-comparison={c.kind}>
        <b>{comparisons[c.kind]}</b>
        {c.evidence_refs.map(id => {
          const m = index.get(id)?.record.metadata;
          return <div key={id}>{m && <>{m.source_id} · {label(m)} {reading(m)}<br/></>}
            <SensorRef id={id} index={index}/></div>;
        })}
      </div>)}
    {records.map(({id, observed_at, metadata:m}) =>
      <div className="rw-sensor-reading" key={id} id={'sensor-' + call + '-' + id} tabIndex={-1}>
        <b>{id} · {label(m)} {reading(m)} {m.alarm_code}</b>
        <p>{m.asset_id} · {m.source_id} / {m.native_id} · {origins[m.provenance]} · {m.equipment}</p>
        <p>原值 {m.value} {m.unit} {m.uncertainty != null && '±' + m.uncertainty} · 归一 {reading(m)}
          {m.normalized_uncertainty != null ? ' ±' + m.normalized_uncertainty : ' · 未提供不确定度'}</p>
        <p>观测 {observed_at} · {freshness(m)} · 距参考时刻 {m.age_s} s / 有效期 {m.freshness_s} s</p>
        <p>接收 {m.received_at} · 质量{m.quality === 'valid' ? '有效' : '无效'}</p>
        {m.parents.length > 0 && <p>派生自 {m.parents.map(ref => <SensorRef key={ref} id={ref} index={index}/>)}</p>}
      </div>)}
    {last && <p className="rw-sensor-digest">修订 {last.revision} · SHA-256 {last.batch_digest}</p>}
    {data.gaps?.map((gap,i) => <p key={i} className="rw-sensor-gap">待核实 · {gaps[gap.kind] || gap.kind}
      {gap.source_id && ' · ' + gap.source_id}
      {gap.evidence_refs?.map(ref => <SensorRef key={ref} id={ref} index={index}/>)}</p>)}
    {targets.map(target => <button key={target.id} className="rw-reference" data-sensor-asset={target.id}
      onClick={() => onTarget(target)}>在{target.metric ? '栅格地图' : '示意图'}查看 {target.name}</button>)}
    </details>
  </li>;
}
