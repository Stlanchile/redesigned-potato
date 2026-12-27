import {mountTelemetry} from './telemetry-center.mjs';
import {imageURL} from './api.mjs';
import {button, byId, day, dialog, empty, esc, icon, link, listen, options, path, picker, short, stamp, target} from './ui.mjs';
import {capture} from './missions.mjs';

export const photoState = p => p.purpose === 'feedback' ? '事件补拍' : p.event_id ? '已上报' :
  p.observation_id ? '已复核' : '待复核';
export const photoInfo = p => `<div class="rw-photo-meta"><b>${esc(p.evidence_id)}</b>
  <p>${esc(p.robot_id)} · ${esc(p.source_type)} · ${p.file_size} 字节</p>
  <p>源采集时间　${stamp(p.source_capture_time)}<br>接收时间　${stamp(p.received_at)}</p>
  <p>SHA-256　<code>${esc(p.sha256)}</code></p>
  ${p.feedback_for ? `<p>补拍关联　${esc(p.feedback_for)}</p>` : ''}
  ${p.observation_id ? `<p>观察　${esc(p.observation_id)}</p>` : ''}
  ${p.event_id ? link('#/work-orders?incident_id='+p.event_id,p.event_id,'') : ''}</div>`;

export function download(p, caption = '下载原图') {
  return `<a class="dc-btn link" href="${imageURL(p)}" download="${p.evidence_id}">${caption}</a>`;
}

export function nav(number, name, prefix, items, current) {
  return `<aside class="dc-nav"><div class="dc-brand"><i>${number}</i><strong>${name}</strong></div>
    <nav aria-label="${name}功能">${items.map(([key,label,glyph])=>key ?
      `<button data-${prefix}="${key}" ${current===key?'aria-current="page"':''}>${icon(glyph)}${label}</button>` :
      `<div class="dc-label">${label}</div>`).join('')}</nav>
    <div class="dc-local">${icon('dcDisk')}<span>RoadWatch<small>服务端 · 演练</small></span></div></aside>`;
}

export const title = (glyph, label, tools = '') => `<div class="dc-head"><h2>${icon(glyph)}<span>${esc(label)}</span></h2>
  <div class="dc-h-actions">${tools}</div></div>`;

const tabs = [['home','数据总览','ixdashboard'],['access','数据接入','dcPlug'],['','数据目录'],
  ['image','观察原件','dcImage'],['feedback','事件补拍','shot'],['env','环境数据','wave'],
  ['event','事件数据','alarm'],['','数据服务'],['find','数据检索','ixsearch'],['point','示意点云','box']];

function graphs(m) {
  const days = Array.from({length:7},(_,i)=>day(Date.now()-(6-i)*86400000));
  const stats = days.map(d=>m.evidence.filter(p=>day(p.received_at)===d).length);
  const max = Math.max(1,...stats);
  const observation = m.evidence.filter(p=>p.purpose==='observation').length;
  return `<div class="dc-graphs"><section class="dc-card">${title('dcChart','近 7 日任务原件','按接收时间')}
    <div class="rw-bars">${stats.map((n,i)=>`<div><b>${n}</b><i style="height:${n/max*68}%"></i><small>${days[i].slice(5)}</small></div>`).join('')}</div>
    </section><section class="dc-card">${title('dcRing','原件用途分布')}
    <div class="rw-ratio"><div style="--portion:${observation/Math.max(m.evidence.length,1)*100}%"><b>${m.evidence.length}</b></div>
      <p>观察原件　${observation}<br>事件补拍　${m.evidence.length-observation}</p></div></section></div>`;
}

function kpis(m) {
  const pending = m.evidence.filter(p=>p.purpose==='observation' && !p.observation_id).length;
  const bytes = m.evidence.reduce((n,p)=>n+p.file_size,0);
  return `<div class="dc-kpis">${[
    ['find','dcDb','原件总量',m.evidence.length,'份','观察与补拍','#55e6da'],
    ['find','dcUp','今日新增',m.evidence.filter(p=>day(p.received_at)===day(Date.now())).length,'份','按接收时间','#69baff'],
    ['access','bot','覆盖点位',m.coverage.covered,'个','计划 '+m.coverage.planned+' 个','#50dfb7'],
    ['event','dcTick','上报事件',m.incidents.length,'起','待复核影像 '+pending+' 份','#ffbd70'],
    ['find','dcDisk','原件大小',(bytes/1024).toFixed(1),'KB','本次任务','#ac9aff'],
  ].map(([k,glyph,name,n,unit,caption,color]) =>
    `<button class="dc-card dc-kpi" data-dc="${k}" style="--cc:${color}"><span class="dc-metal">${icon(glyph)}</span>
      <div>${name}<b>${n}<em>${unit}</em></b><small>${caption}</small></div></button>`).join('')}</div>`;
}

function preview(m,p) {
  const o = m.observations.find(o=>o.observation_id===p.observation_id);
  dialog('回看原件 · ' + target(m,p.target_id), `<img data-original class="rw-original" src="${imageURL(p)}" alt="巡检原图">
    ${photoInfo(p)}${o ? `<p>对应观察　${esc(o.note)}</p>` : ''}
    <div class="rw-actions">${download(p)}${link(path('missions',m),'关联任务')}
      ${o?.result==='abnormal' && !o.superseded_by && p.purpose==='observation' ? link(path('risk',m,p.evidence_id),'风险研判') : ''}
      ${link(path('detect',m,p.evidence_id),'智能检测','ix-btn main')}</div>`);
}

function catalog(m, rows) {
  if (!rows.length) return empty('暂无匹配的原件','请检查筛选条件，或从任务点位抓拍。',link(path('missions',m),'打开任务'));
  return `<div class="dc-tbl"><table><thead><tr>${['文件名 / 数据编号','数据来源','接收时间','采集点位','状态','操作']
    .map(label=>`<th>${label}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(p=>`<tr><td><button data-dc="view:${p.evidence_id}" class="dc-file">
      <span class="dc-thumb"><img data-original loading="lazy" alt="${esc(p.target_id)}" src="${imageURL(p)}"></span>
      <span><b>${p.purpose === 'feedback' ? '事件补拍' : '抓拍原图'}</b><small>${p.evidence_id}</small></span></button></td>
      <td>${esc(p.robot_id)}<small>${esc(p.source_type)}</small></td>
      <td class="dc-mono">${stamp(p.received_at)}</td><td>${esc(p.target_id)}<small>${esc(target(m,p.target_id))}</small></td>
      <td>${photoState(p)}</td><td><div class="dc-ops">
        <button class="dc-btn link" data-dc="view:${p.evidence_id}">预览</button>${download(p,'下载')}
        ${link(path('missions',m),'关联任务','dc-btn link')}${link(path('detect',m,p.evidence_id),'智能检测','dc-btn quick')}</div></td></tr>`).join('')}
    </tbody></table></div>`;
}

export function dataCenter(ctx) {
  const {root,m,signal} = ctx;
  const section = ctx.r.section || 'home';
  let point = '', query = '';
  function render() {
    root.innerHTML = nav('03','数据中心','dc',tabs,section) + '<div class="dc-stage"><div class="dc-home"></div></div>';
    const stage = root.querySelector('.dc-home');
    if (section==='env') {
      stage.innerHTML = `<section class="dc-card rw-environment">
        <div class="dc-head"><h2>${icon('wave')}<span id="heading"></span><small id="reference"></small></h2>
        <span id="status" role="status"></span></div>
        <div class="rw-links">传感待复核 <b id="telemetry-count"></b>
          <small>独立实时与历史读数，未自动关联当前任务</small>
          ${link('#data/access','查看相机','dc-btn')}</div>
        <div id="telemetry"></div></section>`;
      return mountTelemetry(signal,ctx.r.alert);
    }
    if (!m && section!=='access') {
      stage.innerHTML = empty('暂无巡检任务','创建任务后可按任务与点位查询原件。',link('#inspection','巡检管理'));
      return;
    }
    if (section==='access') {
      stage.innerHTML = `<section class="dc-card">${title('bot','当前终端 · 独立实时数据')}
        <div class="rw-terminal"><div class="rw-preview" data-preview></div>
        <section><p data-camera></p><div data-readings></div>
          <p>此处显示当前状态。任务采集时的时间与来源见原件详情。</p>
          ${link('#/telemetry','环境数据与传感复核','dc-btn')}</section></div></section>`;
      ctx.live.paint();
      if (!m) return;
    }
    const category = {image:'观察原件',feedback:'事件补拍',event:'事件原件'}[section] || '任务原件';
    const rows = m.evidence.filter(p => (!point || p.target_id === point) &&
      (section !== 'image' || p.purpose === 'observation') &&
      (section !== 'feedback' || p.purpose === 'feedback') && (section !== 'event' || p.event_id || p.feedback_for) &&
      [p.evidence_id,p.event_id,p.feedback_for,p.robot_id,p.target_id].join(' ').toLowerCase().includes(query.toLowerCase())).reverse();
    stage.innerHTML += `<div class="rw-actions">${picker(ctx,'data')}
      <select id="dc-point" aria-label="筛选点位">${options([['','全部点位'],...m.targets.map(t=>[t.target_id,t.target_id+' · '+t.name])],point)}</select>
      ${link(path('missions',m),'关联任务','dc-btn')}${link(path('risk',m),'风险研判','dc-btn')}
      <button class="dc-btn" data-refresh>刷新</button></div>`;
    if (section==='home') stage.innerHTML += kpis(m) + graphs(m);
    stage.innerHTML += `<section class="dc-card dc-latest">${title('ixlist',category+' · '+rows.length,
      `<input type="search" id="dc-find" aria-label="数据检索" placeholder="证据 / 事件 / 终端编号" value="${esc(query)}">
        ${m.status==='active'?'<button class="dc-btn main" data-dc="capture" data-capture disabled>点位抓拍</button>':''}`)}
      ${catalog(m,rows)}</section>`;
    ctx.live.paint();
  }
  listen(root,'click','[data-dc]',b=>{
    const [key,id] = b.dataset.dc.split(':');
    if (key==='view') return ctx.go(path('data',m,id));
    if (key==='point') return window.openSituationCloud();
    if (key==='capture') {
      if (point) return capture(ctx,point);
      return dialog('选择抓拍点位',`<div class="ix-fields"><label class="ix-span">计划点位
        <select name="id">${options(m.targets.map(t=>[t.target_id,t.target_id+' · '+t.name]))}</select></label></div>`,
        '下一步', data=>capture(ctx,data.get('id')));
    }
    ctx.go(key==='env'?'#/telemetry':key==='home'?'#data':'#data/'+key);
  },signal);
  listen(root,'change','#dc-point',el=>{point=el.value;render()},signal);
  listen(root,'input','#dc-find',el=>{
    const at=el.selectionStart;
    query=el.value;render();byId('dc-find').focus();byId('dc-find').setSelectionRange(at,at);
  },signal);
  const loaded=render();
  if (section==='find') byId('dc-find')?.focus();
  if (ctx.r.ref) {
    const p = m.evidence.find(p=>p.evidence_id===ctx.r.ref);
    if (!p) throw Error('该原件不属于当前任务。');
    preview(m,p);
  }
  return loaded;
}
