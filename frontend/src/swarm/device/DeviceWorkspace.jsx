import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {deviceProblem,scenarios,states} from './model';
import {useDeviceWorkspace} from './useDeviceWorkspace';
import {useDeviceOperation} from './useDeviceOperation';
import OperationPanel from './OperationPanel';
import './workspace.css';

function IncidentEvidence({workspace,busy}) {
  const {data,selection:{mid,incident},fixed,select} = workspace;
  const [image,setImage] = useState('');
  const [copied,setCopied] = useState('');
  const [expanded,setExpanded] = useState(false);
  useEffect(()=>{
    if (!data.blob) return;
    const url = URL.createObjectURL(data.blob);
    setImage(url);
    return ()=>URL.revokeObjectURL(url);
  },[data.blob]);
  const photo = data.photo;
  return <section className="dw-card">
    <h3>当前事件与证据</h3>
    {!fixed && <>
      <select aria-label="事件来源" disabled={busy} value={mid} onChange={e=>select({mid:e.target.value,incident:'',device:''})}>
        <option value="">独立上报事件</option>
        {data.missions.map(m=><option key={m.mission_id} value={m.mission_id}>{m.title} · {m.mission_id}</option>)}
      </select>
      <select aria-label="选择已上报事件" disabled={busy} value={incident}
        onChange={e=>select({mid,incident:e.target.value,device:''})}>
        <option value="">{data.events.length?'选择已上报事件':'暂无事件，请先上报'}</option>
        {data.events.map(e=><option key={e.event_id || e.id} value={e.event_id || e.id}>
          {e.target_id || e.location} · {e.event_id || e.id} · {e.title}</option>)}
      </select>
    </>}
    {data.mission && <b>{data.mission.title}</b>}
    <p>{photo?.inspection_point_id} {mid}</p><p>{incident}</p>
    {data.blob && image && <button className="dw-image" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      <img src={image} alt="事件证据原图"/>{expanded?'收起原图':'展开原图 ↗'}</button>}
    {photo && <><small>{photo.source_type==='mock_robot'?'机器人模拟抓拍':photo.source_type} · {new Date(photo.reported_at).toLocaleString('zh-CN')}</small>
      <small>{photo.evidence_id} <button onClick={async()=>{
        try { await navigator.clipboard.writeText(photo.evidence_id); setCopied('已复制'); }
        catch { setCopied('请手动复制'); }
      }}>{copied || '复制'}</button></small></>}
  </section>;
}

function DeviceList({workspace,busy}) {
  const {data,selection:{mid,incident,device},select} = workspace;
  return <section className="dw-card dw-devices"><h3>可选模拟设备</h3>
    <select aria-label="选择模拟设备" disabled={busy || !incident} value={device}
      onChange={e=>select({mid,incident,device:e.target.value})}>
      <option value="">请选择设备</option>
      {data.registry.map(d=><option key={d.device_id} value={d.device_id}>
        {scenarios[d.device_id]} · {d.device_id} · {deviceProblem(d,data.mission) || '可用'}
      </option>)}
    </select>
    {data.registry.map(d=><button className="dw-choice" key={d.device_id} disabled={busy || !incident}
      aria-pressed={d.device_id===device} onClick={()=>select({mid,incident,device:d.device_id})}>
      <span>{scenarios[d.device_id] || '未知设备'}<small>{d.device_id}</small></span>
      {d.hold?'锁定':d.outstanding?'占用':deviceProblem(d,data.mission)?'不可用':'可用'}
    </button>)}
  </section>;
}

function OperationHistory({workspace,busy}) {
  const {data,selection:{mid,incident,operation,device},select} = workspace;
  return <details className="dw-card dw-history" open={!!operation}>
    <summary>当前事件历史操作 · {data?.rows.length || 0}</summary>
    <div className="dw-buttons">
      <button disabled={busy} onClick={()=>select({mid,incident,device:''})}>全部设备</button>
      <button disabled={busy} onClick={()=>select({mid,incident,device})}>新建操作</button>
    </div>
    {!data?.rows.length && <p>暂无操作</p>}
    {data?.rows.map(o=><button className="dw-choice" key={o.operation_id} disabled={busy}
      aria-pressed={o.operation_id===operation} onClick={()=>select({mid,incident,device:o.proposal.device_id,operation:o.operation_id})}>
      <span>{scenarios[o.proposal.device_id]} · {states[o.state]}<small>{o.operation_id}</small></span>
    </button>)}
  </details>;
}

function Content({workspace,pending,close}) {
  const {data,selection,error,loading,refresh} = workspace;
  const device = data?.registry.find(d=>d.device_id===selection.device);
  const action = useDeviceOperation(workspace,device,pending);
  const busy = action.busy;
  useLayoutEffect(()=>{
    if (selection.operation) document.querySelector('.dw')?.scrollTo(0,0);
  },[selection.operation]);
  return <>
    <header className="dw-row"><h2>联动指挥 · 设备操作</h2>
      <span>{import.meta.env.MODE.startsWith('mock')?'模拟演练 · 重启后数据清空':'模拟设备'}</span>
      <span role="status">{error?'状态待刷新':loading?'同步中…':'● 状态已同步'}</span>
      <button disabled={busy} onClick={refresh}>刷新</button><button aria-label="关闭设备操作" onClick={close}>×</button>
    </header>
    {error && <div role="alert">{error} {error==='认证失效' && <a href="/auth/login">重新登录</a>}</div>}
    {data && <div className="dw-grid">
      <IncidentEvidence {...{workspace,busy}}/>
      <DeviceList {...{workspace,busy}}/>
      <OperationPanel {...{workspace,device,action}}/>
      {selection.incident && <OperationHistory {...{workspace,busy}}/>}
    </div>}
  </>;
}

function Workspace({id,session,pending,close,previous}) {
  const workspace = useDeviceWorkspace(id,session,previous);
  return <Content key={JSON.stringify(workspace.selection)} {...{workspace,pending,close}}/>;
}

export default function DeviceWorkspace(props) {
  const {id,session,error,close} = props;
  const dialog = useRef(null);
  useLayoutEffect(()=>{
    const panel = dialog.current;
    panel.showModal();
    return ()=>panel.close();
  },[]);
  return <dialog ref={dialog} aria-label="联动指挥 · 设备操作" className="dw"
    onCancel={e=>{e.preventDefault(); close();}}>
    {id && (id!==session?.session_id || !session.incident_id) ?
      <div role="alert">{error || '等待会话加载'} <button onClick={close}>关闭</button></div> :
      <Workspace key={session?.incident_id} {...props}/>}
  </dialog>;
}
