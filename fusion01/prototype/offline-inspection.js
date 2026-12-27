;(()=>{
// 以等距断面表现任务中的巡检点，里程标注使用任务记录值。
function inspectionRoute(points, active = -1) {
  const stops = points.slice(0,5);
  const count = stops.length;
  const at = i => 459 + (i-(count-1)/2)*Math.min(220,616/Math.max(1,count-1));
  const safe = s => String(s ?? '').replace(/[^\u4e00-\u9fff0-9 A-Za-z+.,·\-~～—]/gu,'').trim();
  const rep = (n,fn) => Array.from({length:n},(_,i)=>fn(i)).join('');
  const defs = `
   <defs>
    <linearGradient id="ir-vault" x2="0" y2="1">
     <stop stop-color="#0f273c"/><stop offset=".28" stop-color="#1e4d6e"/>
     <stop offset=".58" stop-color="#23577c"/><stop offset=".85" stop-color="#123857"/><stop offset="1" stop-color="#0b2238"/>
    </linearGradient>
    <linearGradient id="ir-floor" x2="0" y2="1">
     <stop stop-color="#0b2236"/><stop offset=".47" stop-color="#224761"/><stop offset="1" stop-color="#112e48"/>
    </linearGradient>
    <linearGradient id="ir-face" x1=".2" y1="0" x2=".5" y2="1">
     <stop stop-color="#78bada"/><stop offset=".35" stop-color="#3275a2"/>
     <stop offset=".6" stop-color="#1c537b"/><stop offset="1" stop-color="#133450"/>
    </linearGradient>
    <linearGradient id="ir-shell" x2="0" y2="1">
     <stop stop-color="#538aaf"/><stop offset=".15" stop-color="#254b69"/><stop offset=".35" stop-color="#0f2d49"/>
     <stop offset=".73" stop-color="#0a2035"/><stop offset="1" stop-color="#0a1c34"/>
    </linearGradient>
    <linearGradient id="ir-side" x2="0" y2="1">
     <stop stop-color="#163d63"/><stop offset=".58" stop-color="#0e2944"/><stop offset="1" stop-color="#07182f"/>
    </linearGradient>
    <linearGradient id="ir-fade">
     <stop stop-color="#020e23" stop-opacity=".93"/><stop offset=".13" stop-color="#020e23" stop-opacity=".1"/>
     <stop offset=".86" stop-color="#020e23" stop-opacity=".05"/><stop offset="1" stop-color="#020e23" stop-opacity=".95"/>
    </linearGradient>
    <pattern id="ir-grid" width="52" height="13" patternUnits="userSpaceOnUse" patternTransform="skewX(-63)">
     <path d="M52 0H0V13" fill="none" stroke="#4085a9" stroke-width=".65"/>
    </pattern>
    <radialGradient id="ir-floor-light">
     <stop stop-color="#11dcef" stop-opacity=".2"/><stop offset="1" stop-color="#17a1ea" stop-opacity="0"/>
    </radialGradient>
    <filter id="ir-blur" x="-70%" y="-150%" width="240%" height="400%" color-interpolation-filters="sRGB">
     <feGaussianBlur stdDeviation="3"/>
    </filter>
   </defs>`;
  // 左右端拱圈。拱腹遮挡路面和衬砌，露出中央剖面。
  const portal = x => `<g transform="translate(${x} 0)">
    <path d="M-47 170V144C-47 107 -26 66 0 53Q9 48 18 48H43Q34 48 25 53C-1 66 -22 107 -22 144V170Z" fill="url(#ir-shell)" stroke="#5089ae" stroke-width="1"/>
    <path d="M17 48H43C60 48 72 65 72 96V122H47V96Q47 48 17 48" fill="url(#ir-shell)" stroke="#5189ae"/>
    <path d="M11 55L36 55L54 81L54 122H46V96Q43 67 22 64Z" fill="#0b1d32"/>
    <path d="M69 122V96Q69 51 44 49M69 96H47M65 72H43M56 56H36" stroke="#679cc0" opacity=".55"/>
    <path d="M-44 165V144C-44 107 -23 66 3 53 M-26 165V144C-26 107 -5 66 21 53" stroke="#7fb6d6" opacity=".52"/>
    <path d="M-47 170V144C-47 107 -26 66 0 53S47 59 47 96V122L39 126V100C39 68 21 51 0 62S-39 108 -39 140V166Z" fill="url(#ir-face)" stroke="#6aafd0" stroke-width=".9"/>
    <path d="M-42 165V141C-42 108 -23 72 0 59S42 66 42 99V124" stroke="#5ce5fd" stroke-width="1.5"/>
    <path d="M-47 144H-22M-44 119H-19M-35 94H-10M-21 71H4M-6 56H19" stroke="#193f5d" stroke-width=".9"/>
    <path d="M-42 164V145M42 120V101" stroke="#a8f9ff" stroke-width="2.4" stroke-dasharray="5 4"/>
   </g>`;
  const tunnel = `
   <ellipse cx="457" cy="155" rx="457" ry="45" fill="url(#ir-floor-light)"/>
   <path d="M0 122H920V200H0Z" fill="url(#ir-grid)" opacity=".35"/>
   <path d="M6 169H827L909 126V136L827 179H6Z" fill="url(#ir-side)" stroke="#315d81"/>
   <path d="M827 169V179L909 136V126Z" fill="#0c243a" stroke="#315d81"/>
   <path d="M10 172H825" stroke="#376083" stroke-width=".85"/>
   <path d="M73 58H848L873 99V130H98V99Z" fill="url(#ir-vault)"/>
   ${rep(22,i=>`<path transform="translate(${60+36*i} 0)" d="M12 58Q39 56 39 100V128" stroke-width="${i%3===0?3:1}" stroke="#0a2843" opacity=".7"/>`)}
   ${rep(8,i=>`<path transform="translate(${63+108*i} 0)" d="M12 58Q39 56 39 100V128" stroke="#67a6c9" opacity=".52"/>`)}
   <path d="M80 60H843M96 82H860M97 87H864M98 102H876M98 119H876" stroke="#6daed3" opacity=".45"/>
   <path d="M98 106H875V112H98Z" fill="#386a8a"/>
   <path d="M98 108H875" stroke="#7fd1e1" opacity=".65"/>
   <path d="M98 120H876V126H98Z" fill="#081e32"/>
   <path d="M98 122H876" stroke="#63acc9" stroke-width="2" stroke-dasharray="15 15"/>
   <path d="M70 54H851V59H70Z" fill="#31688b" stroke="#5f98bd"/>
   <path d="M72 57H848" stroke="#144669"/>
   <path d="M83 70H858" stroke="#0e3351" stroke-width="5"/>
   <path d="M85 70H856" stroke="#4abce9" stroke-dasharray="38 34" stroke-width="6" filter="url(#ir-blur)"/>
   <path d="M85 70H856" stroke="#c1f7ff" stroke-dasharray="38 34" stroke-width="2.4"/>
   <path d="M6 169L91 126H909L827 169Z" fill="url(#ir-floor)" stroke="#4c82ac"/>
   <path d="M85 129H900M23 161H842" stroke="#72adcb" stroke-width="1.4"/>
   <path d="M56 145H869" stroke="#c3e2ef" stroke-width="1.4" stroke-dasharray="21 18" opacity=".8"/>
   <path d="M10 166H830" stroke="#132e46" stroke-width="5"/>
   <path d="M10 166H830" stroke="#497ca5" stroke-width="3" stroke-dasharray="18 14"/>
   <path d="M75 58H840V125L795 166H22Z" fill="url(#ir-fade)"/>
   ${portal(837)}${portal(59)}`;
  const end = stops.reduce((v,s,i)=>i===active||s.done?at(i):v,87);
  const line = `
   <path d="M87 137H787" stroke="#0d253b" stroke-width="6"/>
   <path d="M87 137H787" stroke="#5884a1" stroke-width="2" stroke-dasharray="6 6"/>
   ${end>87?`<path d="M87 137H${end}" stroke="#1ad8d8" stroke-width="6" filter="url(#ir-blur)"/>
   <path d="M87 137H${end}" stroke="#5df7e7" stroke-width="2.4"/>`:''}
   ${rep(Math.max(0,count-1),i=>`<path d="M${(at(i)+at(i+1))/2-5} 133l5 4-5 4m7-8 5 4-5 4" stroke="${stops[i+1].done||i+1===active?'#c5fffb':'#7494ad'}" stroke-width="2"/>`)}`;
  const markers = stops.map((s,i)=>{
    const focus = i===active, color = s.alert ? '#ffb854' : focus ? '#97fff7' : s.done ? '#47e2ce' : '#8da9bf';
    const name = safe(s.name), pos = safe(s.pos);
    return `<g data-stop="${i}" transform="translate(${at(i)} 0)" role="button" tabindex="0" aria-label="${name} ${pos}" aria-pressed="${focus}" style="cursor:pointer">
      <rect x="-67" width="134" height="166" fill="transparent"/>
      <g class="ir-halo" opacity="${focus?.97:0}">
       <path d="M-28 131L-4 38H4L28 131Z" fill="${color}" opacity=".17"/>
       <ellipse cx="0" cy="137" rx="28" ry="13" fill="${color}" filter="url(#ir-blur)" opacity=".5"/>
       <ellipse cx="0" cy="137" rx="27" ry="13" stroke="${color}" stroke-width="1.3"/>
      </g>
      <ellipse cx="0" cy="137" rx="18" ry="8.5" fill="#061c35" stroke="${color}" opacity=".85"/>
      <ellipse cx="0" cy="137" rx="10" ry="4.8" fill="${color}"/>
      <path d="M0 50V137" stroke="#05162e" stroke-width="4" opacity=".65"/>
      <path d="M0 50V137" stroke="${color}" stroke-width="${focus?2.6:1.4}" ${s.done||focus?'':'stroke-dasharray="4 4"'}/>
      <circle cy="50" r="3" fill="${color}"/>
      <rect x="-15" y="89" width="30" height="25" rx="5" fill="${focus?color:'#0a2237'}" stroke="${color}" stroke-width="1.4"/>
      <text y="107" font-family="Consolas,monospace" text-anchor="middle" font-size="17" font-weight="700" fill="${focus?'#05192a':color}">${String(i+1).padStart(2,'0')}</text>
      <text y="20" text-anchor="middle" font-weight="600" font-size="17" fill="${s.alert||focus?color:s.done?'#d4ecfa':'#99b2c7'}">${name}</text>
      <text y="40" text-anchor="middle" font-size="15" font-family="Consolas,monospace" fill="${focus?color:'#a3bed4'}">${pos}</text>
     </g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 200" style="width:100%;height:auto;display:block;stroke:none;fill:none;stroke-linecap:round;stroke-linejoin:round;stroke-width:1" aria-label="巡检点位示意">
    <style>[data-stop]:is(:hover,:focus-visible) .ir-halo{opacity:.85}</style>
    ${defs}<g transform="translate(0 7)">${tunnel}${line}${markers}</g></svg>`;
}

function ixExport(t, review, format) {
  const raw = value => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const esc = value => raw(value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
  const show = value => esc(value) || '—';
  const rows = t.rows, alarms = (t.alerts || []).filter(a => a.start);
  const done = rows.filter(r => r.done), problems = rows.filter(r => r.abnormal);
  const crack = done.some(r => r.k === 1) ? t.crack : '';
  const step = a => a.end ? '已复位' : a.clear ? '待复位' : a.scan ? '扫描中' : '已触发';
  const title = [t.site, t.tube, t.title].filter(Boolean).join(' · ');
  const file = ['巡检报告',t.id,t.date,review.status].map(x =>
    raw(x).replace(/[<>:"/\\|?*\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '_').slice(0,48).trim().replace(/[. ]+$/g,'')
  ).join('_');
  function download(data, mime, suffix) {
    const url = URL.createObjectURL(new Blob([data], {type:mime+';charset=utf-8'}));
    const a = document.createElement('a');
    a.href = url;
    a.download = file + '.' + suffix;
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  if (format === 'csv') {
    const fields = ['任务编号','任务名称','所属隧道','洞别','巡检类型','终端编号','日期','开始时间','结束时间','已巡里程(m)','任务状态',
      '巡检场景','巡检项目','点位','采集时间','采集来源','是否完成','巡检结果','是否异常','检测明细','裂缝复核',
      '报警事件','信号来源','触发时间','扫描时间','解除时间','复位时间','报警状态',
      '报告状态','审核人','审核意见','审核时间','归档时间','数据说明'];
    const table = [fields];
    for (const r of rows) {
      const alarm = alarms.find(a => r.k === 4 ? a.kind === 'gas' || /气体|甲烷/.test(a.name)
        : r.k === 6 && (a.kind === 'smoke' || /烟雾/.test(a.name)));
      table.push([t.id,t.title,t.site,t.tube,t.type,t.bot,t.date,t.start,t.end,t.distance,t.status,
        r.scene,r.project,r.pos,r.time,r.source,r.done?'是':'否',r.result,r.abnormal?'是':r.done?'否':'',r.text,r.k===1?crack:'',
        alarm?.name,alarm?.from,alarm?.start,alarm?.scan,alarm?.clear,alarm?.end,alarm?step(alarm):'',
        review.status,review.name,review.note,review.at,review.archived,'离线演示']);
    }
    function quote(v) {
      let s = raw(v).replace(/\r\n?|\n/g,'\r\n');
      // Prevent user-entered names and notes being evaluated as spreadsheet formulas.
      if (/^[\s\u200b]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g,'""') + '"';
    }
    return download('\uFEFF'+table.map(row => row.map(quote).join(',')).join('\r\n')+'\r\n','text/csv','csv');
  }
  const pictures = [];
  if (t.id === 'XL-001') {
    for (const r of done) {
      if (r.k !== 1 && r.k !== 5) continue;
      const url = r.k === 1 ? $('evidence')?.src : window.dashHeatThumb?.();
      const valid = /^data:image\/(?:webp|png|jpeg);base64,[a-z0-9+/]+=*$/i.test(url);
      const caption = r.k === 1 ? '疑似衬砌裂缝' : '红外热像';
      const note = r.k === 1 ? '裂缝复核　'+show(crack) : '最高温 41.6 ℃，温差 12.8 ℃。仅留证。';
      pictures.push('<figure>'+(valid ? '<img src="'+url+'" alt="'+caption+'样例">' : '<p>该项图像未加载</p>')+
        '<figcaption><strong>'+caption+'</strong>　'+show(r.pos)+'　'+show(r.time)+'<small>'+note+'</small></figcaption></figure>');
    }
  }
  const split = !!(alarms.length || pictures.length);
  const meta = pairs => '<div class="meta">'+pairs.map(([name,value]) =>
    '<div><small>'+name+'</small><b>'+show(value)+'</b></div>').join('')+'</div>';
  const brand = '<header><strong>巡联智枢 AI</strong>　隧道智能巡检中台<span>'+show(t.date)+'　/　'+show(t.id)+'</span></header>';
  const foot = '<footer>离线演示　·　数据及图像来自模拟巡检，仅供展演使用。</footer>';
  const audit = '<section><h2>审核与归档</h2>'+meta([['报告状态',review.status],['审核人',review.name],['审核时间',review.at],['归档时间',review.archived]])+
    '<p class="note">审核意见　'+show(review.note)+'</p></section>';
  const checklist = '<h2>巡检明细</h2><table><colgroup><col style="width:25%"><col style="width:21%"><col></colgroup>'+
    '<thead><tr><th>巡检场景 / 项目</th><th>点位 / 采集时间</th><th>巡检结果 / 检测明细</th></tr></thead><tbody>'+
    rows.map(r => '<tr><td><b>'+show(r.scene)+'</b><small>'+show(r.project)+'</small></td>'+
      '<td>'+show(r.pos)+'<small>'+show(r.time)+'<br>'+show(r.source)+'</small></td>'+
      '<td><strong class="'+(r.abnormal?'warn':r.done?'ok':'')+'">'+show(r.result)+'</strong>'+
      (r.text && r.text !== r.result ? '<small>'+esc(r.text)+'</small>' : '')+'</td></tr>').join('')+'</tbody></table>';
  const timeline = !alarms.length ? '' : '<section><h2>报警记录</h2><table class="alarms"><colgroup><col style="width:26%"><col span="5"></colgroup>'+
    '<thead><tr><th>事件 / 来源</th><th>触发</th><th>扫描</th><th>解除</th><th>复位</th><th>状态</th></tr></thead><tbody>'+
    alarms.map(a => '<tr><td><b>'+show(a.name)+'</b><small>'+show(a.from)+'</small></td>'+
      [a.start,a.scan,a.clear,a.end,step(a)].map(x => '<td>'+show(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></section>';
  const photos = pictures.length ? '<section><h2>现场影像</h2><div class="photos">'+pictures.join('')+'</div></section>' : '';
  const css = `
    *{box-sizing:border-box}body{margin:0;background:#edf3f7;color:#17344b;font:14px/1.5 "Microsoft YaHei","PingFang SC",sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
    main{width:min(100%,210mm);margin:0 auto 22px;padding:13mm;background:white;box-shadow:0 4px 28px #0f334b12}
    nav{margin:16px auto;width:min(100%,210mm);text-align:right}button{background:#075e70;color:white;border:0;border-radius:5px;padding:10px 18px;font:inherit;cursor:pointer}
    header{border-bottom:2px solid #166a7d;padding-bottom:11px;color:#526978;font-size:13px}header strong,.ok{color:#006c68}header strong{font-size:17px}
    header span{float:right;margin-top:4px}h1{font-size:23px;line-height:1.35;margin:18px 0 8px}h2{font-size:16px;border-left:4px solid #087f84;padding-left:9px;margin:20px 0 10px;break-after:avoid}
    p{margin:0 0 12px}span.status{color:#0a6979;border:1px solid #99c4ce;border-radius:3px;display:inline-block;padding:1px 8px;margin-right:9px}
    .meta,.metrics,.photos{display:flex;gap:12px}.meta>div,.metrics>div,figure{flex:1;min-width:0}.meta{padding:8px 0}
    .metrics{background:#eff8fa;border-block:1px solid #c5dfe6;margin-top:7px;padding:9px 12px}.metrics b{font-size:19px}
    small{display:block;color:#516979;font-size:12.5px}.warn{color:#a43c22}table{border-collapse:collapse;width:100%;table-layout:fixed}
    td,th{text-align:left;vertical-align:middle;padding:8px 9px;border-bottom:1px solid #d5e1e7}td small{margin-top:3px}th{background:#e8f0f5;color:#345569;font-size:13px}
    tr,figure,.meta,.metrics,section{break-inside:avoid}figure{margin:0;border:1px solid #c8dbe4;padding:8px}img{width:100%;height:180px;display:block;object-fit:contain;background:#111e29}
    figcaption{margin-top:7px;font-size:13px}.note{white-space:pre-wrap;padding:10px 12px;background:#f1f6f9}.alarms td{font-size:13px}
    footer{margin-top:18px;padding-top:9px;border-top:1px solid #aec6d5;color:#536979;font-size:12px}
    @media screen and (max-width:660px){main{padding:15px}.photos,.meta,.metrics{flex-wrap:wrap}.meta>div,.metrics>div{flex-basis:40%}figure{flex-basis:100%}header span{float:none;display:block}td,th{padding:5px 3px}.alarms{table-layout:auto}.alarms td,.alarms th{font-size:11px}}
    @page{size:A4 portrait;margin:13mm 12mm}
    @media print{nav{display:none}body{background:white;font-size:10pt;print-color-adjust:exact;-webkit-print-color-adjust:exact}main{padding:0;box-shadow:none;width:auto;margin:0}main+main{break-before:page}td,th{padding:6px 7px}small{font-size:9pt}h2{margin:15px 0 9px}h1{font-size:16pt}header{padding-bottom:7px}.alarms td{font-size:9pt}}
  `;
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>巡检报告 · '+esc(t.id)+' · '+esc(title)+'</title><style>'+css+'</style></head><body>'+
    '<nav><button type="button" onclick="window.print()">打印或另存为 PDF</button></nav><main>'+brand+
    '<h1>'+esc(t.title)+' · 巡检报告</h1><p><span class="status">'+show(review.status)+'</span>'+show(t.site)+'　'+show(t.tube)+'　/　'+show(t.type)+'</p>'+
    meta([['巡检终端',t.bot],['任务状态',t.status],['开始时间',t.start],['结束时间',t.end]])+
    '<div class="metrics"><div><small>完成项目</small><b>'+done.length+' / '+rows.length+'</b></div><div><small>异常项目</small><b>'+problems.length+' 项</b></div>'+
    '<div><small>机载报警</small><b>'+alarms.length+' 次</b></div><div><small>巡检里程</small><b>'+show(t.distance)+' m</b></div></div>'+
    checklist+(crack && !pictures.length?'<p>裂缝复核　'+esc(crack)+'</p>':'')+
    (split ? foot+'</main><main>'+brand+'<h1>巡检证据与审核记录</h1><p>'+esc(title)+'</p>'+photos+timeline : '')+
    audit+foot+'</main></body></html>';
  return download(html,'text/html','html');
}


// 02 巡检管理。XL-001 引用综合态势演练，其余本地台账独立保存。
const ix=$('ins'),dlg=$('ix-modal'),core=window.sitCore;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0'),dateAt=ms=>new Date(ms+28800000).toISOString().slice(0,10),day=dateAt(demoStart),yesterday=dateAt(demoStart-86400000);
const timeAt=(ms=Date.now())=>new Date(ms+28800000).toISOString().slice(11,19);
const stamp=()=>dateAt(Date.now())+' '+timeAt();
const labels=['巡检总览','巡检计划','任务管理','巡检记录','巡检回放','巡检成果','巡检报告','终端管理'];
const navIcons=['ixdashboard','ixcalendar','ixlist','file','ixplay','layers','ixreport','bot'];

const types=['日常巡检','专项巡检','定期巡检'],sc=core.scenes,projects=['道路通行检测','结构病害检测','仪表及指示灯检测','通行能力检测','气体监测','红外热成像检测','烟雾检测'];
const sources=['通行记录','可见光相机','仪表识别','通行记录','四合一气体','红外热成像','烟雾传感器'];
const sceneIcons=['road','crack','power','ixstairs','wave'],all=[0,1,2,3,4],positions=[42,112,146,158,170],lengths=[175,320,420,680,550];
const bot=l=>'TRON1-'+pad(l+1),locName=l=>tunnels[l],cid=i=>'XL-'+String(i).padStart(3,'0');
const scopeKeys=scope=>projects.map((_,k)=>k).filter(k=>scope.includes(Math.min(k,4)));
const normal=['路面通行正常，通行记录已保存。','已复核衬砌表面，未发现新增病害。','仪表读数正常，运行灯亮，故障灯灭。','检修通道、台阶及坡道通行正常。','四合一气体监测未触发报警。','红外测温记录已保存，未触发报警。','烟雾信号未触发。'];
const getStatus=t=>t.n===scopeKeys(t.scope).length?'已完成':t.start?'进行中':'待执行';
const cacheKey='xunlian-inspection-v2',fresh=()=>({custom:[],plans:[
 {id:'JH-001',title:'五场景巡检',loc:0,type:0,tube:'右洞',scope:all,freq:'每日',at:'08:30',enabled:true},
 {id:'JH-002',title:'配电柜专项排查',date:day,loc:3,type:1,tube:'右洞',scope:[2],freq:'单次',at:'15:30',enabled:true},
 {id:'JH-003',title:'衬砌病害复查',loc:2,type:2,tube:'左洞',scope:[0,1],freq:'每周一',at:'10:00',enabled:true},
 {id:'JH-004',title:'环境与通道巡检',loc:1,type:0,tube:'左洞',scope:[0,3,4],freq:'每日',at:'17:30',enabled:true},
 {id:'JH-005',title:'机电设备例检',loc:4,type:2,tube:'右洞',scope:[2,4],freq:'每月 1 日',at:'09:30',enabled:false}
],reviews:{},seq:13,previous:[],overrides:{},day,base:demoStart,session:null,run:1});
let writable=true;
function readDB(){
 try{
  const d=JSON.parse(localStorage.getItem(cacheKey));
  if(d?.plans&&d.custom&&d.reviews&&d.overrides){
   if(d.day!==day){d.session=null;d.run=1;d.base=demoStart;d.day=day}
   return d;
  }
 }catch{writable=false}
 return fresh()
}
let db=readDB();
function save(){
 try{localStorage.setItem(cacheKey,JSON.stringify(db));writable=true}
 catch{writable=false;note('浏览器限制本地存储，数据仅在当前页面有效，请及时导出报告。')}
}
if(!location.hash)try{history.replaceState({layer:'orders'},'','#orders')}catch{}
const landing=['#inspection','#data','#detect','#risk','#team','#command','#orders','#knowledge'].includes(location.hash);
if(landing&&db.session)core.restore(db.session);
else if(landing)core.receiveAll(true);
else if(db.session)db.run++;
let signature='',recording=landing;
function sync(){
 const json=JSON.stringify(core.snapshot());
 if(signature===json)return;
 if(signature||recording){db.session=JSON.parse(json);save()}
 signature=json
}
function restart(){
 db.run++;recording=true;signature='';
 if(!ix.hidden){selected='XL-001';setTimeout(()=>go(0),0)}
}
const seedSpecs=[
 ['五场景巡检',0,0,'右洞',all],
 ['机电设备专项巡检',3,1,'右洞',[2,4],2,'回路异常','照明回路状态反馈异常，已转入机电复核。'],
 ['衬砌结构定期巡检',2,2,'左洞',[0,1],1,'局部渗水','左侧边墙局部渗水，已提交复核。'],
 ['环境安全巡检',1,0,'右洞',[0,4]],
 ['检修通道专项巡检',4,1,'左洞',[0,3]],
 ['机柜仪表巡检',0,2,'左洞',[2]],
 ['道路通行巡检',3,0,'左洞',[0,3]],
 ['气体与烟雾监测',1,1,'左洞',[4]],
 ['隧道设施例检',4,0,'右洞',[0,2,3,4]],
 ['结构病害复查',2,2,'右洞',[1]],
 ['机柜指示灯复检',3,1,'右洞',[2]],
 ['夜间环境巡检',1,0,'左洞',[0,4]]
];
function seeded(i,old=false){
 const [title,loc,type,tube,scope,issue,issueTag,issueText]=seedSpecs[i],id=old?'LS-'+String(i).padStart(3,'0'):cid(i+1),date=old?yesterday:day;
 const count=scopeKeys(scope).length,hhmm=Number(timeAt(db.base).slice(0,2))*60+Number(timeAt(db.base).slice(3,5)),step=Math.min(28,Math.max(1,Math.floor((hhmm-5)/10)));
 const moment=Math.max(0,hhmm-step*i-5),ms=Date.parse(date+'T00:00:00+08:00')+moment*60000;
 const t={id,title,loc,type,tube,scope,issue,issueTag,issueText,date,uid:date+'_'+id};
 if(i===0)return {...t,uid:t.uid+'_'+db.run,start:core.start,n:core.records.length,plan:core.start,times:core.records.map(r=>r.time),alerts:core.alerts().map(e=>({...e}))};
 if(i>=10&&!old)return {...t,plan:i===10?'17:00':'21:30',start:'',n:0,times:[],...db.overrides[t.uid]};
 const times=Array.from({length:count},(_,j)=>timeAt(ms+Math.min(10,step)*60000*(j+1)/count));
 return {...t,n:count,plan:timeAt(ms),start:timeAt(ms),times}
}
// 历史演示台账与数据中心的近七日趋势共用相同任务。
function dcHistory(){
 const old=[];
 for(let d=1;d<=6;d++){
  const stamp=dateAt(demoStart-d*86400000),hid='LS-'+stamp.slice(5).replace('-','')+'-HJ';
  old.push({...seeded(5,true),date:stamp,id:hid,uid:stamp+'_'+hid,title:'右洞机电与环境例检',tube:'右洞',scope:[2,4],n:4,start:'09:00:00',plan:'09:00:00',times:['09:06:12','09:07:36','09:08:25','09:09:23'],sampleDay:d});
  if(d===1)continue;
  const date=dateAt(demoStart-d*86400000);
  for(const i of [[3,4,6,7,9],[4,5,7],[3,4,5,6,7,8,9],[3,5,6,8],[4,6,7,9]][d-2]){
   const t=seeded(i,true),id='LS-'+date.slice(5).replace('-','')+'-'+pad(i);
   old.push({...t,date,id,uid:date+'_'+id})
  }
 }
 return old
}
function raw(){
 return [seeded(0),...db.custom,...[1,2,3,10,11,4,5,6,7,8,9].map(i=>seeded(i)),...[3,5,7,9].map(i=>seeded(i,true)),...dcHistory()]
}
function prepare(t){
 const isCore=t.id==='XL-001',keys=scopeKeys(t.scope),status=getStatus(t),alerts=t.alerts||[],activeAlert=alerts.find(e=>!e.end);
 const rows=keys.map((k,j)=>{
  const si=Math.min(k,4),done=j<t.n,ev=isCore&&[4,6].includes(k)&&alerts.find(e=>e.kind===(k===4?'gas':'smoke'));
  let result=done?k===5?'已留证':'已完成':j===t.n&&status==='进行中'?'进行中':'待检查';
  let text=done?normal[k]:'尚未收到本项巡检结果。',abnormal=false,source=sources[k];
  let pos=(t.loc?Math.round(lengths[t.loc]*[.15,.42,.67,.82,.93][si]):positions[si])+' m';
  if(isCore&&(done||ev)){
   text=core.records[k]?.result||`${ev.name}，${core.phase(ev)}，等待复位回执。`;
   if(k===1){result='发现疑似裂缝';abnormal=true}
   if(ev){result=k===4?'第一次报警':'第二次报警';abnormal=true;source=ev.from}
  }else if(done&&t.issue===k){
   abnormal=true;result=t.issueTag;text=t.issueText;pos=k===2?'620 m':'206 m';
  }
  return {k,si,scene:pad(si+1)+' '+sc[si],project:projects[k],pos,done,result,text,source,abnormal,time:ev?.start||t.times[j]||'',ev}
 });
 const observed=rows.filter(r=>r.done||r.ev);
 const distance=status==='已完成'?lengths[t.loc]:parseInt(observed.at(-1)?.pos)||0;
 const issueCount=observed.filter(r=>r.abnormal).length;
 return {...t,type:types[t.type],bot:bot(t.loc),site:locName(t.loc),status,rows,alerts,activeAlert,observed,distance,issueCount,end:status==='已完成'?t.times.at(-1):'',crack:isCore&&t.n>=2?states[events[0].stage]:'',pct:Math.round(100*t.n/keys.length)}
}
const tasks=()=>raw().map(prepare);
const totals=()=>{
 const list=raw().filter(t=>t.date===day);
 return {total:list.length,done:list.filter(t=>getStatus(t)==='已完成').length,running:list.filter(t=>getStatus(t)==='进行中').length}
}
const review=t=>db.reviews[t.uid]||{status:t.status!=='已完成'?'阶段报告':t.id.startsWith('LS-')?'已归档':'待审核',name:t.id.startsWith('LS-')?'值班员':''};
const storedReports=()=>Object.values(db.reviews).filter(r=>r.snapshot&&!raw().some(t=>t.uid===r.snapshot.uid)).map(r=>r.snapshot);
const byId=id=>db.reviews[id]?.snapshot||tasks().find(t=>t.id===id||t.uid===id)||storedReports().find(t=>t.uid===id);
let tab=0,selected='XL-001',page=0,query='',filter='',typeFilter='',locFilter='',dateFilter=day,index=-1,playerTimer,modalTask,modalKind,oldFocus;
const nowTask=()=>byId(selected)||byId('XL-001');
const button=(action,label,ico='',kind='',ext='')=>`<button type="button" class="ix-btn ${kind}" data-ix="${action}" ${ext}>${ico?icon(ico):''}${label}</button>`;
const pill=(label,c='')=>`<span class="ix-tag ${c}">${esc(label)}</span>`;
const stateTag=t=>pill(t.status,{'已完成':'ok','进行中':'sky','待执行':'gold'}[t.status]);
const outcome=r=>`<span class="ix-out ${r.abnormal?r.ev?'red':'gold':r.done?r.k===5?'sky':'ok':r.result==='进行中'?'sky':'muted'}">${r.abnormal?icon('ixwarn'):r.done?icon(r.k===5?'shot':'check'):icon('time')}${r.result}</span>`;
const opts=(arr,value)=>arr.map(a=>{let [v,l]=Array.isArray(a)?a:[a,a];return `<option value="${esc(v)}" ${String(value)===String(v)?'selected':''}>${esc(l)}</option>`}).join('');
const select=(label,field,values,val)=>`<select aria-label="${label}" data-field="${field}">${opts([['',label],...values],val)}</select>`;
const siteOpts=tunnels.map((s,i)=>[i,s]),typeOpts=types.map((s,i)=>[i,s]);
const empty=title=>`<div class="ix-empty">${icon('ixfolder')}<strong>${title}</strong>${button('resetfilter','清除筛选','ixrefresh')}</div>`;
const head=(i,title,extra='')=>`<div class="ix-head"><h2>${icon(i)}${title}</h2>${extra}</div>`;
const search=placeholder=>`<label class="ix-search">${icon('ixsearch')}<input id="ix-find" type="search" autocomplete="off" maxlength="60" placeholder="${placeholder}" value="${esc(query)}" aria-label="${placeholder}"></label>`;
const matches=(...vals)=>vals.join(' ').toLowerCase().replace(/\s+/g,'').includes(query.toLowerCase().replace(/\s+/g,''));
const todayOf=t=>t.date===day;
function nav(){
 return `<div class="ix-nav"><strong><i>02</i>巡检管理</strong><nav aria-label="巡检管理功能">${labels.map((l,i)=>`<button data-ix="tab:${i}" ${i===tab?'aria-current="page"':''}>${icon(navIcons[i])}${l}</button>`).join('')}</nav><span>${icon('ixcalendar')}${day.replaceAll('-',' / ')}</span></div>`
}


function emblem(j,pct){
 const c='ixc'+j;
 return `<svg class="ix-emblem" viewBox="0 0 126 100" aria-hidden="true" style="stroke-width:2.4">
 <defs><linearGradient id="${c}" x2=".75" y2="1"><stop stop-color="#fff"/><stop offset=".4" stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity=".21"/></linearGradient>
 <radialGradient id="${c}b"><stop stop-color="currentColor" stop-opacity=".38"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient></defs>
 <ellipse cx="64" cy="74" rx="62" ry="25" stroke="none" fill="url(#${c}b)"/>
 <g stroke-width="1.1"><ellipse cx="64" cy="72" rx="50" ry="17" opacity=".25"/><ellipse cx="64" cy="70" rx="43" ry="14" opacity=".55" stroke-dasharray="5 3"/><path d="M28 76q34 19 73-1" opacity=".75"/></g>
 <g stroke="url(#${c})" fill="currentColor" fill-opacity=".14" style="filter:drop-shadow(0 0 6px currentColor)">
 ${[
 '<g transform="rotate(-8 64 43) skewY(-2)"><rect x="41" y="21" width="46" height="52" rx="5"/><path d="M49 22v-4h29v4M56 26v-8h16v8z" fill="#143c60" fill-opacity="1"/><path d="M49 37l3 3 5-6M63 37h15M49 49l3 3 5-6M63 49h15M49 61l3 3 5-6M63 61h15" fill="none"/></g>',
 `<circle cx="64" cy="43" r="26" stroke-width="6" opacity=".34"/><circle cx="64" cy="43" r="26" pathLength="100" transform="rotate(-90 64 43)" stroke-dasharray="${pct} 100" stroke-width="5.5" fill="none"/><path d="M52 43l8 8 16-17" stroke-width="4" fill="none" stroke="#d5ffff"/>`,
 '<path d="M59 20Q64 11 70 20L97 64Q100 71 91 71H37Q29 71 32 64Z" stroke-width="3"/><path d="M64 34v16m0 9v.5" stroke="#fff4e8" stroke-width="5"/>',
 '<path d="M32 65L44 45 62 51 82 44 96 64 72 73 53 68 32 72zM53 68l9-17M72 73l-1-12"/><path d="M65 60Q45 40 45 31a20 20 0 1 1 40 0Q85 41 65 60z" fill-opacity=".28" stroke-width="3"/><circle cx="65" cy="31" r="7" stroke="#ebfaff"/>'
 ][j]}</g></svg>`
}
function kpis(){
 const list=tasks().filter(todayOf),{total,done,running}=totals(),pct=Math.round(done/total*1000)/10,issues=list.reduce((n,t)=>n+t.issueCount,0),alarms=list.reduce((n,t)=>n+t.alerts.length,0);
 const dist=list.reduce((n,t)=>n+t.distance,0),covered=new Set(list.filter(t=>t.distance>0).map(t=>t.loc)).size;
 return `<div class="ix-kpis">${[
 ['今日任务',total,'项',`进行中 <b>${running}</b>　待执行 <b>${total-done-running}</b>`,'task','blue'],
 ['任务完成率',pct,'% ',`已完成 <b>${done}</b> / ${total} 项`,'done','mint'],
 ['发现异常',issues,'项',`检测异常 <b>${issues-alarms}</b>　机载报警 <b>${alarms}</b>`,'issue','orange'],
 ['巡检里程',(dist/1000).toFixed(2),'km',`已覆盖 <b>${covered}</b> 座隧道`,'record','azure']
 ].map(([title,v,unit,line,a,c],j)=>`<button data-ix="kpi:${a}" class="ix-kpi ${c}"><div><span>${title}</span><strong>${v}<small>${unit}</small></strong><p>${line}</p></div>${emblem(j,pct)}</button>`).join('')}</div>`
}
const angle=icon('ixright');
const groupHead=(label,count,extra)=>head('ixlist',`${label}<span class="ix-num">${count}</span>`,extra);
function pager(count,size){
 const n=Math.ceil(count/size);
 if(!count)return '';
 return `<div class="ix-pages"><span>共 ${count} 条记录</span><div>${button('page:'+(page-1),'','ixleft','',`aria-label="上一页" ${page===0?'disabled':''}`)}
 ${Array.from({length:n},(_,i)=>Math.abs(i-page)<2||i===0||i===n-1?button('page:'+i,i+1,'',page===i?'chosen':''):Math.abs(i-page)===2?'…':'').join('')}
 ${button('page:'+(page+1),'','ixright','',`aria-label="下一页" ${page+1===n?'disabled':''}`)}</div></div>`
}
function filterRow(mode){
 return `<div class="ix-filter">${search('搜索任务名称 / 编号')}${select('全部隧道','loc',siteOpts,locFilter)}
 ${select('全部状态','filter',mode===6?['待审核','已审核','已归档']:mode===3?['进行中','已完成']:['进行中','已完成','待执行'],filter)}
 ${mode!==0?select('全部日期','date',[...new Set(tasks().map(t=>t.date).concat(storedReports().map(t=>t.date)))].sort().reverse().map(d=>[d,d===day?'今天':d===yesterday?'昨天':d]),dateFilter):''}</div>`
}
function taskRow(t,mode){
 let suffix=mode===6?pill(review(t).status,review(t).status==='已归档'?'sky':review(t).status==='已审核'?'ok':'gold'):
 mode===3?`<div class="ix-cell"><b>${t.observed.length} 项记录</b><small>${t.distance} m</small></div>`:
 `<div class="ix-prog"><span class="${t.status==='进行中'?'sky':t.status==='待执行'?'gold':'ok'}">${t.status}<small>${t.pct}%</small></span><i><em style="width:${t.pct}%"></em></i></div>`;
 const id=mode===6?t.uid:t.id;
 return `<button data-ix="select:${id}" class="ix-tr${selected===id?' picked':''}" aria-pressed="${selected===id}">
 <span class="ix-cell"><b title="${esc(t.title)}">${esc(t.title)}</b><small>${t.id} <i></i> ${mode===0||mode===2?t.type:t.date}</small></span>
 <span class="ix-cell"><b>${t.site}</b><small>${mode===0||mode===2?(t.start?t.bot:'计划 '+t.plan.slice(0,5)):t.tube+' · '+t.start.slice(0,5)}</small></span>
 ${suffix}<span class="ix-problems">${t.issueCount?`<b>${t.issueCount}</b>`:'—'}</span>${angle}</button>`
}
function taskPanel(mode){
 const list=(mode===6?[...tasks(),...storedReports()].sort((a,b)=>b.date.localeCompare(a.date)):tasks()).filter(t=> (mode===6?t.status==='已完成':mode===3?t.start:true)
 && (!dateFilter||t.date===dateFilter) && (!filter||filter===(mode===6?review(t).status:t.status))&&(!typeFilter||t.type===typeFilter)
 && (!locFilter||t.loc===+locFilter)&& matches(t.title,t.id,t.bot,t.site,t.type));
 const size=mode===0?6:8;
 page=Math.min(page,Math.max(0,Math.ceil(list.length/size)-1));
 const view=list.slice(page*size,(page+1)*size),t=view.find(t=>selected===(mode===6?t.uid:t.id))||view[0];
 if(t)selected=mode===6?t.uid:t.id;
 const add=mode===0||mode===2?button('new','新建任务','plus','main'):mode===6?'<small>任务完成后自动生成报告</small>':'<small>按任务查阅采集详情</small>';
 return `<div class="ix-grid ${mode===0?'ix-overview':''}"><section class="ix-panel ix-tasks">
 ${groupHead(mode===0?'今日巡检任务':mode===2?'任务管理':mode===3?'巡检记录':'巡检报告',list.length,add)}
 ${mode===2?`<div class="ix-types">${['',...types].map((v,i)=>button('type:'+v,v||'全部任务','',typeFilter===v?'chosen':'')).join('')}</div>`:''}
 ${filterRow(mode)}
 <div class="ix-tr ix-th"><span>${mode===6?'报告 / 任务编号':'任务名称'}</span><span>所属隧道</span><span>${mode===6?'审核状态':mode===3?'采集结果':'执行进度'}</span><span>异常</span><span></span></div>
 ${t?`<div class="ix-tbody" style="--count:${size}">${view.map(r=>taskRow(r,mode)).join('')}</div>`:empty('没有符合条件的任务')}
 ${pager(list.length,size)}</section>
 <section class="ix-panel ix-details" id="ix-detail">${t?detail(mode===6?review(t).snapshot||t:t,mode):'<div class="ix-empty">暂无任务详情</div>'}</section></div>`
}
function stagePath(t){
 return `<div class="ix-flow">${t.scope.map(i=>{
  const rows=t.rows.filter(r=>r.si===i),done=rows.every(r=>r.done),active=rows.some(r=>r.result==='进行中'||(r.ev&&!r.done));
  return `<button class="${done?'is-done':active?'is-live':''}" data-ix="evidence:${rows[0].k}"><span>${icon(sceneIcons[i])}${done?`<i>${icon('check')}</i>`:''}</span>${sc[i]}</button>`
 }).join('')}</div>`
}
function reportTools(t){
 const r=review(t);
 return `${r.status==='待审核'?button('review','审核报告','check','main'):r.status==='已审核'?button('archive','归档','ixbag','main'):''}
 ${button('html','导出报告','ixdown',r.status==='已归档'?'main':'')}${button('csv','导出 CSV','file')}`
}
function actions(t,mode){
 if(mode===6)return reportTools(t);
 if(!t.start)return `${button('edit','编辑任务','ixedit')}${button('dispatch','下发任务','ixsend','main')}`;
 return `${t.status==='进行中'?button(t.id==='XL-001'?'receive':'next',t.id==='XL-001'?'接收演练结果':'模拟回传','ixdown','main'):''}
 ${button('play','巡检回放','ixplay','',t.observed.length?'':'disabled')}${button('result','巡检成果','layers','',t.observed.length?'':'disabled')}${button('report',t.status==='进行中'?'阶段报告':'巡检报告','ixreport',t.status==='已完成'?'main':'')}`
}
function detail(t,mode){
 const activeJobs=(window.orderLinks?.(t)||[]).map(v=>'<div class="ix-sign" style="overflow-wrap:anywhere">'+button('job08:'+v.id,v.id+' · '+v.stage,'file','quiet')+'　'+esc(v.title)+'　'+esc(v.result||v.team)+'</div>').join('');
 const r=review(t),isRecord=mode===3,isReport=mode===6;
 const time=t.start?t.start.slice(0,5)+' – '+(t.end?t.end.slice(0,5):'进行中'):'计划 '+t.plan.slice(0,5);
 return `${head(isReport?'ixreport':'file',`${isReport?'报告详情':isRecord?'记录详情':'任务详情'}<span class="ix-id">${t.id}</span>`,isReport?pill(r.status,r.status==='待审核'?'gold':'ok'):('<div class="dc-ix-link">'+(t.observed.length?button('dataTask','关联数据','layers','quiet'):'')+stateTag(t)+'</div>'))}
 <div class="ix-meta"><div><strong>${esc(t.title)}</strong><span>${t.site} · ${t.tube}</span></div>
 <p><span>${icon('bot')}${t.bot}</span><span>${icon('time')}${mode!==0?t.date+'　':''}${time}</span><span>${icon('route')}${t.distance} m</span></p></div>
 ${isReport?`<div class="ix-sign"><b>${t.n} 项已完成　${t.issueCount} 项异常　${t.alerts.length} 次报警</b><span>${r.name?'审核人　'+esc(r.name)+'　'+esc(r.at||''):'报告由巡检记录自动生成，等待审核。'}</span>${r.note?`<span>审核意见　${esc(r.note)}</span>`:''}${r.archived?`<span>归档时间　${r.archived}</span>`:''}</div>`:stagePath(t)}
 <div class="ix-section"><b>${isRecord?'采集明细':'巡检项目'} <em>${t.n}/${t.rows.length}</em></b><span>异常 <b class="gold">${t.issueCount}</b>　机载报警 <b class="red">${t.alerts.length}</b> 次</span></div>
 <div class="ix-detailTable${isRecord?' records':''}">
 <div class="ix-item ix-th"><span>${isRecord?'时间 / 点位':'巡检场景'}</span><span>巡检项目</span><span>巡检结果</span><span></span></div>
 ${t.rows.map(row=>`<button class="ix-item" data-ix="evidence:${row.k}"><span>${isRecord?`<b>${row.time||'—'}</b><small>${row.pos}</small>`:`<em>${pad(row.si+1)}</em>${sc[row.si]}`}</span><span>${row.project}${isRecord?`<small>${row.source}</small>`:''}</span>${outcome(row)}${angle}</button>`).join('')}</div>
 ${mode!==0?`<div class="ix-extra"><span>${t.type}　${t.tube}入口 → ${lengths[t.loc]} m</span>${t.crack?`<span>裂缝复核　${esc(t.crack)}</span>`:''}</div>`:''}
 ${activeJobs}<div class="ix-tools">${actions(t,mode)}</div>`
}


const dataTable=(headers,rows)=>`<div class="ix-list"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const labelStack=(a,b)=>`<strong>${esc(a)}</strong><small>${esc(b)}</small>`;
function plans(){
 const list=db.plans.filter(p=>(!locFilter||p.loc===+locFilter)&&(!typeFilter||typeFilter===types[p.type])&&matches(p.id,p.title,tunnels[p.loc],p.freq));
 return `<section class="ix-panel ix-large">${groupHead('巡检计划',list.length,button('newplan','新建计划','plus','main'))}
 <div class="ix-filter">${search('搜索计划名称 / 编号')}${select('全部隧道','loc',siteOpts,locFilter)}${select('全部类型','type',types,typeFilter)}</div>
 ${list.length?dataTable(['计划名称','计划类型','所属隧道','巡检内容','执行周期','计划状态','操作'],list.map(p=>[
 labelStack(p.title,p.id),types[p.type],labelStack(tunnels[p.loc],p.tube),labelStack(p.scope.map(i=>sc[i]).join('、'),scopeKeys(p.scope).length+' 个项目'),
 labelStack(p.freq==='单次'&&p.date?p.date:p.freq,p.at),pill(p.enabled?'已启用':'已暂停',p.enabled?'ok':'muted'),
 `<div class="ix-rowbtn">${button('planedit:'+p.id,'编辑')}${button('toggle:'+p.id,p.enabled?'暂停':'启用')}${button('plancreate:'+p.id,'生成任务','plus','',p.enabled?'':'disabled')}</div>`
 ])):empty('没有符合条件的巡检计划')}
 <div class="ix-footer">计划用于生成指定日期的巡检任务。生成后可在任务管理中检查并下发。</div></section>`
}
function terminals(){
 const list=tunnels.map((site,i)=>({site,i})).filter(({site,i})=>(!locFilter||+locFilter===i)&&matches(bot(i),site)&&(!filter||filter===(i===4?'离线':'在线')));
 return `<section class="ix-panel ix-large">${head('bot','终端管理','<small>5 台终端　·　4 台在线</small>')}
 <div class="ix-filter">${search('搜索编号 / 隧道')}${select('全部隧道','loc',siteOpts,locFilter)}${select('全部状态','filter',['在线','离线'],filter)}</div>
 ${list.length?dataTable(['机器人编号','所属隧道','连接状态','最近任务','数据来源','操作'],list.map(({site,i})=>{
 const t=tasks().filter(t=>t.loc===i&&t.start).sort((a,b)=>(b.date+b.start).localeCompare(a.date+a.start))[0];
 return [`<span class="ix-robot">${icon('bot')}${bot(i)}</span>`,site,pill(i===4?'离线':'在线',i===4?'muted':'ok'),
 t?labelStack(t.id,t.title):'—',labelStack('可见光相机、机柜仪表、通行记录',i?'气体、热像、烟雾':'四合一气体、红外热像、ESP32、烟雾'),
 button('terminal:'+i,'关联任务','ixlist')]
 })):empty('未找到终端')}
 <div class="ix-footer">终端状态和数据来源为离线演示。离线终端保留历史记录，无法下发新任务。</div></section>`
}
function form(mode,id){
 const plan=mode.includes('plan')&&mode!=='plancreate',edit=mode==='edit'||mode==='planedit',src=plan||mode==='plancreate'?db.plans.find(p=>p.id===id):edit?raw().find(t=>t.id===selected):null;
 const draft=src?{...src}:{title:'',loc:locFilter||0,type:types.indexOf(typeFilter)===-1?0:types.indexOf(typeFilter),tube:'右洞',scope:[...all],at:timeAt().slice(0,5),freq:'每日'};
 if(mode==='plancreate'&&draft.freq!=='单次'){
  const current=new Date(day+'T00:00:00Z');
  const weekday='日一二三四五六'.indexOf(draft.freq.slice(-1));
  if(draft.freq.startsWith('每周')&&weekday>=0)current.setUTCDate(current.getUTCDate()+(7+weekday-current.getUTCDay())%7);
  if(draft.freq==='每月 1 日'&&current.getUTCDate()!==1)current.setUTCMonth(current.getUTCMonth()+1,1);
  draft.date=current.toISOString().slice(0,10)
 }
 const heading=plan?(edit?'编辑计划':'新建计划'):mode==='plancreate'?'从计划生成任务':edit?'编辑任务':'新建任务';
 showModal(heading,`<form id="ix-form" data-mode="${mode}" data-id="${src?.id||''}">
 <div class="ix-fields">
 <label class="ix-span">${plan?'计划':'任务'}名称<input name="title" value="${esc(draft.title)}" placeholder="请输入${plan?'计划':'任务'}名称" required maxlength="32" pattern=".*\\S.*"></label>
 <label>巡检类型<select name="type">${opts(typeOpts,draft.type)}</select></label>
 <label>所属隧道<select name="loc">${opts(siteOpts,draft.loc)}</select></label>
 <label>巡检方向<select name="tube">${opts(['右洞','左洞'],draft.tube)}</select></label>
 <label>匹配终端<output id="ix-match"></output></label>
 ${plan?`<label>执行周期<select name="freq">${opts(['每日','单次','每周一','每周二','每周三','每周四','每周五','每周六','每周日','每月 1 日'],draft.freq)}</select></label>`:''}
 <label id="ix-date-label">执行日期<input type="date" name="date" value="${draft.date&&draft.date>=day?draft.date:day}" min="${day}" required></label>
 <label>计划时间<input type="time" name="at" required value="${(draft.at||draft.plan).slice(0,5)}"></label>
 <fieldset class="ix-span"><legend>巡检场景</legend>${sc.map((s,i)=>`<label><input type="checkbox" name="scope" value="${i}" ${draft.scope.includes(i)?'checked':''}>${s}</label>`).join('')}</fieldset></div>
 <p id="ix-error" role="alert"></p><div class="ix-tools">${button('cancel','取消')}<button class="ix-btn main">${plan?'保存计划':edit?'保存修改':'创建任务'}</button></div></form>`);
 const form=$('ix-form');
 function adapt(){
  const l=+form.elements.loc.value;
  $('ix-match').textContent=bot(l)+(l===4?' · 离线':' · 在线');
  if(plan){
   const hide=form.elements.freq.value!=='单次';
   $('ix-date-label').hidden=hide;form.elements.date.disabled=hide;
  }
 }
 form.addEventListener('change',e=>{
  if(plan&&e.target.name==='type')form.elements.freq.value=['每日','单次','每周一'][+e.target.value];
  adapt()
 });adapt()
}
function putTask(t){
 const i=db.custom.findIndex(s=>s.id===t.id);
 if(i>=0)db.custom[i]=t;
 else db.overrides[day+'_'+t.id]=t;
 save();window.renderSituation()
}
function submitForm(f){
 const fd=new FormData(f),v=Object.fromEntries(fd),scope=fd.getAll('scope').map(Number),mode=f.dataset.mode,id=f.dataset.id;
 if(!v.title.trim()||!scope.length){$('ix-error').textContent='请填写名称，并至少选择一个巡检场景。';return}
 const values={title:v.title.trim(),loc:+v.loc,type:+v.type,tube:v.tube,scope,date:v.date||''};
 if(mode==='newplan'||mode==='planedit'){
  const p={...values,freq:v.freq,at:v.at},src=db.plans.find(p=>p.id===id);
  if(src)Object.assign(src,p);else db.plans.unshift({...p,id:'JH-'+String(db.plans.length+1).padStart(3,'0'),enabled:true});
  save();dlg.close();go(1);return note('巡检计划已保存')
 }
 let t;
 if(mode==='edit'){
  t=raw().find(t=>t.id===id);
  if(!t||t.start)return;
  Object.assign(t,values,{plan:v.at});putTask(t)
 }else{
  const uid=cid(db.seq++);t={...values,id:uid,uid,plan:v.at,n:0,start:'',times:[],planId:id};
  db.custom.unshift(t);save();window.renderSituation()
 }
 dlg.close();go(2,t.id);note((mode==='edit'?'已更新任务 ':'已创建任务 ')+t.id+'，等待下发')
}
function showModal(title,html){
 dlg.innerHTML=`<div class="ix-head"><h2 id="ix-heading">${title}</h2>${button('cancel','','close','quiet','aria-label="关闭"')}</div><div class="ix-modalBody">${html}</div>`;
 if(!dlg.open)dlg.showModal();dlg.scrollTop=0
}
function confirmBox(title,body,act,label){
 showModal(title,`<p>${body}</p><div class="ix-tools">${button('cancel','取消')}${button(act,label,'','main')}</div>`)
}
function operate(t,a){
 if(a==='receive'){
  confirmBox('接收演练结果',`将为 ${t.id} 补齐剩余 ${7-t.n} 项模拟回执，同步更新综合态势和巡检报告。气体与烟雾分别记录一次报警，红外热像仅留证。此操作不会向终端发送指令。`,'received','接收模拟回执');return
 }
 if(a==='received'&&t.id==='XL-001'){
  dlg.close();core.receiveAll();core.update();render();note('已收到全部 7 项巡检结果，巡检报告已生成');return
 }
 const src=raw().find(s=>s.id===t.id);
 if(a==='dispatch'){
  if(src.loc===4)return showModal('终端离线','<p>TRON1-05 当前离线，请等待终端上线。可在终端管理中查阅连接状态。</p>');
  if(t.date>day)return showModal('尚未到执行日期',`<p>计划执行日期为 ${t.date}，可调整日期后下发。</p>${button('edit','编辑任务','ixedit')}`);
  if(raw().some(s=>s.loc===src.loc&&s.start&&getStatus(s)==='进行中'))return showModal('终端占用',`<p>${t.bot} 正在执行其他任务，请先完成已有任务。</p>${button('terminal:'+t.loc,'查看关联任务','ixlist')}`);
  return confirmBox('下发巡检任务',`将「${esc(t.title)}」下发至 ${t.site} · ${t.bot}，共 ${t.rows.length} 项检查。本次为离线模拟下发。`,'sent','确认下发')
 }
 if(a==='sent'&&!src.start){src.start=timeAt();putTask(src);dlg.close();go(2,t.id);note(t.id+' 已模拟下发，等待结果回传')}
 if(a==='next'&&src.start&&src.n<t.rows.length&&t.id!=='XL-001'){
  const len=src.n+1;
  src.n=len;src.times.push(timeAt());putTask(src);
  if(filter)filter='';
  render();note(len===t.rows.length?'任务已完成，报告已自动生成':`已收到 ${len}/${t.rows.length} 项结果`)
 }
}
function sign(t){
 showModal('审核巡检报告',`<form id="ix-signform"><p>${esc(t.title)}　${t.id}<br>已完成 ${t.n} 项检查，发现 ${t.issueCount} 项异常，机载报警 ${t.alerts.length} 次。</p>
 <div class="ix-fields"><label class="ix-span">审核人<input required name="name" pattern=".*\\S.*" maxlength="18" placeholder="填写审核人姓名"></label>
 <label class="ix-span">审核意见<textarea name="note" required maxlength="180" rows="3" placeholder="记录核对情况和复核意见"></textarea></label></div><p id="ix-error" role="alert"></p>
 <div class="ix-tools">${button('cancel','取消')}<button class="ix-btn main">审核通过</button></div></form>`)
}
function finishReview(t,f){
 const v=Object.fromEntries(new FormData(f));
 if(!v.name.trim()||!v.note.trim()){$('ix-error').textContent='请填写审核人和审核意见。';return}
 db.reviews[t.uid]={status:'已审核',name:v.name.trim(),note:v.note.trim(),at:stamp()};
 save();dlg.close();go(6,t.uid);note('报告已通过审核，可导出或归档')
}
function saveArchive(t){
 const r=review(t);
 if(r.status!=='已审核')return;
 db.reviews[t.uid]={...r,status:'已归档',archived:stamp(),snapshot:JSON.parse(JSON.stringify(t))};
 save();dlg.close();go(6,t.uid);note(writable?'报告已归档至本机浏览器':'已在本页归档，请导出报告留存')
}


function alarmInfo(r){
 return !r.ev?'':`<div class="ix-event">${[['信号触发','start'],['联动响应','scan'],['信号解除','clear'],['确认复位','end']].map(([s,p])=>`<span>${s}<b>${r.ev[p]||'—'}</b></span>`).join('')}</div>`
}
function imageSrc(t,r){
 if(t.id!=='XL-001'||!r.done)return '';
 return r.k===1?$('evidence').src:r.k===5?window.dashHeatThumb():''
}
function evidenceBlock(t,r,compact=false){
 const src=imageSrc(t,r);
 return `<div class="ix-proof${compact?' compact':''}">${src?`<img src="${src}" alt="${r.k===1?'右洞 112 m 疑似裂缝原图':'红外热像留证'}">`:''}
 <div><div class="ix-spread"><b>${r.project}</b>${outcome(r)}</div>
 <p>${esc(r.text)}</p>${r.k===1&&t.crack?`<p>裂缝复核工单　${esc(t.crack)}</p>`:''}
 ${alarmInfo(r)}<small>${t.tube} ${r.pos}　${r.time||'未回传'}　${r.source}</small></div></div>`
}
function evidence(t,k){
 const r=t.rows.find(r=>r.k===k);if(!r)return;
 const src=imageSrc(t,r);
 showModal(`${r.scene} · ${t.id}`,`<div class="ix-spread"><span>${t.site} · ${t.tube}</span><small>${t.date}　${t.bot}</small></div>
 ${evidenceBlock(t,r)}<div class="ix-tools">${src?button('image:'+k,'下载证据','ixdown'):''}
 ${r.time&&tasks().some(s=>s.uid===t.uid)?button('jump:'+k,'定位回放','ixplay','main'):button('cancel','返回任务')}</div>`)
}
function taskChooser(list){
 return `<select id="ix-chooser" aria-label="切换巡检任务" data-field="chosen">${opts(list.map(t=>[t.id,`${t.id}　${t.title} · ${t.site}`]),selected)}</select>`
}
function results(){
 const list=tasks().filter(t=>t.observed.length),t=list.find(t=>t.id===selected)||list[0];
 if(!t)return `<section class="ix-panel">${empty('暂无已采集的巡检成果')}</section>`;
 selected=t.id;
 const rows=t.observed.filter(r=>!filter||(filter==='异常记录'?r.abnormal:filter==='影像证据'?imageSrc(t,r):true));
 const images=t.rows.filter(r=>imageSrc(t,r));
 return `<div class="ix-grid ix-results">
 <section class="ix-panel">${head('layers','巡检成果',taskChooser(list))}
 <div class="ix-meta"><div><strong>${esc(t.title)}</strong><span>${t.id}　${t.site} · ${t.tube}</span></div>
 <p>${t.date}　${t.bot}　已采集 ${t.observed.length} 项　异常 ${t.issueCount} 项　机载报警 ${t.alerts.length} 次</p></div>
 <div class="ix-types">${['','异常记录','影像证据'].map((v,i)=>button('out:'+v,(v||'检测结果')+' '+[t.observed.length,t.issueCount,images.length][i],'',filter===v?'chosen':'')).join('')}</div>
 <div class="ix-resultsList">${rows.map(r=>`<button data-ix="evidence:${r.k}"><span>${icon(sceneIcons[r.si])}</span><div><b>${r.project}</b><p>${esc(r.text)}</p><small>${r.time}　${r.pos}　${r.source}</small></div>${outcome(r)}${angle}</button>`).join('')||'<div class="ix-empty">本次任务没有此类记录</div>'}</div></section>
 <section class="ix-panel ix-summary">${head('shot','证据汇总',button('play','巡检回放','ixplay'))}
 <div class="ix-summaryBody">${images.length?`<div class="ix-pics">${images.map(r=>`<button data-ix="evidence:${r.k}"><img src="${imageSrc(t,r)}" alt="${r.project}"><b>${r.k===1?'裂缝原图':'热像留证'}　${r.pos}</b></button>`).join('')}</div>`:`<p>${t.observed.length} 项采集记录已保存。本任务未附原始影像。</p>`}
 ${t.crack?`<div class="ix-sign"><b>疑似衬砌裂缝 · 右洞 112 m</b><span>图像置信度 91.6%　复核工单 ${esc(t.crack)}</span></div>`:''}
 ${t.observed.filter(r=>r.ev).map(r=>`<div class="ix-sign"><div class="ix-spread"><b>${r.result} · ${r.ev.name}</b>${pill(core.phase(r.ev),r.ev.end?'ok':'gold')}</div>${alarmInfo(r)}</div>`).join('')}
 ${t.id==='XL-001'&&t.n>=6?'<p>热像峰值 41.6 ℃，温差 12.8 ℃，仅留证，不计入报警。</p>':''}</div>
 <div class="ix-tools">${button('dataTask','关联数据','layers')}${button('csv','导出明细','ixdown')}${button('report',t.status==='已完成'?'查看报告':'阶段报告','ixreport','main')}</div></section></div>`
}
function playback(){
 const list=tasks().filter(t=>t.observed.length),t=list.find(t=>t.id===selected)||list[0];
 if(!t)return `<section class="ix-panel">${empty('暂无可回放的任务')}</section>`;
 selected=t.id;
 if(index<0||index>=t.observed.length)index=Math.max(0,t.observed.findIndex(r=>r.abnormal));
 return `<div class="ix-grid ix-play">
 <section class="ix-panel ix-viewer">${head('route','巡检回放',taskChooser(list))}
 <div class="ix-spread ix-routeinfo"><b>${t.site} · ${t.tube}　${t.bot}</b><small>${t.date}　${t.start} – ${t.end||'进行中'}　${t.distance} m</small></div>
 <div class="ix-route" id="ix-route"></div>
 <div class="ix-transport">${button('prev','','ixleft','','aria-label="上一个事件"')}${button('auto','顺序回放','play','main','id="ix-auto"')}${button('nextstop','','ixright','','aria-label="下一个事件"')}
 <input id="ix-seek" type="range" min="0" max="${t.observed.length-1}" value="${index}" step="1" aria-label="回放事件序号"><small id="ix-progress"></small></div>
 <div id="ix-frame"></div>
 </section>
 <section class="ix-panel ix-timeline">${head('time','关键事件',`<small>共 ${t.observed.length} 项</small>`)}
 <div class="ix-ticks">${t.observed.map((r,i)=>`<button data-ix="seek:${i}" class="${r.abnormal?'issue':''}"><i></i><div><small>${r.time}　${r.pos}</small><b>${r.project}</b></div>${outcome(r)}</button>`).join('')}</div>
 <div class="ix-tools">${button('result','巡检成果','layers')}${button('report','巡检报告','ixreport','main')}</div>
 </section></div>`
}
function stopPlay(){
 clearInterval(playerTimer);playerTimer=null;
 if($('ix-auto'))$('ix-auto').innerHTML=icon('play')+'顺序回放';
 $('ix-video')?.pause()
}
function seek(next){
 const t=nowTask();index=clamp(next,0,t.observed.length-1);
 const r=t.observed[index],points=t.scope.map(i=>{
  const rows=t.rows.filter(s=>s.si===i);
  return {name:sc[i],pos:rows[0].pos,done:i<=r.si&&rows.some(s=>s.time),alert:rows.some(s=>s.abnormal)}
 });
 $('ix-route').innerHTML=inspectionRoute(points,t.scope.indexOf(r.si));
 ix.querySelectorAll('.ix-ticks button').forEach((b,i)=>b.classList.toggle('active',i===index));
 $('ix-progress').textContent=`${index+1} / ${t.observed.length}`;$('ix-seek').value=index;
 const el=$('ix-frame'),video=t.id==='XL-001'&&r.k===1;
 el.innerHTML=video?`<div class="ix-film"><div><video id="ix-video" controls muted playsinline preload="auto"></video><div class="ix-spread"><span>右洞 102–126 m · 录像片段</span><b id="ix-meter">112.0 m</b></div></div>
 <div><b>${r.project}</b>${outcome(r)}<p>${esc(r.text)}</p>${button('crackpos','定位 112 m','ixloc')}${button('evidence:1','查看原图','shot')}</div></div>`:
 `<div class="ix-still">${evidenceBlock(t,r,true)}<p>${imageSrc(t,r)?'热像留证 · 温度矩阵样例':'点位回执回放 · 此点位未附录像'}</p></div>`;
 if(video){
  const v=$('ix-video');v.poster=savedCover;
  v.onloadedmetadata=()=>{v.currentTime=v.duration*10/24};
  v.ontimeupdate=()=>{if(v.duration&&$('ix-meter'))$('ix-meter').textContent=(102+24*v.currentTime/v.duration).toFixed(1)+' m'};
  v.onplay=()=>{if(playerTimer){clearInterval(playerTimer);playerTimer=null;$('ix-auto').innerHTML=icon('play')+'顺序回放'}};
  v.src=savedVideo;v.load()
 }
}
function autoPlay(){
 if(playerTimer){stopPlay();return}
 $('ix-video')?.pause();
 const n=nowTask().observed.length;
 if(index===n-1)seek(0);
 $('ix-auto').innerHTML=icon('pause')+'暂停回放';
 playerTimer=setInterval(()=>{if(index+1>=n)stopPlay();else seek(index+1)},3000)
}


function render(){
 stopPlay();
 const active=document.activeElement?.id==='ix-find',at=active?$('ix-find').selectionStart:0;
 const content=[()=>kpis()+taskPanel(0),plans,()=>taskPanel(2),()=>taskPanel(3),playback,results,()=>taskPanel(6),terminals][tab]();
 ix.innerHTML=nav()+`<div class="ix-main ${tab===0?'ix-home':''}">${content}</div>`;
 if(tab===4&&$('ix-frame'))seek(index);
 if(active&&$('ix-find')){$('ix-find').focus({preventScroll:true});$('ix-find').setSelectionRange(at,at)}
 const cur=ix.querySelector('nav [aria-current]');
 if(cur&&cur.parentElement.scrollWidth>cur.parentElement.clientWidth)cur.parentElement.scrollLeft=cur.offsetLeft-cur.parentElement.offsetLeft-(cur.parentElement.clientWidth-cur.offsetWidth)/2;
}
function go(to,id,extra={}){
 if(dlg.open)dlg.close();
 const keep=id||selected;
 tab=to;query=filter=locFilter=typeFilter='';page=0;index=-1;
 dateFilter=tab===0?day:'';
 const t=byId(keep)||byId('XL-001');
 selected=tab===6?t.uid:t.id;
 if(extra.status)filter=extra.status;
 if(extra.today)dateFilter=day;
 if(extra.loc!==undefined)locFilter=String(extra.loc);
 if(extra.idx!==undefined)index=extra.idx;
 if([0,2,3,6].includes(to)&&!filter&&!locFilter){
  const list=(to===6?[...tasks(),...storedReports()]:tasks()).filter(t=>(to===6?t.status==='已完成':to===3?t.start:true)&&(!dateFilter||t.date===dateFilter));
  page=Math.max(0,Math.floor(list.findIndex(v=>v.uid===t.uid)/(to===0?6:8)))
 }
 render();ix.scrollTop=0
}
function jumpDetail(){
 if(innerWidth<=970&&$('ix-detail'))$('ix-detail').scrollIntoView({behavior:reduce?'instant':'smooth',block:'start'})
}
function act(action){
 const [a,v]=action.split(':'),t=nowTask();
 switch(a){
 case 'tab':return go(+v);
 case 'select':selected=v;render();jumpDetail();return;
 case 'type':typeFilter=v;page=0;return render();
 case 'page':page=+v;return render();
 case 'out':filter=v;return render();
 case 'resetfilter':return go(tab);
 case 'kpi':
  if(v==='issue'){
   const issues=tasks().filter(t=>todayOf(t)&&t.issueCount);
   showModal('今日异常明细',`<div class="ix-resultsList">${issues.flatMap(t=>t.observed.filter(r=>r.abnormal).map(r=>`<button data-ix="issue:${t.id}">${icon('ixwarn')}<div><b>${t.id} · ${r.project}</b><small>${t.site}　${r.pos}</small></div>${outcome(r)}${angle}</button>`)).join('')||'今日暂无异常'}</div>`);return
  }
  return go(v==='record'?3:2,t.id,{today:true,status:v==='done'?'已完成':''});
 case 'issue':go(5,v);filter='异常记录';return render();
 case 'newplan':case 'planedit':case 'plancreate':case 'edit':case 'new':return form(a,v);
 case 'toggle':{
  const p=db.plans.find(p=>p.id===v);p.enabled=!p.enabled;save();render();return note('计划已'+(p.enabled?'启用':'暂停'))
 }
 case 'dispatch':case 'sent':case 'receive':case 'received':case 'next':return operate(t,a);
 case 'terminal':return go(2,null,{loc:v});
 case 'cancel':dlg.close();return;
 case 'evidence':stopPlay();return evidence(t,+v);
 case 'image':{
  const link=document.createElement('a');link.href=imageSrc(t,t.rows.find(r=>r.k===+v));link.download=t.id+(v==='1'?'_112m_疑似裂缝.webp':'_热像.png');link.click();return
 }
 case 'job08':if(dlg.open)dlg.close();return window.dataCenter.open('orders',true,v);
 case 'dataTask':if(dlg.open)dlg.close();window.dataCenter.open('data',true,t.id);return;
 case 'result':return go(5,t.id);
 case 'report':
  if(!t.end){showModal('阶段报告 · '+t.id,`<p>${esc(t.title)}　${t.site} · ${t.tube}<br>已完成 ${t.n}/${t.rows.length} 项，异常 ${t.issueCount} 项，机载报警 ${t.alerts.length} 次。任务完成后可在巡检报告中审核与归档。</p>${t.observed.map(r=>`<div class="ix-spread ix-line">${r.project}${outcome(r)}</div>`).join('')}<div class="ix-tools">${reportTools(t)}</div>`);return}
  go(6,t.uid);jumpDetail();return;
 case 'review':return sign(t);
 case 'archive':return confirmBox('归档巡检报告',`${t.id} 已通过审核。归档后可在「巡检报告」筛选已归档报告，查看或导出。`,'archived','确认归档');
 case 'archived':return saveArchive(t);
 case 'html':case 'csv':return ixExport(t,review(t),a);
 case 'play':return go(4,t.id);
 case 'jump':if(!tasks().some(s=>s.uid===t.uid)){note('本轮演练已归档，请在已导出的报告中查看证据。');dlg.close();return}return go(4,t.id,{idx:t.observed.findIndex(r=>r.k===+v)});
 case 'prev':case 'nextstop':case 'seek':stopPlay();return seek(a==='prev'?index-1:a==='nextstop'?index+1:+v);
 case 'auto':return autoPlay();
 case 'crackpos':{
  const vid=$('ix-video');vid.pause();if(vid.duration)vid.currentTime=vid.duration*10/24;return
 }
 case 'return':close();return;
 case 'backregion':case 'backscene':close();window.situationGo(a==='backregion'?'region':'scene');return;
 case 'resetdemo':dlg.close();confirmBox('重置本轮演练','恢复 XL-001 的四项预置回执，清除两次机载报警并重置综合态势。其他任务及已归档报告保留。','doReset','确认重置');return;
 case 'doReset':dlg.close();priorDemo();$('dBody').querySelector('[data-op="reset"]').click();return;
 case 'tohome':go(0,'XL-001');return;
 }
}
function click(e){
 const b=e.target.closest('[data-ix]');
 if(b&&!b.disabled){act(b.dataset.ix);return}
 const point=e.target.closest('[data-stop]');
 if(point){
  const t=nowTask(),i=t.observed.findIndex(r=>r.si===t.scope[+point.dataset.stop]);
  if(i>=0){stopPlay();seek(i)}else note('该点位尚无采集回执')
 }
}
ix.addEventListener('click',click);dlg.addEventListener('click',click);
ix.addEventListener('keydown',e=>{if(e.target.hasAttribute('data-stop')&&['Enter',' '].includes(e.key)){e.preventDefault();click(e)}});
ix.addEventListener('compositionend',e=>{if(e.target.id==='ix-find'){query=e.target.value;page=0;render()}});
ix.addEventListener('input',e=>{
 if(e.target.id==='ix-find'&&!e.isComposing){query=e.target.value;page=0;render()}
 if(e.target.id==='ix-seek'){stopPlay();seek(+e.target.value)}
});
ix.addEventListener('change',e=>{
 const v=e.target.value;
 switch(e.target.dataset.field){
  case 'loc':locFilter=v;break;case 'filter':filter=v;break;case 'date':dateFilter=v;break;case 'type':typeFilter=v;break;
  case 'chosen':selected=v;index=-1;break;default:return
 }
 page=0;render()
});
dlg.addEventListener('submit',e=>{e.preventDefault();if(e.target.id==='ix-form')submitForm(e.target);else if(e.target.id==='ix-signform')finishReview(nowTask(),e.target)});
function open(push=true){
 if(!ix.hidden){go(0,'XL-001');return}
 closeAside();media.pause();spin=playing=false;stopCut();pure=false;$('app').classList.remove('pure');if(focused)cleanMode(false);
 if(push&&location.hash!=='#inspection')try{
  if(!location.hash&&in3)history.replaceState(history.state,'','#xrx1');
  history.pushState({layer:'inspection'},'','#inspection')
 }catch{}
 recording=true;db.session=JSON.parse(JSON.stringify(core.snapshot()));save();
 for(const n of $('app').children)if(!['HEADER','DIALOG'].includes(n.tagName)&&n!==ix&&n.id!=='toast'&&!n.inert){n.setAttribute('data-ix-rest','');n.inert=true}
 $('app').classList.add('ins-open');ix.hidden=false;document.querySelector('.sv-directory').setAttribute('aria-label','返回综合态势');document.querySelector('.sv-directory').title='返回综合态势';document.querySelector('.sv-directory').innerHTML=icon('ixleft')+'综合态势';
 go(0,'XL-001')
}
function close(replace=true){
 if(dlg.open)dlg.close();
 stopPlay();ix.hidden=true;document.querySelector('.sv-directory').setAttribute('aria-label','专业模块');document.querySelector('.sv-directory').title='专业模块';document.querySelector('.sv-directory').innerHTML=icon('layers')+'专业模块';ix.innerHTML='';
 for(const n of Q('[data-ix-rest]')){n.inert=false;n.removeAttribute('data-ix-rest')}
 $('app').classList.remove('ins-open');
 if(replace)try{history.replaceState(null,'',in3?'#xrx1':'#region')}catch{}
 repaint()
}
window.inspection={open,close,visible:()=>!ix.hidden,totals,sync,restart,tasks,focusTask(id){go(2,id);jumpDetail()},remember(){recording=true;db.session=JSON.parse(JSON.stringify(core.snapshot()));save()}};
const priorDemo=$('demo').onclick;
$('demo').onclick=()=>{
 if(ix.hidden)return priorDemo();
 showModal('巡检管理 · 演示数据',`<p>本页使用离线样例。下发任务和回传结果均为模拟操作，未连接机器人。</p><p>任务完成率按今天已完成任务数计算，里程合计已巡路段。异常包括检测异常和机载报警，热像留证单独记录。</p><p>${writable?'计划、任务和审核归档保存在本机浏览器，重要报告请另行导出。':'本机限制存储，请在关闭页面前导出报告。'}重置演练只恢复 XL-001 的四项预置回执，保留其他任务与已归档报告。</p><div class="ix-tools">${button('cancel','返回')}${button('resetdemo','重置演练','ixrefresh')}</div>`)
}



})();
