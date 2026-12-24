// Optional exercise path through the original mission API. Every POST is
// individually confirmed. No telemetry payload is copied into mission evidence.
import {button, el, incidentID, missionID, photo, photoID, select} from './dispatch-ui.mjs';
import {request} from './receipts.mjs';

function confirm(text, name) {
  const label = el('label','','verify');
  const check = el('input');
  Object.assign(check,{type:'checkbox',name,required:true});
  label.append(check,text);
  return label;
}

export async function exercise(area, item, mission, refresh, signal) {
  const {mission_id:mid, target_id, robot_id, origin, purpose} = item.source;
  if (origin !== 'synthetic' || purpose !== 'exercise' || !missionID.test(mid) ||
      mission.mode !== 'exercise' || mission.mission_id !== mid || mission.status !== 'active' ||
      !mission.targets.some(t=>t.target_id===target_id && t.sequence != null) ||
      mission.incidents.some(i=>i.target_id===target_id)) return;
  const {value:caps} = await request('/api/runtime/capabilities',signal);
  if (!caps.robot.enabled || signal.aborted || !area.isConnected) return;
  const {value:catalog} = await request('/api/missions/catalog?mode=exercise',signal);
  if (catalog.version !== mission.catalog_version || signal.aborted || !area.isConnected) return;
  const root = '/api/missions/'+mid;
  const steps = el('div','','mission-steps'), feedback = el('div');
  const panel = area.closest('.review-panel');
  area.append(steps,feedback);
  let revision = mission.revision, busy = false;

  function action(resource, values, next) {
    const payload = JSON.stringify({...values, expected_revision:revision, action_id:crypto.randomUUID()});
    async function submit() {
      if (busy || signal.aborted || !steps.isConnected) return;
      busy = panel.inert = true;
      feedback.textContent = '正在核实原任务回执…';
      let received = false;
      try {
        const {status,value} = await request(root+'/'+resource,signal,
          {method:'POST', body:payload, capture:resource==='captures'});
        if (status !== 201 || value.mission_id !== mid || value.revision !== revision+1) throw Error();
        received = true;
        revision = value.revision;
        feedback.replaceChildren();
        if (!signal.aborted && steps.isConnected) await next(value);
      } catch (error) {
        if (signal.aborted) return;
        steps.replaceChildren();
        if (received || error.rejected) {
          feedback.textContent = '无法继续。请先核对原任务版本、照片和事件记录，当前保留待复核。';
        } else {
          feedback.replaceChildren(el('p','任务结果待核查，请先查原任务记录。动作号 '+JSON.parse(payload).action_id),
            button('核对后按原号重试',submit,'secondary'));
        }
      } finally { busy = panel.inert = false; }
    }
    submit();
  }

  function report(evidence_id, observation_id) {
    if (!/^OBS-[0-9a-f]{32}$/.test(observation_id)) throw Error();
    const form = el('form');
    select(form,'risk_level','巡检风险等级',{'':'请选择',...catalog.risks});
    form.elements.risk_level.required = true;
    form.append(el('button','确认上报演练事件'));
    form.onsubmit = event => {
      event.preventDefault();
      action('incidents',{observation_id,evidence_id,risk_level:form.elements.risk_level.value},value=>{
        if (!incidentID.test(value.event_id) || value.observation_id !== observation_id ||
            value.evidence_id !== evidence_id) throw Error();
        steps.replaceChildren(el('p','上报成功 · '+value.event_id+'。仍待复核，尚未关联。'),
          button('重读任务并选择原事件',refresh));
      });
    };
    steps.replaceChildren(el('p','已登记异常观察 · '+observation_id),photo(evidence_id),form);
  }

  async function observe({evidence_id,sha256}) {
    if (!photoID.test(evidence_id) || !/^[a-f0-9]{64}$/.test(sha256)) throw Error();
    const {value:current} = await request(root,signal);
    const original = current.evidence.find(row=>row.evidence_id===evidence_id);
    if (current.mission_id!==mid || current.revision!==revision || current.mode!=='exercise' ||
        original?.target_id!==target_id || original.robot_id!==robot_id || original.sha256!==sha256 ||
        original.source_type!=='mock_robot' || original.purpose!=='observation' || original.observation_id ||
        !Number.isFinite(Date.parse(original.received_at))) throw Error();
    const form = el('form'), image = el('img');
    image.alt = '演练任务原图';
    const label = el('label','本次观察说明');
    const note = el('textarea');
    Object.assign(note,{name:'observation', required:true,maxLength:800});
    label.append(note);
    select(form,'category','异常类别',{'':'请选择',...catalog.categories});
    form.elements.category.required = true;
    const send = el('button','确认登记异常观察');
    send.disabled = true;
    const observed_at = original.received_at;
    form.append(label,confirm('已核对原图，确认本次演练观察时间为网关接收时刻 '+observed_at,'confirm-photo'),send);
    form.onsubmit = event=>{
      event.preventDefault();
      if (!note.value.trim() || !image.naturalWidth) return;
      action('observations',{target_id, observed_at, category:form.elements.category.value, note:note.value,
        result:'abnormal', evidence_ids:[evidence_id]},value=>report(evidence_id,value.observation_id));
    };
    image.onload = () => { send.disabled = false; };
    image.onerror = () => { feedback.textContent = '原图不可用，停止登记。请在原任务中核查。'; };
    image.src = '/api/evidence/'+evidence_id+'/image';
    steps.replaceChildren(el('p','任务原图 · SHA-256 '+sha256,'fine'),image,photo(evidence_id),form);
  }

  const form = el('form');
  form.append(confirm('我已核对本演练任务、机器人、点位与首次报告时间 '+item.first_seen,'confirm-capture'),
    el('button','确认抓拍演练原图'));
  form.onsubmit = event=>{
    event.preventDefault();
    action('captures',{target_id},observe);
  };
  steps.append(el('p','活动演练 · 可按原任务流程人工取证。服务端会核对模拟相机，抓拍不会自动上报。'),form);
}
