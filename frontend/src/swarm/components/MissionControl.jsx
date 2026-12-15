import {useInspectionLabel} from '../InspectionCategories';
import {useEffect, useRef, useState} from 'react';
import {GlassButton} from '@/components/liquid-glass/glass-button';
import {workLabels} from '../adapters/spatialReplay';

const status = {planned:'已计划', active:'执行中', closed:'已结束', cancelled:'已取消'};
const reasons = {abnormal:'异常复查', maintenance:'工单跟进', missed:'漏检补查'};
const date = value => new Date(value).toLocaleString('zh-CN', {hour12:false});

async function missionRequest(path, signal, body) {
  const response = await fetch('/api/missions/'+path, {signal, cache:'no-store', ...(body && {
    method:'POST', headers:{'Content-Type':'application/json','X-RoadWatch-Capture':'1'},
    body:JSON.stringify(body)
  })});
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '任务服务不可用');
  return data;
}

export async function captureFeedback(session, actionId) {
  const {mission_id, target_id} = session.mission_binding;
  const mission = await missionRequest(mission_id);
  return missionRequest(mission_id+'/captures', undefined, {action_id:actionId, target_id,
    expected_revision:mission.revision, event_id:session.incident_id});
}

export function MissionControl({session, onSelect, busy}) {
  const {mission_id:mid, target_id:target, observation_id:oid} = session.mission_binding;
  const [mission,setMission] = useState(null);
  const [open,setOpen] = useState(false);
  const label = useInspectionLabel();
  const [past,setPast] = useState(null);
  const [report,setReport] = useState(null);
  const [error,setError] = useState('');
  const dialog = useRef(null);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    async function refresh() {
      setError('');
      setPast(null);
      setReport(null);
      try {
        const detail=await missionRequest(mid,signal);
        if (signal.aborted) return;
        setMission(detail);
        if (!open) return;
        const params=new URLSearchParams({target_id:target,observation_id:oid});
        const corrected=detail.observations.some(o=>o.observation_id===oid && o.superseded_by);
        const [history,snapshot]=await Promise.allSettled([
          corrected ? null : missionRequest(mid+'/history?'+params,signal),
          detail.status==='closed' ? missionRequest(mid+'/report',signal) : null
        ]);
        if (signal.aborted) return;
        setPast(history.value);
        setReport(snapshot.value);
        setError([history.reason?.message,snapshot.reason?.message].filter(Boolean).join(' · '));
      } catch (err) {
        if (!signal.aborted) setError(err.message);
      }
    }
    refresh();
    return ()=>controller.abort();
  }, [mid,target,oid,open,session.work_order_version]);
  const progress=mission?.coverage;
  const recurrence=past?.recurrence;
  const pending=mission?.follow_ups.filter(f=>!f.outcome) || [];
  const href='/index.html?mission='+mid;
  return <>
    <GlassButton material="tinted" className="bg-white rw-mission-toggle" size="sm" pull={false}
      aria-label="巡检任务进度" aria-expanded={open} onClick={()=>{dialog.current.showModal();setOpen(true);}}>
      任务 {progress ? progress.covered+'/'+progress.planned : '…'}
    </GlassButton>
    <dialog className="rw-mission-dialog" ref={dialog} aria-label="巡检任务详情" onClose={()=>setOpen(false)}>
      <header><h2>{mission?.title || '巡检任务'}</h2>
        <GlassButton material="tinted" className="bg-white" size="sm" onClick={()=>dialog.current.close()}>关闭</GlassButton>
      </header>
      {error && <p role="alert">{error}</p>}
      {mission && <>
        <p>{mission.mode==='exercise'?'演练':'现场'} · {status[mission.status]} · 覆盖 {progress.covered}/{progress.planned} · 隐患消除未核实</p>
        <progress value={progress.covered} max={progress.planned} aria-label="计划覆盖"/>
        <h3>关联事件与当前工单</h3>
        {mission.incidents.map(i=><div className="rw-mission-item" key={i.event_id}>
          <b>{i.target_id} · {i.event_id}</b>
          <p>{i.order ? '工单 v'+i.order.version+' · '+workLabels[i.order.status] :
            i.session_status==='unavailable'?'工单状态未知':'暂无工单'}</p>
          {i.event_id===session.incident_id ? <small>当前事件</small> : i.session_id ?
            <a href={'/swarm.html?mode=live&session='+i.session_id} onClick={event=>{
              if (event.metaKey || event.ctrlKey || event.shiftKey) return;
              event.preventDefault();
              if (!busy) {dialog.current.close();onSelect(i.session_id);}
            }}>切换事件 ↗</a> : <a href={href+'#tunnel'}>前往任务启动会话 ↗</a>}
        </div>)}
        <h3>{target} · {label(session.mission_binding.category)} · 历史观察</h3>
        {mission.observations.some(o=>o.observation_id===oid && o.superseded_by) &&
          <p>本事件的原观察已更正。请返回任务查看更正记录。</p>}
        {recurrence && <p>30 天内{recurrence.recurring?'重复出现':'未达到重复条件'} · {recurrence.occurrences} 次 /
          {' '}{recurrence.distinct_missions} 个任务（含本次） · {recurrence.dates.join('、')}</p>}
        {past && (past.observations.length ? past.observations.map(o=><div className="rw-mission-item" key={o.observation_id}>
          <b>{date(o.observed_at)} · {o.result==='normal'?'正常':label(o.category) || '异常'} · {o.title}</b><p>{o.note}</p>
        </div>) : <p>暂无同目标历史记录。</p>)}
        <h3>待复检 · {pending.length}</h3>
        {pending.map(f=><p key={f.follow_up_id}>{f.target_id} · {reasons[f.reason]} · {date(f.created_at)}</p>)}
        {report && <section>
          <h3>任务报告 · 结束时快照</h3>
          <p>{date(report.snapshot.generated_at)} · 漏检 {report.snapshot.missed_targets.join('、') || '无'}</p>
          <p>{report.snapshot.reason}</p>
          {report.snapshot.incidents.map(i=><p key={i.event_id}>{i.target_id} · {i.order ?
            '工单 v'+i.order.version+' · '+workLabels[i.order.status] : '无可用工单记录'}</p>)}
          <a href={href+'&view=report#tunnel'}>查看任务报告 ↗</a>
        </section>}
      </>}
      <footer><a href={href+'#tunnel'}>返回巡检任务</a></footer>
    </dialog>
  </>;
}
