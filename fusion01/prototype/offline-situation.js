;
;(() => {
  'use strict';
  const tabs = {gas:'四合一气体',station:'环境站',smoke:'烟雾与 ESP32',heat:'红外热像',cabinet:'机柜'};
  const gases = [['氧气','20.9','%VOL','O₂'],['甲烷','0','%LEL','CH₄'],['一氧化碳','2.1','ppm','CO'],['硫化氢','0','ppm','H₂S']];
  const fixed = [['温度','23.6','℃'],['相对湿度','61','%'],['一氧化碳','2.1','ppm','CO'],['照度','86','lx']];
  const stationTrend = [
    [23.3,23.3,23.5,23.4,23.5,23.6,23.6,23.7,23.6,23.5,23.5,23.5,23.6],
    [60,60,61,62,62,61,61,62,61,61,60,61,61],
    [2,2.1,2.1,2,1.9,2.1,2,2.1,2.2,2.1,2,2.1,2.1],
    [85,84,85,86,88,88,87,86,85,85,86,87,86]
  ];
  const stationRange = [[23,24],[58,64],[1.5,2.5],[80,92]];
  const block = (title,body) => '<section class="ds-block"><h3>'+title+'</h3>'+body+'</section>';
  const row = (name,value) => '<div class="ds-kv"><span>'+name+'</span><strong>'+value+'</strong></div>';
  const action = (key,label,primary=false) => '<button type="button" data-pc-go="'+key+'" class="ds-action'+(primary?' ds-main':'')+'">'+label+'</button>';
  const css = `
  #pc-perception{--muted:#a3c5dc;--accent:#5ff3e3;--text:#ecf8ff;--line:#4279a462;--gold:#ffbf6a;--red:#ff928d;
    background:linear-gradient(135deg,#0e2a45,#081c30 80%);width:min(676px,94vw);color:var(--text);padding:18px 23px 21px;
    border:1px solid #4c7fa5;border-radius:13px;box-shadow:0 26px 95px #0006;max-height:92dvh;overflow:auto;scrollbar-width:thin;
    font:14px var(--ui,"Microsoft YaHei",sans-serif);font-variant-numeric:tabular-nums;box-sizing:border-box}
  #pc-perception::backdrop{background:#000c1ebf;backdrop-filter:blur(5px)}
  #pc-perception button{display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font:inherit;border:0;background:transparent;color:inherit;padding:0}
  #pc-perception button:hover{color:var(--accent)}
  #pc-perception .ds-head{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);margin-bottom:14px;padding-bottom:10px}
  #pc-perception .ds-head h2{display:flex;gap:10px;align-items:center;margin:0;font-size:19px;letter-spacing:.04em}
  #pc-perception .ds-head svg{fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;width:21px;height:21px}
  #pc-perception h2 svg{color:var(--accent)}
  #pc-perception .ds-close{width:35px;height:35px;border-radius:7px}
  #pc-perception .ds-close:hover{background:#163c56}
  #pc-perception .ds-view{display:grid;gap:13px;min-width:0}
  #pc-perception .ds-tabs{display:grid;grid-template-columns:1.1fr .85fr 1.35fr 1fr .72fr;gap:2px;border:1px solid var(--line);border-radius:8px;padding:3px;background:#06192c80}
  #pc-perception .ds-tabs button{padding:8px 3px;border:1px solid transparent;border-radius:5px;color:#adc9de}
  #pc-perception .ds-tabs button:hover{color:var(--accent);background:#133653}
  #pc-perception .ds-tabs button[aria-pressed=true]{background:linear-gradient(120deg,#124658,#113e52);border-color:#47a6999e;color:#76f8e7;font-weight:600}
  #pc-perception .ds-block{min-width:0;padding:14px 16px;border:1px solid var(--line);border-radius:9px;background:linear-gradient(110deg,#0b2138da,#0b233eca)}
  #pc-perception .ds-block h3{margin:0 0 12px;display:flex;align-items:center;gap:9px;font-size:15px;font-weight:600}
  #pc-perception .ds-block h3::before{content:"";height:14px;width:3px;background:var(--accent);border-radius:2px;box-shadow:0 0 8px #42cdc650}
  #pc-perception .ds-kv{display:flex;align-items:center;justify-content:space-between;padding:7px 0;gap:8px;font-size:14px;color:var(--muted)}
  #pc-perception .ds-kv strong{color:#eaf6ff;font-weight:550;text-align:right}
  #pc-perception .ds-sub,#pc-perception .ds-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;color:var(--muted);line-height:1.5;font-size:13px}
  #pc-perception b{color:var(--accent);font-weight:550;display:inline;margin:0}
  #pc-perception em{font-style:normal;color:var(--gold)}
  #pc-perception .ds-bad{color:var(--red)}
  #pc-perception .ds-values{display:grid;gap:8px;grid-template-columns:repeat(4,minmax(0,1fr))}
  #pc-perception .ds-value{display:grid;justify-items:start;justify-content:start;gap:6px;padding:11px 12px;border:1px solid var(--line);background:#091f34;border-radius:8px;font-size:13px;color:var(--muted)}
  #pc-perception button.ds-value:is(:hover,[aria-pressed=true]){background:#10445194;border-color:#42beb492;color:#7df0e5}
  #pc-perception .ds-value strong{font-size:22px;font-weight:570;color:var(--text);line-height:1.25}
  #pc-perception .ds-value small{font-size:12px;font-weight:400;color:var(--muted)}
  #pc-perception .ds-graph{display:block;width:100%;height:auto;stroke:none;cursor:crosshair;touch-action:pan-y}
  #pc-perception .ds-graph text{fill:var(--muted);font:12px var(--ui)}
  #pc-perception .ds-read{display:flex;align-items:baseline;justify-content:space-between;gap:6px;flex-wrap:wrap;color:var(--muted);font-size:13px}
  #pc-perception .ds-read output{font-size:14px;color:var(--text)}
  #pc-perception .ds-hint{margin:0;color:var(--muted);font-size:13px;line-height:1.65}
  #pc-perception .ds-box{display:grid;gap:8px;margin-bottom:7px}
  #pc-perception .ds-heat{display:grid;grid-template-columns:1.45fr 1fr;gap:17px;align-items:center}
  #pc-perception .ds-heat canvas{display:block;position:static;width:100%;height:auto;aspect-ratio:4/3;cursor:crosshair;image-rendering:pixelated;border-radius:7px}
  #pc-perception .ds-scale{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);margin:7px 0}
  #pc-perception .ds-scale i{flex:1;height:6px;border-radius:5px}
  #pc-perception .ds-metrics .ds-kv{padding:10px 0;border-bottom:1px solid var(--line)}
  #pc-perception .ds-metrics button{padding:7px 0;margin-top:7px;color:var(--accent)}
  #pc-perception .ds-point{padding:9px 10px;border-radius:6px;background:#163958;color:#d9edf7;font-size:14px}
  #pc-perception .ds-point output{display:block}
  #pc-perception .ds-foot{padding-top:12px;border-top:1px solid var(--line)}
  #pc-perception .ds-ops{display:flex;gap:9px;flex-wrap:wrap;margin-left:auto}
  #pc-perception .ds-action{height:37px;padding:0 15px;border:1px solid #4984a875;border-radius:6px;color:#c5e6ff;background:#173a56;font-size:14px}
  #pc-perception .ds-action:hover{color:white;border-color:var(--accent)}
  #pc-perception .ds-main{background:linear-gradient(100deg,#3ed4ca,#64e9da);border-color:transparent;color:#052437;font-weight:650}
  #pc-perception .ds-main:hover{color:#001922;box-shadow:0 0 13px #38decf50}
  #pc-perception .ds-grid3{display:grid;gap:10px;grid-template-columns:repeat(3,minmax(0,1fr))}
  #pc-perception .ds-panel{background:linear-gradient(#102f4c,#0b2742);border:1px solid var(--line);padding:12px;border-radius:7px;display:grid;gap:10px;font-size:14px;color:#bad4e9}
  #pc-perception .ds-led{display:flex;align-items:baseline;justify-content:space-between;gap:4px;color:var(--accent);border:1px solid #214867;border-radius:4px;background:#051829;padding:10px 8px;font:600 26px/1.15 Consolas,monospace}
  #pc-perception .ds-led small{color:var(--muted);font:14px var(--ui)}
  #pc-perception .ds-lamp{display:flex;align-items:center;gap:10px;font-size:14px;color:#d2e6fa;border:1px solid var(--line);border-radius:6px;padding:12px 15px;background:#0c2945}
  #pc-perception .ds-lamp i{display:inline-block;flex:none;width:13px;height:13px;box-shadow:0 0 0 3px #061528,0 0 0 4px #4973929e;border-radius:50%;background:#475f75}
  #pc-perception .ds-lamp:first-child i{background:radial-gradient(circle at 35% 25%,#d4fff5,#37d39b 62%,#158868);box-shadow:0 0 0 3px #061528,0 0 0 4px #3b887c,0 0 16px #31d79a8e}
  #pc-perception .ds-lamp span{margin-left:auto;color:var(--muted)}
  #pc-perception .ds-lamp:first-child span{color:var(--accent)}
  #pc-perception :is(canvas,svg,button):focus-visible{outline:2px solid var(--accent);outline-offset:2px}
  @media(max-width:590px){
    #pc-perception{padding:13px 12px 15px}
    #pc-perception .ds-values{grid-template-columns:repeat(2,minmax(0,1fr))}
    #pc-perception .ds-tabs{grid-template-columns:repeat(3,minmax(0,1fr))}
    #pc-perception .ds-tabs button{font-size:12px}
    #pc-perception .ds-heat{grid-template-columns:1fr}
    #pc-perception .ds-graph text{font-size:15px}
    #pc-perception .ds-value{padding:8px 10px;gap:3px}
    #pc-perception .ds-grid3{grid-template-columns:1fr}
    #pc-perception .ds-panel{display:flex;align-items:center;justify-content:space-between;padding:6px 10px}
    #pc-perception .ds-led{min-width:48%;padding:6px;font-size:21px}
  }`;

  // 气体仪的测值与 ESP32 演示通道分开保存和展示。
  const samples = [
    [20.9,20.9,20.8,20.8,20.9,21,20.9,20.9,20.8,20.9,20.9,21,20.9],
    Array(13).fill(0),
    [2,2.1,2.2,2.1,2.1,2,1.9,2,2.1,2.2,2.2,2,2.1],
    Array(13).fill(0)
  ];
  const ranges = [[20.6,21.2],[0,2],[1.5,2.5],[0,1]];
  const timeText = t => String(t ?? '').replace(/[<>&"']/g,'');
  const active = e => !!e?.start && !e.clear && !e.end;
  const status = e => !e?.start?'未触发':e.end?'已复位':e.clear?'<em>信号已解除 · 待复位</em>':
    '<span class="ds-bad">已触发 · '+(e.scan?'云台扫描中':'等待云台扫描')+'</span>';
  const stamps = e => !e?.start?'':`<div class="ds-sub">${[['start','触发'],['scan','扫描'],['clear','解除'],['end','复位']]
    .map(([key,label])=>'<span>'+label+' '+(e[key]?timeText(e[key]):'—')+'</span>').join('')}</div>`;
  const valueCard = ([name,v,u,c],i) => {
    const tag = i === undefined ? 'div' : 'button';
    return `<${tag} class="ds-value" ${tag==='button'?'type="button" data-ds-gas="'+i+'" aria-pressed="false"':''}>
      <span>${name}${c?' · '+c:''}</span><strong>${v} <small>${u}</small></strong></${tag}>`;
  };

  function curve(host, title, unit, series, [lo,hi], esp=false) {
    const x = i => 42+i*37, y = v => 130-116*(v-lo)/(hi-lo);
    const points = series.map((v,i)=>x(i)+','+y(v)).join(' ');
    const fmt = v => esp?String(v):v.toFixed(1);
    const tick = i => esp?'第 '+(i+1)+' 点':(i===12?'最近采样':'−'+(12-i)*5+' s');
    host.innerHTML = `<div class="ds-read"><b>${title}</b><output></output></div>
      <svg viewBox="0 0 504 162" class="ds-graph" tabindex="0" role="slider" aria-label="${title}，选择采样点" aria-valuemin="1" aria-valuemax="13">
      <defs><linearGradient id="ds-fill" x1="0" x2="0" y1="0" y2="1">
      <stop stop-color="#53e2d8" stop-opacity=".27"/><stop offset="1" stop-color="#53e2d8" stop-opacity="0"/></linearGradient></defs>
      ${[hi,(hi+lo)/2,lo].map(v=>`<path d="M42 ${y(v)}H486" stroke="#a2c6db38" stroke-dasharray="3 4"/>
        <text x="32" y="${y(v)+4}" text-anchor="end">${fmt(v)}</text>`).join('')}
      ${[0,3,6,9,12].map(i=>`<text x="${x(i)}" y="154" text-anchor="${i===12?'end':'middle'}">${tick(i)}</text>`).join('')}
      <polygon points="42,130 ${points} 486,130" fill="url(#ds-fill)"/>
      ${esp?`<path d="M42 ${y(25)}H486" stroke="#efc085" stroke-dasharray="5 4"/><text x="46" y="${y(25)-7}" style="fill:#efc085">演示阈值 25 %LEL</text>`:''}
      <polyline fill="none" points="${points}" stroke="#67e5dc" stroke-width="2.3" stroke-linejoin="round"/>
      ${series.map((v,i)=>`<circle cx="${x(i)}" cy="${y(v)}" r="2.9" fill="${esp&&v>25?'#ffadb4':'#67e5dc'}"/>`).join('')}
      <line stroke="#bde8fc8c" stroke-dasharray="3 3" y1="9" y2="135"/>
      <circle class="ds-dot" r="4.5" stroke="#fff" stroke-width="1.5"/></svg>`;
    const svg = host.querySelector('svg'), dot = svg.querySelector('.ds-dot'), line = svg.querySelector('line');
    let selected;
    function pick(i) {
      selected = Math.max(0,Math.min(12,i));
      const px = x(selected), val = series[selected];
      line.setAttribute('x1',px);line.setAttribute('x2',px);
      dot.setAttribute('cx',px);dot.setAttribute('cy',y(val));
      dot.setAttribute('fill',esp&&val>25?'#dc6168':'#12998f');
      const text = tick(selected)+'　'+fmt(val)+' '+unit;
      host.querySelector('output').textContent = text;
      svg.setAttribute('aria-valuenow',selected+1);
      svg.setAttribute('aria-valuetext',text);
    }
    const move = e => {
      const r = svg.getBoundingClientRect();
      pick(Math.round(((e.clientX-r.left)*504/r.width-42)/37));
    };
    svg.onpointermove = svg.onpointerdown = move;
    svg.onkeydown = e => {
      const index = {ArrowLeft:selected-1,ArrowRight:selected+1,Home:0,End:12}[e.key];
      if(index!==undefined){e.preventDefault();pick(index)}
    };
    pick(12);
  }

  const palette=['#0d1039','#293490','#55369d','#a33183','#db405b','#fb7226','#ffae32','#fff280','#ffffe8'];
  const low=24, high=41.6;
  const matrix = Array.from({length:768},(_,i)=>{
    const x=i%32, y=Math.floor(i/32), dx=x-21, dy=y-9;
    const base=25.1+.95*Math.sin(x*.36+y*.16)+.36*Math.cos(y*.62-x*.36)+.17*Math.sin(x*7+y*21);
    const casing=x>=4&&x<=27&&y>=3&&y<21?1.55:0;
    const spot=13.5*Math.exp(-Math.pow(dx/5.1,4)-Math.pow(dy/4.2,4));
    const wire=4.6*Math.exp(-Math.pow((x-19-1.5*Math.sin(y*.54))/1.65,2))*Math.exp(-Math.pow((y-15)/5,2));
    const warm=3.8*Math.exp(-Math.pow((x-8)/2,2)-Math.pow((y-12)/7,2));
    return i===309?high:Math.round(10*Math.min(41.2,Math.max(low,base+casing+spot+wire+warm)))/10;
  });
  const peak=matrix.indexOf(high);window.dashHeatValues=()=>matrix.slice();
  function heatColor(t) {
    const p=(t-low)/(high-low)*(palette.length-1), a=Math.min(palette.length-2,Math.floor(p));
    const rgb=[1,3,5].map(i=>{
      const channel=j=>parseInt(palette[j].slice(i,i+2),16);
      return Math.round(channel(a)+(p-a)*(channel(a+1)-channel(a)));
    });
    return 'rgb('+rgb.join(',')+')';
  }
  function drawHeat(canvas,index) {
    const ctx=canvas.getContext('2d'), step=canvas.width/32;
    matrix.forEach((v,i)=>{
      ctx.fillStyle=heatColor(v);
      ctx.fillRect(i%32*step,Math.floor(i/32)*step,step,step);
    });
    if(index===undefined)return;
    const x=(index%32+.5)*step, y=(Math.floor(index/32)+.5)*step;
    ctx.beginPath();ctx.arc(x,y,step*.82,0,Math.PI*2);
    for(const sign of [-1,1]){
      ctx.moveTo(x+sign*step*1.2,y);ctx.lineTo(x+sign*step*2,y);
      ctx.moveTo(x,y+sign*step*1.2);ctx.lineTo(x,y+sign*step*2);
    }
    ctx.lineWidth=6;ctx.strokeStyle='#000b';ctx.stroke();
    ctx.lineWidth=3;ctx.strokeStyle='#fff';ctx.stroke();
  }
  let thumb;
  window.dashHeatThumb = () => {
    if(!thumb){
      const c=document.createElement('canvas');c.width=320;c.height=240;
      drawHeat(c);thumb=c.toDataURL('image/png');
    }
    return thumb;
  };
  function heatBody(saved) {
    return block('发热片 · 32 × 24 温度矩阵',`
      <div class="ds-heat"><div>
      <canvas width="640" height="480" tabindex="0" role="img" aria-label="热像演示，可点击或用方向键选择像素"></canvas>
      <div class="ds-scale">24.0<i style="background:linear-gradient(90deg,${palette.join(',')})"></i>41.6 ℃</div></div>
      <div class="ds-metrics">
      ${row('热区最高温','41.6 ℃')}${row('参照最高温','28.8 ℃')}${row('温差','+12.8 ℃')}
      ${row('最高温位置','第 22 列 · 第 10 行')}
      <button type="button" data-ds-peak>定位最高温</button>
      </div></div>
      <div class="ds-point"><output aria-live="polite"></output></div>
      <p class="ds-hint" style="margin-top:8px">点击热图或使用方向键逐点测温。温差取发热片与参照区域的最高温之差。</p>`)+
      `<div class="ds-sub"><b>${saved?'热像记录已保存':'本轮尚未保存热像'}</b><span>演示仅作温度对照，不新增报警</span></div>`;
  }
  function mountHeat(host) {
    const c=host.querySelector('canvas'), out=host.querySelector('output');
    let x,y;
    function pick(col,row) {
      x=Math.min(31,Math.max(0,col));y=Math.min(23,Math.max(0,row));
      const i=y*32+x;
      drawHeat(c,i);
      out.textContent='选点　　第 '+(x+1)+' 列 · 第 '+(y+1)+' 行　　'+matrix[i].toFixed(1)+' ℃'+(i===peak?'　最高温':'');
    }
    c.onclick=e=>{
      const r=c.getBoundingClientRect();
      pick(Math.floor((e.clientX-r.left)*32/r.width),Math.floor((e.clientY-r.top)*24/r.height));
    };
    c.onkeydown=e=>{
      const delta={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[e.key];
      if(delta){e.preventDefault();pick(x+delta[0],y+delta[1])}
    };
    const locate=()=>pick(peak%32,Math.floor(peak/32));
    host.querySelector('[data-ds-peak]').onclick=locate;
    locate();
  }

  function cabinetBody(){
    const readings = [['温度','36.5','℃'],['电压','220','V'],['电流','5.6','A']];
    return '<div class="ds-sub"><span>仙人溪 1 号隧道 · 右洞 146 m</span><b>配电柜 · 模拟识别</b></div>'+
      block('数字仪表','<div class="ds-grid3">'+readings.map(([label,v,unit])=>
        '<div class="ds-panel">'+label+'<div class="ds-led">'+v+'<small>'+unit+'</small></div></div>').join('')+'</div>')+
      block('指示灯状态','<div class="ds-grid3">'+['运行','故障','备用'].map((text,i)=>
        '<div class="ds-lamp"><i></i>'+text+'<span>'+(i?'灭':'亮')+'</span></div>').join('')+'</div>')+
      '<p class="ds-hint">仪表读数与指示灯均来自机柜识别样例。选择三维定位可查看配电柜在隧道中的位置。</p>';
  }

  // 单独使用原生对话框，避免与主场景的事件详情、回放控制和方向键共用状态。
  let dialog;
  function mountDialog(){
    if(dialog)return;
    const style=document.createElement('style');
    style.textContent=css;
    document.head.append(style);
    dialog=document.createElement('dialog');
    dialog.id='pc-perception';
    dialog.setAttribute('aria-labelledby','pc-heading');
    dialog.addEventListener('keydown',e=>e.stopPropagation());
    dialog.addEventListener('click',e=>{
      e.stopPropagation();
      if(e.target===dialog){
        const r=dialog.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
        return;
      }
      const b=e.target.closest('button');
      if(!b)return;
      if(b.hasAttribute('data-pc-close')){dialog.close();return}
      if(b.dataset.pcGo){
        const key=b.dataset.pcGo;
        dialog.close();
        window.situationGo(key);
      }
    });
    (document.getElementById('app')||document.body).append(dialog);
  }

  window.openPerception=(tab='gas',index=0)=>{
    mountDialog();
    if(!Object.keys(tabs).includes(tab))tab='gas';
    const {gas,smoke,heat,online,canSaveHeat}=window.getDashState();
    if(!Number.isInteger(index)||index<0||index>3)index=0;
    let body,ops=action('alarms','告警中心');
    const station=tab==='station', records=station?fixed:gases;
    if(tab==='gas'||station){
      body=`<div class="ds-values">${records.map(valueCard).join('')}</div>`+
        block(station?'HJ-01 · 右洞 46 m · 1 分钟样例':'机载四合一仪表 · 1 分钟样例',`<div class="ds-box"></div>
        <p class="ds-hint">每 5 秒一个采样点。点击上方卡片切换曲线，沿曲线移动可查看读数。</p>`)+
        (station?'<p class="ds-hint">固定环境站采用预置样例，与机器人机载仪表分别展示。</p>':
        '<div class="ds-sub"><span>ESP32 独立演示信号不会改写仪表读数</span><b data-ds-status="gas">'+status(gas)+'</b></div>');
    }else if(tab==='smoke'){
      body=block('烟雾 · GPIO 数字输入',row('模拟信号','<span data-ds-status="smoke">'+status(smoke)+'</span>')+
        '<div data-ds-time="smoke">'+stamps(smoke)+'</div>')+
        block('ESP32 · 独立甲烷模拟通道',`
          <div class="ds-sub"><span data-ds-status="gas">${status(gas)}</span><span>${gas?.start?'演示':'预设'}峰值 31 %LEL</span></div>
          <div class="ds-box" style="margin-top:10px">${gas?.start?'':'<p class="ds-hint">本轮尚未启动气体演示，暂无模拟曲线。</p>'}</div>
          <div data-ds-time="gas">${stamps(gas)}</div>
          <p class="ds-hint" style="margin-top:8px">25 %LEL 仅为演示阈值。机载甲烷基线为 0 %LEL。</p>`);
    }else if(tab==='cabinet'){
      body=cabinetBody();
      ops=action('device2','三维定位配电柜',true);
    }else{
      body=heatBody(heat);
      if(canSaveHeat===true)ops+=action('recordHeat','保存热像记录',true);
    }
    if((tab==='gas'||tab==='smoke')&&[gas,smoke].some(e=>e?.start&&!e.end)){
      ops+=action('linkage','联动处置',true);
    }
    dialog.innerHTML=`<div class="ds-head">
      <h2 id="pc-heading"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 13h4l3-8 5 14 3-9 2 3h3"/></svg>多源感知 · ${tabs[tab]}</h2>
      <button type="button" data-pc-close class="ds-close" aria-label="关闭多源感知"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg></button>
      </div><div class="ds-view">
      <div class="ds-tabs" role="group" aria-label="数据来源">
      ${Object.entries(tabs).map(([id,title])=>`<button type="button" data-ds-tab="${id}" aria-pressed="${id===tab}">${title}</button>`).join('')}</div>
      ${body}<div class="ds-foot"><span>${online?'模拟数据 · 未连接实机':'模拟链路离线 · 仅展示已有样例'}</span><div class="ds-ops">${ops}</div></div></div>`;
    const host=dialog.querySelector('.ds-view');
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
    host.querySelectorAll('[data-ds-tab]').forEach(b=>b.onclick=()=>{
      const id=b.dataset.dsTab;
      if(id===tab)return;
      window.openPerception(id,index);
      dialog.querySelector('[data-ds-tab][aria-pressed=true]')?.focus({preventScroll:true});
    });
    // 云台扫描时间由主页面在触发后回填，详情页只读取已发生的动作。
    for(const [key,event] of Object.entries({gas,smoke})){
      const label=host.querySelector('[data-ds-status="'+key+'"]');
      if(!label||!active(event)||event.scan)continue;
      const started=event.start;
      const waitForScan=(n)=>{
        if(!host.isConnected||!dialog.open)return;
        const current=window.getDashState()[key];
        if(current?.start!==started)return;
        if(!current.scan&&active(current)&&n>0){setTimeout(()=>waitForScan(n-1),250);return}
        label.innerHTML=status(current);
        const times=host.querySelector('[data-ds-time="'+key+'"]');
        if(times)times.innerHTML=stamps(current);
      };
      setTimeout(()=>waitForScan(12),250);
    }
    const graph=host.querySelector('.ds-box');
    if(tab==='gas'||station){
      const buttons=host.querySelectorAll('[data-ds-gas]');
      function choose(i){
        index=i;
        buttons.forEach((b,j)=>b.setAttribute('aria-pressed',i===j));
        const [name,,unit,symbol]=records[i];
        curve(graph,name+(symbol?' · '+symbol:''),unit,(station?stationTrend:samples)[i],(station?stationRange:ranges)[i]);
      }
      buttons.forEach((b,i)=>b.onclick=()=>choose(i));choose(index);
    }else if(tab==='smoke'&&gas?.start){
      const trace=active(gas)?[0,0,0,0,0,0,0,0,0,5,13,23,31]:[0,0,0,5,13,23,31,29,16,5,0,0,0];
      curve(graph,'模拟浓度','%LEL',trace,[0,40],true);
    }else if(tab==='heat')mountHeat(host);
  };
})();

;
;(() => {
  'use strict';
  const fields = ['道路通行','裂缝检测','机柜检测','台阶坡道','气体监测','热像对照','烟雾检测'];
  const clean = v => String(v ?? '').trim();
  const esc = v => clean(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const imageURL = v => /^data:image\/(?:png|webp|jpe?g|gif);base64,[a-z0-9+/=]+$/i.test(v) ? v : '';
  const place = '仙人溪 1 号隧道';
  const title = '五场景巡检报告';
  const scene = n => '场景 '+String(n).padStart(2,'0');
  const heatNote = '最高温 41.6 ℃，参照 28.8 ℃，温差 12.8 ℃。本轮仅留证，不计入报警。';
  const description = '离线演示记录，仅反映本轮模拟操作。';

  // The preview and downloads share one snapshot, including any incomplete rows.
  function capture(r) {
    const items = fields.map((def,i) => {
      const row = r.items?.[i] || {};
      const done = !!row.done && (i !== 5 || !!r.heat);
      return {scene:scene(Math.min(i+1,5)),name:clean(row.name)||def,done,
        source:done?clean(row.source)||'演示':'—',time:done ? clean(row.time)||'未记时' : '—',
        result:done ? clean(row.result)||'已记录' : '待补录'};
    });
    // An untriggered scenario may have an empty event placeholder.
    const events = (r.events||[]).filter(e=>clean(e?.start)).map(e => ({
      name:clean(e.name)||(e.kind==='gas'?'模拟气体超限':'烟雾报警'),
      source:clean(e.source)||'来源未记录',level:clean(e.level)||'—',
      start:clean(e.start)||'—',scan:clean(e.scan)||'—',clear:clean(e.clear)||'—',end:clean(e.end)||'—',
      state:clean(e.end)?'已复位':clean(e.clear)?'待复位':'待解除'
    }));
    const scenesDone = items.slice(0,4).filter(i=>i.done).length + Number(items.slice(4).every(i=>i.done));
    const missing = items.filter(i=>!i.done).map(i=>i.name);
    const open = events.filter(e=>e.state!=='已复位');
    const notes = [];
    if(missing.length)notes.push('缺项（'+missing.length+'）　'+missing.join('、'));
    if(open.length)notes.push('未复位　'+open.map(e=>e.name+'（'+e.state+'）').join('、'));
    const images = [];
    if(items[1].done) images.push({caption:scene(2)+' · 疑似衬砌裂缝样例',src:imageURL(document.getElementById('evidence')?.src)});
    if(items[5].done) images.push({caption:scene(5)+' · 红外热像样例',src:imageURL(window.dashHeatThumb?.())});
    for(const img of images) if(!img.src)notes.push('缺图　'+img.caption);
    return {
      name:clean(r.name)||'五场景巡检',id:clean(r.id)||'未编号',start:clean(r.start)||'—',phase:clean(r.phase)||'—',
      crack:items[1].done?clean(r.crackStage)||'未登记':'待采集',items,events,images,notes,
      scenesDone,done:7-missing.length,reset:events.length-open.length,
      status:notes.length?'阶段报告':'记录齐全'
    };
  }
  function figures(s) {
    return s.images.length ? '<div style="display:grid;grid-template-columns:repeat('+s.images.length+',minmax(0,1fr));gap:12px">'+
      s.images.map(img=>'<figure style="margin:0">'+(img.src?'<img style="width:100%;height:128px;display:block;object-fit:contain;border-radius:6px;background:#101b23" src="'+esc(img.src)+'" alt="'+esc(img.caption)+'">':'<p>样例图缺失</p>')+'<figcaption style="font-size:12px;margin-top:5px">'+esc(img.caption)+'</figcaption></figure>').join('')+'</div>':'';
  }
  const css = `
    #pc-report{--rp-line:#46749c62;--rp-soft:#a2bfd7;--rp-accent:#5ff3e3;
      width:min(803px,95vw);max-width:none;max-height:92vh;max-height:92dvh;color:#e7f4ff;
      font:14px/1.54 var(--ui,"Microsoft YaHei",sans-serif);font-variant-numeric:tabular-nums;
      padding:0;background:linear-gradient(130deg,#102d4a,#081d34 75%);border:1px solid #477da5;
      border-radius:13px;box-shadow:0 24px 85px #0009;overflow:hidden;user-select:text;-webkit-user-select:text}
    #pc-report[open]{display:flex;flex-direction:column}
    #pc-report::backdrop{background:#000d1ebd;backdrop-filter:blur(5px)}
    #pc-report :is(div,section,span,h2,h3,p,small,button,b,figure){margin:0;box-sizing:border-box;min-width:0;letter-spacing:normal}
    #pc-report :is(.rp-head,.rp-tools,.rp-action,.rp-top,.rp-kv,h2,h3,button){display:flex;align-items:center}
    #pc-report :is(.rp-head,.rp-top,.rp-kv){justify-content:space-between;gap:12px}
    #pc-report .rp-head{padding:14px 21px 13px;border-bottom:1px solid var(--rp-line);flex:none}
    #pc-report .rp-head .rp-tools{gap:9px;margin-left:auto}
    #pc-report h2{font-size:19px;color:#effbff;gap:10px;line-height:1.35;justify-content:flex-start}
    #pc-report svg{width:19px;height:19px;stroke:currentColor;stroke-width:1.8;fill:none;stroke-linecap:round;stroke-linejoin:round}
    #pc-report h2 svg{width:22px;height:22px;color:var(--rp-accent)}
    #pc-report button{padding:8px 12px;min-height:36px;line-height:1.3;color:#d0e5f6;background:#173955;border:1px solid #3e6383;border-radius:6px;font-size:13px;cursor:pointer}
    #pc-report #dash-html{color:#052731;background:#62e3d5;border-color:#62e3d5;font-weight:650}
    #pc-report .rp-close{padding:5px;width:35px;border-color:transparent;background:transparent}
    #pc-report button:focus-visible,#pc-report .rp-scroll:focus-visible{outline:1px solid var(--rp-accent);outline-offset:-2px}
    #pc-report button:hover{border-color:var(--rp-accent);background:#20506a}
    #pc-report #dash-html:hover{background:#8cf4de}
    #pc-report .rp-scroll{display:grid;grid-template-columns:minmax(0,1fr);gap:13px;padding:17px 21px 22px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#456c8d transparent;overflow-wrap:anywhere}
    #pc-report .rp-top{flex-wrap:wrap;gap:4px 12px}
    #pc-report .rp-top strong{font-weight:600;font-size:15px}
    #pc-report .rp-top small{font-size:12px;color:#ffce87}
    #pc-report p{font-size:13px;color:var(--rp-soft);line-height:1.65}
    #pc-report .rp-strip{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
    #pc-report .rp-strip div{padding:10px 14px;background:#123552;border:1px solid #41729869;border-radius:8px}
    #pc-report .rp-strip small{display:block;font-size:12px;color:#aac8de}
    #pc-report .rp-strip b{display:block;color:#e8fdff;font:600 21px/1.4 var(--ui,sans-serif)}
    #pc-report .rp-strip b span{color:var(--rp-soft);font-size:13px;font-weight:400}
    #pc-report .rp-notes{padding:8px 12px;border-left:2px solid #fbc16d;background:#d08c2815}
    #pc-report .rp-notes p{color:#ffcd85}
    #pc-report .rp-block{background:#06192c86;border:1px solid var(--rp-line);border-radius:9px;padding:14px 16px}
    #pc-report h3{font-size:15px;gap:9px;color:#e6f6ff;line-height:1.5;margin:0 0 8px}
    #pc-report h3::before{content:'';width:3px;height:13px;border-radius:3px;background:var(--rp-accent);flex:none}
    #pc-report .rp-entry{display:grid;align-items:center;grid-template-columns:162px minmax(0,1fr) minmax(96px,auto);gap:10px;padding:9px 0}
    #pc-report .rp-entry:last-child{padding-bottom:1px}
    #pc-report :is(.rp-entry,.rp-alarm)+:is(.rp-entry,.rp-alarm){border-top:1px solid var(--rp-line)}
    #pc-report .rp-entry>span{color:#dcefff;font-size:14px}
    #pc-report .rp-entry>span small{color:#91d8ec;font-size:12px;margin-right:11px}
    #pc-report .rp-entry>small{font-size:12px;text-align:right;color:var(--rp-soft)}
    #pc-report .rp-entry>small span{display:block}
    #pc-report .rp-entry>p{color:#cbdfef;white-space:pre-wrap}
    #pc-report .rp-entry.rp-incomplete p{color:#ffcb79}
    #pc-report .rp-alarm{padding:8px 0}
    #pc-report .rp-kv{margin-bottom:5px;flex-wrap:wrap;gap:3px}
    #pc-report .rp-stamps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px 12px}
    #pc-report .rp-stamps span{font-size:13px;color:#e0eef9}
    #pc-report .rp-stamps small{margin-right:6px;font-size:12px;color:var(--rp-soft)}
    #pc-report .rp-wait{color:#ffca79}#pc-report .rp-ok{color:var(--rp-accent)}
    #pc-report figcaption{color:var(--rp-soft)}
    #pc-report .rp-evidence{margin-top:9px}
    @media(max-width:685px){
      #pc-report .rp-head{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px;padding:10px 13px}
      #pc-report .rp-head .rp-tools{grid-row:2;grid-column:1/-1;margin-left:0}
      #pc-report .rp-tools button{flex:1}
      #pc-report .rp-close{grid-area:1/2}
      #pc-report .rp-scroll{padding:12px;gap:10px}
      #pc-report .rp-strip{grid-template-columns:1fr 1fr;gap:6px}
      #pc-report .rp-strip div{padding:6px 10px}
      #pc-report .rp-entry{grid-template-columns:minmax(0,1fr) auto;gap:4px 8px}
      #pc-report .rp-entry>p{grid-area:2/1/3/-1}
      #pc-report .rp-entry>small{max-width:96px}
      #pc-report .rp-stamps{grid-template-columns:1fr 1fr}
      #pc-report .rp-block{padding:11px}
    }
  `;
  function preview(s) {
    const symbol=d=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+d+'"/></svg>';
    const block=(t,body)=>'<section class="rp-block"><h3>'+esc(t)+'</h3>'+body+'</section>';
    const metric=(k,v,unit)=>'<div><small>'+esc(k)+'</small><b>'+esc(v)+' <span>'+esc(unit)+'</span></b></div>';
    const row=i=>'<div class="rp-entry'+(i.done?'':' rp-incomplete')+'"><span><small>'+i.scene+'</small>'+esc(i.name)+'</span><p>'+esc(i.result)+'</p><small>'+
      (i.done?esc(i.time)+'<span>'+esc(i.source)+'</span>':'—')+'</small></div>';
    const alarm=e=>'<div class="rp-alarm"><div class="rp-kv"><span>'+esc(e.name)+' · '+esc(e.level)+'</span><span class="'+(e.state==='已复位'?'rp-ok':'rp-wait')+'">'+e.state+'</span></div>'+
      '<p>信号来源　'+esc(e.source)+'</p><div class="rp-stamps">'+[['触发',e.start],['扫描',e.scan],['解除',e.clear],['复位',e.end]].map(([k,v])=>'<span><small>'+k+'</small>'+esc(v)+'</span>').join('')+'</div></div>';
    return '<div class="rp-head"><h2 id="pc-report-title">'+symbol('M5 3H14L19 8V21H5ZM14 3V8H19M9 12H15M9 16H13')+title+'</h2>'+
      '<div class="rp-tools"><button type="button" id="dash-csv">导出 CSV</button><button type="button" id="dash-html">'+symbol('M12 3V15M7 10L12 15L17 10M4 16V20H20V16')+'下载 HTML 报告</button></div>'+
      '<button type="button" class="rp-close" aria-label="关闭巡检报告" autofocus>'+symbol('M5 5L19 19M5 19L19 5')+'</button></div>'+
      '<div class="rp-scroll" tabindex="0"><div><div class="rp-top"><strong>'+esc(s.name)+'</strong><small>离线演示 · '+s.status+'</small></div>'+
      '<p>'+esc(s.id)+'　·　'+esc(s.start)+' 开始　·　<span style="display:inline-block">'+esc(s.phase)+'</span></p></div>'+
      '<div class="rp-strip">'+metric('已完成场景',s.scenesDone,'/ 5')+metric('已收回执',s.done,'/ 7')+metric('机载报警',s.events.length,'次')+metric('已复位',s.reset,'次')+'</div>'+
      (s.notes.length?'<div class="rp-notes">'+s.notes.map(n=>'<p>'+esc(n)+'</p>').join('')+'</div>':'')+
      block('五场景巡检明细',s.items.map(row).join(''))+
      block(scene(5)+' · 环境感知 · 机载报警与复位',s.events.map(alarm).join('')||'<p>本轮暂无报警记录。</p>')+
      block('巡检证据',figures(s)+'<div class="rp-evidence"><p>裂缝复核　'+esc(s.crack)+'</p><p>'+(s.items[5].done?heatNote:'热像尚未保存。')+'</p></div>')+
      '<p>'+description+'打开下载的 HTML 报告，可按 A4 打印或保存为 PDF。</p></div>';
  }
  function printable(s) {
    const table=(head,rows)=>'<table><thead><tr>'+head.map(a=>'<th>'+esc(a)+'</th>').join('')+'</tr></thead><tbody>'+
      rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
    const badge=(k,v)=>'<div><small>'+esc(k)+'</small><b>'+esc(v)+'</b></div>';
    const css=`
      *{box-sizing:border-box}body{margin:0;background:#edf2f5;color:#152f40;font:14px/1.55 "Microsoft YaHei UI","PingFang SC",sans-serif;font-variant-numeric:tabular-nums}
      main{background:#fff;margin:18px auto;padding:38px 42px;max-width:210mm;box-shadow:0 8px 35px #05213613;overflow-wrap:anywhere}
      header{display:flex;align-items:center;gap:15px;justify-content:space-between;border-bottom:2px solid #127a78;padding-bottom:10px;color:#127a78}
      h1{font-size:25px;letter-spacing:1px;color:#132e44;margin:2px 0}
      h2{font-size:16px;margin:17px 0 7px;padding-left:9px;border-left:3px solid #13807c;line-height:1.24}
      p{margin:7px 0}.notes{color:#94500b}button{background:#135969;color:#fff;border:0;font:inherit;cursor:pointer;padding:8px 13px;border-radius:6px}
      .metrics{display:grid;grid-template-columns:repeat(4,1fr);padding:11px 0;border-bottom:1px solid #d6e2e7;gap:8px}
      small,b{display:block}small{color:#617687;font-size:12px}b{font-size:16px}
      table{border-collapse:collapse;width:100%;font-size:13px;text-align:left}td,th{border-bottom:1px solid #d6e2e7;padding:6px;vertical-align:top}
      th{background:#e9f2f4;color:#215063}td:first-child,.items td:nth-child(2),.items td:nth-child(3){white-space:nowrap}
      footer{border-top:1px solid #ccdce3;margin-top:14px;padding-top:8px;color:#526678;font-size:12px}
      @media screen and (max-width:700px){main{margin:0;padding:16px}.metrics{grid-template-columns:1fr 1fr}.wrap{overflow:auto}table{min-width:545px}}
      @page{size:A4 portrait;margin:13mm}
      @media print{body,main{background:#fff;margin:0;padding:0;box-shadow:none}button{display:none}body{font-size:10pt}table{font-size:9pt}td,th{padding:4px}h2{break-after:avoid}tr,figure,.metrics{break-inside:avoid}h1{font-size:18pt}h2{margin-top:12px}header{padding-bottom:6px}}
    `;
    return '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+' · '+esc(s.id)+'</title><style>'+css+'</style></head><body><main>'+
      '<header><div>巡联智枢　/　'+place+'<h1>'+title+'</h1>离线演示　·　'+s.status+'</div><button type="button" onclick="window.print()">打印 / 保存 PDF</button></header>'+
      '<p>'+esc(s.name)+'</p><p>巡检编号　'+esc(s.id)+'　　 开始时间　'+esc(s.start)+'　　 场景完成　'+s.scenesDone+' / 5'+'</p>'+
      '<div class="metrics">'+badge('巡检项',s.done+' / 7 项')+badge('机载报警',s.events.length+' 次')+badge('已复位',s.reset+' 次')+badge('当前步骤',s.phase)+'</div>'+
      s.notes.map(m=>'<p class="notes">'+esc(m)+'</p>').join('')+
      '<h2>五场景巡检明细</h2><div class="wrap items">'+table(['场景','巡检项目','记录时间','回执来源','巡检结果'],s.items.map(i=>[i.scene,i.name,i.time,i.source,i.result]))+'</div>'+
      '<h2>'+scene(5)+' · 环境感知 · 机载报警与复位</h2><div class="wrap">'+(s.events.length?table(['事件','来源','等级','触发','扫描','解除','复位','状态'],s.events.map(e=>[e.name,e.source,e.level,e.start,e.scan,e.clear,e.end,e.state])):'本轮暂无报警记录。')+'</div>'+
      '<h2>巡检证据</h2>'+figures(s)+'<p>裂缝复核　'+esc(s.crack)+'</p><p>'+(s.items[5].done?heatNote:'热像尚未保存。')+'</p>'+
      '<footer>'+description+'　“—” 表示该项尚无记录。</footer></main></body></html>';
  }
  function csv(s) {
    const head=['巡检编号','任务名称','隧道','数据来源','开始时间','当前步骤','报告状态','本轮报警次数','本轮复位次数','类别','场景','项目','结果或信号来源','状态','等级','记录或触发时间','云台扫描','信号解除','设备复位','回执来源','备注'];
    const meta=[s.id,s.name,place,'离线演示',s.start,s.phase,s.status,s.events.length,s.reset];
    const rows=[head,...s.items.map((i,j)=>[...meta,'巡检',i.scene,i.name,i.result,i.done?'已记录':'待补录','',i.time,'','','',i.source,
      j===1?'裂缝复核 · '+s.crack:j===5&&i.done?heatNote:'']),
      ...s.events.map(e=>[...meta,'机载报警',scene(5),e.name,e.source,e.state,e.level,e.start,e.scan,e.clear,e.end,'',''])];
    const quote=v=>{const t=clean(v);return '"'+(/^[=+@\-]/.test(t)?"'":'')+t.replace(/"/g,'""')+'"'};
    return '\uFEFF'+rows.map(row=>row.map(quote).join(',')).join('\r\n')+'\r\n';
  }
  function save(s,ext,type,content) {
    const anchor=document.createElement('a');
    const url=URL.createObjectURL(new Blob([content],{type:type+';charset=utf-8'}));
    anchor.href=url;
    anchor.download=title+'_演示_'+s.id.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,64)+'.'+ext;
    document.body.append(anchor);
    anchor.click();anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
  }
  window.openDashReport = r => {
    const s=capture(r);
    const app=document.getElementById('app');
    let dialog=app.querySelector('#pc-report');
    if(!dialog){
      dialog=document.createElement('dialog');
      dialog.id='pc-report';
      dialog.setAttribute('aria-labelledby','pc-report-title');
      const style=document.createElement('style');
      style.textContent=css;
      document.head.appendChild(style);
      app.appendChild(dialog);
      // Do not pass report keyboard or pointer input to V4's scene controller.
      dialog.addEventListener('keydown',e=>e.stopPropagation());
      dialog.addEventListener('pointerdown',e=>e.stopPropagation());
      dialog.addEventListener('click',e=>{
        e.stopPropagation();
        if(e.target.closest('.rp-close'))dialog.close();
        else if(e.target===dialog){
          const b=dialog.getBoundingClientRect();
          if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dialog.close();
        }
      });
      dialog.addEventListener('close',()=>{if(!dialog.open)dialog.replaceChildren()});
    }
    dialog.innerHTML=preview(s);
    dialog.querySelector('#dash-html').onclick=()=>save(s,'html','text/html',printable(s));
    dialog.querySelector('#dash-csv').onclick=()=>save(s,'csv','text/csv',csv(s));
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('.rp-scroll').scrollTop=0;
  };
})();

;
;(()=>{
 const scenes=['道路通行','裂缝检测','机柜检测','台阶坡道','环境感知'];
 const items=[...scenes.slice(0,4),'气体监测','热像对照','烟雾检测'];
 const results=['碎石路通行完成，已绕开路障。','右洞 112 m 有 1 处疑似衬砌裂缝，已保留原图。','仪表 36.5 ℃、220 V、5.6 A。运行灯亮，故障灯与备用灯灭。','已通过台阶与坡道，无人工接管。',
 '四合一基线 O₂ 20.9 %VOL、CH₄ 0 %LEL、CO 2.1 ppm、H₂S 0 ppm。独立甲烷模拟信号峰值 31 %LEL，已复位。',
 '发热片 41.6 ℃、参照 28.8 ℃，温差 12.8 ℃。仅留证。','烟雾数字输入触发，已核对蜂鸣器和云台复位。'];
 const now=(m=Date.now())=>new Date(m).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
 const phase=e=>!e?'未触发':e.end?'已复位':e.clear?'待复位':e.scan?'扫描中':'已触发';
 const cmd=(key,name,cls='')=>`<button type="button" data-sv="${key}" class="${cls}">${name}</button>`;
 const title=(k,t,key,l)=>`<div class="mTitle">${icon(k)}<h2>${cmd(key,t)}</h2>${cmd(key,l+' ›','link')}</div>`;
 const row=(l,v)=>`<div class="sv-pair"><span>${l}</span><strong>${v}</strong></div>`;
 const action=(k,n,main=false)=>cmd(k,n,'sv-action'+(main?' sv-main':''));
 const group=(label,body)=>`<section class="sv-group"><h3>${label}</h3>${body}</section>`;
 const actions=contents=>`<div class="sv-btns">${contents}</div>`;
 const section=(key,k,name,line)=>cmd(key,icon(k)+`<span>${name}</span><small>${line}</small><em>›</em>`,'sv-line');
 let pane='',records=[],start='',scanTimer;
 const show=(key,heading,body)=>{
   pane=key;
   $('sv-title').textContent=heading;$('sv-body').innerHTML=body;
   if(!$('sv-dialog').open)$('sv-dialog').showModal();
   $('sv-dialog').scrollTop=0;
 };
 const dismiss=()=>{pane='';$('sv-dialog').close()};
 const alerts=()=>events.filter(e=>e.kind),live=()=>alerts().find(x=>!x.end);
 const add=(i,stamp=now(),source='模拟巡检')=>records.push({name:items[i],result:results[i],done:true,time:stamp,source,area:Math.min(i+1,5)});
 window.clearSituation=pre=>{
   clearTimeout(scanTimer);records=[];events=events.filter(e=>!e.kind);
   if(selectedEvent!==null&&!events[selectedEvent])selectedEvent=null;
   const ms=Date.now();start=now(ms-(pre?300000:0));
   if(pre)[255,180,100,55].forEach((s,i)=>add(i,now(ms-s*1000),'预置演练'));
 };
 window.clearSituation(true);
 const current=()=>records.length===7?5:Math.min(records.length,4);
 const next=()=>live()?['linkage','核对机载响应']:records.length<4?['accept','登记演练结果']:[['gasTest','模拟气体超限'],['heat','核对热像'],['smokeTest','模拟烟雾触发'],['report','查看巡检报告']][records.length-4];
 const response=()=>{
   const e=live();
   return [e&&!e.clear?'鸣响':'停响',e&&!e.clear?(e.scan?'扫描中':'启动中'):'已归中',e?phase(e):alerts().length?'已复位':'待命'];
 };
 const advice=()=>{
   const a=live(),e=events[0];
   if(a)return [a.name+' · 环境感知',a.clear?'信号已解除，核对蜂鸣器停响和云台归中。':a.kind==='gas'?'独立信号 31 %LEL 超过演示阈值，核对机载响应。':'烟雾数字输入触发，核对蜂鸣器与双轴云台。'];
   return [['右洞 112 m · 疑似裂缝','优先复拍侧墙，对照接缝与同点位历史影像。'],['右洞 112 m · 复查中','养护班组已受理，等待现场反馈。'],['右洞 112 m · 待复核','核对复拍影像及记录，确认处置结果。'],['右洞 112 m · 已闭环','复核记录已归档，后续巡检可调阅比对。']][e.stage];
 };
 window.getDashState=()=>({gas:alerts().find(e=>e.kind==='gas')||null,smoke:alerts().find(e=>e.kind==='smoke')||null,heat:records.length>5,online:true,canSaveHeat:records.length===5&&!live()});
 const report=()=>window.openDashReport({id:'XL-001',name:'仙人溪 1 号隧道 · 五场景巡检',start,
  items:items.map((name,i)=>records[i]||{name,done:false}),events:alerts().map(e=>({...e,source:e.from,level:statusText[e.level]})),
  heat:records.length>5,phase:items[records.length]||'已完成',crackStage:states[events[0].stage]});
 const update=()=>{paintVideo();repaint();if(in3)draw3();else drawMap()};
 function alarm(kind){
  const gas=kind==='gas';
  if(live()||records.length!==(gas?4:6))return;
  const e={id:events.length,loc:0,symbol:gas?'wave':'alarm',name:gas?'模拟甲烷超限':'模拟烟雾触发',kind,level:gas?1:2,stage:1,at:'场景 05 · 环境感知',
    from:gas?'ESP32 模拟':'烟雾数字输入',logs:[],start:now(),time:shortTime(Date.now()),scan:'',clear:'',end:''};
  events.push(e);update();window.situationGo('linkage');
  scanTimer=setTimeout(()=>{
   if(live()!==e)return;
   e.scan=now();update();
   if($('sv-dialog').open&&['linkage','alarms','task','analysis'].includes(pane))window.situationGo(pane);
  },1050);
 }
 function advance(k){
   const e=live(),i=records.length;
   if(k==='gasTest'||k==='smokeTest')return alarm(k==='gasTest'?'gas':'smoke');
   if(k==='clearSignal'&&e?.scan&&!e.clear){
    e.clear=now();e.stage=2;update();return window.situationGo('linkage')
   }
   if(k==='resetSignal'&&e?.clear){
    const checks=[...$('sv-body').querySelectorAll('input')];if(checks.length!==2)return;
    if(checks.some(c=>!c.checked)){$('sv-error').hidden=false;checks.find(c=>!c.checked).focus();return}
    e.end=now();e.stage=3;add(i,e.end,e.from);
    if(selectedEvent===e.id)selectedEvent=null
   }else if(k==='recordHeat'&&i===5)add(i,now(),'热像演示');
   else if(k==='accept'&&i<4)add(i);
   else return;
   update();window.situationGo(records.length===7?'report':'task')
 }
 window.sitCore={scenes,get start(){return start}, snapshot:()=>({start,records,alerts:alerts(),stage:events[0].stage}),restore(s){
  clearTimeout(scanTimer);start=s.start;records=s.records;events=events.filter(e=>!e.kind);
  events[0].stage=s.stage;if(records[1])events[0].time=records[1].time.slice(0,5);
  for(const e of s.alerts){e.id=events.length;events.push(e);if(!e.scan)e.scan=now()}
 },receiveAll(initial=false){
  if(initial){window.clearSituation(false);start=now(Date.now()-600000)}
  const ms=Date.now(),base=records.length;
  const last=live()?.clear||live()?.scan||live()?.start||records.at(-1)?.time||start;
  const seconds=time=>time.split(':').reduce((n,v)=>n*60+Number(v),0);
  const elapsed=(seconds(now(ms))-seconds(last)+86400)%86400;
  const interval=Math.min(15,Math.max(0,elapsed-1)/(7-base))*1000;
  while(records.length<7){
   const k=records.length,ts=initial?ms-[540,480,405,336,225,130,25][k]*1000:ms-(6-k)*interval;
   const stamp=now(ts);
   let source='演练回执';
   if(k===4||k===6){
    const gas=k===4,kind=gas?'gas':'smoke',at=initial?ts-18000:ts-interval*.83;
    const e=live()||{id:events.length,loc:0,symbol:gas?'wave':'alarm',name:gas?'模拟甲烷超限':'模拟烟雾触发',kind,level:gas?1:2,stage:1,at:'场景 05 · 环境感知',
     from:gas?'ESP32 模拟':'烟雾数字输入',logs:[],start:now(at),time:shortTime(at),scan:'',clear:'',end:''};
    if(!live())events.push(e);
    e.stage=3;e.scan=e.scan||now(initial?at+2000:at+interval*.15);e.clear=e.clear||now(initial?at+12000:ts-interval*.18);e.end=stamp;source=e.from;
   }else if(k===5)source='热像演示';
   add(k,stamp,source)
  }
  if(records[1])events[0].time=records[1].time.slice(0,5);
  if(selectedEvent!==null&&!events[selectedEvent])selectedEvent=null;
 },items,results,phase,cmd,title,row,action,group,actions,section,show,dismiss,alerts,live,current,next,response,advice,report,advance,update,get records(){return records}};
})();

;
;(()=>{
 const x=window.sitCore,{title,cmd,section,phase}=x;
 const row=(key,name,source,level,time,status,closed)=>cmd(key,`<span><em>${level}</em><b>${name}</b><strong>${status}</strong></span><span><small>${source}</small><small>${time}</small></span>`,'sv-alarm '+(closed?'good':level==='预警'?'risk':'attn'));
 function region(){
  const a=x.live(),d=x.current(),n=x.records.length,[t,txt]=x.advice(),m=x.response(),c=events[0].stage;
  $('sv-reg-sense').innerHTML=title('wave','多源感知','sensing','仙人溪 1 号')+`<div class="sv-reg-list">
   ${section(a?'smoke':'gas','wave','环境安全',a?a.name:'四合一气体 · 烟雾')}
   ${section('cabinet','power','设备健康','机柜 36.5 ℃')}
   ${section('structure','crack','结构安全',c===3?'复核已闭环':'疑似裂缝 1 处')}
   </div>`;
  const other=events.filter(e=>e.loc!==0&&e.stage!==3).sort((l,r)=>r.level-l.level)[0];
  const showOther=!a&&c===3&&other;
  $('sv-reg-risk').innerHTML=title('shield','智能研判','regional','全线研判')+`<div class="sv-region-results">
   ${cmd(showOther?'other':a?'linkage':'analysis','<b>'+(showOther?tunnels[other.loc]+' · '+other.name:'仙人溪 1 号 · '+(a?a.name:'右洞 112 m'))+'</b><span>'+(showOther?other.desc:txt)+'</span>','sv-copy')}
   ${cmd('linkage','<span>机载联动 <strong>'+m[2]+'</strong></span><span>裂缝工单 <strong>'+states[c]+' ›</strong></span>','sv-reg-act')}
   </div>`;
  const {done,total,running}=window.inspection?.totals()||{done:9+Number(d===5),total:12,running:Number(d<5)};
  const value=100*done/total;
  $('ins-count').textContent=total+' 项任务 ›';
  const ring=document.querySelector('.taskChart .ring');
  ring.querySelector('b').innerHTML=(Math.round(value*10)/10)+'<em>%</em>';
  const circles=ring.querySelectorAll('circle');
  const len=n=>Math.max(0,120*n/total-1);
  circles[2].setAttribute('stroke-dasharray',len(running)+' 120');
  circles[2].setAttribute('transform','rotate('+(-90+360*done/total)+' 64 64)');
  circles[3].setAttribute('stroke-dasharray',len(done)+' 120');
  Q('.taskValues b').forEach((b,i)=>b.textContent=[done,running,total-done-running][i]);
  $('rover').querySelector('.battery small').textContent=d===5?'已完成':'巡检中';
  $('rover').querySelector('small').textContent='仙人溪 1 号 · '+d+'/5 场景';
  $('rover').title='本轮 '+n+'/7 项 · 查看巡检任务';
 }
 function board(){
  const c=events[0].stage,a=x.live(),q=x.alerts(),m=x.response(),[t,txt]=x.advice(),d=x.current(),n=x.records.length;
  const env=window.getDashState();
  $('sv-gas').innerHTML='<div class="sv-gases">'+[['O₂','20.9','%VOL','氧气'],['CH₄','0','%LEL','甲烷'],['CO','2.1','ppm','一氧化碳'],['H₂S','0','ppm','硫化氢']].map(([f,v,u,l],i)=>`<button data-sv="gas${i}" title="${l} · 查看曲线"><span>${f}</span><b>${v}</b><small>${u}</small></button>`).join('')+'</div>'+
   cmd('smoke','<span>ESP32 <strong>'+(a?.kind==='gas'&&!a.clear?'31 %LEL':phase(env.gas))+'</strong></span><span>烟雾 <strong>'+phase(env.smoke)+' ›</strong></span>','sv-reg-act'+(a?' sv-hot':''));
  $('sv-cabinet').innerHTML=title('power','设备健康','devices','设备分布')+`<div class="sv-cab-details">
   ${cmd('cabinet',[['温度','36.5','℃'],['电压','220','V'],['电流','5.6','A']].map(([k,v,u])=>`<span>${k}<b>${v}<small>${u}</small></b></span>`).join(''),'sv-gauges')}
   ${cmd('cabinet','<small>指示灯</small><span>运行</span><span>故障</span><span>备用</span>','sv-lights')}
   ${cmd('heat','<img alt="" src="'+window.dashHeatThumb()+'"> 热像峰值 <b>41.6 ℃</b><small>'+(env.heat?'已留存':'样例')+' ›</small>','sv-heat')}
   </div>`;
  const crack=row('event','疑似衬砌裂缝','TRON1 · 右洞 112 m','预警',events[0].time,states[c],c===3);
  const machine=e=>row(e.end?'alarms':'linkage',e.name,e.from+' · 场景 05',statusText[e.level],e.time,phase(e),!!e.end);
  const past=row('past','历史水迹复查','人工巡检 · 左洞 53 m','关注',events[5].time,'已闭环',true);
  $('sv-alert').innerHTML=title('alarm','实时告警','alarms','未结 '+(Number(!!a)+Number(c!==3))+' · 全部')+`<div class="sv-log">${a?machine(a)+crack:c===3&&q.length?machine(q.at(-1))+crack:crack+(q.length?machine(q.at(-1)):past)}</div>`;
  $('sv-structure').innerHTML=title('crack','结构安全','structure','历史对比')+`<div class="sv-structureBox">
   ${cmd('fault','<img src="'+$('evidence').src+'" alt="裂缝证据帧"><span><b>疑似裂缝 1 处</b><small>右洞 112 m</small></span><strong>91.6<small>%</small><small>置信度</small></strong>','sv-structProof')}
   ${cmd('past','左洞 53 m · 水迹复查<span>无新增 ›</span>','sv-water')}</div>`;
  $('sv-risk').innerHTML=title('shield','智能研判','analysis','查看依据')+`<div class="sv-riskBox">
   ${cmd('analysis',`<b>${t}</b><span>${txt}</span>`,'sv-copy')}
   <div class="sv-data-links">${cmd('agents',icon('nodes')+'智能体协同')}${cmd(a?'linkage':'fault',a?'核对响应 ›':'定位风险点 ›')}</div>
   </div>`;
  $('sv-response').innerHTML=title('nodes','联动处置','linkage',m[2])+`<div class="sv-responseBox">
   ${cmd('linkage','<span>蜂鸣器 <strong>'+m[0]+'</strong></span><span>双轴云台 <strong>'+m[1]+'</strong></span>','sv-react'+(a?' sv-hot':''))}
   ${cmd('ticket','裂缝复核工单 <strong>'+states[c]+' ›</strong>','sv-order')}
   ${cmd('ticket',['受理','处置','复核','闭环'].map((name,i)=>`<span class="${c===3||i<c?'sv-yes':i===c?'sv-on':''}">${name}</span>`).join(''),'sv-steps')}</div>`;
  $('sv-route').innerHTML=`<div class="sv-route-head">${cmd('task',icon('route')+'五场景巡检 <b>'+d+'/5</b>')}${cmd('alarms','机载报警 '+q.length+'/2','sv-alarm-total')}${cmd('task','检查 '+n+'/7 项 ›')}</div>
    <div class="sv-stages">${x.scenes.map((v,i)=>cmd('stage'+i,'<i>'+(i<d?icon('check'):i+1)+'</i>'+v,i<d?'sv-finished':i===d?'sv-now':'')).join('')}</div>`;
 }
 window.renderSituation=()=>{region();board();window.inspection?.sync();window.dataCenter?.refresh()};
})();

;
;(()=>{
const x=window.sitCore,{show,cmd,group,actions,action,section,row,phase,live,alerts,dismiss}=x;
const nowButton=()=>action(...x.next(),true);
const jumps=(entries)=>entries.map(a=>section(...a)).join('');
const ticketRow=()=>group('裂缝复核工单',row('右洞 112 m · 养护一组',states[events[0].stage])+actions(action('ticket','进入工单闭环',true)));
const log=e=>group(e.name+' · '+phase(e),row(e.from,statusText[e.level]+' · 场景 05')+'<div class="sv-pairs">'+[['信号触发','start'],['云台扫描','scan'],['信号解除','clear'],['确认复位','end']].map(([k,v])=>row(k,e[v]||'—')).join('')+'</div>');
const routes=['robot','structure','cabinet','robot','smoke'];
function task(){
 const d=x.current(),n=x.records.length;
 show('task','五场景演练 · 仙人溪 1 号隧道',
 group('XL-001 · 五场景巡检',row('已完成场景',d+' / 5')+row('检查结果',n+' / 7 项')+row('机载报警',alerts().length+' 次 · 已复位 '+alerts().filter(e=>e.end).length+' 次')+
 actions((n<7?action('report','阶段报告'):'')+nowButton()))+
 '<div class="sv-route-list">'+x.scenes.map((s,i)=>section('stage'+i,['road','crack','power','route','wave'][i],'0'+(i+1)+'　'+s,i<d?'已完成':i===d?(i===4?x.items[n]:'进行中'):'待执行')).join('')+'</div>'+
 '<p>场景 05 依次完成气体监测、热像对照和烟雾检测。气体与烟雾分别触发一次机载报警，热像仅留证。</p>'+
 actions(action('startOver','从场景 01 重新演练')+action('robot','机器人状态')+action('inspect','巡检管理')));
}
function stage(i){
 const bits=(i===4?[4,5,6]:[i]).map(k=>{
  const r=x.records[k];
  return group(x.items[k],row(r?r.source:'本轮状态',r?r.time:k===x.records.length?'进行中':'待执行')+'<p>'+(r?r.result:k<4?'演练项目　'+x.results[k]:['核对四合一基线与独立模拟信号。','查看发热片与参照区温差。','查看烟雾数字输入和复位状态。'][k-4])+'</p>'+actions(action(k<4?routes[k]:['gas','heat','smoke'][k-4],'查看详情')));
 }).join('');
 show('stage','场景 0'+(i+1)+' · '+x.scenes[i],bits+actions(action('task','全部场景')+(i===x.current()?nowButton():'')));
}
function linkage(){
 const e=live(),m=x.response();
 let control=e?(e.clear?
 '<label><input type="checkbox"> 已核对蜂鸣器停响</label><label><input type="checkbox"> 已核对双轴云台归中</label><p id="sv-error" hidden>请先核对两项响应。</p>'+actions(action('resetSignal','确认复位并保存',true)):
  e.scan?actions(action('clearSignal','解除模拟信号',true)):'<p>正在启动双轴云台…</p>'):actions(action('alarms','报警记录')+nowButton());
 show('linkage','联动指挥 · 机载演练',(e?log(e):'')+group('机载联动 · '+m[2],row('本轮机载报警',alerts().length+' / 2 次')+row('蜂鸣器',m[0])+row('双轴云台',m[1])+control)+ticketRow()+
 actions(action('command','进入 07 联动指挥'))+'<p>现场逃生指示灯、隧道报警器仅作展示。所有响应均为页面模拟。</p>');
}
function alarms(){
 const a=alerts();
 show('alarms','实时告警中心 · 仙人溪 1 号隧道',
 group('机载报警 · '+a.length+' / 2 次',row('当前信号',live()?.name||'无活动报警')+actions(action('task','巡检任务')+nowButton()))+
 a.slice().reverse().map(log).join('')+
 group('结构事件 · 单独跟踪',jumps([['event','crack','疑似衬砌裂缝','预警 · '+events[0].time+' · '+states[events[0].stage]],['past','water','历史水迹复查','关注 · '+events[5].time+' · 已闭环']]))+
 actions(action('smoke','查看模拟信号')+action('ledger','全线事件')));
}
function analysis(){
 const [t,d]=x.advice(),v=window.getDashState();
 show('analysis','风险研判 · 仙人溪 1 号隧道',group(t,'<p>'+d+'</p>')+
 group('研判依据',row('视觉识别','右洞 112 m · 置信度 91.6%')+row('四合一甲烷基线','0 %LEL')+row('ESP32 独立演示',v.gas?'峰值 31 %LEL · '+phase(v.gas):'阈值 25 %LEL')+row('烟雾数字输入',phase(v.smoke))+row('热像对照','41.6 ℃ / 28.8 ℃ · 仅留证'))+
 '<p>置信度反映样例识别结果。该点缺少可比的历史原图与标定尺寸，暂时无法判断裂缝发展程度。</p>'+
 actions(action('risk','05 风险研判',true)+action('agents','智能体协同')+action('structure','结构证据')+action(live()?'linkage':'fault',live()?'联动处置':'三维事件分析',true)));
}
function regional(){
 const a=active().sort((l,r)=>r.level-l.level);
 show('regional','全线风险研判 · 三峡专用公路',group('5 座隧道 · '+a.length+' 条未结事件',a.length?a.map(e=>section('event'+e.id,e.symbol,tunnels[e.loc],e.name+' · '+statusText[e.level])).join(''):'<p>当前所有事件均已闭环。</p>')+
 (a[0]?group('优先处置 · '+a[0].name,'<p>'+tunnels[a[0].loc]+' · '+a[0].at+'</p><p>'+(a[0].desc||x.advice()[1])+'</p>'+actions(action('event'+a[0].id,'进入处置',true))):'')+actions(action('ledger','全线记录')+action('analysis','仙人溪 1 号研判')));
}
function devices(){
 show('devices','设备空间分布 · 仙人溪 1 号隧道',group('右洞 · 设备台账',digital.map(([k,n,count,m],i)=>section('device'+i,k,n,m+' m　'+count+' 在线')).join(''))+
 '<p>点击设备可定位该类别的代表点。疏散指示灯仅显示台账与位置。</p>'+actions(action('cloud','点云地图')+action('cabinet','机柜仪表与指示灯',true)));
}
function robot(){
 show('robot','机器人运行态势 · TRON1 · 01',group('仙人溪 1 号隧道 · 右洞',row('状态',x.current()===5?'本轮已完成':$('unitState').textContent)+row('当前位置',robotM.toFixed(1)+' m / 175 m')+row('剩余电量','82%')+row('模拟通信','在线 · 24 ms')+row('模拟速度','0.6 m/s')+row('巡检场景',x.current()===5?'已完成':x.scenes[x.current()]))+
 '<p>隧道里程随回放变化，五场景进度依据检查结果单独统计。</p>'+actions(action('task','查看任务')+action('video','机器人视角')+action('follow','三维跟随',true)));
}
function structure(){
 show('structure','结构安全 · 病害分布',group('右洞 112 m · 疑似衬砌裂缝',`<img class="sv-evidence" src="${$('evidence').src}" alt="疑似裂缝样例原图">`+row('识别结果','1 处 · 置信度 91.6%')+row('复核状态',states[events[0].stage])+'<p>历史照片拍摄角度不同，变化量待核实。</p>'+actions(action('enhance','检测增强')+action('fault','三维定位')+action('event','查看事件',true)))+
 group('左洞 53 m · 历史水迹',row('人工巡检','1 处 · 复查无新增')+actions(action('past','查看历史位置'))));
}
function sensing(){
 show('sensing','多源感知 · 仙人溪 1 号隧道',jumps([['gas','wave','四合一气体','O₂ · CH₄ · CO · H₂S'],['station','temp','环境站','HJ-01 · 右洞 46 m'],['smoke','alarm','烟雾与 ESP32','机载演练'],['heat','beam','红外热像','41.6 ℃ · 仅记录'],['cabinet','power','机柜检测','仪表与指示灯']]));
}
function directory(){
 show('directory','综合态势 · 专业模块',jumps([['inspect','route','02 巡检管理','任务、成果与报告'],['data','layers','03 数据中心','接入、数据目录与调用'],['detect','scan','04 智能检测','端侧初检、中台分析与人工复核'],['risk','shield','05 风险研判','点位证据、研判与复核工单'],['team','nodes','06 智能体协同','感知、研判与处置'],['command','tpLink','07 联动指挥','机载响应、设备授权及复位'],['orders','file','08 工单闭环','派单、反馈、复检与销号'],['knowledge','layers','09 知识中心','检索、问答与版本审核']])+actions(action('sensing','多源感知')+action('structure','结构安全')+action('devices','设备分布')+action('cloud','点云地图')+action('alarms','机载报警',true)));
}
function knowledge(){
 show('knowledge','知识中心 · 巡检案例',group('右洞侧墙线状暗纹','<p>保留完整原图与点位，复拍时核对暗纹和接缝的关系。左洞的历史水迹与右洞的裂缝位于不同位置，须分别记录。</p>'+actions(action('structure','案例详情')))+group('机载报警与热像对照','<p>四合一气体读数与独立模拟输入分开留存。模拟气体超限、烟雾信号分别跟踪解除与复位，热像仅记录温差。</p>'+actions(action('report','本轮报告'))));
}
function use3(fn){
 closeAside();if(!in3)enter(true,'robot',false);
 function whenReady(){if(busy)return requestAnimationFrame(whenReady);if(in3){if(focused)cleanMode(false);fn()}}
 whenReady();
}
function navigate(k){
 if(k==='data'||k==='detect'||k==='risk'||k==='team'||k==='command'||k==='orders'||k==='knowledge'||k==='agents'){if(k==='agents')k='team';dismiss();hideDialog();window.dataCenter.open(k);return}
 if(window.dataCenter?.visible()&&['region','scene','inspect','directory'].includes(k)){
  window.dataCenter.close(k!=='inspect');
  if(k==='directory')return;
  if(k==='region'&&in3){try{history.replaceState(null,'','#region')}catch{}leave();return}
 }

 if(k==='directory'&&window.inspection?.visible()){window.inspection.close();return}
 if(k==='inspect'){dismiss();hideDialog();window.inspection.open();return}
 if(window.inspection?.visible()&&['scene','region'].includes(k)){window.inspection.close();if(k==='region'&&in3){try{history.replaceState(null,'','#region')}catch{}leave();return}}

 if(['accept','gasTest','smokeTest','recordHeat','clearSignal','resetSignal'].includes(k))return x.advance(k);
 if(k==='close')return dismiss();
 if(k==='startOver'){
  if(live())return linkage();
  return show('new','从头演练',group('五场景巡检','<p>重新演练会清空本轮七项结果和机载报警，保留区域事件和裂缝工单状态。需要留存时可先导出报告。</p>')+actions(action('task','取消')+action('report','查看报告')+action('confirmStart','确认重新演练',true)));
 }
 if(k==='confirmStart'){if(live())return linkage();window.clearSituation(false);window.inspection?.restart();x.update();return task()}
 if(/^stage[0-4]$/.test(k))return stage(+k.at(-1));
 const sheets={task,linkage,alarms,analysis,regional,devices,robot,structure,sensing,directory,knowledge};
 if(sheets[k])return sheets[k]();
 dismiss();hideDialog();
 if(k==='region'){if(in3)back();else reset2();return}
 if(k==='scene'){if(!in3)enter(true,'robot');else{closeAside();cleanMode(false);tuneCam(0)}return}
 if(k==='other'){const e=active().find(e=>e.loc!==0);if(e)details(e.id);return}
 if(/^event\d+$/.test(k))return details(Number(k.slice(5)));
 if(k==='report')return x.report();
 if(k==='cloud')return window.openSituationCloud();
 if(/^gas[0-3]$/.test(k))return window.openPerception('gas',+k.at(-1));
 if(['gas','station','heat','smoke','cabinet'].includes(k))return window.openPerception(k);
 if(k==='agents')return $('assist').click();
 if(k==='ticket')return ticketView();
 if(k==='ledger')return allEvents();
 if(k==='event')return details(0);
 if(k==='enhance')return $('enhance').click();
 if(k==='follow')return use3(normalBot);
 if(k==='past')return use3(historySite);
 if(k==='fault')return use3(()=>chooseFault(false));
 if(k==='video')return use3(()=>$('maxVid').click());
 if(/^device[0-3]$/.test(k))return use3(()=>{$('overviewTab').click();$('electric').querySelector('[data-device="'+k.at(-1)+'"]').click()});
}
window.situationGo=navigate;
document.addEventListener('click',e=>{const b=e.target.closest('button[data-sv]');if(b&&!b.disabled&&!busy)navigate(b.dataset.sv)});
$('rover').onclick=task;
$('sv-dialog').addEventListener('click',e=>{if(e.target===$('sv-dialog')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dismiss()}});
})();

;
window.presetEvidence=()=>{
 const seek=()=>{if(sourceType!=='demo'||!media.duration)return;positionLive=true;shownUntil=true;media.currentTime=media.duration*10/24;syncTime()};
 if(media.readyState>=1)seek();else{media.addEventListener('loadedmetadata',seek,{once:true});media.load()}
};
