import {el as node, link} from './dispatch-ui.mjs';
import {request} from './receipts.mjs';
import {names, links, qualities, modules, archive, emitted, stamp} from './telemetry-labels.mjs';
import {trends} from './telemetry-chart.mjs';
import {reviews} from './telemetry-reviews.mjs';

const byId = name => document.getElementById(name);
function time(value) {
  return value ? new Date(value).toLocaleTimeString('zh-CN', {hour12:false}) : '—';
}

function card(row) {
  const item = node('article');
  item.dataset.channel = row.channel;
  item.dataset.available = String(row.available);
  const reason = row.quality === 'ok' && !row.available ? row.freshness : row.quality;
  const value = row.unit ? row.value + ' ' + row.unit : row.fps == null ? '有帧' : row.fps + ' fps';
  item.append(node('span', names[row.channel]), node('strong', row.available ? value : '—'),
    node('span', (row.available ? '有效' : '失效 · ' + (qualities[reason] || '时间异常')) + ' · ' + time(row.sampled_at)));
  if (row.module_status) item.append(node('span', '模组' + modules[row.module_status] + (row.hint ? ' · 上游有提示' : '')));
  if (row.original_time) item.title = '采样 ' + row.original_time + '，首次接收 ' + row.received_at;
  return item;
}

export async function mountTelemetry(signal, initial) {
  const root = byId('telemetry');
  root.hidden = false;
  byId('heading').textContent = '机器人传感';
  byId('reference').textContent = '';
  const status = byId('status');
  status.textContent = '正在读取传感状态…';
  const grid = node('div', '', 'readings');
  const controls = node('p', '', 'fine');
  const source = node('p', '', 'fine');
  const chart = node('section'), inbox = node('section');
  root.replaceChildren(source, grid, controls, chart, inbox);
  let timer, children, context;
  const expirations = [];
  function clearCards() {
    for (const handle of expirations) clearTimeout(handle);
    expirations.length = 0;
    grid.replaceChildren();
  }
  // A slow proxy or a suspended poll must not extend the server's validity
  // window. Use elapsed time since the request, independent of the PC clock.
  function renderCards(channels, started) {
    clearCards();
    for (const row of Object.values(channels)) {
      const item = card(row);
      grid.append(item);
      if (!row.available) continue;
      const expire = () => item.replaceWith(card({...row,available:false,freshness:'stale',value:null,fps:null}));
      const remaining = (row.ttl_seconds-row.age_seconds)*1000 - (performance.now()-started);
      if (remaining <= 0) expire();
      else expirations.push(setTimeout(expire,remaining));
    }
  }
  function reset() {
    children?.abort();
    children = undefined;
    context = undefined;
    clearCards();
    chart.replaceChildren();
    inbox.replaceChildren();
    source.textContent = controls.textContent = byId('telemetry-count').textContent = '';
  }
  signal.addEventListener('abort', () => { clearTimeout(timer); reset(); }, {once:true});
  async function poll() {
    try {
      const started = performance.now();
      const {value:data} = await request('/api/telemetry/latest', signal);
      if (signal.aborted) return;
      byId('login').hidden = true;
      status.textContent = links[data.link] + (data.enabled ? ' · 上次成功 ' + time(data.last_success) : '');
      if (!data.enabled && !data.source) { reset(); return; }
      const identity = JSON.stringify([data.enabled,data.provider,data.source]);
      if (context !== identity) {
        reset();
        context = identity;
      }
      if (!children) {
        children = new AbortController();
        trends(chart,children.signal);
        reviews(inbox,children.signal,initial,!data.enabled);
      }
      const s = data.source;
      if (!data.enabled) {
        source.textContent = s.source_id + ' · 历史记录只读。列表显示停采前最后一次观察的状态。';
        return;
      }
      source.textContent = [s.source_id, s.origin === 'physical' ? '物理来源' : '合成数据',
        s.purpose === 'exercise' ? '演练' : '现场', archive(data.recording)].join(' · ');
      renderCards(data.channels,started);
      const {alarms, alarms_complete, buzzer} = data.controls;
      const report = alarms?.length ? '上游报告联动 · ' + alarms.map(k => names[k]).join('、') +
        (alarms_complete ? '' : '（列表不完整）') :
        alarms && data.recording ? '本次未报告联动来源' : '联动状态未知';
      controls.textContent = report + '　' + emitted(buzzer) +
        '。烟雾仅有联动信息，无法判断浓度或输入健康。';
    } catch (error) {
      if (signal.aborted) return;
      clearCards();
      source.textContent = controls.textContent = '';
      if (error.code === 'AUTH_REQUIRED') {
        reset();
        byId('login').hidden = false;
        status.textContent = '请登录操作席后查看传感状态和复核记录。';
        return;
      }
      status.textContent = '未能读取传感状态，正在重连。';
    }
    if (!signal.aborted) timer = setTimeout(poll, 1000);
  }
  await poll();
}

// Keep the shared inbox counts untouched. Only show a small, separate preview.
export async function preview(signal) {
  const aside = byId('telemetry-preview');
  try {
    const {value} = await request('/api/telemetry/alerts?pending=true&limit=3',signal);
    if (signal.aborted || !value.source) return;
    byId('telemetry-count').textContent = ' '+value.pending_count;
    aside.hidden = false;
    aside.replaceChildren(link('传感待复核 · '+value.pending_count,'/#/telemetry'));
    for (const item of value.items) {
      if (/^TEL-[a-f0-9]{32}$/.test(item.alert_id)) {
        aside.append(link(names[item.channel]+' · '+stamp(item.first_seen),'/#/telemetry?alert_id='+item.alert_id));
      }
    }
  } catch {
    if (!signal.aborted) {
      aside.hidden = false;
      aside.replaceChildren(link('传感待复核暂不可用 · 查看采集状态','/#/telemetry'));
    }
  }
}
