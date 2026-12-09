// Run with Electron 38 or later. The fixture starts on ephemeral loopback ports.
'use strict';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {mkdtempSync, rmSync, writeFileSync} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {app, BrowserWindow} = require('electron');

const children = new Set();
const root = path.join(__dirname, '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const profile = mkdtempSync(path.join(os.tmpdir(), 'roadwatch-browser-test-'));
const preload = path.join(profile, 'camera-probe.cjs');
app.setPath('userData', profile);
app.on('window-all-closed', () => {});
writeFileSync(preload, `
  const stats = window.cameraTest = {active: 0, opens: 0, peak: 0, statusReads: 0, urls: new Set()};
  const fetchOriginal = window.fetch;
  window.fetch = (input, options) => {
    if (input === '/api/events' && options?.method === 'POST' && stats.failNextEvidenceReport) {
      stats.failNextEvidenceReport = false;
      return Promise.resolve(new Response(JSON.stringify({error: '模拟事件写入失败'}), {status: 500}));
    }
    if (/^\\/api\\/robots(?:$|\\/.*\\/status$)/.test(input)) stats.statusReads++;
    if (!/^\\/api\\/robots\\/.*\\/stream$/.test(input)) return fetchOriginal(input, options);
    stats.opens++; stats.active++; stats.peak = Math.max(stats.peak, stats.active);
    options.signal.addEventListener('abort', () => stats.active--, {once: true});
    return fetchOriginal(input, options).then(async response => {
      if (!response.ok || !response.body) return response;
      if (stats.holdStream) {
        await new Promise((resolve, reject) => {
          stats.resumeStream = resolve;
          options.signal.addEventListener('abort', () => reject(options.signal.reason), {once: true});
        });
      }
      const splitter = new TransformStream({
        transform(chunk, output) {
          output.enqueue(chunk.subarray(0, 2));
          output.enqueue(chunk.subarray(2, 5));
          if (chunk.length > 5) output.enqueue(chunk.subarray(5));
        }
      });
      return new Response(response.body.pipeThrough(splitter), {status: response.status, headers: response.headers});
    });
  };
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = blob => {
    const url = create(blob);
    if (/^image\\/(jpeg|png)$/.test(blob.type)) stats.urls.add(url);
    return url;
  };
  URL.revokeObjectURL = url => { stats.urls.delete(url); revoke(url); };
`);

async function eventually(read, check, label) {
  const until = Date.now() + 12000;
  let value;
  while (Date.now() < until) {
    value = await read();
    if (check(value)) return value;
    await pause(80);
  }
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}

function runPython(args, env = {}) {
  const child = spawn(process.env.PYTHON || 'python3', args, {
    cwd: root, env: {...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env},
    stdio: ['ignore', 'pipe', 'pipe']
  });
  children.add(child);
  child.once('exit', () => children.delete(child));
  return new Promise((resolve, reject) => {
    let output = '', errors = '';
    const timeout = setTimeout(() => reject(new Error(errors || 'Python startup timed out')), 5000);
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4096); });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => {
      clearTimeout(timeout);
      reject(new Error(`Python exited with ${code}: ${errors}`));
    });
    child.stdout.on('data', chunk => {
      output += chunk;
      const address = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (address) { clearTimeout(timeout); resolve({child, url: address[0]}); }
    });
  });
}

async function stopPython(child) {
  if (!children.has(child)) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  await exited;
}

async function openSeat(url) {
  const window = new BrowserWindow({
    show: false, width: 1280, height: 900,
    webPreferences: {backgroundThrottling: false, contextIsolation: false, preload}
  });
  const loaded = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`DOM readiness timed out at ${url}`)), 10000);
    window.webContents.once('dom-ready', () => { clearTimeout(timeout); resolve(); });
    window.loadURL(url).catch(error => { clearTimeout(timeout); reject(error); });
  });
  await loaded;
  const exec = script => window.webContents.executeJavaScript(script, true);
  return {
    window, exec,
    state: () => exec(`(() => {
      const get = name => document.querySelector('.robot-camera [data-camera="' + name + '"]');
      const image = get('image');
      return {
        title: document.querySelector('#app h1')?.textContent,
        state: get('state')?.textContent, source: get('source')?.textContent,
        codec: get('codec')?.textContent, time: get('received')?.textContent,
        image: image?.getAttribute('src'), width: image?.naturalWidth,
        active: cameraTest.active, opens: cameraTest.opens, peak: cameraTest.peak,
        urls: cameraTest.urls.size, polls: cameraTest.statusReads,
        fullscreen: document.querySelector('.robot-camera-fullscreen')?.open,
        fullImage: document.querySelector('.robot-camera-fullscreen img')?.getAttribute('src')
      };
    })()`),
    click: name => exec(`document.querySelector('.robot-camera [data-camera="${name}"]').click()`)
  };
}

async function verifyEvidence(seat, otherSeat) {
  const click = name => seat.exec(`document.querySelector('.inspection-evidence [data-evidence="${name}"]').click()`);
  const state = () => seat.exec(`(() => {
    const dialog = document.querySelector('.inspection-evidence');
    const image = dialog.querySelector('img');
    return {
      open: dialog.open, feedback: dialog.querySelector('[role=status]').textContent,
      image: image.getAttribute('src'), width: image.naturalWidth,
      source: dialog.querySelector('[data-evidence=source]').textContent,
      eventCount: document.querySelectorAll('.feed-grid [data-event]').length,
      eventKpi: Number(document.querySelector('.kpi-grid .kpi-value')?.textContent),
      heading: document.querySelector('.detail-heading p')?.textContent,
      details: document.querySelector('.detail-layout')?.textContent,
      detailImage: document.querySelector('.detail-layout .evidence-image img')?.getAttribute('src')
    };
  })()`);
  const initial = await state();
  await seat.click('capture');
  const captured = await eventually(state, value => /抓拍成功/.test(value.feedback) && value.width === 96,
    'inspection capture and original PNG preview');
  assert.match(captured.image, /^\/api\/evidence\/EV-[0-9A-F]{32}\/image$/);
  assert.equal(captured.source, 'Mock 测试机器人');
  assert.equal(captured.eventCount, initial.eventCount);
  await eventually(() => seat.exec("document.querySelector('.inspection-evidence [name=category]').options.length"),
    count => count > 1, 'inspection categories');
  await seat.exec(`(() => {
    const form = document.querySelector('.inspection-evidence form');
    for (const [key, value] of Object.entries({
      mission_id: 'M-100', inspection_point_id: 'P02-LIN', category: 'lining_crack',
      description: 'Browser test observation', risk_level: 'medium', reported_by: '值班员'
    })) form.elements.namedItem(key).value = value;
  })()`);
  await click('save');
  await eventually(state, value => /登记信息均已保存/.test(value.feedback), 'save annotation without event');
  assert.equal((await state()).eventCount, initial.eventCount);
  await click('close');
  await seat.click('evidence');
  await eventually(() => seat.exec("document.querySelector('.inspection-evidence [name=description]').value"),
    value => value === 'Browser test observation', 'reopen saved annotation');
  await seat.exec('window.cameraTest.failNextEvidenceReport = true');
  await click('report');
  const failed = await eventually(state, value => /上报失败，原图已保存，可重试/.test(value.feedback),
    'report failure keeps captured evidence');
  assert.equal(failed.image, captured.image);
  assert.equal(failed.eventCount, initial.eventCount);
  await seat.exec(`(() => {
    const report = document.querySelector('.inspection-evidence [data-evidence=report]');
    report.click();
    report.click();
  })()`);
  const sent = await eventually(state, value => /上报成功/.test(value.feedback), 'report retry');
  assert.equal(sent.eventCount, initial.eventCount + 1);
  assert.equal(sent.eventKpi, initial.eventKpi + 1);
  await click('event');
  const detail = await eventually(state, value => value.detailImage === captured.image, 'original linked in event detail');
  assert.match(detail.details, /Browser test observation/);
  assert.match(detail.details, /Mock 抓拍/);
  assert.match(detail.details, /中台接收时间/);
  assert.match(detail.details, /开始分析/);
  const shanghaiTime = await seat.exec(`(async () => {
    const feed = await (await fetch('/api/events')).json();
    const event = feed.events.find(item => item.image_url === ${JSON.stringify(captured.image)});
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23'
    }).format(new Date(event.time));
  })()`);
  assert.ok(detail.heading.includes(shanghaiTime));
  await seat.exec(`(() => {
    for (let step = 0; step < 14; step++) document.querySelector('[data-action=analysis-step]').click();
  })()`);
  const order = await eventually(state, value => /工单草案已生成/.test(value.details), 'existing work order draft');
  assert.match(order.details, /协同分析完成/);
  await seat.exec("document.querySelector('#nav-home').click()");
  await eventually(state, value => value.eventCount === initial.eventCount + 1, 'event feed count persists after navigation');
  await otherSeat.exec("document.querySelector('#nav-home').click()");
  await eventually(() => otherSeat.exec(`document.querySelector('.feed-grid img[src="${captured.image}"]') !== null`),
    Boolean, 'second seat receives event via incremental feed');
  console.log('Evidence preview, draft, safe retry, event detail and dashboard stats passed');
}

async function main() {
  let mock = await runPython(['tests/mock_robot.py', '--port', '0']);
  const port = new URL(mock.url).port;
  const server = await runPython(['server.py', '--port', '0'], {
    ROBOT_ID: 'MOCK-TRON1', ROBOT_ENABLED: 'true', ROBOT_BASE_URL: mock.url, ROBOT_SOURCE: 'mock',
    ROBOT_STATUS_INTERVAL: '0.15', ROBOT_CONNECT_TIMEOUT: '0.5', ROBOT_READ_TIMEOUT: '1',
    ROBOT_MAX_FRAME_AGE: '1.5', ROBOT_RECONNECT_MAX_DELAY: '0.5',
    EVIDENCE_DATA_DIR: path.join(profile, 'inspection-evidence-data')
  });
  console.log('Mock Robot and dashboard are listening');
  const home = await openSeat(server.url);
  const patrol = await openSeat(server.url + '/#tunnel');
  const ready = view => view.state === '在线' && view.image?.startsWith('blob:') && view.width > 0;
  const first = await eventually(home.state, ready, 'command center displays JPEG');
  const second = await eventually(patrol.state, ready, 'patrol center displays JPEG');
  console.log('Both seats display the Mock JPEG stream');
  assert.match(first.title, /指挥中心/);
  assert.match(second.title, /巡检任务中心/);
  for (const seat of [first, second]) {
    assert.match(seat.codec, /^JPEG/);
    assert.equal(seat.source, 'Mock 测试流');
    assert.equal(seat.active, 1);
  }

  await home.click('fullscreen');
  await eventually(home.state, view => view.fullscreen && view.fullImage?.startsWith('blob:'), 'fullscreen');
  await home.exec("document.querySelector('.robot-camera-fullscreen button').click()");
  await eventually(home.state, view => !view.fullscreen && !view.fullImage, 'fullscreen closes');

  await home.click('demo');
  const demo = await eventually(home.state, view => view.state === '模拟演示' && view.width > 0, 'demo photograph');
  assert.equal(demo.source, '演示图像');
  assert.equal(demo.active, 0);
  assert.equal(demo.urls, 0);
  await pause(1150);
  assert.equal((await home.state()).polls, demo.polls);
  assert.equal((await patrol.state()).opens, 1);
  await home.click('live');
  await eventually(home.state, ready, 'live mode returns');
  await home.click('reconnect');
  const reconnected = await eventually(home.state, ready, 'manual preview reconnect');
  assert.equal(reconnected.opens, 3);
  assert.equal(reconnected.peak, 1);
  assert.equal((await patrol.state()).opens, 1);

  await home.exec("document.querySelector('#nav-messages').click()");
  const unmounted = await eventually(home.state, view => !view.state && !view.active && !view.urls, 'route cleanup');
  await pause(1150);
  assert.equal((await home.state()).polls, unmounted.polls);
  await home.exec("document.querySelector('#nav-home').click()");
  await eventually(home.state, ready, 'mount after navigation');
  await home.exec("window.dispatchEvent(new PageTransitionEvent('pagehide'))");
  await eventually(home.state, view => !view.active && !view.urls, 'pagehide cleanup');
  await home.exec("window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))");
  await eventually(home.state, ready, 'pageshow restores live preview');
  home.window.setSize(600, 820);
  await eventually(() => home.exec(`(() => {
    const body = document.querySelector('.robot-camera-body');
    return innerWidth <= 700 && body.scrollWidth <= body.clientWidth;
  })()`), Boolean, 'narrow monitor layout');
  home.window.setSize(1280, 900);
  console.log('Mode switching, fullscreen, manual reconnect and resource cleanup passed');

  await stopPython(mock.child);
  await eventually(home.state, view => view.state === '离线' && !view.image && !view.active && !view.urls,
    'offline releases the previous video');
  await home.exec('cameraTest.holdStream = true');
  mock = await runPython(['tests/mock_robot.py', '--port', port, '--scenario', 'png']);
  await eventually(home.state, view => view.state === '等待视频帧' && !view.image && view.active === 1,
    'reconnected status waits for a new frame');
  await eventually(() => home.exec("typeof cameraTest.resumeStream === 'function'"), Boolean, 'new stream is held');
  await home.exec('cameraTest.holdStream = false; cameraTest.resumeStream()');
  for (const seat of [home, patrol]) {
    await eventually(seat.state, view => ready(view) && /^PNG/.test(view.codec) && view.width === 96, 'PNG recovery');
  }
  await verifyEvidence(home, patrol);
  await stopPython(mock.child);
  mock = await runPython(['tests/mock_robot.py', '--port', port, '--scenario', 'stale']);
  const stale = await eventually(home.state, view => view.state === '图像过期' && !view.image, 'stale image is cleared');
  assert.notEqual(stale.time, '—');
  assert.ok(stale.urls <= 2);

  const fileSeat = await openSeat(pathToFileURL(path.join(root, 'index.html')).href);
  const fileDemo = await eventually(fileSeat.state, view => view.state === '模拟演示' && view.width > 0, 'file mode demo');
  assert.equal(fileDemo.opens + fileDemo.polls, 0);
  await stopPython(server.child);
  await stopPython(mock.child);
  console.log('Chromium robot camera checks passed');
}

app.whenReady().then(async () => {
  let code = 0;
  try {
    await main();
  } catch (error) {
    console.error(error);
    code = 1;
  } finally {
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await Promise.all([...children].map(stopPython));
    rmSync(profile, {recursive: true, force: true});
    app.exit(code);
  }
});
