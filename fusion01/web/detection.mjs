import {aiEnhance, aiMachine, aiStructure} from './vision.mjs';
import {imageURL} from './api.mjs';
import {byId, dialog, empty, esc, icon, link, listen, options, path, picker, short, stamp, target} from './ui.mjs';
import {download, nav, photoInfo, photoState, title} from './evidence.mjs';

const tools = [['desk','检测工作台','ixdashboard'],['pick','选择数据','dcDb'],['','影像分析'],
  ['enhance','图像增强','aiPair'],['structure','病害筛查','crack'],['meter','仪表读数','dcMeter'],
  ['lamp','指示灯','light'],['','结果管理'],['results','检测记录','ixlist'],['review','人工复核','aiReview']];
const control = (key,label,glyph,style='') => `<button type="button" data-ai="${key}" class="dc-btn ${style}" aria-label="${label}">
  ${glyph ? icon(glyph) : ''}${label}</button>`;

function reviewFields(ctx, id, photo) {
  return `<div class="ix-fields"><label class="ix-span">巡检点位<output>${esc(id+' · '+target(ctx.m,id))}</output></label>
    <label class="ix-span">复核结果<select name="category" required>
      ${options([['','请选择结论'],['normal','正常'],...Object.entries(ctx.cat.categories)])}</select></label>
    <label class="ix-span">观察时间<input type="datetime-local" name="observed" step="1" required></label>
    <label class="ix-span">复核意见<textarea name="note" rows="3" placeholder="记录复核依据、实际读数或后续建议" maxlength="800" required></textarea></label></div>
    <p class="rw-origin">${photo ? '本次关联　'+photo.evidence_id : '本次为文字观察。无图异常可登记，上报事件需要关联原件。'}</p>
    <div data-readings></div><button type="button" class="dc-btn rw-insert" data-insert disabled>填入当前模拟读数</button>
    <output class="ai-error" role="alert"></output>`;
}

function bindReview(ctx, form, id, photo) {
  const {m} = ctx;
  const message = form.querySelector('.ai-error');
  const time = new Date();
  form.elements.observed.value = new Date(+time-time.getTimezoneOffset()*60000).toISOString().slice(0,19);
  form.querySelector('[data-insert]').onclick = () => {
    const input = form.elements.note;
    try {
      const value = [input.value.trim(),ctx.live.insert()].filter(Boolean).join('\n');
      if (value.length>800) throw Error('加入读数后超过 800 字，请先精简意见。');
      input.value = value;
      message.textContent = '';
    } catch (error) { message.textContent=error.message; }
  };
  form.onsubmit = e => {
    e.preventDefault();
    const category = form.elements.category.value;
    const observed = new Date(form.elements.observed.value);
    const note = form.elements.note.value.trim();
    if (!note || !Number.isFinite(+observed) || observed > new Date()) {
      message.textContent = '请填写复核意见，观察时间不能晚于当前时间。';
      return;
    }
    const fields = {target_id:id, observed_at:observed.toISOString(), note, evidence_ids:photo ? [photo.evidence_id] : [],
      ...(category==='normal' ? {result:'normal'} : {result:'abnormal',category})};
    dialog('确认复核', `<p>${esc(m.title)} · ${esc(id)} · v${m.revision}</p>
      <p>${stamp(observed)}　${esc(ctx.cat.categories[category] || '正常')}</p><p>${esc(note)}</p>
      <p>${photo ? '关联原件　'+photo.evidence_id : '无图文字观察'}</p>
      <p>仅保存人工结论，不会自动上报事件。</p>`,'确认保存',()=>ctx.save('observations',fields,m));
  };
  ctx.live.paint();
}

export function review(ctx,id) {
  const form = dialog('登记文字观察',reviewFields(ctx,id), '保存复核记录');
  bindReview(ctx,form,id);
}

function formPanel(ctx,p) {
  const m=ctx.m, o=m.observations.find(row=>row.observation_id===p.observation_id);
  if (o || p.purpose !== 'observation' || m.status !== 'active') {
    return `<div class="ai-detail">
      <p>${photoState(p)} · ${esc(target(m,p.target_id))}</p>
      ${o ? `<p>${esc(ctx.cat.categories[o.category] || '正常')} · ${esc(o.note)}</p>
        <small>${stamp(o.observed_at)} · ${o.observation_id}</small>` : '<p>该任务已经结束。</p>'}
      ${p.purpose==='feedback' ? '<p>补拍仅用于事件反馈。</p>' : ''}
      ${o?.result==='abnormal' && !o.superseded_by ? link(path('risk',m,p.purpose==='observation'?p.evidence_id:o.observation_id),'风险研判','dc-btn main') : ''}
      ${photoInfo(p)}</div>`;
  }
  return `<form id="ai-review" class="ai-detail ai-review">${reviewFields(ctx,p.target_id,p)}
    <button type="submit" class="dc-btn main">保存复核记录</button></form>`;
}

function stage(m,p) {
  const ranges = [['light','低照度',32],['denoise','去噪',25],['sharp','锐化',42],['contrast','对比度',32]];
  return `<section class="dc-card ai-source">
    ${title('dcImage',p.target_id+' · '+target(m,p.target_id),
      `<div class="dc-seg">${control('source','原图')}${control('process','增强')}${control('compare','对比',null,'active')}</div>`)}
    <div class="ai-stage rw-stage"><div class="rw-art">
      <img id="rw-raw" data-original src="${imageURL(p)}" alt="巡检原图" draggable="false">
      <canvas id="rw-analysis" aria-label="原型算法候选"></canvas><i></i>
    </div><span class="ai-corner">${p.evidence_id}</span></div>
    <div class="ai-toolbar"><div>${control('minus','缩小','aiMinus','quiet')}${control('plus','放大','aiPlus','quiet')}
      ${control('fit','复位','aiFit','quiet')}${control('full','大图','full','quiet')}</div>
      <div>${download(p)}${control('export','导出增强图','ixdown','quiet')}</div></div>
    <div class="rw-sliders"><label>对比分界<input type="range" id="rw-divider" value="50"></label>
      ${ranges.map(([key,text,value])=>`<label>${text}<input type="range" data-param="${key}" value="${value}"></label>`).join('')}</div>
    <div class="ai-bottom"><div>${tools.slice(3,7).map(([k,t,i])=>control(k,t,i,k==='enhance'?'quick':'')).join('')}</div></div>
  </section>`;
}

async function processing(ctx) {
  const {root,signal} = ctx;
  const source=byId('rw-raw'),canvas=byId('rw-analysis'),result=byId('rw-result');
  const card=root.querySelector('.ai-source'), art=root.querySelector('.rw-art'), slider=byId('rw-divider');
  try { await source.decode(); }
  catch {
    if (!signal.aborted) throw Error('无法读取原件，请核对会话、证据编号及原图完整性。');
    return;
  }
  signal.throwIfAborted();
  const scale=Math.min(1,1280/Math.max(source.naturalWidth,source.naturalHeight));
  const w=canvas.width=Math.max(1,Math.round(source.naturalWidth*scale));
  const h=canvas.height=Math.max(1,Math.round(source.naturalHeight*scale));
  const g=canvas.getContext('2d',{willReadFrequently:true});
  g.drawImage(source,0,0,w,h);
  const original=g.getImageData(0,0,w,h);
  let enhanced, zoom=1, dx=0, dy=0;
  function clip(n) {
    slider.value=n;
    art.style.setProperty('--divider',n+'%');
    for(const b of card.querySelectorAll('.dc-seg button')) {
      b.classList.toggle('active', b.dataset.ai === (+n===100?'source':+n===0?'process':'compare'));
    }
  }
  function run(mode) {
    const params=Object.fromEntries([...card.querySelectorAll('[data-param]')].map(el=>[el.dataset.param,+el.value]));
    const out=aiEnhance(original,params);
    enhanced=out.image;
    g.putImageData(enhanced,0,0);
    const analysis=mode==='enhance'?out:mode==='structure'?aiStructure(enhanced):aiMachine(enhanced,mode);
    for(const box of analysis.boxes || []) {
      g.strokeStyle='#50ffe6'; g.lineWidth=Math.max(2,w/420);
      g.strokeRect(box.x*w,box.y*h,box.w*w,box.h*h);
      g.fillStyle='#50ffe6'; g.font='bold '+Math.max(13,w/52)+'px sans-serif';
      g.fillText(box.label,box.x*w,Math.max(20,box.y*h-4));
    }
    clip(mode==='enhance'?50:0);
    result.dataset.mode=mode;
    result.textContent=[analysis.summary,...analysis.stats.filter(x=>!analysis.summary.includes(x.label+' '+x.value))
      .map(x=>x.label+' '+x.value)].join('　');
    for (const b of root.querySelectorAll('.dc-nav [data-ai]')) {
      if (b.dataset.ai===mode) b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    }
  }
  const update = () => art.style.transform=`translate(${dx}px,${dy}px) scale(${zoom})`;
  art.onpointerdown = event=>{art.setPointerCapture(event.pointerId);};
  art.onpointermove = event=>{
    if (art.hasPointerCapture(event.pointerId)) {dx+=event.movementX;dy+=event.movementY;update()}
  };
  slider.oninput=()=>clip(+slider.value);
  for (const r of root.querySelectorAll('[data-param]')) r.onchange=()=>run('enhance');
  listen(root,'click','[data-ai]',b=>ctx.run(()=>{
    const key=b.dataset.ai;
    if (['enhance','structure','meter','lamp'].includes(key)) return run(key);
    if (key==='desk' || key==='fit') {zoom=1;dx=dy=0;update()}
    if (key==='plus'||key==='minus') {zoom=Math.max(.5,Math.min(4,zoom*(key==='plus'?1.2:1/1.2)));update()}
    if (key==='full') card.classList.toggle('expanded');
    if (['source','process','compare'].includes(key)) clip({source:100,process:0,compare:50}[key]);
    if (key==='export') {
      const copy=document.createElement('canvas');
      copy.width=w;copy.height=h;
      copy.getContext('2d').putImageData(enhanced,0,0);
      const a=document.createElement('a');
      a.href=copy.toDataURL('image/png');a.download='原型增强预览.png';a.click();
    }
  }),signal);
  document.addEventListener('keydown',event=>{if(event.key==='Escape')card.classList.remove('expanded')},{signal});
  run('enhance');
}

export async function detect(ctx) {
  const {root,m,r,signal} = ctx;
  const photos = m?.evidence.slice().reverse() || [];
  const p=r.ref ? photos.find(item=>item.evidence_id===r.ref) : photos.find(item=>!item.observation_id) || photos[0];
  if (r.ref && !p) throw Error('未找到当前任务的原件。');
  root.innerHTML=nav('04','智能检测','ai',tools,'desk') + `<main class="ai-board" data-work="desk">
    <div class="ai-header"><div><h2>检测工作台</h2>${m?picker(ctx,'detect'):''}</div>
      <div>${link(m ? path('data',m) : '#data','返回数据中心','dc-btn')}</div></div>
    ${p ? `<div class="ai-grid ai-work">${stage(m,p)}
      <div class="ai-deskright rw-review"><section class="dc-card ai-origin">${title('aiChip','浏览器候选 · 需人工复核')}
        <div class="ai-info"><p id="rw-result" role="status">正在读取原图…</p><small>沿用原型算法，合成训练与规则匹配结果仅供参考，预览不覆盖原件。</small></div></section>
        <section class="dc-card ai-detailcard">${title('aiReview','复核意见',photoState(p))}${formPanel(ctx,p)}</section></div></div>
      <section class="dc-card ai-film"><div class="ai-filmstrip">${photos.map(item=>`<a class="ai-shot ${p===item?'is-on':''}"
        href="${path('detect',m,item.evidence_id)}"><img data-original src="${imageURL(item)}" alt="${esc(item.target_id)}">
        <div><b>${esc(item.target_id)} · ${photoState(item)}</b><small>${short(item.evidence_id)}</small></div></a>`).join('')}</div></section>` :
    empty('没有可检测的原件','请选择其他任务，或先在巡检管理抓拍。',link(m ? path('missions',m) : '#inspection','巡检管理'))}
    </main>`;
  listen(root,'click','[data-ai]',b=>{
    if (b.dataset.ai==='results') ctx.go(m ? path('data',m) : '#data');
    if (b.dataset.ai==='pick') {
      if (!photos.length) return ctx.go('#data');
      dialog('选择数据',`<div class="rw-photo-list">${photos.map(x=>
        link(path('detect',m,x.evidence_id),x.target_id+' · '+stamp(x.received_at)+' · '+short(x.evidence_id))).join('')}</div>`);
    }
    if (b.dataset.ai==='review') {
      root.querySelector('.ai-detailcard')?.scrollIntoView({block:'nearest'});
      byId('ai-review')?.elements.category.focus();
    }
  },signal);
  if (!p) return;
  await processing(ctx);
  if (!signal.aborted && byId('ai-review')) bindReview(ctx,byId('ai-review'),p.target_id,p);
}
