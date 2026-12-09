/* One playback clock drives the camera, image inspection, agent work and receipts. */
(() => {
  'use strict';
  const chapters=[
    ['patrol','机器人巡检','原位长镜头'],['sense','感知智能体','影像核验'],
    ['decision','决策智能体','专家会商'],['execution','执行协调','授权与派发'],['feedback','反馈核验','现场回读']
  ];
  const names={offline:'施工隧道 · 离线巡检',fire:'吉坑隧道 · 车辆火灾'};
  const stamp=s=>Math.floor(s/60)+':'+String(Math.floor(s)%60).padStart(2,'0');
  const pad=n=>String(n).padStart(2,'0');
  function link(route){return '#dispatch/show/'+route}
  window.missionOverview=()=>`<header class="mission-home-head"><div><div class="mission-kicker">路域智巡 / 机器人巡检</div><h1>巡检任务中心</h1></div><span>${icon('layers')} 双路线推演</span></header>
    <div class="mission-covers">${['offline','fire'].map(r=>`<a href="${link(r)}" class="mission-cover ${r}"><img src="assets/demo-evidence/${r==='offline'?'patrol-of-lidar':'patrol-jk-launch'}.jpg" alt=""><div><span>${r==='offline'?'离线采集　/　洞外补传':'在线感知　/　应急联动'}</span><h2>${names[r]}</h2><p>${r==='offline'?'跟随两轮机器人穿过暗区、采样点和碎石坡。':'从入口机柜出动，跟踪烟火证据和现场回执。'}</p><strong>进入演讲路线　→</strong></div></a>`).join('')}</div>
    <div class="mission-chain" aria-label="智能体协作">${[['scan','感知','定位异常影像'],['brain','决策','汇集专家与预案'],['execute','执行','传递授权指令'],['check','反馈','核验现场回读']].map(([i,a,b])=>`<div>${icon(i)}<b>${a}智能体</b><small>${b}</small></div>`).join('')}</div>`;
  window.createMissionPlayer=(host,route)=>{
    const offline=route==='offline', photos=window.patrolPhotos[route];
    const durations=[50,photos.length*2.6,45,24,36];
    const starts=durations.map((_,i)=>durations.slice(0,i).reduce((a,b)=>a+b,0));
    const total=starts[4]+durations[4];
    host.innerHTML=`<article class="mission-player"><header class="mission-title"><div><a href="#tunnel">巡检任务中心</a><h1>${names[route]}</h1></div><div class="mission-actions"><a href="${link(offline?'fire':'offline')}">切换至${offline?'吉坑':'施工'}路线</a><a href="${offline?'#dispatch/offline':'#dispatch'}">全貌地图 ↗</a></div></header>
      <nav class="mission-stages" aria-label="演讲进度">${chapters.map(([id,title,sub],i)=>`<button data-chapter="${i}"><small>${pad(i+1)} / ${sub}</small><b>${title}</b></button>`).join('')}</nav>
      <div class="mission-screen">
      <section class="mission-film"><canvas aria-label="连续三维现场镜头"></canvas><div class="mission-film-tag"><i></i><span data-field="network"></span></div><div class="mission-film-caption"><small data-field="telemetry"></small><h2 data-field="title"></h2><p data-field="detail"></p></div></section>
      <section class="mission-scan" hidden><div class="mission-photo-pane"><div class="mission-photo-frame"><img alt=""><div class="mission-scanner"></div><span class="mission-detection"></span></div></div>
      <aside><span class="mission-kicker">感知智能体 / 影像队列</span><h2 data-field="photo-title"></h2><p data-field="photo-detail"></p><b data-field="photo-count"></b><div class="mission-contacts">${photos.map((p,i)=>`<button data-photo="${i}" aria-label="查看第 ${i+1} 张，${p.title}"><img src="${p.src}" alt=""><span>${pad(i+1)}</span></button>`).join('')}</div></aside></section>
      <section class="mission-studio" hidden></section>
      <svg class="mission-return-flow" aria-hidden="true" hidden><path class="return-wire"></path><path class="return-pulse" pathLength="1"></path><circle r="3"></circle></svg></div>
      <footer class="mission-controls"><button data-play>暂停</button><span data-time></span><input aria-label="演讲播放位置" type="range" min="0" max="${total}" step=".05" value="0"><button data-speed aria-label="切换播放速度">1×</button><button data-restart>重播</button><button data-expand>全屏</button></footer>
      <p class="mission-note">场景推演 · 图像、传感数据、智能体调用和岗位回执为本地演练记录。</p></article>`;
    const $=s=>host.querySelector(s);
    const root=$('.mission-player'),screen=$('.mission-screen'),filmPane=$('.mission-film'),scan=$('.mission-scan'),studioHost=$('.mission-studio');
    const frame=$('.mission-photo-frame'),image=frame.querySelector('img'),mark=$('.mission-detection'),slider=$('input[type=range]');
    const fields=Object.fromEntries([...host.querySelectorAll('[data-field]')].map(el=>[el.dataset.field,el]));
    let film=null, fallback=false;
    try{film=window.createPatrolFilm(filmPane.querySelector('canvas'),route)}catch(e){
      console.warn('三维镜头未能启动',e);
      fallback=true;filmPane.classList.add('film-fallback');
      filmPane.style.backgroundImage='url("'+photos[0].src+'")';
    }
    const studio=window.createDispatchStudio(studioHost,route);
    const returnFlow=$('.mission-return-flow'),wire=returnFlow.querySelector('.return-wire'),pulse=returnFlow.querySelector('.return-pulse'),port=returnFlow.querySelector('circle');
    let elapsed=0,active=-1,lastPhoto=-1,playing=true,speed=1,lastClock=performance.now(),lastFrame=-Infinity,raf=0,disposed=false;
    const speeds=[1,1.5,2];
    function fitImage(){
      const pane=$('.mission-photo-pane');
      if(!image.naturalWidth||!pane.clientWidth)return;
      const k=Math.min(pane.clientWidth/image.naturalWidth,pane.clientHeight/image.naturalHeight);
      frame.style.width=(image.naturalWidth*k)+'px';frame.style.height=(image.naturalHeight*k)+'px';
    }
    image.onload=fitImage;
    const resize=new ResizeObserver(fitImage);resize.observe($('.mission-photo-pane'));
    function set(field,value){const el=fields[field];if(el.textContent!==value)el.textContent=value}
    function paintReturnFlow(t){
      const target=studioHost.querySelector('.ds-receipts [data-state=reading] i')||studioHost.querySelector('.ds-feedback-head i');
      if(!target)return;
      const bounds=screen.getBoundingClientRect(),lens=filmPane.getBoundingClientRect(),end=target.getBoundingClientRect();
      const x2=end.left+end.width/2-bounds.left,y2=end.top+end.height/2-bounds.top;
      const stacked=end.top>=lens.bottom;
      const x1=lens.left+lens.width*(stacked?.7:.8)-bounds.left,y1=lens.top+lens.height*.57-bounds.top;
      const bend=stacked?lens.bottom-bounds.top+5:lens.right-bounds.left-14;
      const path=stacked?`M${x1} ${y1} V${bend} H${x2} V${y2}`:`M${x1} ${y1} H${bend} V${y2} H${x2}`;
      if(wire.getAttribute('d')!==path){wire.setAttribute('d',path);pulse.setAttribute('d',path);port.setAttribute('cx',x1);port.setAttribute('cy',y1)}
      pulse.style.strokeDashoffset=String(-t*24);
    }
    function paint(){
      const n=starts.findLastIndex(s=>s<=elapsed), stage=chapters[n][0],t=Math.min(1,(elapsed-starts[n])/durations[n]);
      if(active!==n){
        active=n;root.dataset.stage=stage;
        screen.classList.toggle('with-receipts',n===4);
        filmPane.hidden=n!==0&&n!==4;scan.hidden=n!==1;studioHost.hidden=n<2;
        returnFlow.toggleAttribute('hidden',n!==4);
        host.querySelectorAll('[data-chapter]').forEach((b,i)=>b.setAttribute('aria-current',i===n?'step':'false'));
      }
      if(!filmPane.hidden){
        const data=film?.render(stage,t);
        set('title',data?.title||chapters[n][2]);set('detail',data?.detail||(fallback?'此设备无法绘制三维现场，可继续查阅影像与中台记录。':''));
        set('network',data?.network||(offline?'施工巡检':'运营值守'));set('telemetry',(data?.telemetry||[]).join('　/　'));
      }
      if(n===1){
        const pos=t*photos.length,i=Math.min(photos.length-1,Math.floor(pos)),local=pos-i,p=photos[i];
        if(lastPhoto!==i){
          lastPhoto=i;image.src=p.src;image.alt=p.title;
          const [x,y,w,h]=p.box;
          Object.assign(mark.style,{left:x+'%',top:y+'%',width:w+'%',height:h+'%'});
          set('photo-title',p.title);set('photo-detail',p.detail);
          host.querySelectorAll('[data-photo]').forEach((b,j)=>b.setAttribute('aria-pressed',j===i));
        }
        set('photo-count',pad(i+1)+' / '+pad(photos.length)+'　'+(local<.42?'扫描中':'已标注'));
        mark.style.opacity=local<.42?0:1;
        frame.style.setProperty('--scan-y',(local*105)+'%');
      }
      if(n>=2)studio.render(stage,t);
      if(n===4)paintReturnFlow(t);
      slider.value=elapsed;
      const readout=stamp(elapsed)+' / '+stamp(total);
      if($('[data-time]').textContent!==readout)$('[data-time]').textContent=readout;
      const playLabel=elapsed>=total?'再播一轮':playing?'暂停':'继续';
      if($('[data-play]').textContent!==playLabel)$('[data-play]').textContent=playLabel;
      root.classList.toggle('mission-paused',!playing);
    }
    function tick(now){
      if(disposed)return;
      // A WebGL scene can finish mounting after the current frame's timestamp.
      // Never move playback backwards after a mount, seek, or manual resume.
      const delta=Math.max(0,now-lastClock);
      if(playing&&!document.hidden){
        elapsed=Math.min(total,elapsed+delta/1000*speed);
        if(elapsed>=total)playing=false;
        if(now-lastFrame>=1000/30||!playing){paint();lastFrame=now}
      }
      lastClock=Math.max(lastClock,now);raf=requestAnimationFrame(tick);
    }
    function seek(v){elapsed=Math.max(0,Math.min(total,v));lastClock=performance.now();paint()}
    host.onclick=e=>{
      const b=e.target.closest('button');if(!b)return;
      if(b.hasAttribute('data-chapter'))seek(starts[+b.dataset.chapter]);
      if(b.hasAttribute('data-photo'))seek(starts[1]+(+b.dataset.photo+.48)*2.6);
      if(b.hasAttribute('data-play')){if(elapsed>=total){seek(0);playing=true}else playing=!playing;lastClock=performance.now()}
      if(b.hasAttribute('data-speed')){speed=speeds[(speeds.indexOf(speed)+1)%speeds.length];b.textContent=speed+'×'}
      if(b.hasAttribute('data-restart')){playing=true;seek(0)}
      if(b.hasAttribute('data-expand')){if(document.fullscreenElement)document.exitFullscreen();else root.requestFullscreen?.().catch(()=>{})}
      paint();
    };
    slider.oninput=()=>seek(+slider.value);
    const resetClock=()=>{lastClock=performance.now()};
    const refreshPaused=()=>{if(!playing)paint()};
    document.addEventListener('visibilitychange',resetClock);
    window.addEventListener('resize',refreshPaused);
    paint();raf=requestAnimationFrame(tick);
    return {destroy(){
      disposed=true;cancelAnimationFrame(raf);resize.disconnect();document.removeEventListener('visibilitychange',resetClock);
      window.removeEventListener('resize',refreshPaused);
      host.onclick=null;image.onload=null;studio.destroy();film?.destroy();
    }};
  };
})();
