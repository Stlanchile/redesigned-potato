import {imageURL} from './api.mjs';
import {abnormal, byId, day, dialog, esc, icon, link, listen, options, path, stamp, state, target} from './ui.mjs';
import {capture} from './missions.mjs';
import {orderQueue} from './orders.mjs';

const scene = window.scene01;
const html = (id,content) => { byId(id).innerHTML=content; };
const count = (n,name,style='')=>`<div class="${style}"><b>${n}</b><small>${name}</small></div>`;
const cmd = (to,label,style='link')=>`<button data-to="${esc(to)}" class="${style}">${label}</button>`;
const head = (glyph,name,tool='')=>`<div class="mTitle">${icon(glyph)}<h2>${name}</h2>${tool}</div>`;
const line = (glyph,name,value,to)=>cmd(to,icon(glyph)+esc(name)+'<small>'+esc(value)+' ›</small>','sv-line');
const original = p=>p.purpose==='observation';
const none = label=>`<p class="rw-none">${label}</p>`;

// Keep the authored scene cameras, geometry, markers and layer controls separate from mission targets.
export function setupOverview() {
  document.querySelector('.overview h2').textContent='沿线隧道 · 示意';
  document.querySelector('.alerts h2').textContent='异常观察';
  document.querySelector('#foot .legend').innerHTML='<span><i class="swatch"></i>三峡专用公路 · 场景示意</span>';
  document.querySelector('.graphTitle').innerHTML='近 7 日趋势 <span class="legend2"><i></i>上报<i></i>建单</span>';
  for (const [key,to] of Object.entries({ledger:'#orders/ledger',robot:'#data/access',station:'#/telemetry'})) {
    const b=document.querySelector('[data-sv='+key+']');
    b.removeAttribute('data-sv');
    b.dataset.to=to;
  }
  byId('online').onclick=()=>scene.note('会话演练使用本地路线示意，未启用外部路网请求。');
  document.querySelector('#refs p').textContent='仙人溪与沿线位置为场景示意，未映射团山巡检点位。侧栏为操作席演练数据。';
  byId('terrainInfo').textContent='场景示意 · 未映射团山';
  document.querySelector('.chainKey').innerHTML='<i></i>示意路线<i></i>剩余路段';
  document.querySelector('.chainHead b').textContent='示意里程';
  document.querySelector('#intro .eyebrow.two strong').textContent='区域总览 · 示意地图';
  html('tunnelList',scene.tunnels.map((t,i)=>`<button data-site="${i}" class="tunnel normal">
    ${icon('tunnel')}${t}<span class="mark">${i?'二维':'三维'}</span></button>`).join(''));
  byId('envMark').firstElementChild.textContent='示意环境点';
  byId('archiveMark').firstElementChild.textContent='示意水迹 · 53 m';
  byId('facilityMark').onclick=byId('envMark').onclick=()=>scene.note('示意位置，与当前任务点位无坐标映射。');
  byId('locate').textContent='定位示意点';
  byId('process').onclick=null;
  byId('rover').onclick=byId('showAll').onclick=byId('alertList').onclick=null;
  html('rover',`<span class="botIcon">${icon('bot')}</span><span><strong>机器人采集</strong><small data-camera></small></span>${icon('ixright')}`);
  byId('rover').title='查看机器人和模拟器状态';
  byId('showAll').textContent='全部异常';
  const unit = byId('ops').querySelector('.unitHead');
  const tron = unit.querySelector('.tron');
  unit.replaceChildren(tron);
  unit.insertAdjacentHTML('beforeend','<div><b>采集终端</b><small data-camera></small></div>');
  unit.parentElement.replaceChildren(unit);
  byId('monitor').firstElementChild.hidden=true;
  byId('monitor').insertAdjacentHTML('afterbegin','<div class="rw-preview" data-preview></div>');
  byId('feedTag').textContent='演练相机';
  byId('videoSpec').textContent='RGB1';
  byId('videoSwitch').textContent='采集状态';
  byId('videoSwitch').title='查看采集来源';
  byId('videoSwitch').onclick=null;
  byId('runVideo').onclick=byId('shot').onclick=byId('aiToggle').onclick=null;
  html('runVideo',icon('pause')+'暂停');
  html('shot',icon('shot')+'任务抓拍');
  byId('shot').dataset.capture='';
  byId('aiToggle').removeAttribute('aria-pressed');
  byId('aiToggle').title=byId('aiToggle').ariaLabel='智能检测';
  byId('aiToggle').dataset.sv='detect';
  byId('sv-gas').dataset.readings='';
  byId('sv-original').replaceChildren();
  byId('m53').title=byId('m53').ariaLabel='示意水迹 · 53 m';
  byId('m112').title=byId('m112').ariaLabel='示意点 · 112 m';
  byId('mBot').title=byId('mBot').ariaLabel='示意机器人位置';
  byId('sensors').replaceChildren();
  byId('incidentMode').replaceChildren();
}

// Clear retained map panels too. They can outlive a desk while changing routes.
export function clearOverview() {
  for (const id of ['counts','sv-reg-sense','pending','alertList','sv-reg-risk','closedCount','stacked',
    'historyPlot','sv-cabinet','sv-alert','sv-structure','sv-risk','sv-response','incidentMode','sv-route','ins-count']) {
    byId(id).replaceChildren();
  }
  byId('unread').hidden=true;
  document.querySelector('.taskValues').replaceChildren();
  document.querySelector('.ring b').replaceChildren();
  for (const arc of document.querySelectorAll('.taskChart circle[pathLength]')) arc.setAttribute('stroke-dasharray','0 120');
}

function plot(incidents, orders) {
  const dates = Array.from({length:7},(_,i)=>day(Date.now()-(6-i)*86400000));
  const reports = dates.map(d=>incidents.filter(e=>day(e.reported_at)===d).length);
  const tickets = dates.map(d=>orders.filter(o=>day(o.created_at)===d).length);
  const max = Math.max(...reports,...tickets,1);
  function curve(series,color,id) {
    const points=series.map((n,i)=>[10+i*280/6,95-85*n/max]);
    const d='M'+points.join(' L');
    return `<defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".29"/>
      <stop offset="1" stop-color="${color}" stop-opacity=".01"/></linearGradient></defs>
      <path fill="url(#${id})" d="${d} L290 95H10Z"/>
      <path vector-effect="non-scaling-stroke" stroke="${color}" stroke-width="2.1" d="${d}"/>
      ${points.map(([x,y],i)=>`<circle cx="${x}" cy="${y}" r="3" fill="#0c2138" stroke="${color}" stroke-width="1.8">
        <title>${dates[i]} · ${series[i]}</title></circle>`).join('')}`;
  }
  byId('historyPlot').ariaLabel='近七日上报及建单趋势';
  html('historyPlot',`<svg viewBox="0 0 300 100" preserveAspectRatio="none">
    ${[5,35,65,95].map(y=>`<path stroke="#6296c040" stroke-dasharray="3 5" d="M10 ${y}h280"/>`).join('')}
    ${curve(reports,'#59afff','trendA')}${curve(tickets,'#52ead3','trendB')}</svg>
    <div class="axis">${dates.map((d,i)=>`<span>${i===6?'今日':d.slice(-2)+'日'}</span>`).join('')}</div>`);
}

function taskChart(all) {
  const today=all.filter(m=>day(m.created_at)===day(Date.now()));
  const amounts=['closed','active','planned','cancelled'].map(key=>today.filter(m=>m.status===key).length);
  const [done,active]=amounts;
  const ratio=n=>n/Math.max(1,today.length);
  byId('ins-count').textContent=today.length+' 项任务 ›';
  const [doing,finished]=document.querySelectorAll('.taskChart circle[pathLength]');
  for (const [el,n] of [[doing,active],[finished,done]]) {
    el.setAttribute('stroke-dasharray',120*ratio(n)+' '+120*(1-ratio(n)));
  }
  doing.setAttribute('transform','rotate('+(360*ratio(done)-90)+' 64 64)');
  document.querySelector('.ring b').innerHTML=Math.round(100*ratio(done))+'<em>%</em>';
  document.querySelector('.taskValues').innerHTML=['已归档','进行中','待执行','已取消'].map((s,i)=>
    i===3&&!amounts[i]?'':`<div><i></i>${s}<b>${amounts[i]}</b></div>`).join('');
}

function shoot(ctx) {
  const list=ctx.all.filter(m=>m.status==='active');
  if (!list.length) return dialog('任务抓拍','<p>请先下发演练任务。</p>'+link('#inspection','巡检管理'));
  const choices=list.flatMap(m=>m.targets.map(t=>({m,t})));
  dialog('选择采集点位',`<div class="ix-fields"><label class="ix-span">进行中的任务和点位
    <select name="point">${options(choices.map(({m,t},i)=>[i,m.title+' · '+t.target_id+' · '+t.name]))}</select></label></div>`,
    '核对相机',data=>{
      const {m,t}=choices[data.get('point')];
      ctx.choose(m);
      capture(ctx,t.target_id);
    });
}

export async function overview(ctx) {
  const {all,follow,signal,cat,live} = ctx;
  const [queue,inbox] = await Promise.all([orderQueue(ctx.get),ctx.get('/api/notifications?limit=5')]);
  const active=all.filter(m=>m.status==='active');
  const task=active[0] || ctx.m;
  const targetPath=task?path('missions',task):'#inspection';
  const incidents=all.flatMap(m=>m.incidents);
  const observations=all.flatMap(m=>abnormal(m).map(o=>{
    const photos=m.evidence.filter(p=>original(p) && p.observation_id===o.observation_id);
    return {o,m,p:photos.find(p=>p.event_id) || photos[0]};
  }))
    .sort((a,b)=>b.o.observed_at.localeCompare(a.o.observed_at));
  const photos=all.flatMap(m=>m.evidence.filter(original));
  const issue=observations[0];
  const status=item=>item.p?.event_id?'已上报':!item.p?'缺少原件':item.m.status==='closed'?'已归档':'待研判';
  const tickets=queue.items, done=tickets.filter(o=>o.status==='resolved').length;
  const riskLink=({m,o,p})=>path('risk',m,p?.evidence_id || o.observation_id);
  const toRisk=issue?riskLink(issue):'#risk';
  const reported=observations.find(item=>item.p?.event_id);
  const msg=inbox.unread_count??'未知';
  const eventList=observations.map(item=>{
    const {m,o}=item;
    return cmd(riskLink(item),
      `<div class="eName">${icon('ixwarn')}${esc(cat.categories[o.category])}<span class="stamp">${stamp(o.observed_at).slice(-8)}</span></div>
      <div class="ePlace">${icon('pin')}${esc(o.target_id)} · ${esc(target(m,o.target_id))}</div>
      <div class="footline"><span class="tagState attn">${status(item)}</span><span>${esc(m.title)}</span></div>`,'event attn');
  }).join('') || none('尚无异常观察');
  html('counts',count(all.length,'演练任务')+count(active.length,'进行中','good')+count(follow.length,'待复检','attn'));
  taskChart(all);
  html('sv-reg-sense',head('wave','多源感知',cmd('#xrx1','单隧道 ›'))+
    `<div class="sv-reg-list">${line('cam','观察原件',photos.length+' 张','#data')}
    ${line('scan','异常观察',observations.length+' 项',toRisk)}
    ${line('ixrefresh','待复检',follow.length+' 项','#/missions/pending')}</div>`);
  byId('pending').textContent=observations.length;
  html('alertList',eventList);
  html('sv-reg-risk',head('shield','研判与待办',cmd('#team','智能体协同 ›'))+
    `<div class="sv-reg-list">${line('shield','已报事件',incidents.length+' 起',reported?riskLink(reported):toRisk)}
    ${line('file','待办工单',queue.pending_count+' 单'+(queue.partial?' · 部分':''),'#orders/mine')}
    ${line('lBell','未读消息',String(msg)+(inbox.partial?' · 部分':''),'#/notifications')}</div>`);
  html('closedCount',count(tickets.length,queue.partial?'工单 · 部分':'工单总数')+count(done,'已验收','good')+
    count((tickets.length?Math.round(done*100/tickets.length):0)+'<em>%</em>','验收率','good'));
  html('stacked',`<i style="width:${tickets.length?done*100/tickets.length:0}%"></i>`);
  plot(incidents,tickets);
  byId('unread').hidden=!inbox.unread_count;
  html('sv-cabinet',head('power','设备注册',cmd('#command','只读查看 ›'))+
    `<div class="sv-reg-list">${line('nodes','设备可用性','查询回读','#command')}${line('time','操作历史','查看记录','#command')}</div>`);
  html('sv-alert',head('alarm','异常观察',cmd(toRisk,observations.length+' 项 ›'))+
    `<div class="sv-log">${issue ? cmd(toRisk,`<b>${esc(cat.categories[issue.o.category])} · ${status(issue)}</b>
      <span>${esc(issue.o.target_id)}　${stamp(issue.o.observed_at)}</span>`,'sv-copy') : none('尚无异常观察')}</div>`);
  html('sv-structure',head('scan','巡检进度',cmd(targetPath,'任务详情 ›'))+
    `<div class="sv-reg-list">${task?line('route',task.title,state[task.status],targetPath)+
      line('ixloc','点位覆盖',task.coverage.covered+' / '+task.coverage.planned,targetPath):line('plus','新建任务','选择点位','#/missions/new')}</div>`);
  html('sv-risk',head('shield','风险研判',cmd(toRisk,'查看依据 ›'))+
    `<div class="sv-reg-list">${line('file','待复检',follow.length+' 项','#/missions/pending')}
    ${line('nodes','智能体协同','查看角色','#team')}</div>`);
  html('sv-response',head('nodes','联动处置',cmd('#command','查看设备 ›'))+
    `<div class="sv-reg-list">${line('file','待办工单',queue.pending_count+' 单'+(queue.partial?' · 部分':''),'#orders/mine')}
    ${line('lBell','未读消息',msg,'#/notifications')}</div>`);
  html('incidentMode',`<section class="module">${head('scan','最近异常',cmd(toRisk,'查看 ›'))}
    ${issue?`<div class="sv-structureBox">${cmd(toRisk,`<b>${esc(cat.categories[issue.o.category])} · ${esc(issue.o.target_id)}</b>
      <span>${esc(issue.o.note)}</span>`,'sv-copy')}</div>`:none('尚无异常观察')}</section>
    <section class="module">${head('cam','原件核对')}${issue?.p?
      `<a class="rw-risk-photo" href="${path('data',issue.m,issue.p.evidence_id)}"><img data-original src="${imageURL(issue.p)}" alt="查看观察原图"></a>`:
      none('暂无关联原图')}</section><section class="module">${head('file','联动处置')}
      <div class="sv-reg-list">${issue?.p?.event_id ? line('shield',issue.p.event_id,'定位主单','#/work-orders?incident_id='+issue.p.event_id) :
        line('shield','风险研判','核对异常',toRisk)}${line('file','工单闭环','查看','#orders')}</div></section>`);
  html('sv-route',`<div class="sv-route-head">${cmd(targetPath,icon('route')+'团山演练 · 坐标未映射')}
    ${cmd(targetPath,task?'覆盖 '+task.coverage.covered+'/'+task.coverage.planned+' ›':'巡检管理 ›')}</div>
    ${task?`<div class="sv-stages">${task.targets.map((t,i)=>cmd(targetPath,'<i>'+(t.covered?icon('check'):i+1)+'</i>'+esc(t.target_id),
      t.covered?'sv-finished':'')).join('')}</div>`:''}`);
  const click = (id,handler)=>byId(id).addEventListener('click',handler,{signal});
  const camera=()=>{
    dialog('机器人采集状态','<p data-camera></p><div data-readings></div><p>模拟读数仅供演练，场景中的机器人位置为示意。</p>'+link(targetPath,'查看巡检任务'));
    live.paint();
  };
  click('process',()=>ctx.go(toRisk));
  click('rover',camera);
  click('videoSwitch',camera);
  click('showAll',()=>dialog('全部异常观察',eventList));
  click('shot',()=>shoot(ctx));
  click('runVideo',()=>html('runVideo',live.toggle()?icon('play')+'继续':icon('pause')+'暂停'));
  listen(byId('app'),'click','[data-to]',b=>ctx.go(b.dataset.to),signal);
  scene.show(ctx.r.key==='scene');
}
