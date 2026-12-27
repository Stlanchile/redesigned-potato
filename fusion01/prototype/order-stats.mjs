// 08 统计只读取工单台账。销号、时限、办理时长分别核验，不用播放进度推断业务状态。
export function orderStats(root,rows,visit,{esc,download,now,session=false,partial=''}){
 const E=v=>esc(String(v??'')),label=v=>String(v??'').trim()||'未登记';
 const fields=session?{site:'点位',type:'工单类型',team:'责任岗位'}:{site:'隧道',type:'工单类型',team:'责任班组'};
 const stages=session?['待审批','待签收','待反馈','待验收','已验收','已拒绝','转复核','阶段待核']:
  ['待受理','处置中','待复检','退回','待销号','已销号','阶段待核'];
 const doneLabel=session?'验收':'销号',doneStage=stages.indexOf('已'+doneLabel);
 const tones=session?['#ffbb71','#6db6ff','#5ee3ff','#c2a7ff','#4eebcc','#ff958b','#9da9c7','#879cb8']:
  ['#f6bc64','#4baaff','#a498ff','#ff8278','#35d9dd','#45dfad','#879cb8'];
 const paths={
  filter:'M3 5h18l-7 8v5l-4 2v-7Z',reset:'M3 12a9 9 0 1 1 2 6M3 5v7h7',
  down:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',arrow:'m9 6 6 6-6 6',cross:'M6 6l12 12m0-12L6 18',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
  list:'M8 4H5v17h14V4h-3M8 3h8v4H8zm0 9h8m-8 4h5',
  done:'M21 12a9 9 0 1 1-9-9q3 0 5 1.5M8 11l4 4 9-10',
  late:'M12 3 2 21h20ZM12 10v4m0 3v.2',
  ring:'M10 3a9 9 0 1 0 11 11H10Zm4 0v7h7a9 9 0 0 0-7-7Z',
  bars:'M3 3v18h18M7 6h9m-9 5h14M7 16h6',timeline:'M4 4v16h17M7 6h5m-3 5h7m-3 5h8',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.2'
 };
 const ic=k=>`<svg class="os-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[k]}"/></svg>`;
 // 所有时间来自同一北京时间字符串，按本地日历字段构造统一刻度，避免受浏览器时区影响。
 const dateText=n=>new Date(n).toISOString().slice(0,19).replace('T',' ');
 function stamp(v){
  if(!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v))return null;
  const n=Date.parse(v.replace(' ','T')+'Z');
  return Number.isFinite(n)&&dateText(n)===v?n:null
 }
 const fmt=(n,full=false)=>{
  if(n==null)return '—';
  const sec=Math.round(n/1000),m=Math.floor(sec/60),h=Math.floor(m/60),d=Math.floor(h/24);
  if(d)return d+'天'+(h%24?h%24+'小时':'')+(full&&m%60?m%60+'分':'');
  if(h)return h+'小时'+(m%60?m%60+'分':'');
  if(m)return m+'分'+(full&&sec%60?sec%60+'秒':'');
  return sec+'秒'
 };
 const percent=(n,total)=>total?Number((n/total*100).toFixed(1))+'%':'—';
 const at=stamp(now);
 const seen=new Set(),orders=[];
 for(const r of rows){
  if(r.id&&seen.has(r.id))continue;
  if(r.id)seen.add(r.id);
  const phase=stages.indexOf(r.stage),done=phase===doneStage,open=phase>=0&&phase<doneStage;
  const created=stamp(r.created),closed=stamp(r.closed),due=stamp(r.due);
  const start=created!=null&&at!=null&&created<=at?created:null;
  const finish=done&&closed!=null&&at!=null&&closed<=at&&(created==null||closed>=created)?closed:null;
  const deadline=due!=null&&(created==null||due>=created)?due:null;
  const to=open?at:finish,age=to!=null&&start!=null?to-start:null;
  const delta=to!=null&&deadline!=null?to-deadline:null;
  const status=session&&!open&&!done?'另行核对':delta==null?'时限待核':done?(delta>0?'逾期':'按期')+doneLabel:delta>0?'逾期 '+fmt(delta):'剩余 '+fmt(-delta);
  orders.push({r,site:label(r.site),type:label(r.type),team:label(r.team),phase:phase<0?stages.length-1:phase,done,open,start,finish,deadline,age,delta,status})
 }
 const domain={};
 for(const k of Object.keys(fields))domain[k]=[...new Set(orders.map(o=>o[k]))].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
 const scope={site:'',type:'',team:''};
 let group='site',bucket='',metric='',mode='both',basis='elapsed',sort='deadline',info=false,shown=[],groups=[];
 const filters={open:'未结工单',late:'逾期未结',done:'已'+doneLabel,time:'有效'+doneLabel+'时长',unknown:'时限待核'};
 const test=(o,k)=>!k||({open:o.open,late:o.open&&o.delta>0,done:o.done,time:o.done&&o.age!=null,unknown:o.open&&o.delta==null})[k]||k==='s'+o.phase;
 function sum(list){
  let open=0,late=0,unknown=0,done=0,time=0,valid=0;
  for(const x of list){
   if(x.open){open++;if(x.delta==null)unknown++;else if(x.delta>0)late++}
   if(x.done){done++;if(x.age!=null){time+=x.age;valid++}}
  }
  const other=list.length-open-done;
  return {n:list.length,open,late,unknown,done,valid,other,onTime:open-late-unknown,average:valid?time/valid:null,
   openText:!session&&other&&!open?'—':open,lateText:open&&open===unknown||!session&&!open&&other?'—':late,rate:other&&!session?'—':percent(done,list.length)}
 }
 const select=(k,desc,values,sel)=>`<select data-os-select="${k}" aria-label="${desc}" title="${E(desc+' · '+(sel||'全部'))}">${values.map(([id,s])=>`<option value="${E(id)}" ${id===sel?'selected':''}>${E(s)}</option>`).join('')}</select>`;
 const button=(k,body,cls='',tip='',active=null,attrs='')=>`<button type="button" data-os="${E(k)}" class="os-btn ${cls}" ${tip?'title="'+E(tip)+'" aria-label="'+E(tip)+'"':''} ${active===null?'':'aria-pressed="'+!!active+'"'} ${attrs}>${body}</button>`;
 const head=(k,title)=>`<h3>${ic(k)}${title}</h3>`;
 const tabs=(prefix,opts,sel)=>`<div class="os-tabs">${Object.entries(opts).map(([k,v])=>button(prefix+k,v,'','',sel===k)).join('')}</div>`;
 function toolbar(){
  const options=Object.keys(fields).map(k=>select(k,fields[k],[['','全部'+fields[k]],...domain[k].map(v=>[v,v])],scope[k])).join('');
  return `<div class="os-toolbar"><div class="os-filter">${ic('filter')}${options}${button('reset',ic('reset')+'重置','os-reset','重置全部筛选')}</div>
   <div class="os-actions"><span>统计至 ${E(now.slice(5))}</span>${button('info',ic('info')+'统计口径','os-minor','查看统计口径',info)}</div></div>
   ${partial?`<aside class="os-guide"><strong>部分来源</strong>${E(partial)}</aside>`:''}
   ${info?`<aside class="os-guide"><strong>统计口径</strong><span>按工单编号去重，时间均为北京时间。点击指标、阶段或分组可筛选下方明细。
   未结工单超时计为逾期。平均时长仅含创建与${doneLabel}时间完整且顺序有效的已${doneLabel}工单。
   ${session?'按服务端已验收版本的登记时间计算。已拒绝和转复核单独列示，验收率的分母为所选范围全部工单。':'未结时长计算至本页统计时刻。'}时间缺失或异常的项目显示待核。</span>${button('close',ic('cross'),'','收起统计口径')}</aside>`:''}`
 }
 function tiles(s){
  const m=[
   ['open','list','未结工单',s.openText,'单',s.other?s.other+(session?' 单拒绝或转复核':' 单阶段待核'):'共 '+s.n+' 单，已'+doneLabel+' '+s.done+' 单','#65baff'],
   ['late','late','逾期未结',s.lateText,'单',s.unknown?s.unknown+' 单时限待核':'未结中占比 '+percent(s.late,s.open),'#ff9c77'],
   ['done','done',doneLabel+'率',s.rate,'',s.n?'已'+doneLabel+' '+s.done+' / '+s.n+' 单':'暂无工单','#49dfbb'],
   ['time','clock','平均办理时长',fmt(s.average),'',s.done?'有效'+doneLabel+' '+s.valid+' / '+s.done+' 单':'暂无已'+doneLabel+'工单','#b6a3ff']
  ];
  return `<div class="os-tiles">${m.map(([key,g,title,value,unit,desc,color])=>button('m-'+key,
   `<span class="os-khead">${ic(g)}${title}</span><strong>${value}${unit&&value!=='—'?'<small>'+unit+'</small>':''}</strong><span class="os-caption">${desc}</span>`,
   'os-tile os-panel',title+' '+value+'，'+desc+'，查看'+filters[key],metric===key,'style="--osc:'+color+'"')).join('')}</div>`
 }
 function donut(list,s){
  const nums=stages.map((_,i)=>list.filter(x=>x.phase===i).length);
  let start=0;
  const arcs=nums.map((count,i)=>{
   if(!count)return '';
   const len=count/s.n*100,gap=len<100?Math.min(0.6,len/6):0,off=start+gap/2;
   start+=len;
   const coord=p=>[80+62*Math.sin(p*Math.PI/50),80-62*Math.cos(p*Math.PI/50)].map(n=>n.toFixed(4)).join(' ');
   const path='M '+coord(off)+' A 62 62 0 '+(len-gap>50?1:0)+' 1 '+coord(off+Math.min(99.9999,len-gap));
   return `<path data-os="a-s${i}" d="${path}" fill="none" stroke="${tones[i]}" stroke-width="${metric==='s'+i?20:15}"><title>${stages[i]} · ${count} 单 · ${percent(count,s.n)}</title></path>`
  }).join('');
  const legend=nums.map((n,i)=>i>=6&&!n?'':button('m-s'+i,`<i class="os-dot" style="background:${tones[i]}"></i><span>${stages[i]}</span><b>${n}</b><small>${percent(n,s.n)}</small>`,
   'os-legend-row',stages[i]+' '+n+' 单，查看明细',metric==='s'+i)).join('');
  return `<section class="os-panel os-donut"><div class="os-title">${head('ring','办理阶段')}<small>单位　单</small></div>
   <div class="os-dist"><div class="os-circle"><svg viewBox="0 0 160 160" aria-hidden="true"><circle cx="80" cy="80" r="62" stroke="#19374e" fill="none" stroke-width="15"/>${arcs}</svg>
   ${button('all',`<strong>${s.n}</strong><span>全部工单</span>`,'os-total','查看当前范围全部工单')}</div>
   <div class="os-legend">${legend}</div></div></section>`
 }
 function compare(list,s){
  const map=new Map;
  for(const o of list){if(!map.has(o[group]))map.set(o[group],[]);map.get(o[group]).push(o)}
  groups=Array.from(map,([v,orders])=>({v,...sum(orders)})).sort((a,b)=>b.open-a.open||b.late-a.late||b.n-a.n);
  const max=Math.max(1,...groups.map(x=>x.n));
  const lines=groups.map((x,i)=>{
   const segs=[x.onTime,x.late,x.done,x.unknown+x.other].map((num,j)=>num?`<i class="os-seg os-seg${j}" style="width:${num/max*100}%"></i>`:'').join('');
   const title=x.v+' · 共 '+x.n+' 单，时限内 '+x.onTime+'，逾期未结 '+x.lateText+'，已'+doneLabel+' '+x.done+'，待核 '+(x.unknown+x.other)+'，平均办理 '+fmt(x.average,true);
   return button('g-'+i,`<span>${E(x.v)}</span><span class="os-stack">${segs}</span><b>${x.openText}</b><b class="${x.late?'os-coral':''}">${x.lateText}</b><b>${fmt(x.average)}</b>`,'os-comp-row',title,bucket===x.v)
  }).join('');
  return `<section class="os-panel os-comparison"><div class="os-title">${head('bars','工单对比')}${tabs('group-',{site:fields.site,type:'类型',team:session?'岗位':'班组'},group)}</div>
   <div class="os-keys">${['未结时限内','逾期未结','已'+doneLabel,s.unknown+s.other?(session?'其他 / 待核':'待核'):''].map((name,i)=>name?`<span><i class="os-seg${i}"></i>${name}</span>`:'').join('')}</div>
   <div class="os-comp-head"><span>${fields[group]}</span><span>工单量</span><span>未结</span><span>逾期</span><span>平均办理</span></div>
   <div class="os-comp-list">${lines||blank('当前范围没有可对比工单')}</div></section>`
 }
 const blank=t=>`<div class="os-blank">${ic('list')}${t}</div>`;

 function detail(){
  const chips=[metric?button('clearMetric',(filters[metric]||stages[+metric.slice(1)])+ic('cross'),'os-chip','取消指标或阶段筛选'):'',bucket?button('clearGroup',E(bucket)+ic('cross'),'os-chip','取消分组筛选'):''].join('');
  const relative=basis==='elapsed';
  const coord=(o,t)=>t==null||relative&&o.start==null?null:relative?t-o.start:t;
  const points=shown.flatMap(o=>[o.start,mode!=='actual'?o.deadline:null,mode!=='plan'?(o.open?at:o.finish):null].map(t=>coord(o,t))).filter(n=>n!=null);
  const min=points.length?Math.min(...points):0,last=points.length?Math.max(...points):0;
  // 用时视图统一从建单时刻起算，日期视图保留工单在同一日历中的位置。
  const unit=last>432000000?86400000:last>21600000?3600000:last>3600000?900000:last>120000?60000:1000;
  const max=relative?Math.ceil(last/(4*unit))*4*unit:last;
  const span=max-min,scale=n=>span?100*(n-min)/span:50;
  const date=q=>!relative?dateText(q).slice(5,span<120000?19:16):unit===3600000?(q/unit)+'小时':fmt(q,true);
  const ticks=relative?[0,25,50,75,100]:[0,50,100];
  const axis=!points.length?'暂无有效时间':!span?date(min):ticks.map(n=>`<span style="left:${n}%">${relative&&!n?'建单':date(min+span*n/100)}</span>`).join('');
  const line=(start,end,c)=>`<i class="os-line ${c}" style="left:${scale(start)}%;width:${Math.max(0,scale(end)-scale(start))}%"></i>`;
  const axisRow=(o,i)=>{
   const r=o.r,on=o.open,actual=on?at:o.finish,timed=mode!=='actual',worked=mode!=='plan',late=o.delta>0;
   const start=coord(o,o.start),due=coord(o,o.deadline),end=coord(o,actual);
   const slot=timed&&start!=null&&due!=null?line(start,due,'os-plan'):'';
   const elapsed=worked&&start!=null&&end!=null?line(start,end,on?'os-running':'os-finished'):'';
   const mark=timed&&due!=null?`<i class="os-mark ${late?'os-red':''}" style="left:${scale(due)}%"></i>`:'';
   const loc=[o.site,r.tube,r.meter!=null&&r.meter!==''?r.meter+' m':''].filter(Boolean).join(' · ');
   const tip=[r.id,r.title,loc,o.team,r.owner,'创建 '+(r.created||'待核'),'时限 '+(r.due||'未登记'),o.done?doneLabel+' '+(r.closed||'待核'):'',o.status,(on?'已历时 ':'办理用时 ')+fmt(o.age,true)].filter(Boolean).join('　');
   const bar=slot+elapsed+mark+(!slot&&!elapsed?'待核时间':'');
   return button('visit-'+i,`<span class="os-name"><b>${E(r.title||o.type)}</b><small>${E(r.id||'无编号')} · ${E(o.team)}</small></span>
    <span class="os-phase" style="--osc:${tones[o.phase]}">${stages[o.phase]}</span>
    <span class="os-path">${bar}</span><span class="os-age ${late?'os-coral':''}"><b>${E(o.status)}</b><small>${on?'已历时 ':o.done?'用时 ':''}${fmt(o.age)}</small></span>${ic('arrow')}`,
    'os-item',tip,null,!r.id?'disabled':'')
  };
  return `<section class="os-panel os-detail" aria-label="工单明细"><div class="os-title os-detail-head">
   <div class="os-chips">${head('timeline','办理时限')}<small aria-live="polite">${shown.length} 单</small>${chips}</div>
   <div class="os-actions">${tabs('mode-',{both:'对照',plan:'计划',actual:'实际'},mode)}
    ${select('sort','明细排序',[['deadline','时限优先'],['new','最新创建'],['age','耗时最长']],sort)}
    ${button('csv',ic('down')+'导出明细','os-minor','下载当前清单 CSV',null,shown.length?'':'disabled')}</div></div>
   <div class="os-codes">
    ${tabs('basis-',{elapsed:'按用时',calendar:'按日期'},basis)}
    ${mode!=='actual'?'<span><i class="os-plan"></i>创建至时限</span>':''}
    ${mode!=='plan'?'<span><i class="os-running"></i>未结至统计时刻</span><span><i class="os-finished"></i>实际'+doneLabel+'</span>':''}
   </div>
   ${shown.length?`<div class="os-time-head"><span>工单 / ${session?'岗位':'班组'}</span><span>阶段</span><span class="os-axis os-${basis}">${axis}</span><span>时限 / 时长</span></div>
   <div class="os-records os-${mode}">${shown.map(axisRow).join('')}</div>`:blank('没有符合条件的工单')+button('reset','清除筛选','os-minor os-again')}
   </section>`
 }
 const fieldSort={deadline:['deadline',1],new:['start',-1],age:['age',-1]};
 function exportRows(){
  const cell=x=>{const v=String(x??'');return '"'+(/^[\s]*[=+\-@]/.test(v)?"'":'')+v.replace(/"/g,'""')+'"'};
  const columns=session?['点位','版本','任务编号','类型','责任岗位','优先级']:['隧道','洞别','里程（米）','类型','责任班组','责任人'];
  const records=[['统计时刻','工单编号','工单名称',...columns,'阶段','创建','办理时限','实际'+doneLabel,'时限状态',doneLabel+'用时（秒）','未结历时（秒）']];
  for(const o of shown){const r=o.r;
   records.push([now,r.id,r.title,r.site,session?r.version:r.tube,session?r.mission_id:r.meter,
    r.type,r.team,session?r.priority:r.owner,stages[o.phase],r.created,r.due,r.closed,o.status,
    o.done&&o.age!=null?o.age/1000:'',o.open&&o.age!=null?o.age/1000:''])
  }
  return download('工单统计明细_'+now.slice(0,10)+'.csv','\ufeff'+records.map(row=>row.map(cell).join(',')).join('\r\n'),'text/csv')
 }
 root.innerHTML='<div class="os-root"></div>';
 const host=root.firstElementChild;
 function draw(focus='',jump=false){
  const groupScroll=focus.startsWith('g-')?host.querySelector('.os-comp-list')?.scrollTop:0;
  const filtered=orders.filter(o=>Object.keys(scope).every(k=>!scope[k]||o[k]===scope[k]));
  const total=sum(filtered);
  shown=filtered.filter(o=>(!bucket||o[group]===bucket)&&test(o,metric));
  const [key,mult]=fieldSort[sort];
  shown.sort((a,b)=>{
   if(sort==='deadline'&&a.open!==b.open)return a.open?-1:1;
   if(a[key]===b[key])return 0;
   if(a[key]==null||b[key]==null)return a[key]==null?1:-1;
   return (sort==='deadline'&&a.done&&b.done?-1:mult)*(a[key]-b[key])
  });
  host.innerHTML=`<div class="os-layout">${toolbar()}${tiles(total)}<div class="os-graphs">${donut(filtered,total)}${compare(filtered,total)}</div>${detail()}</div>`;
  if(focus)host.querySelector(`[data-os="${focus}"],[data-os-select="${focus}"]`)?.focus({preventScroll:true});
  if(groupScroll)host.querySelector('.os-comp-list').scrollTop=groupScroll;
  if(jump){
   const dst=host.querySelector('.os-detail');
   const r=dst.getBoundingClientRect(),clip=root.getBoundingClientRect();
   if(r.top>clip.bottom-115)dst.scrollIntoView({block:'start',inline:'nearest'})
  }
 }
 host.addEventListener('change',ev=>{
  const k=ev.target.dataset.osSelect;if(!k)return;
  if(k==='sort')sort=ev.target.value;
  else{scope[k]=ev.target.value;bucket='';metric=''}
  draw(k)
 });
 host.addEventListener('click',ev=>{
  const el=ev.target.closest('[data-os]');if(!el||el.disabled)return;
  const k=el.dataset.os,[op,v]=k.split('-');
  let focus=k,jump=false;
  switch(op){
   case 'visit':return visit(shown[+v].r.id);
   case 'csv':return exportRows();
   case 'close':case 'info':info=!info;focus='info';break;
   case 'reset':scope.team=scope.site=scope.type='';metric=bucket='';sort='deadline';break;
   case 'all':metric=bucket='';jump=true;break;
   case 'clearGroup':bucket='';focus='group-'+group;break;
   case 'clearMetric':focus='m-'+metric;metric='';break;
   case 'm':case 'a':metric=metric===v?'':v;focus='m-'+v;jump=true;break;
   case 'g':bucket=bucket===groups[+v].v?'':groups[+v].v;jump=true;break;
   case 'mode':mode=v;break;
   case 'basis':basis=v;break;
   case 'group':group=v;bucket='';break;
   default:return
  }
  draw(focus,jump)
 });
 draw()
}
