import {abnormal, button, byId, day, dialog, empty, esc, head, icon, link, listen, noticesFor,
  options, ordersFor, path, pill, reason, short, stamp, state, table, target, validObservations} from './ui.mjs';
import {emblem} from './emblem.mjs';
import {imageURL} from './api.mjs';
import {review} from './detection.mjs';
import {report, exportRows} from './report.mjs';

const labels = ['巡检总览','巡检计划','任务管理','巡检记录','巡检回放','巡检成果','巡检报告','终端管理','待复检'];
const glyphs = ['ixdashboard','ixcalendar','ixlist','file','ixplay','layers','ixreport','bot','ixrefresh'];
const pct = m => Math.round(100 * m.coverage.covered / m.coverage.planned);
const tag = m => pill(state[m.status], {planned:'gold',active:'sky',closed:'ok',cancelled:'muted'}[m.status]);

function kpis({all, follow}) {
  const today = all.filter(m => day(m.created_at) === day(Date.now()));
  const count = status => today.filter(m => m.status === status).length;
  const done = count('closed');
  const ratio = today.length ? Math.round(1000 * done / today.length) / 10 : 0;
  const issues = today.flatMap(abnormal);
  return `<div class="ix-kpis">${[
    ['今日任务',today.length,'项',`进行中 <b>${count('active')}</b>　待执行 <b>${count('planned')}</b>`,'0','blue'],
    ['任务完成率',ratio,'%',`已归档 <b>${done}</b> / ${today.length} 项`,'6','mint'],
    ['发现异常',issues.length,'项',`今日任务已上报 <b>${today.flatMap(m=>m.incidents).length}</b> 起`,'3','orange'],
    ['待复检',follow.length,'项',`含漏检点位 <b>${follow.filter(f => f.reason === 'missed').length}</b> 个`,'8','azure'],
  ].map(([title,n,unit,line,action,color],j) =>
    `<button data-ix="kpi:${action}" class="ix-kpi ${color}"><div><span>${title}</span><strong>${n}<small>${unit}</small></strong>
      <p>${line}</p></div>${emblem(j,ratio)}</button>`).join('')}</div>`;
}

function taskRow(m, selected) {
  const color = {active:'sky',planned:'gold',closed:'ok'}[m.status] || 'muted';
  return `<button data-ix="select:${m.mission_id}" class="ix-tr ${selected ? 'picked' : ''}" aria-pressed="${selected}">
    <span class="ix-cell"><b title="${esc(m.title)}">${esc(m.title)}</b><small title="${m.mission_id}">MIS-…${short(m.mission_id)} · v${m.revision}</small></span>
    <span class="ix-cell"><b>团山隧道</b><small>${day(m.created_at)}</small></span>
    <div class="ix-prog"><span class="${color}">${state[m.status]}<small>${pct(m)}%</small></span><i><em style="width:${pct(m)}%"></em></i></div>
    <span class="ix-problems">${abnormal(m).length ? `<b>${abnormal(m).length}</b>` : '—'}</span>${icon('ixright')}</button>`;
}

function detail(ctx, m, point) {
  const active = m.status === 'active';
  const observations = validObservations(m);
  const last = id => observations.filter(o => o.target_id === id).sort((a,b) => b.observed_at.localeCompare(a.observed_at))[0];
  const selected = m.targets.find(t => t.target_id === point) || m.targets.find(t => !t.covered) || m.targets[0];
  const flow = m.targets.map(t => `<button data-ix="point:${esc(t.target_id)}" class="${t.covered ? 'is-done' : active ? 'is-live' : ''}"
    aria-pressed="${selected === t}" title="${esc(t.name)}"><span>${icon('ixloc')}${t.covered ? '<i>'+icon('check')+'</i>' : ''}</span>${esc(t.target_id)}</button>`);
  const rows = m.targets.map(t => {
    const o = last(t.target_id);
    const bad = o?.result === 'abnormal';
    return `<button class="ix-item" data-ix="evidence:${esc(t.target_id)}" aria-pressed="${selected === t}">
      <span>${esc(t.name)}<small>${esc(t.target_id)}</small></span><span title="${esc(t.requirement)}">${esc(t.requirement || '计划外')}</span>
      <span class="ix-out ${bad ? 'gold' : o ? 'ok' : 'muted'}">${icon(bad ? 'ixwarn' : o ? 'check' : 'time')}
        ${esc(bad ? ctx.cat.categories[o.category] : o ? '正常' : m.status === 'closed' ? (t.planned?'漏检':'计划外') : m.status === 'cancelled' ? '已取消' : '待巡检')}</span>${icon('ixright')}</button>`;
  });
  const controls = m.status === 'planned' ?
    button('edit','编辑任务','ixedit') + button('cancelplan','取消任务') + button('dispatch','下发任务','ixsend','main') :
    active ? button('capture','抓拍并复核','shot','main','data-capture disabled') + button('observe','文字观察','file') +
      button('archive','结束并归档','ixbag') : m.status === 'closed' ? button('report','巡检报告','ixreport','main') : '';
  return `${head('file','任务详情',tag(m))}
    <div class="ix-meta"><div><strong>${esc(m.title)}</strong><span>团山隧道 · 演练 v${m.revision}</span></div>
      <p><code id="mission-id">${m.mission_id}</code><span>${icon('time')}${stamp(m.created_at)}</span></p></div>
    <div class="ix-flow">${flow.join('')}</div>
    <div class="ix-section"><b>巡检项目 <em>${m.coverage.covered} / ${m.coverage.planned}</em></b>
      <span>覆盖率 ${pct(m)}%　异常 <b class="gold">${abnormal(m).length}</b>　原件 ${m.evidence.length}</span></div>
    <div class="ix-detailTable"><div class="ix-item ix-th"><span>巡检点位</span><span>巡检要求</span><span>最近有效观察</span><span></span></div>${rows.join('')}</div>
    ${active ? `<div class="ix-extra"><label>当前点位 <select id="target" aria-label="当前点位">${options(m.targets.map(t =>
      [t.target_id,t.target_id+' · '+t.name]),selected.target_id)}</select></label><span data-camera></span></div>` : ''}
    <div class="rw-links">${button('dataTask','关联数据','layers','quiet')}
      ${link(ordersFor(m),'关联工单','ix-btn quiet')}${link(noticesFor(m),'任务消息','ix-btn quiet')}
      ${abnormal(m).length ? link(path('risk',m),'风险研判','ix-btn quiet') : ''}
      ${m.observations.length ? button('result','巡检成果','','quiet') : ''}</div>
    ${controls ? `<div class="ix-tools">${controls}</div>` : ''}`;
}

function plan(ctx, m, follow) {
  const {cat} = ctx;
  const chosen = new Map(m?.targets.map(t => [t.target_id,t.requirement]) || []);
  if (follow) chosen.set(follow.target_id, '复核前次巡检的' + reason[follow.reason] + '要求，登记本次观察');
  const rows = cat.targets.map(t => {
    const id = esc(t.target_id);
    return `<div class="rw-target"><label><input type="checkbox" name="target" value="${id}" ${chosen.has(t.target_id) ? 'checked' : ''}>
      ${id} · ${esc(t.name)}</label><input name="req-${id}" aria-label="${id} 巡检要求" value="${esc(chosen.get(t.target_id) || '')}"
      maxlength="300" placeholder="沿用通用巡检要求"></div>`;
  });
  const form = dialog(m ? '编辑任务' : follow ? '新建复检任务' : '新建任务',
    `<div class="ix-fields"><label class="ix-span">任务名称<input name="title" maxlength="100" required
      value="${esc(m?.title || (follow ? '复检 · '+follow.target_id : ''))}" placeholder="请输入任务名称"></label>
      <label>所属隧道<output>团山隧道 · 演练</output></label><label>匹配终端<output data-camera></output></label>
      <label class="ix-span">通用巡检要求<input name="brief" maxlength="300" required value="核对外观并登记观察"></label>
      <fieldset class="ix-span rw-targets"><legend>巡检点位和设施 · ${esc(cat.version)}</legend>${rows.join('')}</fieldset></div>`,
    m ? '保存修改' : '创建任务', data => {
      const ids = data.getAll('target');
      const targets = ids.map(target_id => ({target_id,requirement:data.get('req-'+target_id).trim() || data.get('brief').trim()}));
      const title = data.get('title').trim();
      if (!title || !targets.length || targets.some(t => !t.requirement) || (follow && !ids.includes(follow.target_id))) {
        byId('ix-error').textContent = '请填写任务名称与要求，并选择' + (follow ? follow.target_id : '至少一个服务端点位') + '。';
        return;
      }
      const body = {title, targets};
      if (follow) body.follow_up_ids = [follow.follow_up_id];
      if (m) ctx.save('actions', {...body, action:'edit'}, m);
      else ctx.save('create', {...body,mode:'exercise'}, null);
    });
  const adapt = () => form.querySelectorAll('.rw-target').forEach(row => {
    row.lastElementChild.hidden = !row.querySelector('[type=checkbox]').checked;
  });
  form.onchange = adapt;
  adapt();
  ctx.live.paint();
}

function closeMission(ctx, m) {
  const gaps = m.targets.filter(t => t.planned && !t.covered);
  dialog('结束并归档', `<p>${esc(m.title)} · v${m.revision}　覆盖 ${m.coverage.covered} / ${m.coverage.planned}</p>
    <p>${gaps.length ? '漏检点位　'+gaps.map(t => esc(t.target_id+' '+t.name)).join('、') : '已覆盖所有计划点位。'}</p>
    <p>归档后无法继续登记观察或上报异常。工单可继续办理，现场隐患仍需核实。</p>
    <div class="ix-fields"><label class="ix-span">${gaps.length ? '漏检说明（必填）' : '结束说明（选填）'}
      <textarea name="reason" maxlength="800" rows="3" ${gaps.length ? 'required' : ''}></textarea></label></div>`,
    '确认归档', data => {
      const value = data.get('reason').trim();
      if (gaps.length && !value) return byId('ix-error').textContent = '请填写漏检说明。';
      ctx.save('actions', {action:'close',reason:value},m);
    });
}

function followUps(ctx) {
  const rows = ctx.follow.map(f => {
    const candidates = ctx.all.flatMap(m => f.links.some(l => l.mission_id === m.mission_id) ?
      validObservations(m).filter(o => o.target_id === f.target_id && o.observed_at > f.created_at).map(o => [m,o]) : []);
    return [esc(f.target_id),esc(reason[f.reason]),link(path('missions',f),'原任务 · '+short(f.mission_id),''),
      f.event_id ? link('#/work-orders?incident_id='+f.event_id, f.event_id,'') : '—',
      f.links.map(l => link(path('missions',l),short(l.mission_id),'')).join(' ') || '未关联',
      button('follow:'+f.follow_up_id,'新建复检任务','plus') +
        (candidates.length ? button('review:'+f.follow_up_id,'登记核实','check','main') : '')];
  });
  return `<section class="ix-panel ix-large">${head('ixrefresh','待复检 · '+rows.length)}
    ${rows.length ? table(['点位','原因','来源任务','事件','后续任务','操作'],rows) : empty('暂无待复检要求')}</section>`;
}

function reviewFollow(ctx, follow) {
  const items = ctx.all.filter(m => follow.links.some(l => l.mission_id === m.mission_id))
    .flatMap(m => validObservations(m).filter(o => o.target_id === follow.target_id && o.observed_at > follow.created_at)
      .map(o => ({m,o})));
  dialog('登记复检结果', `<div class="ix-fields"><label class="ix-span">关联后续任务的观察
    <select name="which">${options(items.map(({m,o},i) => [i,m.title+' · '+o.note]))}</select></label>
    <label class="ix-span">复检意见<textarea name="outcome" rows="3" maxlength="800" required></textarea></label></div>`,
    '确认复检', data => {
      const {m,o} = items[data.get('which')];
      ctx.save('follow-ups', {mission_id:m.mission_id, follow_up_id:follow.follow_up_id, action:'review',
        observation_id:o.observation_id, outcome:data.get('outcome')}, m);
    });
}

function records(ctx, play, index) {
  const rows = ctx.all.filter(m => m.observations.length || m.evidence.length);
  const m = rows.find(item => item === ctx.m) || rows[0];
  if (!m) return empty('尚无巡检记录');
  ctx.choose(m);
  const observations = m.observations;
  const o = observations[index];
  const list = play && o ? [o] : observations;
  const photos = play && o ? m.evidence.filter(p => p.observation_id === o.observation_id && p.purpose === 'observation') : m.evidence;
  return `<div class="ix-grid ix-results"><section class="ix-panel">${head(play ? 'ixplay' : 'layers',play ? '巡检回放' : '巡检成果',
    `<select id="ix-choice" aria-label="任务">${options(rows.map(x => [x.mission_id,x.title]),m.mission_id)}</select>`)}
    <div class="ix-resultsList">${list.map(item => `<button data-ix="evidence:${esc(item.target_id)}"><span>${icon('file')}</span>
      <div><b>${esc(target(m,item.target_id))} · ${esc(ctx.cat.categories[item.category] || '正常')}${item.superseded_by ? ' · 已更正' : ''}</b>
      <p>${esc(item.note)}</p><small>${stamp(item.observed_at)} · ${item.observation_id}</small></div>${icon('ixright')}</button>`).join('') || empty('尚未登记观察')}</div>
    ${play && observations.length ? `<div class="ix-transport">${button('prev','上一条','ixleft','',''+(!index ? 'disabled' : ''))}
      <input id="ix-frame" aria-label="回放进度" type="range" min="0" max="${observations.length-1}" value="${index}">
      ${index+1} / ${observations.length}${button('next','下一条','ixright','',index+1 === observations.length ? 'disabled' : '')}</div>` : ''}
    </section><section class="ix-panel ix-summary">${head('shot','证据汇总',button('play','巡检回放','ixplay'))}
    <div class="ix-summaryBody"><div class="ix-pics">${photos.map(p => `<a href="${path('data',m,p.evidence_id)}">
      <img data-original src="${imageURL(p)}" alt="原图"><b>${esc(p.target_id)} · ${p.purpose === 'feedback' ? '事件补拍' : '观察原件'}</b></a>`).join('')}</div>
      ${photos.length ? '' : empty('本次观察无图')}</div>
    <div class="ix-tools">${button('dataTask','关联数据','layers')}${button('csv','导出明细','ixdown')}
      ${m.status === 'closed' ? button('report','巡检报告','ixreport','main') : ''}</div></section></div>`;
}

export function capture(ctx, targetID, incident) {
  const {m} = ctx;
  dialog(incident ? '事件补拍' : '任务抓拍', `<p>${esc(m.title)} · v${m.revision}　${esc(targetID)} · ${esc(target(m,targetID))}</p>
    <div data-preview class="rw-preview"></div><p data-camera></p>
    <p>${incident ? '只关联事件 '+esc(incident)+'，不可作为新观察原件。' : '本次抓拍保存到演练任务。请核对原件后再登记观察。'}</p>`,
    '确认抓拍', () => ctx.save('captures',{target_id:targetID,...(incident ? {event_id:incident} : {})},m));
  byId('ix-form').querySelector('[type=submit]').setAttribute('data-capture','');
  ctx.live.resume();
}

export async function inspection(ctx) {
  const {root, r, signal, all} = ctx;
  let tab = r.ref === 'pending' ? 8 : r.ref === 'report' ? 6 : r.mid ? 2 : 0;
  let page = 0, point, query = '', filter = '', date = '', index = 0;
  if (r.ref === 'report') return report(ctx);
  const today = day(Date.now());
  const size = () => tab === 0 ? 6 : 8;
  const filtered = () => all.filter(m =>
    (tab !== 0 || day(m.created_at) === today) && (tab !== 1 || m.status === 'planned') &&
    (tab !== 3 || m.activated_at) && (tab !== 6 || m.status === 'closed') &&
    (!filter || filter === m.status) && (!date || day(m.created_at) === date) &&
    (m.title + m.mission_id + m.targets.map(t => t.target_id + t.name).join(' ')).toLowerCase().includes(query.toLowerCase()));

  function panel() {
    const list = filtered();
    const n = Math.ceil(list.length/size());
    page = Math.min(Math.max(0,page), Math.max(0,n-1));
    const rows = list.slice(page*size(),(page+1)*size());
    const m = rows.find(t => t === ctx.m) || rows[0];
    if (m) ctx.choose(m);
    const pager = `<div class="ix-pages"><span>共 ${list.length} 条记录</span><div>
      ${button('page:'+(page-1),'','ixleft','',`aria-label="上一页" ${!page ? 'disabled' : ''}`)}
      ${Array.from({length:n},(_,i) => Math.abs(i-page)<2 || !i || i===n-1 ?
        button('page:'+i,i+1,'',page===i?'chosen':'') : Math.abs(i-page)===2 ? '…' : '').join('')}
      ${button('page:'+(page+1),'','ixright','',`aria-label="下一页" ${page+1>=n ? 'disabled' : ''}`)}</div></div>`;
    return `<div class="ix-grid ${tab === 0 ? 'ix-overview' : ''}">
      <section class="ix-panel ix-tasks">${head('ixlist', (tab ? labels[tab] : '今日巡检任务') + '　' + list.length,
        tab <= 2 ? button('new',tab===1?'新建计划':'新建任务','plus','main') : button('reload','刷新','ixrefresh'))}
      <div class="ix-filter"><label class="ix-search">${icon('ixsearch')}<input id="ix-find" type="search" aria-label="搜索任务"
        placeholder="搜索任务名称 / 编号 / 点位" value="${esc(query)}"></label>
      ${[0,2,3].includes(tab) ? `<select data-field="filter" aria-label="全部状态">${options([['','全部状态'],...Object.entries(state)],filter)}</select>` : ''}
      ${tab ? `<select data-field="date" aria-label="全部日期">${options([['','全部日期'],...Array.from(new Set(all.map(m =>
        day(m.created_at))), d=>[d,d])],date)}</select>` : button('reload','','ixrefresh','quiet','aria-label="刷新任务"')}</div>
      <div class="ix-tr ix-th"><span>任务名称</span><span>所属隧道</span><span>执行进度</span><span>异常</span><span></span></div>
      ${m ? `<div class="ix-tbody" style="--count:${size()}">${rows.map(t=>taskRow(t,m===t)).join('')}</div>${pager}` :
        empty('没有符合条件的任务','',button('resetfilter','清除筛选','ixrefresh'))}</section>
      <section class="ix-panel ix-details" id="ix-detail">${m ? detail(ctx,m,point) : empty('暂无任务详情')}</section></div>`;
  }

  function render() {
    const content = tab === 8 ? followUps(ctx) : tab === 7 ?
      `<section class="ix-panel ix-large">${head('bot','终端管理',button('reload','刷新','ixrefresh'))}
        <div class="rw-terminal"><div data-preview class="rw-preview"></div><section><p data-camera></p><div data-readings></div></section></div></section>` :
      [4,5].includes(tab) ? records(ctx,tab === 4,index) : (tab === 0 ? kpis(ctx) : '') + panel();
    root.innerHTML = `<div class="ix-nav"><strong><i>02</i>巡检管理</strong><nav aria-label="巡检管理功能">
      ${labels.map((label,i)=>`<button data-ix="tab:${i}" ${tab === i ? 'aria-current="page"' : ''}>
        ${icon(glyphs[i])}${label}${i===8?' '+ctx.follow.length:''}</button>`).join('')}</nav>
      <span>${icon('ixcalendar')}${today.replaceAll('-',' / ')}</span></div>
      <div class="ix-main ${!tab?'ix-home':''}">${content}</div>`;
    const current = root.querySelector('nav [aria-current]');
    current.parentElement.scrollLeft = current.offsetLeft - current.parentElement.offsetLeft - 24;
    ctx.live.paint();
  }
  function reset(next) {
    tab = next;
    index = 0; query = date = filter = ''; point = undefined;
    page = Math.max(0,Math.floor(filtered().indexOf(ctx.m)/size()));
    root.scrollTop = 0;
  }
  function showPoint(id) {
    const {m} = ctx;
    point = id;
    render();
    const t = m.targets.find(t => t.target_id === id);
    const history = m.observations.filter(o=>o.target_id === id);
    const originals = m.evidence.filter(p=>p.target_id === id);
    dialog('巡检项目 · ' + id, `<p>${esc(t.name)}　${esc(t.requirement)}</p>
      ${history.map(o=>`<p>${stamp(o.observed_at)} · ${esc(ctx.cat.categories[o.category] || '正常')}${o.superseded_by ? '（已更正）' : ''}
        <br>${esc(o.note)}</p>`).join('') || '<p>尚未登记观察</p>'}
      <div class="rw-actions">${originals.map(p => link(path('data',m,p.evidence_id), (p.purpose==='feedback'?'补拍 ':'原件 ')+short(p.evidence_id))).join('')}</div>
      <div class="rw-actions">${m.status==='active' ? button('capture:'+id,'抓拍并复核','shot','main','data-capture disabled') +
        button('observe:'+id,'文字观察') : ''}${link(path('data',m),'关联数据')}</div>`);
    ctx.live.paint();
  }
  function act(b) {
    const [a,v] = b.dataset.ix.split(':');
    const {m} = ctx;
    switch (a) {
      case 'kpi': case 'tab': reset(+v); if (a==='kpi' && v!=='0') date=today; break;
      case 'resetfilter': reset(tab); break;
      case 'page': page=+v; point=undefined; break;
      case 'reload': return ctx.refresh();
      case 'select':
        ctx.choose(all.find(t=>t.mission_id===v)); point=undefined;
        history.replaceState(null,'',path('missions',ctx.m)); break;
      case 'point': point=v; break;
      case 'evidence': return showPoint(v);
      case 'new': return plan(ctx);
      case 'edit': return plan(ctx,m);
      case 'dispatch': case 'cancelplan': {
        const start = a==='dispatch';
        return dialog(start?'下发任务':'取消任务',`<p>${esc(m.title)} · v${m.revision}</p><p>${start ?
          '启动后锁定计划点位。请按点位取证，本操作不下发机器人运动指令。' : '取消后的任务保留编号，无法继续执行。'}</p>`,
          start?'确认启动':'确认取消任务',()=>ctx.save('actions',{action:start?'activate':'cancel'},m));
      }
      case 'capture': return capture(ctx,v || byId('target').value);
      case 'observe': return review(ctx,v || byId('target').value);
      case 'archive': return closeMission(ctx,m);
      case 'dataTask': return ctx.go(path('data',m));
      case 'report': return ctx.go(path('missions',m,'report'));
      case 'follow': return plan(ctx,null,ctx.follow.find(f=>f.follow_up_id===v));
      case 'review': return reviewFollow(ctx,ctx.follow.find(f=>f.follow_up_id===v));
      case 'play': reset(4); break;
      case 'result': reset(5); break;
      case 'next': index++; break;
      case 'prev': index--; break;
      case 'csv': return exportRows(m);
      default: return;
    }
    render();
    if (a==='select' && innerWidth<=970) byId('ix-detail').scrollIntoView({block:'start'});
  }
  for (const el of [root,byId('ix-modal')]) listen(el,'click','[data-ix]', b => ctx.run(()=>act(b)),signal);
  listen(root,'change','select,#ix-frame',el=>{
    if(el.id==='target') point=el.value;
    else if(el.id==='ix-choice'){ctx.choose(all.find(m=>m.mission_id===el.value));index=0}
    else if(el.id==='ix-frame') index=+el.value;
    else if(el.dataset.field==='filter') {filter=el.value;page=0}
    else if(el.dataset.field==='date') {date=el.value;page=0}
    render();
  }, signal);
  listen(root,'input','#ix-find',el=>{
    const at=el.selectionStart;
    query=el.value;page=0;render();
    byId('ix-find').focus({preventScroll:true});
    byId('ix-find').setSelectionRange(at,at);
  },signal);
  reset(tab);
  render();
  if (r.ref==='new') plan(ctx);
}
