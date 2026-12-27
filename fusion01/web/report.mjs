import {imageURL} from './api.mjs';
import {button, csv, esc, head, link, listen, noticesFor, ordersFor, path, pill, reason, saveFile, stamp, table} from './ui.mjs';

export function exportRows(m) {
  const data = [['任务编号','点位','观察编号','时间','登记结果','类别','人工意见','更正记录','原件编号']];
  for (const o of m.observations) data.push([m.mission_id, o.target_id, o.observation_id, o.observed_at,
    o.result, o.category, o.note, o.superseded_by,
    m.evidence.filter(p=>p.observation_id===o.observation_id && p.purpose==='observation').map(p=>p.evidence_id).join(' ')]);
  saveFile(m.mission_id+'.csv', csv(data),'text/csv;charset=utf-8');
}

export async function report(ctx) {
  const {root, signal} = ctx;
  const archive = await ctx.get('/api/missions/' + ctx.m.mission_id + '/report');
  const {snapshot:m,sha256} = archive;
  if (m.mission_id !== ctx.m.mission_id || !/^[0-9a-f]{64}$/.test(sha256)) throw Error('报告编号或摘要异常');
  const c = m.coverage;
  const images = m.evidence.map(p => `<figure><img data-original src="${imageURL(p)}" alt="${esc(p.target_id)} 原件">
    <figcaption>${esc(p.target_id)}　${p.purpose === 'feedback' ? '事件补拍' : '观察原件'} · ${esc(p.source_type)}
    <br>${esc(p.evidence_id)}${p.feedback_for ? ' · 关联事件 '+esc(p.feedback_for) : ''}<br>接收　${stamp(p.received_at)}<br>SHA-256　${esc(p.sha256)}</figcaption></figure>`);
  root.innerHTML = `<div class="ix-main"><section class="ix-panel rw-report">
    ${head('ixreport','巡检报告',pill('已归档','ok'))}
    <div class="rw-sheet"><h1>${esc(m.title)}</h1>
    <p>${esc(m.mission_id)} · 团山演练 · 归档于 ${stamp(m.generated_at)}</p>
    <p>覆盖 ${c.covered} / ${c.planned}　漏检 ${c.missed}　原件 ${m.evidence.length}　事件 ${m.incidents.length}</p>
    <p>现场隐患${m.hazard_verification === 'unverified' ? '未核实' : '需另行核对'}。以下为结束时快照。补充协作单及后续进度请查当前工单。</p>
    ${m.reason ? `<p>结束说明　${esc(m.reason)}</p>` : ''}
    ${table(['巡检点位','要求','覆盖状态'],m.targets.map(t=>[esc(t.target_id+' · '+t.name),esc(t.requirement),t.covered?'已记录':'漏检']))}
    <h2>巡检记录与证据</h2>
    ${m.observations.map(o => `<p>${esc(o.target_id)}　${stamp(o.observed_at)}　${esc(ctx.cat.categories[o.category] || '正常')}
      ${o.superseded_by?' · 已更正':''}　${esc(o.note)}<br><small>${esc(o.observation_id)}　${m.evidence
        .filter(p=>p.observation_id===o.observation_id && p.purpose==='observation').map(p=>esc(p.evidence_id)).join('、')}</small></p>`).join('') || '<p>无观察</p>'}
    <div class="rw-report-images">${images.join('')}</div>
    <h2>事件与复检</h2>
    ${m.incidents.map(i => `<p>${esc(i.event_id)} · ${esc(i.evidence_id)}　${i.order ? esc(i.order.order_id) : '归档时无主单'}</p>`).join('')}
    ${m.follow_ups.map(f => `<p>${esc(f.target_id)} · ${esc(reason[f.reason])} · ${esc(f.follow_up_id)}</p>`).join('') || '<p>无新增复检要求</p>'}
    <p>归档摘要 SHA-256　<code id="report-digest">${sha256}</code></p></div>
    <div class="ix-tools">${link(path('missions',m),'任务详情')}${link(ordersFor(m),'当前工单')}${link(noticesFor(m),'任务消息')}
      ${button('csv','导出 CSV','file')}${button('json','下载归档 JSON','ixdown')}${button('print','打印 / 保存 PDF','ixreport','main')}</div>
    </section></div>`;
  document.body.classList.add('rw-print');
  listen(root,'click','[data-ix]',b=>{
    if (b.dataset.ix==='json') saveFile(m.mission_id+'.json',JSON.stringify(archive,null,2));
    if (b.dataset.ix==='csv') exportRows(m);
    if (b.dataset.ix==='print') ctx.run(async () => {
      b.disabled = true;
      try {
        await Promise.all([...root.querySelectorAll('img[data-original]')].map(img => img.decode()));
        if (!signal.aborted) window.print();
      } catch {
        throw Error('原件加载失败，暂不能打印。请刷新核对权限和原件。');
      } finally {
        b.disabled = false;
      }
    });
  },signal);
}
