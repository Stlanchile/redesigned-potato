import {imageURL} from './api.mjs';
import {abnormal, byId, dialog, empty, esc, icon, link, listen, options, path, picker, short,
  stamp, target} from './ui.mjs';
import {capture} from './missions.mjs';

const phases = ['全部记录','缺少原件','待研判','已上报','归档未报'];
const colors = ['#b8ecff','#ffbc63','#66bfff','#51e8d6','#9da9c7'];
const act = (key, content, style = '', attr = '') =>
  `<button type="button" data-fx="${esc(key)}" class="${style}" ${attr}>${content}</button>`;
const title = (glyph, text, tools = '') =>
  `<div class="fx-head"><h2>${icon(glyph)}${text}</h2>${tools}</div>`;

export function riskRows(m) {
  if (!m) return [];
  return abnormal(m).flatMap(o => {
    const photos = m.evidence.filter(p => p.purpose === 'observation' &&
      p.observation_id === o.observation_id && p.target_id === o.target_id);
    return (photos.length ? photos : [null]).map(p => ({
      o, p, id:p?.evidence_id || o.observation_id,
      phase:!p ? 1 : p.event_id ? 3 : m.status === 'active' ? 2 : 4,
    }));
  }).reverse();
}

function confirm(ctx, {o, p}) {
  const {m, cat} = ctx;
  dialog('上报异常事件', `<p>${esc(m.title)} · v${m.revision}　${esc(o.target_id)} · ${esc(cat.categories[o.category])}</p>
    <p>${esc(o.note)}</p><img class="rw-target-photo" data-original src="${imageURL(p)}" alt="待确认的观察原件">
    <code>${p.evidence_id}</code><div class="ix-fields"><label class="ix-span">初步风险等级
      <select name="risk" required>${options([['','请选择风险等级'],...Object.entries(cat.risks)])}</select>
    </label></div><p>将使用这张原件、异常观察和选定的等级上报演练事件。</p>`,
    '确认上报', data => ctx.save('incidents',{observation_id:o.observation_id, evidence_id:p.evidence_id,
      risk_level:data.get('risk')},m));
}

async function prior(ctx, {o}, offset = 0) {
  const query = new URLSearchParams({target_id:o.target_id, observation_id:o.observation_id, offset});
  const history = await ctx.get('/api/missions/' + ctx.m.mission_id + '/history?' + query);
  const rec = history.recurrence;
  dialog('研判依据 · ' + o.target_id, `<p>${stamp(o.observed_at)}　${esc(o.note)}</p>
    <code>${o.observation_id}</code><p>${rec ?
      '近 ' + rec.days + ' 天同类异常 ' + rec.occurrences + ' 次，涉及 ' + rec.distinct_missions + ' 个任务（含本次）' :
      '此类观察不计入同类异常统计。'}</p><h3>同点位历史观察</h3>
    ${history.observations.map(h=>`<p>${link(path('missions',h), h.title,'')} · ${stamp(h.observed_at)} ·
      ${esc(ctx.cat.categories[h.category] || '正常')}<br>${esc(h.note)}<br>
      ${h.evidence.map(p=>link(path('data',h,p.evidence_id),'原件 '+short(p.evidence_id))).join(' ')}</p>`).join('') || '<p>暂无此前观察</p>'}
    ${offset ? act('prev','上一页','ix-btn') : ''}${history.has_more ? act('next','下一页','ix-btn') : ''}`);
  const page = delta => ctx.run(()=>prior(ctx,{o},offset+delta));
  const form = byId('ix-form');
  if (offset) form.querySelector('[data-fx=prev]').onclick = () => page(-50);
  if (history.has_more) form.querySelector('[data-fx=next]').onclick = () => page(50);
}

function summary(ctx, row) {
  const {m, cat} = ctx;
  const {o,p,phase} = row;
  const event = p?.event_id;
  const primary = event ? link('#/work-orders?incident_id='+event,'核对事件并建单','fx-btn primary') :
    act('report','上报事件','fx-btn primary', phase===2 ? '' : 'disabled');
  const advice = ['',m.status==='active'?'请在同一点位抓拍，并另行登记带原图的新观察。':'无图异常已归档，请查看待复检要求。','核对原件后，人工选择初步风险等级。',
    '核对主单与补充协作单。工单验收后仍需核实现场。','任务已归档，无法新报事件。'][phase];
  return `<div class="fx-main"><section class="fx-card">${title('fxTunnel','异常点位 · '+esc(o.target_id),
    p ? link(path('detect',m,p.evidence_id),'检测复核','fx-link') : '')}
    ${p ? `<a class="rw-risk-photo" href="${path('data',m,p.evidence_id)}"><img data-original src="${imageURL(p)}" alt="核对观察原图"></a>` :
      empty('缺少证据','该观察没有关联原图，不能上报。',m.status==='active' ?
        act('capture','抓拍并复核','fx-btn','data-capture disabled')+'<small data-camera></small>' : '')}
    </section><section class="fx-card">${title('fxRadar','人工复核',act('history','查看依据','fx-link'))}
    <div class="fx-sbody"><div class="fx-overline"><div><strong>${esc(cat.categories[o.category])}</strong><span>${stamp(o.observed_at)}</span></div></div>
      <div class="fx-reason"><span>点位</span><b>${esc(target(m,o.target_id))}</b></div>
      <div class="fx-reason"><span>意见</span><b>${esc(o.note)}</b></div>
      <code>${p ? p.evidence_id : o.observation_id}</code>
      <div class="rw-actions">${link(path('missions',m),'来源任务','fx-link')}${p ? link(path('data',m,p.evidence_id),'原件详情','fx-link') : ''}
        ${link('#/knowledge?q='+encodeURIComponent(cat.categories[o.category]),'检索依据','fx-link')}</div>
    </div></section><section class="fx-card fx-summary">${title('shield','研判摘要','<small>演练</small>')}
    <div class="fx-sbody"><div class="fx-reco"><div><small>当前进度</small><b>${phases[phase]}</b></div>
      <div><small>风险等级</small><b id="risk-level">${event ? '读取中' : '未上报'}</b></div></div>
    ${event ? `<div class="fx-reason"><span>事件</span><b id="risk-event">${esc(event)}</b></div><small>${stamp(p.reported_at)}</small>` : ''}
    <div class="fx-reason"><span>办理提示</span><b>${advice}</b></div>
    <div class="fx-summary-actions">${primary}${event ? act('feedback','事件补拍','fx-btn','data-capture disabled') :
      act('history','查看依据 '+icon('fxArrow'),'fx-btn')}</div></div></section></div>`;
}

export function risks(ctx) {
  const {root, m, cat, r, signal} = ctx;
  root.className = 'fx-host';
  const all = riskRows(m);
  const initial = all.find(row=>row.id===r.ref || row.o.observation_id===r.ref);
  if (r.ref && !initial) throw Error('该异常观察已更正或不属于当前任务。');
  let page = 'map', phase = 0, category = '', point = '', selected = initial?.id;
  let current;
  function render() {
    const rows = all.filter(({o}) => (!point || o.target_id === point) && (!category || o.category === category));
    const list = rows.filter(row=>!phase || row.phase === phase);
    current = list.find(row=>row.id===selected) || list[0];
    selected = current?.id;
    const full = page === 'map' && current;
    const side = `<aside class="fx-side"><div class="fx-name"><i>05</i>风险研判</div><nav>
      ${[['map','fxTunnel','风险点位'],['archive','fxList','研判记录'],['rules','fxRule','研判规则']].map(([k,ic,t])=>
        act('page:'+k,icon(ic)+t,page===k?'on':'')).join('')}</nav>
      <div class="fx-label">筛选范围${act('reset','重置','fx-link')}</div><div class="fx-filters">${picker(ctx,'risk')}
      <label>巡检点位<select id="fx-point">${options([['','全部点位'],...(m?.targets||[]).map(t=>[t.target_id,t.name])],point)}</select></label></div>
      <div class="fx-label">风险分类</div><div class="fx-types">${[['','全部风险'],...Object.entries(cat.categories)].map(([k,t])=>
        act('cat:'+k, icon(k?'fxPin':'fxGrid') + esc(t) + '<small>'+all.filter(({o})=>(!point||point===o.target_id)&&(!k||k===o.category)).length+'</small>',
          category===k?'on':'')).join('')}</div>
      <div class="fx-foot">${link(path('missions',m),'返回巡检管理','fx-link')}<span>后端演练</span></div></aside>`;
    const kpis = `<div class="fx-kpis">${phases.map((label,i) => act('phase:'+i,
      `<span class="fx-kicon">${icon(['fxGrid','fxAdd','fxRadar','fxCheck','dcTick'][i])}</span>
       <span class="fx-ktext"><span>${label}</span><strong>${rows.filter(row=>!i||row.phase===i).length}</strong><small>项</small></span>`,
      'fx-card fx-kpi'+(i===phase?' on':''), `style="--accent:${colors[i]}" aria-pressed="${i===phase}"`)).join('')}</div>`;
    const ledger = `<section class="fx-card fx-ledger">${title('fxList','风险研判清单 · '+list.length,act('refresh','刷新','fx-link'))}
      ${!list.length ? empty('暂无符合条件的异常','请从智能检测登记人工复核结果。',link(m?path('detect',m):'#inspection',m?'进入智能检测':'巡检管理')) :
        `<div class="fx-table-wrap"><table><thead><tr><th>观察编号</th><th>巡检点位</th><th>异常类别</th><th>观察时间</th><th>原件</th><th>进度</th><th>事件</th><th>操作</th></tr></thead><tbody>
        ${list.map(row=>`<tr class="${row===current?'chosen':''}" data-fx="select:${row.id}"><td class="fx-id" title="${row.o.observation_id}">OBS-…${short(row.o.observation_id)}</td>
          <td>${esc(row.o.target_id)}</td><td>${esc(cat.categories[row.o.category])}</td><td>${stamp(row.o.observed_at)}</td><td>${short(row.p?.evidence_id)}</td>
          <td style="color:${colors[row.phase]}">${phases[row.phase]}</td><td>${esc(row.p?.event_id || '—')}</td>
          <td>${act('select:'+row.id,'查看详情','fx-link')}</td></tr>`).join('')}</tbody></table></div>`}</section>`;
    const rules = `<section class="fx-card">${title('fxRule','上报规则')}<div class="fx-sbody">
      <p>只统计有效的异常观察，按关联的观察原件分别研判。无图观察会单独列出。事件补拍仅供反馈。</p>
      <p>风险等级由人工确认，可选等级来自当前目录。${Object.values(cat.risks).map(esc).join('、')}。</p>
      <p>同点位历史观察按本次观察时间回溯。场景坐标未映射，不按仙人溪示意图定位团山点位。</p></div></section>`;
    root.innerHTML = `<div class="fx-shell">${side}<div class="fx-stage ${full?'map':'simple'}">${kpis}
      ${page==='rules'?rules:(full?summary(ctx,current):'')+ledger}</div></div>`;
    ctx.live.paint();
    if (full && current.p?.event_id) {
      const photo = current.p;
      const level = byId('risk-level');
      ctx.run(async () => {
        try {
          const record = await ctx.get('/api/evidence/'+photo.evidence_id);
          if (record.evidence_id!==photo.evidence_id || record.event_id!==photo.event_id) throw Error('上报原件不一致');
          level.textContent = cat.risks[record.risk_level] || '未知';
        } catch (e) { level.textContent = '读取失败'; throw e; }
      });
    }
  }
  listen(root,'click','[data-fx]',el=>ctx.run(()=>{
    const [cmd,value] = el.dataset.fx.split(':');
    switch (cmd) {
      case 'page': page=value; break;
      case 'phase': phase=+value; if(page==='rules') page='map'; break;
      case 'cat': category=value; break;
      case 'reset': category=point='';phase=0;break;
      case 'select':
        selected=value;
        page='map';
        history.replaceState(null,'',path('risk',m,selected));
        break;
      case 'history': return prior(ctx,current);
      case 'capture': return capture(ctx,current.o.target_id);
      case 'feedback': return capture(ctx,current.o.target_id,current.p.event_id);
      case 'report': return confirm(ctx,current);
      case 'refresh': return ctx.refresh();
    }
    render();
    if (cmd==='select') root.querySelector('.fx-main')?.scrollIntoView({block:'nearest'});
  }),signal);
  listen(root,'change','#fx-point',el=>{ point=el.value; render(); },signal);
  render();
}
