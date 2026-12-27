import {byId, dialog, empty, esc, icon, link, listen, pill, saveFile, stamp} from './ui.mjs';
import {sessionID} from './dispatch-ui.mjs';
import labels from './device-labels.mjs';

const styles = [
  {c:'#49dfd3',ic:'scan'}, {c:'#6abaff',ic:'tpMind'},
  {c:'#ffbd76',ic:'tpTool'}, {c:'#bba5ff',ic:'tpBook'},
];
function orb(i){
 const a=styles[i % styles.length],id='orb'+i;
 return `<svg class="t-orb" viewBox="0 0 112 88" aria-hidden="true"><defs>
 <radialGradient id="${id}"><stop stop-color="${a.c}" stop-opacity=".3"/><stop offset="1" stop-color="${a.c}" stop-opacity="0"/></radialGradient>
 <linearGradient id="${id}s" x2="0" y2="1"><stop stop-color="${a.c}" stop-opacity=".33"/><stop offset=".82" stop-color="${a.c}" stop-opacity=".03"/></linearGradient></defs>
 <ellipse cx="56" cy="67" rx="54" ry="19" fill="url(#${id})"/>
 <g stroke="${a.c}"><ellipse cx="56" cy="69" rx="42" ry="11" opacity=".5"/><ellipse cx="56" cy="67" rx="33" ry="8" stroke-width="1.8" opacity=".72"/>
 <path d="M23 38v30q33 16 66 0V38" fill="url(#${id}s)" opacity=".35" stroke-dasharray="3 4"/>
 <path d="M56 3L84 19v32L56 68 28 51V19Z" fill="#0b233d" stroke-width="1.6"/>
 <path d="M56 3L84 19v32L56 68 28 51V19Z" fill="url(#${id}s)"/>
 <path d="M24 25v-8l8-5M80 12l8 5v8M24 44v10l8 4M80 58l8-4V44" opacity=".65"/>
 <path transform="translate(37 16) scale(1.58)" stroke-width="1.6" d="${window.scene01.glyph(a.ic)}"/>
 <path d="M16 27v5m-2-2h4M96 43v5m-2-2h4" opacity=".7"/></g></svg>`
}

const teamButton = (cmd,label,style='',attrs='') =>
  `<button type="button" class="t-btn ${style}" data-ta="${cmd}" ${attrs}>${label}</button>`;
const teamHead = (glyph,name,tools='') =>
  `<div class="t-head"><h2>${icon(glyph)}${name}</h2><div class="t-tools">${tools}</div></div>`;

export async function team(ctx) {
  const {signal,root,get,cap} = ctx;
  const {agents} = await get('/api/agents');
  const {live_enabled:live,replay_enabled:replay} = cap.swarm;
  let status, message;
  if (live) {
    try { status = await get('/api/agents/status'); }
    catch (e) {
      if (signal.aborted || e.code==='AUTH_REQUIRED') throw e;
      message='业务快照暂不可用 · '+e.message;
    }
  }
  if (!agents.length) { root.innerHTML=empty('服务端未提供角色'); return; }
  root.className='t-host';
  function render(at) {
    const selected=agents[at];
    const playing = replay ? teamButton('replay',icon('tpPlay')+'样例回放','small solid') : '';
    const nodes=agents.map((a,i)=>{
      const running=status?.agents.find(s=>s.id===a.id)?.running_sessions;
      return teamButton('node:'+i,`<span class="t-num">0${i+1}</span><span class="t-node-state">${running==null?'角色':running+' 运行中'}</span>
        ${orb(i)}<b>${esc(a.name)}</b><span class="t-stage-sub">${esc(a.id)}</span>`,'t-node '+(i===at?'active':''),
        `style="--tc:${styles[i%styles.length].c}" aria-pressed="${i===at}"`);
    }).join('<div class="t-wire" aria-hidden="true"><i></i></div>');
    const actions=status?.pending_items.filter(i=>sessionID.test(i.session_id)).map(i=>
      link('/swarm.html?mode=live&session='+i.session_id,i.label+' · '+i.incident_id)).join('');
    root.innerHTML=`<div class="t-shell"><aside class="t-side"><div class="t-brand"><i>06</i>智能体协同</div>
      <nav>${teamButton('desk',icon('nodes')+'协作工作台','t-nav on')}
      ${teamButton('orders',icon('file')+'工单闭环','t-nav')}${teamButton('knowledge',icon('tpBook')+'知识中心','t-nav')}</nav>
      <div class="t-line">服务端角色</div><div class="t-templates">
      ${agents.map((a,i)=>teamButton('node:'+i,icon(styles[i%styles.length].ic)+esc(a.name),'t-nav '+(i===at?'chosen':''))).join('')}</div>
      <div class="t-foot"><span>${live?'Live 已启用':'Live 已关闭'}</span></div></aside>
      <div class="t-stage"><div class="t-titlebar"><div><h1>协作工作台 ${pill(live?'Live 已启用':'Live 已关闭',live?'ok':'gold')}</h1>
      <p>角色与职责来自当前服务。样例回放与任务记录独立。</p></div>
      <div class="t-actions">${teamButton('risk',icon('fxPin')+'查看异常')}${teamButton('reload',icon('ixrefresh')+'刷新')}</div></div>
      <div class="t-board"><section class="t-card t-graph">${teamHead('tpLink','协作流程',playing)}
      <div class="t-pipe"><div class="t-nodes">${nodes}</div><div class="t-bus"><i></i><i></i><i></i></div>
      ${teamButton('knowledge',icon('tpBook')+'<b>共享行业知识库</b><span>工程资料　经验</span><strong>检索</strong>'+icon('fxArrow'),'t-busbar')}</div></section>
      <section class="t-card t-output">${teamHead('tpUser',esc(selected.name)+' · 角色职责',esc(selected.id))}
      <div class="t-output-scroll"><p>${esc(selected.duty)}</p><div class="t-steps">
      ${[['输入',selected.inputs],['输出',selected.outputs]].map(([name,keys],i)=>
        `<div><i>${i+1}</i><b>${name}</b><span>${esc(keys.join(' · '))}</span></div>`).join('')}</div></div></section>
      <section class="t-card t-trace">${teamHead('dcClock','运行明细')}
      <div class="t-trace-body">${status?`<p>${stamp(status.as_of)}</p><b>会话 ${status.total_sessions}　待人工处理 ${status.human_pending_count}</b>
        ${actions || '<p>没有待处理的会话</p>'}${status.pending_truncated?'<small>仅展示最近一批待办</small>':''}` :
        `<p>${esc(message || '当前服务已关闭 Live，会话与模型运行记录不可用。')}</p>`}
        ${replay?'<p>样例回放使用演练记录，不会写入本次任务、工单或知识库。</p>'+playing:''}
      </div></section></div></div></div>`;
  }
  listen(root,'click','[data-ta]',el=>{
    const [cmd,key]=el.dataset.ta.split(':');
    if (cmd==='node') render(+key);
    else if (cmd==='desk') render(0);
    else if (cmd==='reload') ctx.refresh();
    else if (cmd==='replay'&&replay) location.assign('/swarm.html?mode=replay');
    else if (['knowledge','orders','risk'].includes(cmd)) ctx.go('#'+cmd);
  },signal);
  render(0);
}

const deviceButton = (key,label,style='',attrs='') =>
  `<button type="button" data-la="${key}" class="l-btn ${style}" ${attrs}>${label}</button>`;
const deviceHead = (glyph,name,tools='')=>
  `<div class="l-head"><h2>${icon(glyph)}${name}</h2>${tools}</div>`;
const availability = d => d.hold?'已暂停':d.available?'可用':'不可用';
const translated = (map, key) => Object.hasOwn(map,key) ? map[key] : key;
const reading = d => d.reported?.indicator ? translated(labels.indicators,d.reported.indicator) :
  d.reported ? JSON.stringify(d.reported) : '尚无回读';
const operation = state => esc(translated(labels.states,state));
const review = {pending:'待核查',recorded:'已登记',not_required:'无需核查'};

export async function command(ctx) {
  const {root,get,signal} = ctx;
  root.className='l-host';
  let registry;
  try { registry=await get('/api/devices'); }
  catch (e) {
    if (e.code!=='NOT_FOUND') throw e;
    root.innerHTML=empty('演练设备未启用','当前服务未开启设备模拟。6 号逃生灯、7 号报警器独立演示。',link('#region','返回综合态势'));
    return;
  }
  const {devices}=registry;
  let selected=devices[0], filter=0, rows=[], ticket=0;
  function selectDevice() {
    const list=devices.filter(d=>!filter || (filter===1)===(d.available&&!d.hold));
    if (!list.includes(selected)) selected=list[0];
    const d=selected;
    root.innerHTML=`<div class="l-shell"><div class="l-title"><div class="l-row"><i>07</i><h1>联动指挥</h1>
      <span class="l-location">${icon('lPin')}设备注册 · 只读</span></div>
      <div class="l-row">${deviceButton('refresh',icon('ixrefresh')+'刷新')+deviceButton('export',icon('ixdown')+'导出日志','','disabled')}</div></div>
      <div class="l-stage"><aside class="l-card l-queue">${deviceHead('lList','注册设备','<small>只读</small>')}
      <div class="l-tabs">${['全部 '+devices.length,'可用','暂停 / 不可用'].map((t,i)=>deviceButton('filter:'+i,t,'tab '+(filter===i?'on':''))).join('')}</div>
      <div class="l-event-list">${list.map((v,i)=>deviceButton('pick:'+devices.indexOf(v),
        `<span class="l-line"><strong>${esc(v.device_id)}</strong><time>v${v.revision}</time></span>
          <b>${icon('lSignal')}${esc(v.asset_id)}</b><small>${esc(v.capability.action)}</small>
          <span class="l-event-tags">${pill(availability(v),v.available&&!v.hold?'ok':'gold')}</span>`,
        'l-event '+(v===d?'chosen':''),`data-device="${esc(v.device_id)}" aria-pressed="${v===d}"`)).join('')||empty('暂无匹配的设备')}</div></aside>
      <div class="l-center"><section class="l-card l-flow-card">${deviceHead('lSignal','设备状态',d?pill(d.provenance==='simulation'?'模拟设备':d.provenance,'gold'):'')}
        ${d?`<div class="l-flow"><div class="rw-device"><span>${icon('lLight')}</span><h2>${esc(d.device_id)}</h2>
        <p>${esc(d.asset_id)} · ${esc(d.catalog_version)} · 注册版本 ${d.registration_revision}</p>
        <div>${pill(availability(d),'sky')}${pill('回读 · '+reading(d))}</div></div>
        ${d.provenance==='simulation' && Object.hasOwn(labels.scenarios,d.device_id) ?
          '<p>演练场景　'+esc(labels.scenarios[d.device_id])+'</p>' : ''}
        <p>能力　${d.capability.action==='set_indicator'?'指示灯设置':esc(d.capability.action)}　·　${d.capability.requires_authorization?'要求人工授权':'请核对权限'}</p>
        <p>最近请求　${esc(d.outstanding||'无待处理请求')}</p></div>`:empty('请选择设备')}</section>
        <section class="l-card">${deviceHead('lTime','操作历史','<small>所选设备 · 最近 100 条</small>')}
          <div class="l-sidebody" id="l-history" role="status">${d?'正在读取…':'暂无记录'}</div></section></div>
      <aside class="l-card l-side">${deviceHead('lDoc','核验说明')}
        <div class="l-sidebody"><section class="l-block"><h3>${icon('lLight')}6 号逃生灯</h3><p>现场独立演示，没有系统控制回执。</p></section>
        <section class="l-block"><h3>${icon('lAlarm')}7 号报警器</h3><p>现场独立演示，没有系统控制回执。</p></section>
        <section class="l-block"><h3>${icon('wave')}机载读数</h3><div data-readings></div></section></div></aside>
      </div></div>`;
    ctx.live.paint();
    rows=[];
    const pending=++ticket;
    if (d) ctx.run(async ()=>{
      const dest=byId('l-history');
      try {
        const history=await get('/api/device-operations?limit=100&device_id='+encodeURIComponent(d.device_id));
        if (pending!==ticket) return;
        rows=history.operations;
        dest.innerHTML=rows.map((op,i)=>deviceButton('log:'+i,esc(op.operation_id)+'　'+operation(op.state),'link',`data-operation="${esc(op.operation_id)}"`)).join('') ||
          noneRegistered();
        root.querySelector('[data-la=export]').disabled=!rows.length;
      } catch(e) {
        if (pending!==ticket) return;
        dest.textContent='操作历史读取失败';
        throw e;
      }
    });
  }
  listen(root,'click','[data-la]',el=>ctx.run(async()=>{
    const [cmd,k]=el.dataset.la.split(':');
    if (cmd==='refresh') return ctx.refresh();
    if (cmd==='export') return saveFile('device-operations.json',JSON.stringify(rows,null,2));
    if (cmd==='log') {
      const key=rows[k].operation_id;
      const history=await get('/api/device-operations/'+encodeURIComponent(key));
      if (history.operation_id!==key || history.proposal.device_id!==selected.device_id) throw Error('操作记录与设备不匹配');
      return dialog('操作历史',`<p>${esc(key)} · ${operation(history.state)}</p>
        <p>${esc(history.proposal.device_id)} · 关联事件　${esc(history.proposal.incident_id)}</p>
        ${history.events.map(evt=>`<p>${stamp(evt.at)} · ${esc(evt.actor)} · ${operation(evt.state)}</p>`).join('')}
        <p>人工核查　${esc(translated(review,history.review_status))}</p>`);
    }
    if (cmd==='pick') selected=devices[k];
    if (cmd==='filter') filter=+k;
    selectDevice();
  }),signal);
  selectDevice();
}

function noneRegistered() {
  return '<p class="rw-none">该设备尚无操作记录</p>';
}
