import {request} from './receipts.mjs';
import {links, modules, qualities} from './telemetry-labels.mjs';
import {esc, stamp} from './ui.mjs';

const instruments = {ch4:'CH₄',o2:'O₂',co:'CO',h2s:'H₂S',thermal:'热像峰值'};
const status = (value, yes, no) => value == null ? '未知' : value ? yes : no;

export function project(data, elapsed) {
  const active = data?.enabled && data.link === 'connected' && elapsed < 5000;
  const rows = Object.entries(instruments).map(([key,label]) => {
    const item = data?.channels?.[key];
    const fresh = active && item?.available && Number.isFinite(item.value) &&
      (item.ttl_seconds - item.age_seconds)*1000 > elapsed;
    const detail = !active ? '未知' : item?.module_status === 'timeout' ? '未知 · 超时' :
      '未知 · ' + (qualities[item?.quality === 'ok' ? 'stale' : item?.quality] || '缺测');
    const alert = fresh && (item.hint || data.controls.alarms?.includes(key));
    return {key,label,time:fresh ? item.sampled_at : null, alert,
      value:fresh ? item.value + ' ' + item.unit : detail,
      hint:fresh ? (modules[item.module_status] || '') : ''};
  });
  const alarms = active && data.controls.alarms_complete ? data.controls.alarms : null;
  const smoke = alarms ? alarms.includes('smoke') || (data.recording ? false : null) : null;
  rows.push({key:'smoke',label:'烟雾触发',alert:smoke,value:status(smoke,'已触发','未报告')},
    {key:'buzzer',label:'蜂鸣器',alert:active && data.controls.buzzer,
      value:status(active ? data.controls.buzzer : null,'鸣响','未鸣响')});
  const synthetic = data?.source?.origin === 'synthetic';
  const source = data?.source ? data.source.source_id + (synthetic ? ' · 模拟' : ' · 物理来源') : '无模拟源';
  const label = !data ? '读取失败' : active ? '已连接' : data.link === 'connected' ? '读数过期' : links[data.link] || '未知';
  return {rows, source, label, active, canInsert:active && synthetic && rows.some(r=>r.time)};
}

export function monitor(expired) {
  let controller, timer, aging, telemetry, robot, frame, lastPoll, unavailable, frameError = false, paused = false;
  function snapshot() {
    return project(telemetry, performance.now() - lastPoll);
  }
  function clearFrame() {
    if (frame) URL.revokeObjectURL(frame);
    frame = undefined;
  }
  function paint() {
    if (!controller) return;
    const sample = snapshot();
    const fresh = robot?.enabled && robot.camera_fresh && performance.now()-lastPoll < 5000;
    const ready = fresh && robot.source === 'mock';
    const camera = unavailable ? '相机状态读取失败' : !robot?.enabled ? '未接入相机' :
      robot.id + (robot.source === 'mock' ? ' · 模拟' : ' · 现场') + (fresh ? ' · 相机就绪' : ' · 相机未就绪');
    for (const el of document.querySelectorAll('[data-camera]')) el.textContent = camera + (ready && frameError ? ' · 预览读取失败，正在重试' : '');
    for (const el of document.querySelectorAll('[data-capture]')) el.disabled = !ready || frameError;
    for (const el of document.querySelectorAll('[data-insert]')) el.disabled = !sample.canInsert;
    if (!ready || paused) clearFrame();
    for (const el of document.querySelectorAll('[data-preview]')) {
      if (!frame) el.textContent = !ready ? camera : paused ? '预览已暂停' :
        frameError ? '画面读取失败，正在重试' : '正在获取画面';
      else {
        let img = el.querySelector('img');
        if (!img) {
          img = new Image();
          img.alt = 'TRON1 模拟 · RGB1 实时画面';
          el.replaceChildren(img);
        }
        if (img.src !== frame) img.src = frame;
      }
    }
    const times = sample.rows.filter(r=>r.time).map(r=>r.time).sort();
    for (const el of document.querySelectorAll('[data-readings]')) {
      el.innerHTML = `<div class="rw-samples" data-link="${sample.active ? 'connected' : 'unavailable'}">
        ${sample.rows.map(r => `<div data-channel="${r.key}" class="${r.alert ? 'rw-danger' : ''}" title="${esc(r.hint || '')}">
          <small>${esc(r.label)}</small><b>${esc(r.value)}</b></div>`).join('')}</div>
        <small class="rw-source">${esc(sample.source)} · ${esc(sample.label)}${times.length ? ' · '+stamp(times.at(-1)) : ''}</small>`;
    }
  }
  async function poll(signal) {
    const started = performance.now();
    const timeout = AbortSignal.any([signal,AbortSignal.timeout(2700)]);
    const [sensors, camera] = await Promise.allSettled([
      request('/api/telemetry/latest', timeout), request('/api/robots', timeout),
    ]);
    if (signal.aborted) return;
    if ([sensors,camera].some(res=>res.reason?.code === 'AUTH_REQUIRED')) return expired();
    lastPoll = started;
    telemetry = sensors.value?.value;
    robot = camera.value?.value.robots[0];
    unavailable = !!camera.reason;
    paint();
    const visible = [...document.querySelectorAll('[data-preview]')].some(el =>
      !el.closest('[inert],dialog:not([open]),[hidden]') && el.getClientRects().length);
    if (robot?.camera_fresh && robot.source === 'mock' && !paused && visible) {
      try {
        const response = await fetch('/api/robots/'+encodeURIComponent(robot.id)+'/frame',
          {signal:timeout,cache:'no-store',credentials:'same-origin',redirect:'error'});
        if (response.status === 403) return expired();
        if (!response.ok || !/^image\/(jpeg|png)\b/.test(response.headers.get('content-type'))) throw Error();
        const blob = await response.blob();
        if (signal.aborted) return;
        clearFrame();
        frame = URL.createObjectURL(blob);
        frameError = false;
      } catch {
        if (signal.aborted) return;
        clearFrame();
        frameError = true;
      }
      paint();
    } else {
      frameError = false;
      if (!visible) clearFrame();
    }
    if (!signal.aborted) timer = setTimeout(() => poll(signal), 1050);
  }
  function stop() {
    controller?.abort();
    controller = robot = telemetry = undefined;
    frameError = paused = false;
    clearTimeout(timer);
    clearInterval(aging);
    clearFrame();
    for (const el of document.querySelectorAll('[data-preview],[data-readings],[data-camera]')) el.replaceChildren();
  }
  return {
    start() {
      if (controller) return;
      controller = new AbortController();
      poll(controller.signal);
      aging = setInterval(() => { if (performance.now()-lastPoll > 1400) paint(); }, 300);
    },
    paint, stop,
    resume() { paused = false; paint(); },
    toggle() { paused = !paused; paint(); return paused; },
    insert() {
      const sample = snapshot();
      if (!sample.canInsert) throw Error('模拟读数已失效，请等待重新采样。');
      return '【模拟读数 · ' + sample.source + '】' + sample.rows.map(r =>
        r.label + ' ' + r.value + (r.time ? '（'+stamp(r.time)+'）' : '')).join('，');
    },
  };
}
