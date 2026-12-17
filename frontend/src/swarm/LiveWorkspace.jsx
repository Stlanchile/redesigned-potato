import {lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {GlassButton} from '@/components/liquid-glass/glass-button';
import {AgentAvatar, agentName} from './components/AgentRoster';
import {InspectionCategories, useInspectionLabel} from './InspectionCategories';
import {MissionControl, captureFeedback} from './components/MissionControl';
import {WorkspaceHeader} from './components/WorkspaceHeader';
import {CameraViewport} from './components/CameraViewport';
import {sources, useSpatialMap} from './components/map/MetricMap';
import {TunnelMap} from './components/TunnelMap';
import {Citations, citationIndex} from './components/Citations';
import {SensorCard, SensorRef} from './components/SensorCard';
import {sensorIndex} from './adapters/sensors';
import {request, useLiveSession} from './hooks/useLiveSession';
import {ExistingTunnelProvider} from './adapters/demoMap';
import {workLabels} from './adapters/spatialReplay';

const labels = {approve:'审批',reject:'拒绝方案',acknowledge:'签收',feedback:'提交现场回执',
  return_for_followup:'退回补充',accept:'确认验收',request_review:'转人工复核',reassess:'重新研判',
  record_review:'登记复核结论',supply_photo:'提交补拍证据'};
const statuses = {queued:'等待执行',running:'执行中',waiting_human:'待人工操作',waiting_evidence:'待人工补证',
  needs_review:'待人工复核',failed:'执行失败',cancelled:'已取消',completed:'会话结束'};
const sourceLabels = {real_robot:'Real Robot', mock_robot:'Mock Evidence'};
const toolStates = {'tool.started':'执行中','tool.completed':'已完成','tool.unavailable':'来源不可用',
  'tool.failed':'失败','tool.rejected':'已拒绝'};
const outcomes = {success:'成功',empty:'无匹配记录',unsupported:'尚未接入',unavailable:'来源不可用',
  stale:'已过期',failed:'失败',invalid_arguments:'参数无效',denied:'已拒绝',conflict:'观测冲突',invalid_quality:'质量无效'};
const tools = {sense:'读取现场证据',rag:'检索维护知识库',submit_lesson:'登记候选经验',
  'evidence.load':'读取现场证据','spatial.snapshot':'空间快照','inspection.context':'巡检记录','incident.history':'同点位历史','mission.history':'巡检任务历史',
  'robot.status':'机器人状态','knowledge.search':'检索维护知识库','work_order.status':'工单状态',
  'photo.request':'申请补拍','lesson.submit':'登记候选经验'};
const fields = {start:'开始时间',end:'结束时间',camera_age_s:'相机帧龄（秒）',query_length:'检索字符数',days:'天数',source:'来源',mission_id:'任务',robot_id:'机器人',
  inspection_point_id:'点位',location_source:'定位方式',reported_at:'上报时间',category:'类别',risk_level:'风险',
  state:'连接状态',http_reachable:'HTTP 可达',camera_fresh:'相机有效',gateway_frame_fresh:'网关画面有效',
  age_s:'帧龄（秒）',max_frame_age_s:'帧龄上限（秒）',stream_state:'视频流',status:'工单状态',
  version:'版本',lesson_id:'候选经验'};

function threadEntries(events) {
  const entries = [];
  const running = new Map();
  let photo;
  for (const event of events) {
    const m = event.payload;
    const key = m.call_id || m.tool;
    if (event.type === 'tool.started') {
      running.set(key, entries.length);
      entries.push(event);
    } else if (event.type.startsWith('tool.')) {
      const index = running.get(key) ?? entries.length;
      entries[index] = {...event, sequence:entries[index]?.sequence ?? event.sequence};
      running.delete(key);
      if (m.data?.waiting_evidence) photo = index;
    } else if (photo != null && ['approval.received','session.cancelled'].includes(event.type)) {
      entries[photo].resolution = m.action === 'supply_photo' ? '已提交新抓拍' :
        event.type === 'session.cancelled' ? '已取消' : '已转人工复核';
      photo = null;
    } else if (event.type.startsWith('model.') || ['agent.validated','agent.message','evidence.unavailable','knowledge.unavailable','lesson.pending_review'].includes(event.type)) {
      entries.push(event);
    }
  }
  return entries;
}

function ToolCard({event, images, onSelect, point, spatial, onAsset, index, onTarget}) {
  const label = useInspectionLabel();
  const m = event.payload;
  const data = m.data || {};
  const status = data.waiting_evidence ? event.resolution || '等待人工补证' : outcomes[m.outcome] || toolStates[event.type];
  if (m.tool.startsWith('sensor.')) return <SensorCard {...{event,status,index,point,spatial,onTarget}}/>;
  const rows = Object.entries({...m.arguments,...data,...data.daily_counts})
    .filter(([key]) => key !== 'source' || !data.localization)
    .filter(([key]) => fields[key] || /^\d{4}-\d{2}-\d{2}$/.test(key));
  return <li className="rw-live-tool rw-call" data-call={m.call_id} data-tool={m.tool} data-outcome={m.outcome}>
    <details><summary>{tools[m.tool] || m.tool} · <strong>{status}</strong>
      {m.duration_ms != null && <small> · {m.duration_ms} ms</small>}
      {m.summary && !data.waiting_evidence && <span>{m.summary}</span>}
    </summary>
    <p>{m.requested_by && m.agent !== m.requested_by && (agentName(m.requested_by) || m.requested_by) + ' → '}
      {m.agent && (agentName(m.agent) || m.agent) + ' · '}{m.tool} · {sourceLabels[m.source] || '历史记录'}</p>
    {m.reason && <p>原因 · {m.reason}</p>}
    {rows.map(([key,value]) => <p key={key}>{fields[key] || key} · {typeof value === 'boolean' ? (value?'是':'否') : (key==='category' ? label(value) : value) ?? '—'}</p>)}
    {m.tool==='mission.history' && data.historical && <>
      {data.recurrence && <p>{label(data.recurrence.category)} · 30 天内同类异常 {data.recurrence.occurrences} 次 · {data.recurrence.distinct_missions} 个任务（含本次）</p>}
      {data.observations.map((o,i)=><p key={i}>{o.date} · {o.result==='normal'?'正常':'异常'} {label(o.category)}</p>)}
      <p>历史工单未验收 · {data.outstanding_work==null?'未知':data.outstanding_work?'是':'否'} · 待复检 {data.outstanding_follow_up?'是':'否'}</p>
    </>}
    {data.semantic && <p>人工登记 · {data.semantic.point_id} · {data.semantic.section_id} · {
      {available:'有历史定位',stale:'历史定位已过期',unavailable:'无有效定位'}[data.localization_status]}</p>}
    {data.localization && <>
      <p>{sources[data.source]} · 历史 · {data.map_version} · {data.frame}</p>
      <p>{data.localization.stamp} {data.localization.valid && '定位估计 ±' + data.localization.uncertainty_m + ' m'}</p>
      <p>轨迹 {data.trajectory.valid_samples} 个有效样本 · 关联证据 {data.associated_evidence.length} 项</p>
      {data.nearby_assets.map(asset => <p key={asset.id}>{asset.name} · {asset.distance_m} m
        {spatial?.sha256 === data.sha256 && m.outcome === 'success' &&
          <button className="rw-reference" data-focus-asset={asset.id} onClick={() => onAsset(asset.id)}>在栅格地图查看</button>}
      </p>)}
    </>}
    {data.knowledge_refs?.map(k => <p key={k.id}>{k.fixture?'演练':'已审核'} · {k.id} · 版本 {k.version}</p>)}
    {m.location && m.location === point && <button className="rw-reference" onClick={() => onSelect()}>定位 {point}</button>}
    {data.evidence_refs?.map(id => {
      const image = images.find(item => item.evidence.id === id);
      return image && <button key={id} className="rw-reference" data-photo={id}
        onClick={() => onSelect(image.evidence)}>查看原图 · {id}</button>;
    })}
    </details></li>;
}
const focus = id => document.getElementById(id)?.scrollIntoView({block:'nearest'});

function Entry({event, ...props}) {
  if (event.type.startsWith('tool.')) return <ToolCard event={event} {...props}/>;
  const m = event.payload;
  if (event.type === 'agent.validated') {
    return <li className="rw-live-tool">{agentName(m.agent)} · 决策契约已校验{m.references_checked && ' · 证据引用已核验'}</li>;
  }
  if (event.type.startsWith('model.')) {
    const state = {'model.started':'请求已开始','model.completed':'请求完成 · 结构化输出已校验','model.failed':'模型请求失败'}[event.type];
    return <li className="rw-live-tool"><details><summary>{agentName(m.agent)} · {state}</summary>
      <p>{m.model} {m.attempt && `· 第 ${m.attempt} 次请求`} {m.duration_ms != null && `· ${m.duration_ms} ms`}
        {m.usage?.total_tokens != null && ` · ${m.usage.total_tokens} tokens`} {m.reason}</p>
    </details></li>;
  }
  if (event.type !== 'agent.message') {
    const title = {'evidence.unavailable':'证据缺口','knowledge.unavailable':'知识检索',
      'lesson.pending_review':'候选维护经验'}[event.type];
    return <li className="rw-live-tool"><details><summary>{title} · {event.type === 'lesson.pending_review' ? '待审核' : '无可用结果'}</summary>
      <p>{m.detail || m.lesson_id || new Date(event.timestamp).toLocaleTimeString('zh-CN')}</p></details></li>;
  }
  const data = m.payload;
  return <li className="rw-message-item" id={m.id}><article className="rw-message">
    <AgentAvatar id={m.sender}/><div className="rw-message-body">
      <div className="rw-message-meta"><strong>{agentName(m.sender)}</strong> → {agentName(m.recipient)}
        <time dateTime={event.timestamp}>{new Date(event.timestamp).toLocaleTimeString()}</time></div>
      <p>{m.text}</p>
      {m.kind === 'work_order' && <details><summary>{data.order_id} · {workLabels[data.status] || data.status}</summary>
        {data.plan.evidence_refs.filter(id => props.index.has(id)).map(id => <SensorRef key={id} id={id} index={props.index}/>)}
        {data.plan.steps.map(step => <p key={step.id}>{step.owner_role} · {step.action} · {step.completion_check}</p>)}
        <Citations index={props.citations} refs={data.plan.knowledge_refs}/>
        {data.receipts.map((r,i) => <p key={i}>{labels[r.action]} · {r.actor} · {r.fixture ? '演练回执' : '人工回执'} · {r.note}
          {r.evidence_refs.map(ref=><a key={ref} target="_blank" rel="noopener"
            href={'/api/evidence/'+encodeURIComponent(ref)+'/image'}> {ref} · 核对原图</a>)}</p>)}</details>}
      {m.kind === 'knowledge_result' && <Citations index={props.citations} excerpts={data.excerpts} matches={data.matches}/>}
      {['needs_review','no_action'].includes(m.kind) && <Citations index={props.citations} refs={data.knowledge_refs}/>}
      {m.kind === 'needs_review' && data.knowledge_refs && <p>{data.gaps.join(' · ')}</p>}
      {m.kind === 'incident_report' && <details><summary>事件报告</summary>
        <Citations index={props.citations} excerpts={data.citations}/><pre>{data.report_markdown}</pre></details>}
      {data.sensor_refs?.map(id => <SensorRef key={id} id={id} index={props.index}/>)}
      {data.observations?.map(o => o.source === 'photo'
        ? <a key={o.id} href={'/api/evidence/'+encodeURIComponent(o.id)+'/image'} target="_blank" rel="noopener">{o.id} · 原图</a>
        : <SensorRef key={o.id} id={o.id} index={props.index}/>)}
      {['needs_review','no_action'].includes(m.kind) && data.evidence_refs?.filter(id => props.index.has(id))
        .map(id => <SensorRef key={id} id={id} index={props.index}/>)}
      {m.kind === 'plan' && <details><summary>{data.findings.join(' · ')} · {data.severity}</summary>
        <p>依据 {data.evidence_refs.map(id => <SensorRef key={id} id={id} index={props.index}/>)}</p>
        {data.finding_support?.map((item, i) => <p key={i}>{item.kind === 'observation' ? '观测' : '推断'} · {data.findings[i]}
          {' · '}{[...item.evidence_refs, ...item.knowledge_refs].join(' · ')}</p>)}
        {data.steps.map(step => <p key={step.id}>{step.owner_role} · {step.action}
          {step.knowledge_refs && ' · ' + [...step.evidence_refs, ...step.knowledge_refs].join(' · ')}</p>)}
        <Citations index={props.citations} refs={data.knowledge_refs}/></details>}
      {data.operation && <p>{tools[data.operation]}</p>}
      {m.kind === 'evidence_request' && !data.operation && <details><summary>{data.question}</summary>{data.source} · {data.location} · {data.start} — {data.end}</details>}
      {m.kind === 'knowledge_request' && <p>{data.query}</p>}
      {m.reply_to && <button className="rw-reference" onClick={() => focus(m.reply_to)}>查看前序消息</button>}
    </div></article></li>;
}

const DeviceWorkspace = lazy(() => import('./device/DeviceWorkspace'));

function DeviceWorkspaceTrigger({id,session,error}) {
  const pending = useRef(new Map());
  const last = useRef(null);
  const [open,setOpen] = useState(() => !!history.state?.deviceWorkspace ||
    new URLSearchParams(location.search).has('deviceEvent'));
  function close() {
    const url = new URL(location.href);
    url.searchParams.delete('deviceEvent');
    const {deviceWorkspace,...rest} = history.state || {};
    last.current = deviceWorkspace;
    history.replaceState(rest,'',url);
    setOpen(false);
    requestAnimationFrame(()=>document.querySelector(".rw-header [aria-haspopup=dialog][data-device-trigger]")?.focus());
  }
  return <>
    <GlassButton asChild size="sm" material="tinted" pull={false}>
      <button data-device-trigger="" aria-haspopup="dialog" onClick={()=>setOpen(true)}>设备操作</button>
    </GlassButton>
    {open && <Suspense fallback={<span>加载中…</span>}>
      <DeviceWorkspace previous={last.current} pending={pending.current} key={id} {...{id,session,error,close}}/>
    </Suspense>}
  </>;
}

export function LiveWorkspace() {
  const workspace = useRef(null);
  const [id,setId] = useState(() => new URLSearchParams(location.search).get('session') || '');
  const [available,setAvailable] = useState(false);
  const [sessions,setSessions] = useState([]);
  const [incidents,setIncidents] = useState([]);
  const [incident,setIncident] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [note,setNote] = useState('');
  const [ref,setRef] = useState('');
  const [selection,setSelection] = useState(null);
  const [evidence,setEvidence] = useState(null);
  const {session,setSession,events,error:streamError} = useLiveSession(id);
  useEffect(() => {
    if (!note && !ref) return;
    const protect = event => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload',protect);
    return () => window.removeEventListener('beforeunload',protect);
  },[note,ref]);
  const pending = session?.pending_action;
  const needsPhoto = pending?.actions.some(a=>['feedback','supply_photo'].includes(a));
  const scroller = useRef(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    if (following.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [events.length]);
  useEffect(() => { following.current = true; },[id]);
  useEffect(() => {
    let current = true;
    Promise.all([request(''),fetch('/api/events').then(r => r.json())])
      .then(([history,feed]) => {
        if (!current) return;
        setAvailable(true);
        setSessions(history);
        const available = feed.events.filter(e => e.evidence_id);
        setIncidents(available);
        setIncident(prev => prev || available[0]?.id || '');
        setError('');
      }).catch(err => current && setError(err.message));
    return () => {current=false};
  }, [id]);
  function select(value) {
    const url = new URL(location.href);
    url.searchParams.set('session',value);
    history.replaceState(null,'',url);
    setError(''); setId(value); setSelection(null); setEvidence(null); setNote(''); setRef('');
  }
  async function act(action) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (action === 'capture') {
        const capture = await captureFeedback(session, crypto.randomUUID?.() || String(Date.now())+'-'+Math.random());
        setRef(capture.evidence_id);
      } else if (action === 'start') {
        const created = await request('',{incident_id:incident});
        select(created.session_id);
      } else if (['retry','cancel'].includes(action)) {
        setSession(await request('/'+id+'/'+action,{}));
      } else {
        const {interrupt_id,work_order_id,expected_version} = pending;
        setSession(await request('/'+id+'/actions',{action,interrupt_id,work_order_id,expected_version,
          action_id:crypto.randomUUID?.() || String(Date.now())+'-'+Math.random(),note,
          evidence_refs:['feedback','supply_photo'].includes(action)?[ref.trim()]:[]}));
        setNote(''); setRef('');
      }
    } catch (err) {
      setError(err.message);
      if (id) try { setSession(await request('/'+id)); } catch { /* keep action error */ }
    } finally {setBusy(false);}
  }
  const meta = events.find(e => e.type === 'session.created')?.payload || {};
  const spatial = useSpatialMap(meta.source_type === 'mock_robot' ? id : null);
  const point = meta.inspection_point_id;
  const matches = events.filter(e => e.type === 'tool.completed' && e.payload.location === point);
  const legacy = events.some(e => e.type === 'tool.completed' && !e.payload.call_id && e.payload.tool === 'sense')
    && events.some(e => e.type === 'evidence.loaded' && e.payload.location === point);
  const loadedPoint = (matches.length || legacy) && ExistingTunnelProvider.nodes.some(n => n.id === point)
    ? point : null;
  function selectResult(image) {
    if (image) setEvidence(image);
    if (loadedPoint) setSelection({id:loadedPoint,session:id,reveal:false});
  }
  const mapFocus = useMemo(() => loadedPoint && {id:loadedPoint,reveal:false}, [loadedPoint,id]);
  const presence = {};
  for (const e of events) if (e.payload.agent && e.type.startsWith('agent.')) presence[e.payload.agent] = e.type.slice(6);
  const located = [...new Map(events.filter(e => e.type === 'evidence.loaded' && e.payload.source === 'photo'
    && e.payload.location === point).map(e => [e.payload.id,e])).values()];
  const images = located.map(e => ({id:events.find(message => message.type === 'agent.message' &&
      message.payload.payload?.observations?.some(o => o.id === e.payload.id))?.payload.id ?? e.event_id, evidence:{id:e.payload.id,imageUrl:'/api/evidence/'+e.payload.id+'/image',
    time:e.payload.observed_at,alt:e.payload.text,type:e.payload.fixture?'Mock 抓拍':'机器人抓拍',robotId:meta.robot_id,location:e.payload.location}}));
  const messages = events.filter(e => e.type === 'agent.message');
  const order = messages.findLast(e => e.payload.kind === 'work_order');
  const report = messages.findLast(e => e.payload.kind === 'incident_report');
  const recent = messages.at(-1)?.payload;
  const query = recent?.kind === 'evidence_request' && recent.payload.source === 'photo' && recent.payload.location === meta.inspection_point_id
    ? {messageId:recent.id,label:'请求现场补证'} : null;
  const task = {query,live:true,nodeId:loadedPoint,incidentId:session?.incident_id,robotId:meta.robot_id,images,
    status:session?.work_order?.status,statusLabel:workLabels[session?.work_order?.status] || meta.inspection_point_id,
    pulse:query?.messageId || report?.event_id || order?.event_id || matches.at(-1)?.event_id || located.at(-1)?.event_id,provenance:'demo',work:order?.payload,report:report?.payload};
  const visible = useMemo(() => threadEntries(events),[events]);
  const index = useMemo(() => sensorIndex(visible),[visible]);
  const citations = useMemo(() => citationIndex(events), [events]);
  const knowledge = events.flatMap(e => e.type === 'knowledge.retrieved' ? e.payload.excerpts : []);
  const sources = [sourceLabels[meta.source_type],knowledge.some(k => k.fixture) && '演练知识',
    knowledge.some(k => !k.fixture) && '已审核知识'].filter(Boolean).join(' · ');
  return <InspectionCategories><div className="rw-workspace" ref={workspace}><WorkspaceHeader workspace={workspace} live incidentId={session?.incident_id}
    missionId={session?.mission_binding?.mission_id || (!id && encodeURIComponent(new URLSearchParams(location.search).get('mission') || ''))}>
    {session?.mission_binding && <MissionControl key={id} session={session} onSelect={select} busy={busy}/>}
    <DeviceWorkspaceTrigger id={id} session={session} error={streamError}/>
  </WorkspaceHeader>
    <main className="rw-grid"><CameraViewport evidence={evidence} onEvidence={setEvidence} sessionId={id}
      managed={!!id && (!session || !!session.mission_binding)}
      onCapture={needsPhoto && !busy ? ()=>act('capture') : undefined}/>
      <TunnelMap key={id} spatial={spatial} locationFocus={selection?.session === id && selection.id === loadedPoint ? selection : mapFocus} task={task} selectedEvidenceId={evidence?.id} onEvidence={setEvidence} onMessage={focus}/>
      <section className="rw-panel rw-agents rw-live"><header className="rw-swarm-head"><h2>Agent Swarm · Live</h2>
        {available && <details className="rw-live-settings" open={!session}><summary>巡检会话</summary>
        <div><select aria-label="已上报事件" value={incident} onChange={e => setIncident(e.target.value)}>
          {!incidents.length && <option value="">暂无已上报的机器人事件</option>}
          {incidents.map(e => <option key={e.id} value={e.id}>{e.id} · {e.location}</option>)}</select>
          <button disabled={busy || !incident} onClick={() => act('start')}>启动会话</button>
          <select aria-label="历史会话" value={id} disabled={busy} onChange={e => select(e.target.value)}><option value="">历史会话</option>
            {sessions.map(s => <option key={s.session_id} value={s.session_id}>{s.incident_id}</option>)}</select></div></details>}
        {session && <p>{session.incident_id} · {statuses[session.status]} · {meta.execution === 'real_model'?'真实模型配置':meta.execution === 'mock_model'?'Mock Model':'读取来源中'} · {sources || '证据来源待加载'} · {point || '位置未知'}</p>}
        <ul className="rw-roster" aria-label="实时智能体状态">{['sense','analysis','handle','summarize'].map(agent =>
          <li key={agent}><AgentAvatar id={agent} active={presence[agent]==='started' && session?.status==='running'}/>
            <span>{agentName(agent)}<small>{({started:'运行中',failed:'失败',completed:'已完成'})[presence[agent]] || '待命'}</small></span></li>)}</ul>
      </header><div className="rw-thread" aria-label="实时消息" ref={scroller} onScroll={e => {
        const list = e.currentTarget;
        following.current = list.scrollHeight - list.scrollTop - list.clientHeight < 30;
      }}><ol key={id}>{visible.map(e => <Entry key={e.sequence} event={e} images={images} point={loadedPoint} onSelect={selectResult} spatial={spatial}
        index={index} citations={citations} onTarget={target => setSelection({id:loadedPoint,session:id,reveal:true,
          ...(target.metric ? {asset:target.id} : {facility:target.id})})}
        onAsset={asset => setSelection({id:loadedPoint,session:id,asset,reveal:true})}/>)}</ol></div>
      <div className="rw-action-bar"><div>{error || streamError || session?.error ? <p role="alert">{error || streamError || session.error}</p>:null}
        {pending && <><p>{pending.reason || workLabels[session.work_order?.status]}</p>
          <input aria-label="操作说明" placeholder="操作说明" value={note} onChange={e => setNote(e.target.value)}/>
          {needsPhoto && <input aria-label="新抓拍证据编号" placeholder="同点位新抓拍 EV-…" value={ref} onChange={e => setRef(e.target.value)}/>}
          <div className="rw-action-controls">
            {session.mission_binding && needsPhoto &&
              <GlassButton size="sm" disabled={busy} onClick={()=>act('capture')}>任务补拍</GlassButton>}
            {pending.actions.map(a => <GlassButton size="sm" key={a} disabled={busy || !note.trim() || (['feedback','supply_photo'].includes(a) && !ref.trim())} onClick={() => act(a)}>{labels[a]}</GlassButton>)}</div></>}
        {session?.status==='completed' && report && <button className="rw-link" onClick={() => {
          const entry = document.getElementById(report.payload.id);
          if (entry) {entry.querySelector('details').open = true; focus(entry.id);}
        }}>查看验收报告</button>}
        {session?.status==='failed' && <button disabled={busy} onClick={() => act('retry')}>重试失败节点</button>}
        {session && !['cancelled','completed'].includes(session.status) && <button disabled={busy} onClick={() => act('cancel')}>取消会话</button>}
      </div></div></section></main></div></InspectionCategories>;
}
