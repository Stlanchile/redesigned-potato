import {useEffect,useRef,useState} from 'react';
import {devices} from '../../devices';
import {mergeDetail} from './model';

const conflicts = {action_conflict:'动作编号冲突',revision_conflict:'另一席位已更新操作',device_conflict:'设备已变化或被占用',
  assessment_blocked:'研判未通过或依据已失效',invalid_transition:'操作阶段已变化',expired:'提案已过期',invalid_evidence:'证据已失效',scope_conflict:'授权范围已变化'};

// Never infer a successful creation from its parameters or position in history.
export async function locateCreation(selection,actionId,signal) {
  const {incident,device} = selection;
  const {operations} = await devices.history({incident_id:incident,device_id:device,limit:100},signal);
  for (const {operation_id:operation} of operations) {
    const detail = mergeDetail(null,await devices.get(operation,signal),{incident,device,operation});
    if (detail.events[0].action_id===actionId) return operation;
  }
}

export function useDeviceOperation(workspace,device,pending) {
  const {data,selection,select,refresh,error,loading} = workspace;
  const {incident,operation} = selection;
  const detail = data?.detail;
  const key = JSON.stringify([selection.mid,incident,selection.device,operation]);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const [savedReviews,setSavedReviews] = useState(0);
  const [uncertain,setUncertain] = useState(()=>pending.get(key));
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(()=>()=>{alive.current=false;},[]);
  useEffect(()=>{
    if (!uncertain || loading || error || busy || data?.missing) return;
    const controller = new AbortController();
    const {signal} = controller;
    const {body,kind} = uncertain;
    async function reconcile() {
      if (kind==='review') return; // Review rows do not disclose the idempotency key.
      const found = kind==='create' ? await locateCreation(selection,body.action_id,signal)
        : detail?.events.some(e=>e.action_id===body.action_id) && operation;
      if (!found || signal.aborted) return;
      pending.delete(key);
      setUncertain(null);
      setNotice('已按原动作编号确认记录');
      if (!operation) select({...selection,operation:found,first:body.action_id});
    }
    reconcile().catch(()=>{if (!signal.aborted) setNotice('无法核对原动作，请刷新');});
    return ()=>controller.abort();
  },[uncertain,loading,error,busy,detail,selection,operation,key,pending,select,data?.missing]);

  async function send(kind,values={},retry=false) {
    if (lock.current || loading || error || (uncertain && !retry)) return false;
    const request = retry ? uncertain : {kind,body:{action_id:crypto.randomUUID(),
      expected_revision:detail?.revision ?? device.revision,...(kind==='create' ?
        {incident_id:incident,device_id:device.device_id,capability:'set_indicator',parameters:values} :
        kind==='review' ? {command_id:detail.command.command_id,...values} : {action:kind})}};
    const {body} = request;
    lock.current=true;
    setBusy(true);
    setNotice('');
    pending.set(key,request);
    try {
      const receipt = await (kind==='create' ? devices.propose(body) :
        kind==='review' ? devices.review(operation,body) : devices.act(operation,body));
      if (!receipt.operation_id || (operation && receipt.operation_id!==operation)) throw Error();
      pending.delete(key);
      if (!alive.current) return false;
      setUncertain(null);
      if (kind==='review') setSavedReviews(n=>n+1);
      if (kind==='create') select({...selection,operation:receipt.operation_id,first:body.action_id});
      else setNotice(kind==='review' ? '核查已追加，机器结论保持不变' : '已收到操作回执');
      return true;
    } catch (e) {
      if (!alive.current) return false;
      if (e.status>=400 && e.status<500 && !retry) {
        pending.delete(key);
        setNotice([401,403].includes(e.status) ? '认证失效' :
          (conflicts[e.code] || e.message)+' · 请核对刷新后的状态');
      } else setUncertain(request);
      return false;
    } finally {
      lock.current=false;
      if (alive.current) {setBusy(false); refresh();}
    }
  }
  return {busy,notice,uncertain,send,savedReviews};
}
