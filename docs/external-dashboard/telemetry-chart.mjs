import {button, el} from './dispatch-ui.mjs';
import {request} from './receipts.mjs';
import {names, reason, stamp} from './telemetry-labels.mjs';

const units = {co:'ppm', ch4:'%LEL', o2:'%VOL', h2s:'ppm', thermal:'°C'};
const hhmmss = t => new Date(t).toLocaleTimeString('zh-CN', {hour12:false});
const number = value => value.toLocaleString('zh-CN', {maximumFractionDigits:6});

function svg(tag, attrs, title) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (title) {
    const tip = svg('title', {});
    tip.textContent = title;
    node.append(tip);
  }
  return node;
}

function plot({items, channel, start, end}, page) {
  const unit = units[channel];
  const valid = [], missing = [];
  for (const row of items) {
    if (row.kind === 'gap') missing.push(row);
    else if (row.sample.quality !== 'ok' || !Number.isFinite(row.sample.value) ||
             row.sample.lag_seconds > row.sample.ttl_seconds) {
      missing.push({at:row.at, ended_at:row.at, reason:row.sample.quality === 'ok' ? 'stale' : row.sample.quality});
    } else valid.push(row);
  }
  const panel = el('div', '', 'chart-view');
  if (!items.length) {
    panel.append(el('p','此时段未观察到样本。','fine'));
    return panel;
  }
  const from = Math.max(Date.parse(start), Math.min(...items.map(row=>Date.parse(row.at))));
  const to = page ? Math.max(from, Date.parse(items[0].at)) : Date.parse(end);
  const values = valid.map(row => row.sample.value);
  const low = Math.min(...values), high = Math.max(...values);
  const bounds = valid.length ? (low === high ? number(low) : number(low)+' – '+number(high))+' '+unit : '无有效测量';
  panel.append(el('p',bounds+' · '+valid.length+' 个采样点 · '+missing.length+' 条中断或无效记录','fine'));
  const chart = svg('svg', {viewBox:'0 0 720 136', preserveAspectRatio:'none', role:'img',
    'aria-label':names[channel]+'，'+bounds+'。采样点和中断区间，可展开下方记录。'});
  const x = ms => 6 + Math.max(0, Math.min(1, (ms - from) / Math.max(1, to - from))) * 708;
  for (const row of missing) {
    const left = x(Date.parse(row.at));
    const right = x(row.ended_at ? Date.parse(row.ended_at) : to);
    chart.append(svg('rect', {x:left, y:0, width:Math.max(4, right-left), height:136, fill:'#f8d3a6'},
      stamp(row.at)+' · '+reason(row.reason)));
  }
  for (const y of [14, 68, 122]) chart.append(svg('line', {x1:0,x2:720,y1:y,y2:y,stroke:'#bdd6d2','stroke-dasharray':'4 5'}));
  // Points only. The feed has no sequence proving continuity between observations.
  for (const row of valid) {
    const value = row.sample.value;
    const y = high === low ? 68 : 122 - (value-low)/(high-low)*108;
    chart.append(svg('circle', {cx:x(Date.parse(row.at)),cy:y,r:3.8,fill:'#007567'},
      stamp(row.at)+' · '+number(value)+' '+unit));
  }
  const axis = el('div','','scale fine');
  axis.append(el('span',hhmmss(from)),el('span','橙色为缺口 · 点为样本值'),el('span',hhmmss(to)));
  panel.append(chart,axis);
  return panel;
}

function table(rows) {
  const result = el('ol');
  for (const row of rows) {
    if (row.kind === 'gap') {
      result.append(el('li',stamp(row.at)+' 至 '+(row.ended_at ? stamp(row.ended_at) : '尚未恢复')+' · '+reason(row.reason)));
    } else {
      const s = row.sample;
      const text = s.quality !== 'ok' ? reason(s.quality) : s.lag_seconds > s.ttl_seconds ?
        '接收时已过期' : number(s.value)+' '+s.unit;
      const item = el('li',s.original_time+' · '+text);
      item.append(el('span','首次接收 '+s.received_at+' · 相差 '+number(s.lag_seconds)+' 秒'));
      result.append(item);
    }
  }
  return result;
}

export function trends(root, signal) {
  const header = el('div','','telemetry-head'), choice = el('select');
  choice.id = 'trend-channel';
  choice.setAttribute('aria-label','选择曲线通道');
  for (const key of Object.keys(units)) choice.add(new Option(names[key],key));
  header.append(el('h2','近期曲线'), choice);
  const note = el('p','按采样时刻显示最近 24 小时，每页最多 300 条。','fine');
  const body = el('div'), nav = el('nav'), details = el('details');
  const summary = el('summary','采样与缺口明细'), records = el('div','','trend-records');
  details.append(summary,records);
  details.hidden = true;
  root.append(header,note,body,nav,details);
  let pending, older = false, busy = false;
  const timer = setInterval(() => {
    if (!older && !busy && !details.open && !nav.contains(document.activeElement)) load();
  },10000);
  signal.addEventListener('abort', () => clearInterval(timer), {once:true});
  async function load(cursor) {
    older = !!cursor;
    busy = true;
    pending?.abort();
    pending = new AbortController();
    const next = AbortSignal.any([pending.signal,signal]);
    const query = new URLSearchParams({channel:choice.value, limit:'300'});
    if (cursor) query.set('cursor',cursor);
    try {
      const {value} = await request('/api/telemetry/history?'+query,next);
      if (next.aborted) return;
      body.replaceChildren(plot(value,!!cursor));
      details.hidden = !value.items.length;
      details.ontoggle = () => {
        if (details.open) records.replaceChildren(table(value.items));
      };
      if (details.open) records.replaceChildren(table(value.items));
      nav.replaceChildren();
      if (cursor) nav.append(button('返回最新',()=>load(), 'secondary'));
      if (value.next_cursor) nav.append(button('更早记录',()=>load(value.next_cursor),'secondary'));
    } catch (error) {
      if (next.aborted) return;
      body.replaceChildren(el('p',error.code === 'INVALID_CURSOR' ? '分页已过期，请返回最新。' : '曲线暂不可用，请重新查询。'));
      details.hidden = true;
      nav.replaceChildren(button('返回最新',()=>load(),'secondary'));
    } finally {
      if (!next.aborted) busy = false;
    }
  }
  choice.onchange = () => {
    body.replaceChildren();
    nav.replaceChildren();
    details.open = false;
    details.hidden = true;
    load();
  };
  load();
}
