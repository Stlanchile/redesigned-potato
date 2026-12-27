import {imageURL} from './api.mjs';
import {incidentID} from './dispatch-ui.mjs';
import {byId, dialog, esc, icon, link, options, path, short, stamp, target} from './ui.mjs';

function feedback(order) {
  const items=order.receipts.filter(row=>row.action==='feedback');
  if (!items.length) return '<p>暂无反馈</p>';
  return `<p>${esc(items.at(-1).note)}</p>
    <details><summary>历次反馈 · ${items.length}</summary>${items.map((row,i)=>
      `<div><strong>第 ${i+1} 次　${stamp(row.at)} · ${esc(row.actor)}</strong>
        <p>${esc(row.note)}</p>${row.evidence_refs.map(id=>esc(id)).join('　')}</div>`).join('')}</details>`;
}

// A supplementary order refers to the incident via related_incident_id, never via its own incident.
export function incidentPhotos(mission,event) {
  const record=mission.incidents.find(row=>row.event_id===event);
  const original=mission.evidence.find(p=>p.event_id===event && p.evidence_id===record?.evidence_id &&
    p.purpose==='observation' && p.observation_id===record?.observation_id && p.target_id===record?.target_id);
  if (!original) throw Error('关联事件的任务原件未找到，请核对事件。');
  const later=mission.evidence.filter(p=>p.purpose==='feedback' && p.feedback_for===event &&
    p.target_id===original.target_id && p.observation_id===original.observation_id);
  return [original,...later];
}

function compare(m,photos,initial) {
  const [p,...rest]=photos;
  const form=dialog('核对原图与事件补拍',
    `<p>${esc(m.title)} · ${esc(p.target_id)}　影像仅作对照，拍摄位置和尺度可能不同。</p>
     <div class="rw-compare"><img src="${imageURL(p)}" data-original alt="事件原件">
       <img data-original alt="事件补拍"><i></i></div>
     <input type="range" min="0" max="100" aria-label="原件与补拍分界" value="50">
     <div class="ix-fields"><label class="ix-span">对照影像
       <select name="photo">${options(rest.map(x=>[x.evidence_id,stamp(x.received_at)+' · '+short(x.evidence_id)]),initial)}</select></label></div>
     <div class="rw-comparison-details"></div>`);
  const stage=form.querySelector('.rw-compare');
  const divider=form.querySelector('input[type=range]');
  const show=()=>{
    const second=rest.find(item=>item.evidence_id===form.elements.photo.value);
    const img=stage.querySelector('img:last-of-type');
    img.hidden=false;
    stage.querySelectorAll('.rw-danger').forEach(label=>label.remove());
    img.src=imageURL(second);
    form.querySelector('.rw-comparison-details').innerHTML=[p,second].map((item,i)=>
      `<p>${link(path('data',m,item.evidence_id),i?'打开补拍':'打开原件')}　${stamp(item.received_at)} · ${esc(item.robot_id)}
        <br><code>${item.evidence_id}</code><br>SHA-256　<code>${esc(item.sha256)}</code></p>`).join('');
  };
  divider.oninput=()=>stage.style.setProperty('--split',divider.value+'%');
  form.elements.photo.onchange=show;
  show();
}

export async function trace(ctx, order) {
  const event=order.incident_id || order.related_incident_id;
  if (!incidentID.test(event) || !ctx.list.some(m=>m.mission_id===order.mission_id)) return;
  const m=await ctx.mission(order.mission_id);
  ctx.signal.throwIfAborted();
  const photos=incidentPhotos(m,event);
  const p=photos[0];
  const o=m.observations.find(o=>o.observation_id===p.observation_id);
  const evidence=byId('o-evidence');
  if (evidence.dataset.order!==order.order_id || evidence.dataset.version!==String(order.version)) return;
  evidence.innerHTML = `<section>
      <h3>${icon('dcImage')}现场证据　<small>${esc(p.target_id)} · ${esc(target(m,p.target_id))}</small></h3>
      <a class="rw-order-photo" href="${path('data',m,p.evidence_id)}"><img data-original alt="查看事件原件" src="${imageURL(p)}"></a>
      <div class="rw-links">${link(path('data',m,p.evidence_id),'查看原件','')}
        ${photos.length>1?'<button type="button" class="o-btn link" id="o-compare">对照补拍 · '+(photos.length-1)+'</button>':''}
        <code>${p.evidence_id}</code></div></section>
    <section><h3>${icon('shield')}研判依据　<small>${esc(event)}</small></h3>
      <p>${esc(o?.note)}${o?.superseded_by?'（已更正）':''}</p>
      <div class="rw-links">
        ${o && !o.superseded_by ? link(path('risk',m,p.evidence_id),'05 研判依据','') : ''}
        ${link(path('missions',m),m.title,'')}</div>
      <h3>${icon('file')}现场反馈</h3>${feedback(order)}</section>`;
  if (photos.length>1) byId('o-compare').onclick=()=>compare(m,photos,photos.at(-1).evidence_id);
}
