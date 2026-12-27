import {byId, dialog, empty, esc, icon, link, listen, pill, stamp} from './ui.mjs';
import {orderID, photoID} from './dispatch-ui.mjs';

const states = {draft:'草稿',incomplete:'提取不完整',pending_review:'待审核',approved:'已审核 · 待核验',
  verified:'待发布',released:'已发布',withdrawn:'已撤回',superseded:'已替代',rejected:'已拒绝',
  expired:'已过期',scheduled:'未生效'};
const outcomes = {no_corpus:'当前没有已发布的可用资料', conflict:'检索内容存在冲突，请核对版本',
  integrity_failure:'原件完整性未通过校验', insufficient_applicability:'缺少可核验的适用范围',
  wrong_equipment:'资料与所选设备不匹配', no_match:'未找到可引用资料'};
const labels = {search:'知识检索',documents:'工程资料',lessons:'待审经验'};
const revisionPattern = /^ENG-[A-Za-z0-9_-]{1,80}@[1-9][0-9]{0,9}$/;
const button = (key,content,style='') =>
  `<button type="button" data-ka="${key}" class="k-btn ${style}">${content}</button>`;
const head = (glyph,title,tools='') =>
  `<div class="k-head"><h2>${icon(glyph)}${title}</h2>${tools}</div>`;
const state = (entry, mode) => mode==='lessons' ? '待审核' :
  mode==='search' && entry.fixture ? '演练资料' : states[entry.status || entry.release] || entry.status || '状态未知';
const reference = entry => entry.revision || entry.id || entry.document_id;
const excerpt = entry => entry.body || entry.text || entry.source || '';
const sha = (label,value) => value?`<p>${label}　<code>${esc(value)}</code></p>`:'';

function scope(row) {
  const titles = {asset_ids:'设备',categories:'类别',locations:'位置',spatial_ids:'空间'};
  if (row.scope?.all) return '通用';
  return Object.entries(row.scope || {}).filter(([,values])=>Array.isArray(values)).map(([k,values])=>
    (titles[k]||k)+' '+values.join('、')).join(' · ') || '未标注';
}

function view(row, mode) {
  const refs = mode==='lessons' ? `<div class="rw-links">
    ${orderID.test(row.work_order_id) ? link('#/work-orders/'+row.work_order_id,'打开原工单') : ''}
    ${row.evidence_refs.filter(id=>photoID.test(id)).map(id=>link('/api/evidence/'+id+'/image',id,'')).join('')}</div>`:'';
  const audit = mode==='lessons' ? button('reject','驳回')+button('approve','审核通过','solid') : '';
  const place = [row.section,row.page && '第 '+row.page+' 页',row.publisher,row.edition].filter(Boolean).join(' · ');
  return `<section class="k-panel k-preview">${head('fxRule','原文与证据',
    mode==='documents'?button('read','版本记录','link'):'')}
    <div class="k-source"><div class="k-between"><strong>${esc(row.document_id)}</strong>${pill(state(row,mode),row.fixture?'gold':'ok')}</div>
      <h3>${esc(row.title)}</h3><code>${esc(reference(row))}</code>
      <div class="k-meta"><p><span>来源</span>${esc(row.source || row.incident_id || '未标注')}</p>
      <p><span>版本</span>${esc(row.version || row.revision || '待审核')}</p>
      ${mode==='lessons'?'':'<p><span>适用</span>'+esc(scope(row))+'</p>'}</div>
      ${place?'<small>'+esc(place)+'</small>':''}
      <p class="rw-text">${esc(excerpt(row))}</p>${refs}
      ${row.match?`<div class="k-picked">${icon('tpLink')}<span>本地检索 · 第 ${esc(row.match.rank)} 条　${esc(reference(row))}</span></div>`:''}
      ${row.fixture?'<small>演练资料，仅供演练参考。</small>':''}
      ${sha('原件摘要',row.source_sha256)}${sha('段落摘要',row.sha256)}
      ${row.conflict?'<p class="rw-danger">存在未解决的资料冲突。</p>':''}</div>
    <div class="k-actions">${button('read','查看原文')}${audit}</div></section>`;
}

async function inspect(ctx,row,refresh,offset=0) {
  const revision=row.revision || row.document_id+'@'+row.version;
  if (!revisionPattern.test(revision)) {
    dialog('原文与来源', `<h3>${esc(row.title)}</h3><code>${esc(reference(row))}</code>
      <p>${esc(row.source || row.incident_id)}　${esc(row.section)}　${esc(row.page)}</p>
      <p class="rw-text">${esc(excerpt(row))}</p>${sha('段落 SHA-256',row.sha256)}
      ${sha('版本摘要',row.revision_digest)}${sha('原件 SHA-256',row.source_sha256)}`);
    return;
  }
  const doc=await ctx.get('/api/knowledge/documents/'+revision+'?offset='+offset);
  if (doc.revision!==revision || (row.digest || row.revision_digest)!==doc.digest) {
    throw Error('资料版本或摘要已变化，请刷新后重新打开。');
  }
  const canReview=doc.status==='pending_review' && !doc.next_offset && doc.chunks.length>0;
  const form=dialog('工程资料 · '+revision, `<h3>${esc(doc.title)}</h3><p>${esc(doc.source)} · ${esc(state(doc,'documents'))}</p>
    <p>适用范围　${esc(scope(doc))}</p>
    ${sha('版本摘要',doc.digest)}${doc.intact?'':'<p class="rw-danger">原件完整性检查未通过</p>'}
    <details><summary>版本记录（${doc.history.length}）</summary>
      ${doc.history.map(item=>`<p>${esc(item.revision)} · ${stamp(item.at)} · ${esc(item.actor)} · ${esc(item.action)}
        <br>${esc(item.reason)}</p>`).join('')}</details>
    ${doc.chunks.map(part=>`<p class="rw-text">${esc(part.section)} · ${esc(part.id)}<br>${esc(part.text)}</p>`).join('') || '<p>暂无提取内容</p>'}
    ${offset?'<button class="ix-btn" type="button" data-prev>上一页</button>':''}
    ${doc.next_offset!=null?'<button class="ix-btn" type="button" data-next>下一页</button>':''}
    ${canReview?`<div class="rw-actions"><button class="ix-btn" type="button" data-review="reject">驳回资料</button>
      ${doc.intact?'<button class="ix-btn main" type="button" data-review="approve">审核通过</button>':''}</div>`:''}`);
  const page = n=>ctx.run(()=>inspect(ctx,row,refresh,n));
  for (const element of form.querySelectorAll('[data-review]')) {
    element.onclick=()=>review(ctx,doc,element.dataset.review,refresh);
  }
  if (offset) form.querySelector('[data-prev]').onclick=()=>page(offset-10);
  if (doc.next_offset!=null) form.querySelector('[data-next]').onclick=()=>page(doc.next_offset);
}

function review(ctx,row,action,refresh) {
  const doc=revisionPattern.test(row.revision);
  if (!doc && !/^EXP-[a-f0-9]{32}$/.test(row.document_id)) throw Error('待审经验编号异常');
  const yes=action==='approve';
  const path=doc?'documents/'+row.revision:'lessons/'+row.document_id;
  const note=doc ? `${sha('版本摘要',row.digest)}<p>本次只记录审核决定，核验和发布由管理员另行执行。</p>
    <div class="ix-fields"><label class="ix-span">审核意见<textarea name="reason" maxlength="500" required></textarea></label></div>` :
    `<p class="rw-text">${esc(row.body)}</p><p>请核对原工单、经验内容与来源，确认后将记录本次审核决定。</p>`;
  dialog((yes?'审核通过':'驳回')+(doc?'工程资料':'经验'),`<h3>${esc(row.title)}</h3><code>${esc(reference(row))}</code>${note}`,
    yes?'确认通过':'确认驳回',(fields,form)=>ctx.run(async()=>{
      const reason=fields.get('reason')?.trim();
      if (doc && !reason) throw Error('请填写审核意见。');
      form.inert=true;
      try {
        const data=doc?{action,digest:row.digest,reason}:{action};
        const result=await ctx.get('/api/knowledge/'+path+'/review',data);
        if (result.document_id!==row.document_id || result.status!==(yes?'approved':'rejected') ||
            (doc && (result.revision!==row.revision || result.digest!==row.digest))) {
          throw Error('审核回执不匹配，请核对待审队列。');
        }
      } catch (e) {
        if (ctx.signal.aborted) return;
        byId('ix-modal').close();
        if (e.code==='AUTH_REQUIRED') throw e;
        throw Error('请刷新核对审核状态。'+(e.code?e.message:'本次审核结果未确认。'));
      }
      if (ctx.signal.aborted) return;
      byId('ix-modal').close();
      window.scene01.note(row.document_id+' · '+(yes?'审核通过':'已驳回'));
      await refresh();
    }));
}

export async function knowledge(ctx) {
  const {root,signal} = ctx;
  root.className='k-host';
  let query=ctx.r.q || '裂缝', mode='search', rows=[], next, selected=0, generation=0;
  function render(hint='') {
    const row=rows[selected];
    root.innerHTML=`<div class="k-shell"><div class="k-top"><h1><i>09</i>知识中心</h1>
      <form data-kf="search"><label>${icon('ixsearch')}<input name="query" type="search" autocomplete="off"
      value="${esc(query)}" placeholder="检索病害、资料或点位" aria-label="统一检索" maxlength="200" required></label>
      <button class="k-btn solid">搜索</button></form><div class="k-row">
      ${button('ask',icon('kAsk')+'知识问答','k-ask')}${button('reload',icon('ixrefresh')+'刷新')}</div></div>
      <div class="k-layout"><aside class="k-panel k-side">${head('fxGrid','知识分类')}
      <div class="k-menu">${Object.entries(labels).map(([k,t],i)=>button(k,icon(['ixsearch','ixfolder','ixreport'][i])+
        '<span>'+t+'</span>','k-filter'+(mode===k?' on':''))).join('')}</div>
      ${head('time','审核与版本')}<div class="k-hlp">工程资料由管理流程核验、发布。经验审核仅作用于所选文档。</div></aside>
      <section class="k-panel k-results">${head('file',labels[mode]+' <em>'+rows.length+'</em>')}
      <div class="k-feed">${hint||rows.map((d,i)=>button('choose:'+i,
        `<span class="k-item-top">${icon('file')}<b>${esc(d.title || d.document_id)}</b>
        <span class="k-version">${esc(state(d,mode))}</span></span><span class="k-item-text">${esc(excerpt(d))}</span>
        <span class="k-item-foot">${esc(reference(d))}</span>`,'k-hit'+(i===selected?' on':''))).join('') ||
        empty(mode==='lessons'?'暂无待审经验':mode==='documents'?'暂无工程资料':'未找到可引用资料')}
        ${next?button('more','加载更多'):''}</div></section>
      ${row?view(row,mode):`<section class="k-panel k-preview">${head('fxRule','原文与证据')}${empty('选择资料查看原文')}</section>`}
      </div></div>`;
  }
  async function load(more=false) {
    const request=++generation;
    if (!more) { rows=[];selected=0;next=null;render(empty('正在读取')); }
    try {
      const page=await ctx.get('/api/knowledge/'+mode+(more?'?after='+encodeURIComponent(next):''),
        mode==='search'?{query}:undefined);
      if (request!==generation) return;
      rows=rows.concat(mode==='search'?page.results.map(item=>({...item,
        match:page.matches.find(entry=>entry.id===item.id)})):page[mode]);
      next=page.next_cursor;
      render(mode==='search' && !rows.length ? empty(outcomes[page.outcome] || '未找到可引用资料') : '');
    } catch (e) {
      if (signal.aborted || request!==generation) return;
      if (!e.indexNotReady) { render(empty('资料读取失败')); throw e; }
      render(empty('本地知识索引未初始化','请在当前工作树的知识库目录执行本地 seed 与 index，再刷新。详见 fusion01/README.md。',button('reload','重新读取')));
    }
  }
  listen(root,'submit','[data-kf=search]',(form,e)=>{
    e.preventDefault();
    const q=form.elements.query.value.trim();
    if (!q) { form.elements.query.focus();return; }
    ctx.go('#/knowledge?q='+encodeURIComponent(q));
  },signal);
  listen(root,'click','[data-ka]',el=>ctx.run(async()=>{
    const [cmd,k]=el.dataset.ka.split(':');
    if (Object.hasOwn(labels,cmd)) { mode=cmd; return load(); }
    if (cmd==='reload' || cmd==='more') return load(cmd==='more');
    if (cmd==='choose') {
      const y=root.querySelector('.k-feed').scrollTop;
      selected=+k;render();
      root.querySelector('.k-feed').scrollTop=y;
      if (innerWidth<=900) root.querySelector('.k-preview').scrollIntoView({block:'start'});
    }
    if (cmd==='ask') {
      dialog('知识问答',`<p>按问题检索当前知识库，展示命中的原文段落和来源。此功能只做本地检索。</p>
        <div class="ix-fields"><label class="ix-span">问题<textarea name="question" maxlength="200" required></textarea></label></div>`,
        '检索原文',(data,form)=>{
          const phrase=data.get('question').trim();
          if (!phrase) { form.elements.question.focus();return; }
          byId('ix-modal').close();
          ctx.go('#/knowledge?q='+encodeURIComponent(phrase));
        });
    }
    if (cmd==='read') return inspect(ctx,rows[selected],load);
    if (mode==='lessons' && ['reject','approve'].includes(cmd)) review(ctx,rows[selected],cmd,load);
  }),signal);
  await ctx.run(load);
}
