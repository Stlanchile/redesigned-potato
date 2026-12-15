import {useCallback,useEffect,useRef,useState} from 'react';
import {devices} from '../../devices';
import {active,evidenceProblem,mergeDetail,mergeRegistry} from './model';

async function read(url,signal,image=false) {
  const response = await fetch(url,{signal,mode:'same-origin',redirect:'error',cache:'no-store'});
  if (!response.ok) throw Object.assign(Error('读取失败'),{status:response.status});
  return image ? response.blob() : response.json();
}

function problem(e) {
  if ([401,403].includes(e.status)) return '认证失效';
  if (e.code==='simulation_disabled') return '模拟服务未启用，请在隔离开发启动时添加 --simulate-devices';
  if (e.status===404) return '记录不存在，模拟数据可能已清空';
  if (e instanceof SyntaxError) return '当前环境不支持设备操作';
  return e instanceof TypeError ? '连接中断，状态待刷新' : e.message;
}

async function loadContext(selection,binding,signal) {
  const {mid,incident,device} = selection;
  if (mid && !/^MIS-[a-zA-Z0-9_-]+$/.test(mid)) throw Error('任务编号无效');
  const registry = await devices.discover(signal).catch(e=>{
    if (e.status===404 && e.code!=='simulation_disabled') throw Error('当前环境不支持设备操作');
    throw e;
  });
  const [{missions},feed,history] = await Promise.all([
    read('/api/missions',signal),
    read(mid ? '/api/missions/'+encodeURIComponent(mid) : '/api/events',signal),
    incident ? devices.history({incident_id:incident,...(device && {device_id:device}),limit:100},signal) : {operations:[]},
  ]);
  const mission = mid ? feed : null;
  const events = mission ? mission.incidents : feed.events.filter(e=>e.evidence_id);
  const event = events.find(e=>(mid ? e.event_id : e.id)===incident);
  const data = {mid,incident,missions,mission,events,event,registry:registry.devices,
    rows:history.operations.filter(o=>o.proposal.incident_id===incident && (!device || o.proposal.device_id===device))};
  if (event) {
    try {
      const path = '/api/evidence/'+encodeURIComponent(event.evidence_id);
      data.photo = await read(path,signal);
      const blob = await read(path+'/image',signal,true);
      const hash = await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
      const digest = Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
      if (digest!==data.photo.sha256) throw Error();
      const bitmap = await createImageBitmap(blob);
      bitmap.close();
      data.blob = blob;
    } catch (e) {
      if (signal.aborted || [401,403].includes(e.status)) throw e;
      data.issue = '证据原图缺失、无法解码或摘要校验失败';
    }
  }
  data.issue ||= evidenceProblem({...data,binding});
  return data;
}

export function useDeviceWorkspace(id,session,previous) {
  const params = new URLSearchParams(location.search);
  const fixed = !!id || params.has('deviceEvent');
  const [selection,setSelection] = useState(()=>{
    const saved = history.state?.deviceWorkspace || previous;
    const mid = session?.mission_binding?.mission_id || (!id && params.get('mission')) || '';
    const incident = session?.incident_id || (!id && params.get('deviceEvent')) || '';
    return saved && saved.id===id && (!fixed || (saved.incident===incident && saved.mid===mid))
      ? saved : {id,mid,incident,device:''};
  });
  const [version,setVersion] = useState(0);
  const [data,setData] = useState(null);
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(true);
  const attempts = useRef(0);
  const refresh = useCallback(()=>{
    setLoading(true);
    setVersion(n=>n+1);
  },[]);
  const select = useCallback(next=>{
    setError('');
    attempts.current=0;
    setData(null);
    setLoading(true);
    setSelection({id,...next});
  },[id]);
  const bindingKey = JSON.stringify(session?.mission_binding || null);
  const first = data?.detail?.events[0].action_id || selection.first;
  useEffect(()=>{
    history.replaceState({...history.state,deviceWorkspace:{...selection,first}},'');
  },[selection,first]);

  useEffect(()=>{
    const controller = new AbortController();
    setLoading(true);
    const {signal} = controller;
    let timer,unsubscribe,queued=false;
    function retry(message) {
      if (signal.aborted || queued) return;
      queued = true;
      unsubscribe?.();
      clearTimeout(timer);
      setError(message);
      setLoading(false);
      timer = setTimeout(refresh,Math.min(15000,1000*2**attempts.current++));
    }
    async function update() {
      const next = await loadContext(selection,JSON.parse(bindingKey),signal);
      if (signal.aborted) return;
      const prior = data?.detail;
      next.registry = mergeRegistry(data?.registry,next.registry);
      const {operation,incident,device} = selection;
      if (operation) {
        try {
          const result = await devices.get(operation,signal);
          next.detail = mergeDetail(prior,result,{...selection,first});
        } catch (e) {
          if (signal.aborted) return;
          if (e.status!==404 && e.message.indexOf('操作归属')!==0) throw e;
          next.issue = problem(e);
          next.missing = true;
        }
      }
      if (signal.aborted) return;
      // A command can finish between discovery and the detail read.
      if (next.detail?.command) {
        const current = await devices.discover(signal);
        if (signal.aborted) return;
        next.registry = mergeRegistry(next.registry,current.devices);
      }
      setData(next);
      setLoading(false);
      setError('');
      const op = next.detail;
      if (!op || !active(op.state)) { attempts.current=0; return; }
      const last = op.events.at(-1);
      unsubscribe = devices.subscribe(operation,event=>{
        if (queued || signal.aborted) return;
        if (event.incident_id!==incident || event.device_id!==device || event.previous!==last.state ||
            (op.command && event.command_id!==op.command.command_id))
          return retry('日志不连续，状态待刷新');
        attempts.current=0;
        queued=true;
        unsubscribe();
        clearTimeout(timer);
        refresh();
      },last.sequence,()=>retry('连接中断，状态待刷新'));
      const deadline = Date.parse(op.command?.deadline || op.proposal.expires_at);
      timer = setTimeout(refresh,Math.max(2000,deadline-Date.now()+100));
    }
    update().catch(e=>{
      if (signal.aborted) return;
      if (e instanceof TypeError || e.status>=500) return retry(problem(e));
      setLoading(false);
      setError(problem(e));
    });
    return ()=>{controller.abort(); clearTimeout(timer); unsubscribe?.();};
    // Each generation reads its own snapshot. Publishing it must not restart the stream.
  },[selection,version,bindingKey,refresh]);
  useEffect(()=>{
    const offline = ()=>setError('连接中断，状态待刷新');
    window.addEventListener('offline',offline);
    window.addEventListener('online',refresh);
    return ()=>{
      window.removeEventListener('offline',offline);
      window.removeEventListener('online',refresh);
    };
  },[refresh]);
  return {selection,fixed,data,error,loading,select,refresh,version};
}
