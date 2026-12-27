export const byId = id => document.getElementById(id);
export const esc = v => String(v ?? '').replace(/[&<>"']/g,
  c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const icon = name => window.scene01.icon(name);
export const short = id => id?.slice(-8) || '—';
export const stamp = value => value ? new Date(value).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai', hour12:false}) : '未知';
export const day = value => new Date(+new Date(value) + 28800000).toISOString().slice(0,10);
export const state = {planned:'待执行', active:'进行中', closed:'已归档', cancelled:'已取消'};
export const reason = {missed:'漏检', abnormal:'异常', maintenance:'待维护'};
export const validObservations = m => m.observations.filter(o => !o.superseded_by);
export const abnormal = m => validObservations(m).filter(o => o.result === 'abnormal');
export const target = (m, id) => m.targets.find(t => t.target_id === id)?.name || id;
export const pill = (text, color = '') => `<span class="ix-tag ${color}">${esc(text)}</span>`;
export const link = (hash, text, style = 'ix-btn') => `<a href="${esc(hash)}" class="${style}">${esc(text)}</a>`;
export const button = (key, label, glyph = '', style = '', attr = '') =>
  `<button type="button" class="ix-btn ${style}" data-ix="${esc(key)}" ${attr}>${glyph ? icon(glyph) : ''}${esc(label)}</button>`;
export const head = (glyph, title, tools = '') =>
  `<div class="ix-head"><h2>${icon(glyph)}${esc(title)}</h2>${tools}</div>`;
export const empty = (title, message = '', tools = '') =>
  `<div class="ix-empty"><span>${icon('ixfolder')}</span><strong>${esc(title)}</strong>${message ? `<p>${esc(message)}</p>` : ''}${tools}</div>`;
export const options = (pairs, value) => pairs.map(([key, label]) =>
  `<option value="${esc(key)}" ${String(key) === String(value) ? 'selected' : ''}>${esc(label)}</option>`).join('');
export const table = (columns, rows) => `<div class="ix-list"><table><thead><tr>${columns.map(c =>
  `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(cells =>
  `<tr>${cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
export const picker = (ctx, section) => `<label class="rw-pick">巡检任务<select aria-label="巡检任务" data-mission="${section}">
  ${options(ctx.list.map(m => [m.mission_id, m.title + ' · ' + short(m.mission_id)]), ctx.m?.mission_id)}
  </select></label>`;
export const path = (page, m, ref) => '#/' + [page, m?.mission_id, ref].filter(Boolean).join('/');
export const ordersFor = m => '#/work-orders?mission_id=' + m.mission_id;
export const noticesFor = m => '#/notifications?mission_id=' + m.mission_id;

export function saveFile(name, text, mime = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], {type:mime}));
  const a = document.createElement('a');
  a.download = name;
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}

export function csv(rows) {
  return '\ufeff' + rows.map(row => row.map(cell => {
    let s = String(cell ?? '');
    if (/^[\s]*[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"','""') + '"';
  }).join(',')).join('\r\n');
}

export function dialog(title, body, confirm, onSubmit) {
  const box = byId('ix-modal');
  box.innerHTML = `<div class="ix-head"><h2 id="ix-heading">${esc(title)}</h2>
    ${button('dismiss', '', 'close', 'quiet', 'aria-label="关闭"')}</div>
    <form id="ix-form" class="ix-modalBody">${body}<p id="ix-error" role="alert"></p>
    <div class="ix-tools">${button('dismiss', confirm ? '取消' : '返回')}
      ${confirm ? `<button type="submit" class="ix-btn main">${esc(confirm)}</button>` : ''}</div></form>`;
  const form = byId('ix-form');
  form.onsubmit = event => {
    event.preventDefault();
    if (onSubmit && !form.inert) onSubmit(new FormData(form), form);
  };
  box.querySelectorAll('[data-ix=dismiss]').forEach(b => b.onclick = () => box.close());
  if (!box.open) box.showModal();
  box.scrollTop = 0;
  return form;
}

export function listen(root, event, selector, run, signal) {
  root.addEventListener(event, e => {
    const item = e.target.closest(selector);
    if (item && !item.disabled) run(item, e);
  }, {signal});
}
