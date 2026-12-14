// Build frontend/dist first, then run with Electron 38+ (Xvfb on headless Linux).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { root, startPython, stop, stopAll } = require('./browser_support.cjs');
const { app, BrowserWindow } = require('electron');

const screenshots = process.env.SWARM_SCREENSHOTS;
const mapScreenshots = process.env.SWARM_MAP_SCREENSHOTS;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'roadwatch-swarm-browser-'));
app.setPath('userData', profile);
app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true }));
app.on('window-all-closed', () => {});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function startSite(name, env = {}) {
  return startPython(['server.py', '--port', '0'], {
    ROBOT_ENABLED: 'false',
    EVIDENCE_DATA_DIR: path.join(profile, name, 'evidence'),
    RAG_DB_PATH: path.join(profile, name, 'rag.sqlite3'),
    ...env,
  });
}

async function settle(read, check, label) {
  const until = Date.now() + 12500;
  let value;
  while (Date.now() < until) {
    value = await read();
    if (check(value)) return value;
    await delay(55);
  }
  assert.fail(label + ': ' + JSON.stringify(value));
}

async function seat(url, width, height, fallback = false) {
  const win = new BrowserWindow({
    width, height, frame: false, useContentSize: true, show: true,
    webPreferences: { backgroundThrottling: false, webgl: !fallback },
  });
  const failures = [];
  win.webContents.on('console-message', event => {
    if (event.level === 'error' && !/Failed to load resource: net::ERR_ABORTED/.test(event.message)) failures.push(event.message);
  });
  await win.loadURL(url);
  const js = async script => {
    try {
      return await win.webContents.executeJavaScript(script, true);
    } catch (error) {
      throw new Error('Renderer check failed: ' + script, {cause: error});
    }
  };
  if (url.startsWith('http')) {
    await settle(() => js("Boolean(document.querySelector('.rw-workspace'))"), Boolean, 'React workspace mount');
  }
  const click = selector => js(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    if (typeof target.click === 'function') target.click();
    else target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  })()`);
  const focus = selector => js(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  const key = async keyCode => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    await delay(50);
  };
  const photo = async (name, fullPage = false, directory = screenshots) => {
    if (!directory) return;
    fs.mkdirSync(directory, { recursive: true });
    // The mobile page scrolls naturally. Expand the screenshot viewport through Chromium's
    // capture API so the saved image shows all three regions in the same mobile layout.
    await delay(450);
    if (fullPage) {
      const debuggerApi = win.webContents.debugger;
      debuggerApi.attach('1.3');
      try {
        const height = await js('document.documentElement.scrollHeight');
        const result = await debuggerApi.sendCommand('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 },
        });
        fs.writeFileSync(path.join(directory, name + '.png'), Buffer.from(result.data, 'base64'));
      } finally {
        debuggerApi.detach();
      }
      return;
    }
    const image = await win.webContents.capturePage();
    assert.deepEqual(image.getSize(), { width, height });
    fs.writeFileSync(path.join(directory, name + '.png'), image.toPNG());
  };
  return { win, js, click, focus, key, photo, failures, close: () => win.close() };
}

function state({ js }) {
  return js(`({
    count: document.querySelector('progress')?.value,
    total: document.querySelector('progress')?.max,
    label: document.getElementById('phase')?.textContent,
    focus: document.activeElement.id,
    visible: document.querySelectorAll('#messages > li').length,
    current: [...document.querySelectorAll('#messages [aria-current=true]')].map(button => button.textContent),
    titles: [...document.querySelectorAll('[data-message-title]')].map(button => button.textContent),
    sources: [...document.querySelectorAll('.rw-evidence-ref .rw-disclosure-meta')].map(item => item.textContent),
    orders: [...document.querySelectorAll('[data-order]')].map(item => item.dataset.order),
    report: Boolean(document.querySelector('.rw-report')),
    disabled: ['play', 'next'].every(id => {
      const button = document.getElementById(id);
      return button.disabled || button.getAttribute('aria-disabled') === 'true';
    }),
    action: document.getElementById('operate')?.textContent,
    camera: document.querySelector('.rw-camera')?.dataset.mode,
    source: document.querySelector('.rw-view-chip')?.textContent,
    cameraState: document.querySelector('.rw-device i')?.dataset.state,
    image: document.querySelector('.rw-stack-image')?.getAttribute('src'),
    width: document.querySelector('.rw-stack-image, .evidence-image img')?.naturalWidth,
    stream: document.querySelector('.rw-stream-image')?.getAttribute('src'),
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  })`);
}

async function demoReady(page) {
  return settle(() => state(page), view => view.count === 2 && view.camera === 'demo' && view.width > 0, 'demo');
}

async function checkDesktopLayout(page) {
  assert.deepEqual(await page.js(`[...document.querySelector('.rw-grid').children].map(panel => panel.getAttribute('aria-labelledby'))`),
    ['camera-title', 'map-title', 'swarm-title']);
  assert.equal(await page.js(`[...document.querySelector('.rw-grid').children].every(panel => {
    const rect = panel.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight &&
      !panel.hasAttribute('data-glass-host');
  })`), true);
  assert.equal((await state(page)).overflow, false);
}

async function checkDesktop(site) {
  const large = await seat(site + '/swarm.html', 1920, 1080);
  await demoReady(large);
  await checkDesktopLayout(large);
  await large.photo('desktop-1920x1080');
  large.close();

  const page = await seat(site + '/swarm.html', 1280, 900);
  let view = await demoReady(page);
  await checkDesktopLayout(page);
  assert.equal(view.total, 19);
  assert.equal(view.visible, 2);
  assert.deepEqual(view.current, ['提交首轮证据']);
  assert.deepEqual(view.sources, ['PHOTO-01']);
  assert.equal(await page.js("document.querySelectorAll('.rw-roster li').length"), 4);
  assert.equal(await page.js("document.querySelectorAll('.rw-avatar[data-active=true]').length"), 0);
  assert.equal(await page.js("document.querySelectorAll('.rw-message [data-glass-host]').length"), 0);
  await page.photo('desktop-1280x900');

  await page.click('.rw-evidence-open');
  view = await state(page);
  assert.equal(view.camera, 'evidence');
  assert.equal(view.source, '演练证据');
  assert.match(view.image, /cabinet-before\.jpg$/);
  assert.equal(await page.js("document.querySelector('[data-location=P04-CAB]').dataset.active"), 'true');
  let openedImage;
  page.win.webContents.setWindowOpenHandler(({ url }) => { openedImage = url; return { action: 'deny' }; });
  await page.click('[aria-label="证据查看"]');
  await page.focus('.rw-evidence-menu a');
  await page.click('.rw-evidence-menu a');
  await settle(() => openedImage, Boolean, 'original image');
  assert.equal(openedImage, site + '/assets/demo-evidence/cabinet-before.jpg');
  assert.match(await page.js('document.activeElement.textContent'), /查看原图/);
  await page.click('.rw-picture-top button');
  assert.equal((await state(page)).camera, 'demo');

  await page.focus('[data-incident=EVT-26002]');
  await page.key('Enter');
  assert.match((await state(page)).focus, /-replay-2$/);
  await page.click('[aria-label="图层"]');
  await page.click('.rw-map-layers input');
  assert.equal(await page.js("document.querySelectorAll('[data-location=P01]').length"), 0);
  await page.click('.rw-map-layers input');
  await page.click('[aria-label="图层"]');
  const transform = () => page.js("document.querySelector('.rw-map-scene').style.transform");
  const prior = await transform();
  await page.click('[aria-label="放大地图"]');
  await delay(345);
  assert.notEqual(await transform(), prior);
  const zoomed = await transform();
  await page.focus('.rw-map-svg');
  await page.key('Right');
  assert.notEqual(await transform(), zoomed);

  await page.focus('#play');
  await page.key('Right');
  assert.equal((await state(page)).focus, 'next');
  await page.click('#next');
  assert.equal((await state(page)).count, 3);
  await page.click('#EVT-26002-replay-3-title + p + details summary');
  assert.match(await page.js("document.querySelector('.rw-disclosure[open]').textContent"), /11:10–11:12/);
  await page.click('#messages li:nth-child(3) .rw-reference');
  assert.deepEqual((await state(page)).current, ['提交首轮证据']);
  await page.key('Up');
  assert.deepEqual((await state(page)).current, ['接收机器人上报']);

  await page.focus('#play');
  await page.click('#play');
  assert.equal(await page.js("document.querySelectorAll('.rw-roster [data-presence=回放执行中]').length"), 1);
  await page.click('#play');
  assert.equal((await state(page)).count, 4);
  await delay(1150);
  assert.equal((await state(page)).count, 4);
  await page.click('#play');
  await settle(() => state(page), view => view.count >= 8, 'knowledge result');
  await page.photo('agent-thread');
  view = await settle(() => state(page), view => view.count === 10 && view.disabled, 'approval gate');
  assert.equal(view.focus, 'operate');
  assert.deepEqual(view.sources, ['PHOTO-01', 'IOT-01', 'ELEC-01', 'KB-006 · v1']);
  assert.deepEqual(view.orders, ['draft']);
  assert.equal(view.report, false);
  await page.click('#next');
  await delay(1100);
  assert.equal((await state(page)).count, 10);

  await page.js("document.querySelector('.rw-thread').scrollTop = 0");
  await delay(100);
  await page.click('#operate');
  await page.click('#next');
  assert.equal(await page.js("Boolean(document.querySelector('.rw-latest'))"), true);
  await page.click('.rw-latest');
  assert.equal(await page.js("Boolean(document.querySelector('.rw-latest'))"), false);

  await page.click('#reset');
  await demoReady(page);
  for (let count = 2; count < 10; count++) await page.click('#next');
  await page.click('.rw-context-detail');
  assert.match(await page.js("document.activeElement.closest('details')?.id"), /-order$/);
  assert.equal(await page.js("document.querySelector('.rw-work-card').open"), true);
  await page.photo('workorder-approval');

  for (const [action, status, tone] of [
    ['模拟审批', 'approved', 'open'], ['模拟签收', 'acknowledged', 'open'],
    ['模拟提交回执', 'awaiting_acceptance', 'review'], ['模拟验收', 'resolved', 'resolved'],
  ]) {
    view = await state(page);
    assert.equal(view.action, action);
    assert.equal(view.disabled, true);
    await page.focus('#operate');
    await page.click('#operate');
    assert.equal((await state(page)).focus, 'next');
    await page.click('#next');
    view = await state(page);
    assert.equal(view.orders.at(-1), status);
    assert.equal(await page.js("document.querySelector('[data-incident=EVT-26002]').dataset.tone"), tone);
  }
  await page.click('#next');
  view = await state(page);
  assert.equal(view.count, 19);
  assert.equal(view.visible, 19);
  assert.equal(view.focus, 'reset');
  assert.equal(view.report, true);
  assert.equal(view.sources.at(-1), 'RETURN-01');
  assert.deepEqual(view.titles, await page.js('window.roadwatchSwarmReplay.replay.map(message => message.title)'));
  await page.click('.rw-context-detail');
  assert.equal(await page.js("document.activeElement === document.querySelector('.rw-report summary')"), true);
  assert.match(await page.js("document.querySelector('.rw-report').textContent"), /维护经验 · 待审核/);
  await page.photo('incident-completed');
  await page.click('[data-incident=EVT-26002]');
  await settle(() => state(page), value => value.image?.endsWith('cabinet-after.jpg'), 'map opens review image');
  await page.click('.rw-map-inspector-actions button:last-child');
  assert.equal(await page.js("document.activeElement === document.querySelector('.rw-report summary')"), true);
  await page.click('.rw-report .rw-link');
  assert.match((await state(page)).image, /cabinet-after\.jpg$/);

  await page.click('#reset');
  view = await demoReady(page);
  assert.deepEqual(view.orders, []);
  assert.equal(view.report, false);
  assert.equal(await page.js("document.querySelectorAll('.rw-thread details[open]').length"), 0);
  await page.click('.rw-evidence-ref summary');
  await page.photo('tool-invocation-expanded');
  assert.deepEqual(page.failures, []);
  const back = await page.js("document.querySelector('.rw-header a').href");
  await page.win.loadURL(back);
  assert.match(await page.js('document.querySelector("#app h1").textContent'), /配电柜/);
  assert.doesNotMatch(await page.js('document.querySelector("#app").textContent'), /Swarm/);
  page.close();
}


async function checkSpatialMap(site) {
  const page = await seat(site + '/swarm.html', 1920, 1080);
  await demoReady(page);
  await checkDesktopLayout(page);
  const level = () => page.js("document.querySelector('.rw-map').dataset.level");
  const matrix = () => page.js(`(() => {
    const { a, e, f } = document.querySelector('.rw-map-scene').getCTM();
    return { a, e, f };
  })()`);
  async function photo(name) {
    if (!mapScreenshots) return;
    await page.js("if (document.activeElement.matches('.rw-map-svg')) document.activeElement.blur()");
    await page.photo(name, false, mapScreenshots);
  }
  const point = await page.js(`(() => {
    const rect = document.querySelector('.rw-map-svg').getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width * .53), y: Math.round(rect.top + rect.height * .46) };
  })()`);
  const local = await page.js(`(() => {
    const rect = document.querySelector('.rw-map-svg').getBoundingClientRect();
    return { x: ${point.x} - rect.left, y: ${point.y} - rect.top };
  })()`);
  const send = event => page.win.webContents.sendInputEvent(event);
  const wheel = async deltaY => {
    // Electron's native wheel sign is opposite to the DOM WheelEvent sign.
    send({ type: 'mouseWheel', ...point, deltaY: -deltaY, deltaX: 0, canScroll: true });
    await delay(140);
  };
  const overview = '[aria-label="返回路网总览"]';
  const facility = '[data-location=P04-CAB]';
  assert.equal(await level(), 'network');
  assert.equal(await page.js("document.querySelectorAll('.rw-map-line').length"), 8);
  const count = await page.js("document.querySelectorAll('.rw-map-node').length");
  assert.ok(count >= 30 && count <= 50);
  assert.equal(await page.js("document.querySelectorAll('.rw-map-incident').length"), 3);
  await photo('map-network-overview');

  const before = await matrix();
  await wheel(-80);
  const after = await matrix();
  assert.ok(after.a > before.a);
  assert.ok(Math.abs((local.x - before.e) / before.a - (local.x - after.e) / after.a) < 1);
  assert.ok(Math.abs((local.y - before.f) / before.a - (local.y - after.f) / after.a) < 1);
  send({ type: 'mouseMove', ...point });
  send({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
  send({ type: 'mouseMove', x: point.x + 55, y: point.y + 24 });
  send({ type: 'mouseUp', x: point.x + 55, y: point.y + 24, button: 'left', clickCount: 1 });
  await settle(matrix, result => result.e - after.e > 45 && result.f - after.f > 18, 'mouse drag');

  await page.click(overview);
  await delay(340);
  for (let i = 0; i < 5 && await level() === 'network'; i++) await wheel(-100);
  assert.equal(await level(), 'tunnel');
  await delay(350);
  for (let i = 0; i < 5 && await level() === 'tunnel'; i++) await wheel(-100);
  assert.equal(await level(), 'inspection');
  await delay(350);
  for (let i = 0; i < 6 && await level() !== 'network'; i++) {
    await wheel(100);
    if (await level() === 'tunnel') await delay(310);
  }
  assert.equal(await level(), 'network');

  await page.click('[data-map-route=TUANSHAN]');
  assert.equal(await level(), 'tunnel');
  assert.equal(await page.js("document.querySelectorAll('[data-kind=cross].rw-map-line').length"), 3);
  await photo('map-tunnel-infrastructure');
  await page.click('.rw-map-local');
  assert.equal(await level(), 'inspection');
  assert.match(await page.js("document.querySelector('.rw-map-provenance').textContent"), /局部演练示意.*位姿未接入/);
  await page.click('[aria-label="关闭地图详情"]');
  await photo('map-inspection-detail');
  const gridButton = '.rw-map-mode button:last-child';
  await settle(() => page.js("!!document.querySelector('.rw-map-mode')"), Boolean, 'spatial replay data');
  await page.click(gridButton);
  await delay(350);
  assert.equal(await page.js("document.querySelectorAll('.rw-grid-raster').length"), 1);
  assert.equal(await page.js("document.querySelectorAll('[data-asset]').length"), 6);
  assert.equal(await page.js("document.querySelectorAll('[data-metric-evidence]').length"), 1);
  await photo('map-metric');
  await page.click('[data-metric-evidence="SIM-OBS-01"]');
  await settle(() => state(page), s => s.width > 0 && s.image?.endsWith('spatial-grate.jpg'), 'synthetic observation');
  assert.equal(await page.js("document.querySelector('[data-robot-cell]').dataset.robotCell"), '72,36');
  await page.click('[aria-label="关闭地图详情"]');
  const messages = (await state(page)).count;
  await page.focus('.rw-map-svg');
  await page.key('ArrowLeft');
  const panned = await matrix();
  await page.click('[aria-label="播放轨迹"]');
  await delay(420);
  await page.click('[aria-label="暂停轨迹"]');
  assert.deepEqual(await matrix(), panned);
  assert.equal((await state(page)).count, messages);
  const elapsed = await page.js("Number(document.querySelector('.rw-metric-track input').value)");
  assert.ok(elapsed > 12 && elapsed < 14, 'resumes from timestamped observation');
  await page.click('.rw-map-mode button:first-child');
  await page.click(gridButton);
  assert.equal(await page.js("performance.getEntriesByType('resource').filter(r => r.name.endsWith('/spatial/replay/grid')).length"), 1);


  await page.click(overview);
  await page.click('[aria-label="搜索地图"]');
  assert.equal(await page.js("document.activeElement.type"), 'search');
  await page.js(`(() => {
    const input = document.activeElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'CAB-01');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.match(await page.js("document.querySelector('#map-search li').textContent"), /CAB-01/);
  await page.key('Enter');
  assert.equal(await level(), 'tunnel');
  assert.equal(await page.js(`document.querySelector('${facility}').dataset.active`), 'true');
  await photo('map-node-selected');
  const selected = await matrix();
  await page.js(`document.querySelector('${facility}').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await settle(matrix, result => result.a > selected.a, 'double-click facility focus');

  await page.click('#next');
  assert.equal(await page.js("document.querySelector('.rw-map-task').getAttribute('aria-pressed')"), 'false');
  await page.click('.rw-map-inspector-link');
  assert.match(await page.js("document.activeElement.closest('details').id"), /-replay-3-tool$/);
  await page.click('[data-incident=EVT-26002]');
  await settle(() => state(page), value => value.camera === 'evidence' && value.width > 0, 'map image evidence');
  assert.match((await state(page)).focus, /-replay-2$/);
  await photo('map-agent-interaction');
  await page.click('.rw-map-task');
  assert.equal(await page.js("document.querySelector('.rw-map-task').getAttribute('aria-pressed')"), 'true');
  await page.click('#next');
  assert.equal(await page.js("document.querySelector('.rw-map-task').getAttribute('aria-pressed')"), 'true');
  assert.match(await page.js("document.querySelector('.rw-map-inspector').textContent"), /IOT-01/);
  await page.focus('.rw-map-svg');
  await page.key('Right');
  const browsing = await matrix();
  await page.click('#next');
  await delay(360);
  assert.deepEqual(await matrix(), browsing);

  await page.click(overview);
  await page.click('[aria-label="地图全屏"]');
  await settle(() => page.js("document.fullscreenElement?.dataset.level"), value => value === 'network', 'map fullscreen');
  await settle(() => page.js(`!!document.fullscreenElement?.querySelector('[aria-label="退出地图全屏"]')`), Boolean, 'map exit control');
  await photo('map-fullscreen');
  await page.click('[aria-label="退出地图全屏"]');
  await settle(() => page.js('document.fullscreenElement === null'), Boolean, 'exit fullscreen');
  assert.deepEqual(page.failures, []);
  page.close();
}

async function checkMobile(site) {
  const mobile = await seat(site + '/swarm.html', 320, 900);
  assert.equal((await demoReady(mobile)).overflow, false);
  assert.equal(await mobile.js(`(() => {
    const [plus, minus] = [...document.querySelectorAll('.rw-map-nav button')].map(button => button.getBoundingClientRect());
    return plus.top === minus.top && plus.right <= minus.left;
  })()`), true);
  await mobile.photo('mobile', true);
  await mobile.click('[aria-label="搜索地图"]');
  assert.equal(await mobile.js("document.querySelector('#map-search').getBoundingClientRect().right <= innerWidth"), true);
  await mobile.click('#map-search button:last-child');
  assert.equal(await mobile.js("document.querySelector('.rw-map').dataset.level"), 'tunnel');
  await mobile.click('[aria-label="聚焦事件"]');
  assert.equal(await mobile.js("document.querySelector('.rw-map-inspector').getBoundingClientRect().right <= innerWidth"), true);
  await mobile.click('.rw-map-inspector-actions button:last-child');
  await mobile.click('.rw-map-mode button:last-child');
  assert.equal((await state(mobile)).overflow, false);
  assert(await mobile.js("document.querySelector('.rw-metric-track input').getBoundingClientRect().right <= innerWidth"));
  await mobile.photo('metric-mobile', true, mapScreenshots);
  await mobile.click('[aria-label="返回路网总览"]');
  for (let count = 2; count < 14; count++) {
    const view = await state(mobile);
    await mobile.click(view.action ? '#operate' : '#next');
  }
  const view = await state(mobile);
  assert.equal(view.action, '模拟提交回执');
  assert.equal(view.overflow, false);
  assert.equal(await mobile.js(`document.querySelector('.rw-replay-group').getBoundingClientRect().right <=
    document.querySelector('.rw-action-bar').getBoundingClientRect().right`), true);
  assert.deepEqual(mobile.failures, []);
  mobile.close();
}

async function checkOffline() {
  const offline = await seat(pathToFileURL(path.join(root, 'swarm.html')).href, 375, 900);
  const legacy = () => offline.js(`({
    count: document.querySelector('progress').value,
    image: document.querySelector('.evidence-image img').naturalWidth,
    report: !document.querySelector('#report').hidden,
    approval: document.querySelector('#next').textContent,
  })`);
  await settle(legacy, view => view.count === 2 && view.image > 0, 'offline demo');
  assert.equal(await offline.js("Array.from(document.scripts).every(s => !s.src || s.src.startsWith('file:'))"), true);
  for (let count = 2; count < 19; count++) await offline.click('#next');
  assert.equal((await legacy()).report, true);
  await offline.click('#reset');
  assert.equal((await legacy()).count, 2);
  assert.deepEqual(offline.failures, []);
  offline.close();
}

async function checkFallback(site) {
  const page = await seat(site + '/swarm.html', 1280, 900, true);
  await demoReady(page);
  assert.equal(await page.js("document.createElement('canvas').getContext('webgl2') === null"), true);
  assert.equal(await page.js("document.querySelectorAll('[data-glass-ready]').length"), 0);
  const cdp = page.win.webContents.debugger;
  cdp.attach('1.3');
  await cdp.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await settle(() => page.js("matchMedia('(prefers-reduced-motion: reduce)').matches"), Boolean, 'reduced motion preference');
  assert.ok(await page.js("parseFloat(getComputedStyle(document.querySelector('.rw-message')).animationDuration) < .001"));
  cdp.detach();
  assert.equal(await page.js("getComputedStyle(document.querySelector('.rw-replay-group')).backgroundColor"), 'rgb(255, 255, 255)');
  assert.notEqual(await page.js("getComputedStyle(document.querySelector('.rw-map-nav')).backgroundColor"), 'rgba(0, 0, 0, 0)');
  await page.click('[aria-label="搜索地图"]');
  assert.equal(await page.js("document.activeElement.type"), 'search');
  await page.key('Escape');
  await page.click('#next');
  assert.equal((await state(page)).count, 3);
  assert.deepEqual(page.failures, []);
  page.close();
}

async function checkMock() {
  const bridge = await startPython(['tests/mock_robot.py', '--port', '0', '--scenario', 'jpeg']);
  const site = await startSite('mock', {
    ROBOT_ENABLED: 'true', ROBOT_SOURCE: 'mock', ROBOT_ID: 'MOCK-TRON1', ROBOT_BASE_URL: bridge.url,
  });
  const page = await seat(site.url + '/swarm.html', 1280, 900);
  const read = () => state(page);
  let view = await settle(read, view => view.camera === 'mock' && view.cameraState === 'live' && view.stream, 'Mock video');
  assert.equal(view.source, 'Mock 测试流');
  assert.match(view.stream, /^blob:/);
  assert.match(await page.js("document.querySelector('.rw-picture-meta').textContent"), /点位未知/);
  await page.click('.rw-device summary');
  assert.match(await page.js("document.querySelector('.rw-device-pop').textContent"), /ROS Topic.*JPEG|JPEG.*ROS Topic/);
  await page.click('.rw-device summary');
  await page.click('[data-incident=EVT-26002]');
  await settle(read, value => value.camera === 'evidence' && value.source === '演练证据', 'map evidence over Mock video');
  await page.click('.rw-picture-top button');
  await settle(read, value => value.camera === 'mock' && value.stream, 'back to video from map evidence');

  await page.focus('[data-camera=capture]');
  await page.click('[data-camera=capture]');
  await settle(() => page.js(`document.querySelector('[data-evidence=feedback]')?.textContent`),
    result => result?.includes('抓拍成功'), 'capture');
  assert.deepEqual(await page.js(`['category','risk_level','description'].map(name =>
    document.querySelector('.rw-inspection-dialog form').elements.namedItem(name).value
  )`), ['', '', '']);
  assert.equal(await page.js("document.querySelector('[data-evidence=report]').closest('form').checkValidity()"), false);
  await page.click('[data-evidence=view]');
  view = await settle(read, view => view.camera === 'evidence' && view.width > 0, 'captured original');
  assert.match(view.image, /\/api\/evidence\/EV-[A-F0-9]+\/image$/);
  assert.equal(view.source, 'Mock 抓拍');
  assert.equal(view.count, 2);
  await page.click('.rw-picture-top button');
  assert.equal((await read()).camera, 'mock');
  await page.click('[aria-label="画面全屏"]');
  await settle(() => page.js('document.fullscreenElement?.className'), name => name?.includes('rw-camera'), 'camera fullscreen');
  await settle(() => page.js(`!!document.fullscreenElement?.querySelector('[aria-label="退出画面全屏"]')`), Boolean, 'camera exit control');
  await page.click('[aria-label="退出画面全屏"]');
  await settle(() => page.js('document.fullscreenElement === null'), Boolean, 'exit camera fullscreen');

  await stop(bridge.child);
  view = await settle(read, view => view.cameraState === 'offline' && !view.stream, 'offline camera');
  assert.doesNotMatch(view.source, /LIVE/);
  assert.equal(view.count, 2);
  await page.photo('robot-offline');
  const port = new URL(bridge.url).port;
  await startPython(['tests/mock_robot.py', '--port', port, '--scenario', 'png']);
  await settle(read, view => view.cameraState === 'live' && view.stream, 'reconnected camera');
  await settle(() => page.js("document.querySelector('.rw-device-pop')?.textContent"),
    text => text?.includes('PNG'), 'PNG device status');
  await page.click('[aria-label="切换至演练样本"]');
  await demoReady(page);
  assert.equal((await read()).stream, null);
  await page.click('[aria-label="切换至实时接入"]');
  await settle(read, view => view.cameraState === 'live' && view.stream, 'return to live mode');
  assert.deepEqual(page.failures, []);
  page.close();
}

app.whenReady().then(async () => {
  try {
    await checkOffline();
    if (process.argv.includes('--offline-only')) return;
    const site = await startSite('demo');
    await checkSpatialMap(site.url);
    await checkDesktop(site.url);
    await checkMobile(site.url);
    await checkFallback(site.url);
    await checkMock();
    console.log('Swarm desktop, mobile, offline, complete replay, keyboard and gates, evidence, map, CSS fallback and Mock camera checks passed.');
  } finally {
    await stopAll();
  }
}).then(() => app.quit(), error => { console.error(error); app.exit(1); });
