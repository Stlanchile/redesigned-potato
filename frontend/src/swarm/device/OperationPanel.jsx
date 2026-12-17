import {useEffect,useState} from 'react';
import {devices} from '../../devices';
import {actions,deviceProblem,indicators,opinions,reasons,reviewable,scenarios,scopeProblem,states,validNote} from './model';

const labels = {submit:'提交授权',authorize:'授权',reject:'拒绝',dispatch:'核对下发',revoke:'撤销授权'};
const checks = {correlation:'关联关系',source:'来源',quality:'质量',timestamp:'时间',state:'状态格式',comparison:'目标比较'};
const results = {passed:'通过',failed:'失败',not_run:'未执行',unavailable:'历史依据缺失'};
const time = value => new Date(value).toLocaleString('zh-CN',{hour12:false});

function Indicator({value}) {
  return <strong><i className="dw-lamp" data-value={value}/>{indicators[value] || '暂无数据'}</strong>;
}

function VerificationSummary({summary}) {
  if (!summary) return <p>暂无核验摘要</p>;
  return <>
    <p>{Object.hasOwn(reasons,summary.reason_code) ? reasons[summary.reason_code] : '原因待确认'} · {summary.reason_code}</p>
    {summary.differences?.map(d=><p key={d.field}>目标为{indicators[d.expected]}，实际回读为{indicators[d.observed]}。</p>)}
    <details><summary>查看核验依据</summary>
      <p>{summary.origin==='legacy'?'历史记录':'已保存摘要'} · {time(summary.terminal_at)}</p>
      {Object.entries(checks).map(([key,label])=><div className="dw-row" key={key}>
        {label}<b>{results[summary.checks?.[key]] || '待确认'}</b></div>)}
      {summary.observed_at && <p>{summary.source} · {summary.quality} · {time(summary.observed_at)}</p>}
    </details>
  </>;
}

function ReviewPanel({send,disabled}) {
  const [open,setOpen] = useState(false);
  const [opinion,setOpinion] = useState('');
  const [note,setNote] = useState('');
  useEffect(()=>{
    if (!opinion && !note) return;
    const protect = e=>{e.preventDefault(); e.returnValue=true;};
    window.addEventListener('beforeunload',protect);
    return ()=>window.removeEventListener('beforeunload',protect);
  },[note,opinion]);
  if (!open) return <button className="primary" disabled={disabled} onClick={()=>setOpen(true)}>追加人工核查</button>;
  return <form onSubmit={async e=>{
    e.preventDefault();
    if (!disabled && opinion && validNote(note) && await send('review',{opinion,note:note.trim()})) {
      setOpen(false); setOpinion(''); setNote('');
    }
  }}>
    <fieldset disabled={disabled}><legend>人工意见 · 不改变机器结论或锁定</legend>
      {Object.entries(opinions).map(([key,name])=><label key={key}>
        <input type="radio" name="opinion" value={key} checked={key===opinion} onChange={()=>setOpinion(key)}/>{name}
      </label>)}
      <textarea aria-label="核查说明" rows="3" placeholder="输入核查说明" value={note} onChange={e=>setNote(e.target.value)}/>
      <p>{[...note.trim()].length} / 500 · {validNote(note)?'请核对意见':'请填写 1–500 个有效字符，不能含非法控制字符'}</p>
      <button className="primary" disabled={!opinion || !validNote(note)}>提交核查</button>
    </fieldset>
  </form>;
}

function DispatchConfirmation({op,device,cancel,send,refresh}) {
  useEffect(()=>{
    const controller = new AbortController();
    const {signal} = controller;
    let timer;
    async function check() {
      try {
        const registry = await devices.discover(signal);
        if (signal.aborted) return;
        const current = registry.devices.find(d=>d.device_id===device.device_id);
        if (current?.revision!==device.revision || deviceProblem(current)) return refresh();
        const context = op.proposal.context;
        if (context.mission) {
          const response = await fetch('/api/missions/'+encodeURIComponent(context.mission.mission_id),
            {signal,cache:'no-store',mode:'same-origin',redirect:'error'});
          if (!response.ok) return refresh();
          const mission = await response.json();
          if (signal.aborted) return;
          const event = mission.incidents.find(i=>i.event_id===op.proposal.incident_id);
          const currentObservation = mission.observations.find(o=>o.observation_id===context.mission.observation_id);
          if (!event || !currentObservation || currentObservation.superseded_by ||
              event.assessment?.status==='blocked' ||
              event.assessment?.decision_digest!==context.assessment?.decision_digest) return refresh();
        }
        timer = setTimeout(check,2000);
      } catch {
        if (!signal.aborted) refresh();
      }
    }
    timer = setTimeout(check,2000);
    return ()=>{controller.abort(); clearTimeout(timer);};
  },[device,op,refresh]);
  return <section className="dw-confirm">
    <h3>确认下发模拟指令</h3>
    <p>{op.proposal.incident_id} · {device.asset_id} · 模拟设备 · {scenarios[device.device_id]}</p>
    <p>当前 <Indicator value={device.reported?.indicator}/> → 目标 <Indicator value={op.proposal.parameters.indicator}/></p>
    <p>{op.authorization.actor} · 授权至 {time(op.authorization.expires_at)}</p>
    <p>本次操作将消耗当前授权。接收后仍需等待回读和核验。</p>
    <div className="dw-buttons"><button onClick={cancel}>取消</button>
      <button className="primary" onClick={()=>{cancel(); send('dispatch');}}>确认下发</button></div>
  </section>;
}

function OperationTimeline({op}) {
  return <div className="dw-audit">
    <details open className="dw-card"><summary>操作时间线</summary>
      {op.events.map(e=><div key={e.sequence} className="dw-entry">
        <b>{e.sequence} · {states[e.state]}</b><small>{time(e.at)} · {e.actor}</small>
      </div>)}
    </details>
    <details open className="dw-card"><summary>人工核查记录 · {op.reviews.length}</summary>
      {!op.reviews.length && <p>暂无人工意见</p>}
      {op.reviews.map(r=><div key={r.sequence} className="dw-entry">
        <b>{r.sequence} · {opinions[r.opinion]}</b><small>{time(r.at)} · {r.actor}</small><p>{r.note}</p>
      </div>)}
    </details>
  </div>;
}

export default function OperationPanel({workspace,device,action}) {
  const {data,selection,version,error,loading} = workspace;
  const {busy,send,uncertain,notice} = action;
  const [target,setTarget] = useState('');
  const [confirm,setConfirm] = useState(null);
  const op = data.detail;
  const state = op?.state;
  const decision = data.event?.assessment;
  const assessmentIssue = decision && decision.status!=='corroborated' ?
    '研判未通过或依据失效，请核对传感冲突并转人工复核' :
    op && decision?.decision_digest!==op.proposal.context.assessment?.decision_digest ?
      '研判依据已变化，请重新创建提案' : '';
  const issue = data.issue || assessmentIssue || (selection.device && deviceProblem(device,data.mission)) ||
    (actions[state] && scopeProblem(op,device,data));
  const disabled = !!(loading || busy || error || uncertain || data.missing || notice==='认证失效');
  const blocked = disabled || !!issue;
  const token = JSON.stringify([version,decision?.decision_digest,device?.revision,op?.revision,op?.authorization?.authorization_id,data.photo?.sha256]);
  useEffect(()=>{ if (blocked) setConfirm(null); },[blocked]);
  const desired = op?.proposal.parameters.indicator || target;
  return <main className="dw-main">
    <section className="dw-card">
      <div className="dw-row"><h2>{device ? '模拟指示灯 · '+scenarios[device.device_id] : '选择模拟设备'}</h2>
        {device && <small>{device.device_id} · 设备修订 {device.revision}</small>}</div>
      <div className="dw-row" aria-live="polite">
        {selection.device && <h2 data-state={state}>{op ? states[state] : selection.operation ? '操作待确认' : '待选择目标'}</h2>}
        {op && <small>操作修订 {op.revision}</small>}
      </div>
      {device ? <div className="dw-comparison">
        <div>本次目标<Indicator value={desired}/></div>
        <div>本次回读<Indicator value={op?.readback?.state.indicator}/></div>
        <div>设备当前状态<Indicator value={device?.reported?.indicator}/></div>
      </div> : <p>选择设备后可核对当前灯值、设置目标或查看该设备的历史操作。</p>}
      {decision && <div>
        <p>批次 r{decision.revision} · {decision.batch_digest.slice(0,12)} · {decision.status==='corroborated' ?
          '独立印证 '+decision.evidence_refs.join(' / ') : '执行受阻'}</p>
        <p>设备 {states[state] || '未执行'} · 工单 {data.event.order?.accepted?'已验收':'未验收'} · 隐患未核实</p>
      </div>}
      {issue && <p className="dw-warning">{issue}</p>}
      {device?.hold && issue!==deviceProblem(device) && <p className="dw-warning">{deviceProblem(device)}</p>}
      {!selection.operation && device && <div className="dw-buttons">
        {Object.entries(indicators).map(([value,name])=><button key={value} disabled={blocked}
          aria-pressed={target===value} onClick={()=>setTarget(value)}>{name}</button>)}
        <button className="primary" disabled={!target || blocked} onClick={()=>send('create',{indicator:target})}>创建提案</button>
      </div>}
      {op && actions[state] && (confirm===token && !blocked ?
        <DispatchConfirmation refresh={workspace.refresh} {...{op,device,send}} cancel={()=>setConfirm(null)}/> :
        <div className="dw-buttons">{actions[state].map((kind,i)=><button key={kind}
          className={i?'':'primary'} disabled={i?disabled:blocked}
          onClick={()=>kind==='dispatch'?setConfirm(token):send(kind)}>{labels[kind]}</button>)}</div>)}
      {op?.verification_summary && <VerificationSummary summary={op.verification_summary}/>}
      {op?.command && !op.verification_summary && <p>暂无核验摘要</p>}
      {reviewable(state) && <ReviewPanel key={action.savedReviews} {...{send,disabled}}/>}
      {(busy || notice) && <p role="status">{busy?'提交中…':notice}
        {notice==='认证失效' && <a href="/auth/login">重新登录</a>}</p>}
      {uncertain && <div role="alert">请求结果待确认，未自动重发。请核对记录。
        {uncertain.kind==='review' && <button disabled={!!(busy || loading || error || !op)}
          onClick={()=>send('review',{},true)}>使用原编号确认同一核查</button>}</div>}
      {op && <footer>
        <p>{op.proposal.scope.asset_id} · set_indicator · 提案有效期至 {time(op.proposal.expires_at)}</p>
        {op.authorization && <p>{op.authorization.actor} · {op.authorization.decision==='rejected'?'拒绝':'授权至 '+time(op.authorization.expires_at)}
          {op.authorization.consumed_by && ' · 已消耗'}</p>}
        {op.command && <p>命令截止 {time(op.command.deadline)}</p>}
        <details><summary>操作编号与范围</summary><p>{op.operation_id}</p><p>{op.proposal.incident_id} · {op.proposal.context.evidence_id}</p>
          <p>{op.proposal.scope.catalog_version} · 登记修订 {op.proposal.scope.registration_revision}</p>
          <p>{op.authorization?.authorization_id}</p><p>{op.command?.command_id}</p></details>
      </footer>}
    </section>
    {op && <OperationTimeline op={op}/>}
  </main>;
}
