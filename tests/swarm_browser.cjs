// Run after npm --prefix frontend run build with Electron 38 or later.
const assert = require('node:assert/strict');
const {once} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawn} = require('node:child_process');
const {app, BrowserWindow} = require('electron');

const root = path.join(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'roadwatch-swarm-browser-'));
app.setPath('userData', profile);
app.on('quit', () => fs.rmSync(profile, {recursive: true, force: true}));
app.on('window-all-closed', () => {});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function ready(server) {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('server did not start')), 5000);
    server.once('exit', code => { clearTimeout(timeout); reject(new Error('server exited ' + code)); });
    server.stdout.on('data', buffer => {
      const match = buffer.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
  });
  return url;
}

async function seat(url, width, height) {
  const win = new BrowserWindow({width, height, show: false, webPreferences: {backgroundThrottling: false}});
  const failures = [];
  win.webContents.on('console-message', event => {
    if (event.level === 'error') failures.push(event.message);
  });
  await win.loadURL(url);
  const js = script => win.webContents.executeJavaScript(script, true);
  await settle(async () => {
    if (failures.length) assert.fail(failures.join('\n'));
    return js("Boolean(document.querySelector('#handoff h3') && document.querySelector('.evidence-image img').naturalWidth)");
  }, Boolean);
  const state = () => js(`({
    count: document.querySelector('progress').value,
    total: document.querySelector('progress').max,
    label: document.getElementById('phase').textContent,
    play: document.getElementById('play').disabled || document.getElementById('play').getAttribute('aria-disabled') === 'true',
    next: document.getElementById('next').getAttribute('aria-label') || document.getElementById('next').textContent,
    title: document.querySelector('#handoff h3').textContent,
    sources: Array.from(document.querySelectorAll('#sources strong'), el => el.textContent),
    order: document.getElementById('order').hidden ? null : document.getElementById('order-status').textContent,
    report: !document.getElementById('report').hidden,
    current: document.querySelectorAll('#messages [aria-current=true]').length,
    visible: document.querySelectorAll('#messages li:not([hidden])').length,
    focus: document.activeElement.id,
    image: document.querySelector('.evidence-image img').naturalWidth,
    hasOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  })`);
  const click = id => js(`document.getElementById('${id}').click()`);
  return {win, failures, js, state, click};
}

async function settle(read, check) {
  for (let i = 0; i < 125; i++) {
    const state = await read();
    if (check(state)) return state;
    await delay(80);
  }
  assert.fail('timed out at ' + JSON.stringify(await read()));
}

app.whenReady().then(async () => {
  const server = spawn('python3', ['server.py', '--port', '0'], {
    cwd: root,
    env: {...process.env, EVIDENCE_DATA_DIR: path.join(profile, 'evidence'), ROBOT_ENABLED: 'false'},
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const stopped = once(server, 'exit');
  try {
    const site = await ready(server);
    const desktop = await seat(site + '/swarm.html', 1280, 900);
    assert.equal(await desktop.js(`document.querySelector('[role=toolbar]').getAttribute('aria-label')`), '回放控制');
    let state = await desktop.state();
    assert.equal(state.count, 2);
    assert.equal(state.total, 19);
    assert.equal(state.current, 1);
    assert.equal(state.visible, 2);
    assert.deepEqual(state.sources, ['PHOTO-01']);
    assert.ok(state.image > 0);
    assert.equal(state.hasOverflow, false);
    assert.deepEqual(await desktop.js(`Array.from(
      document.querySelectorAll('.swarm-panel:has(> [data-glass-host])'),
      panel => panel.getAttribute('aria-labelledby')
    )`), ['evidence-title', 'sources-title', 'workspace-title']);
    assert.equal(await desktop.js(`document.querySelectorAll(
      ':is(.team, .meta-grid, .handoff, .message-log) [data-glass-host]'
    ).length`), 0);
    const involvedRoles = () => desktop.js("Array.from(document.querySelectorAll('.team .is-involved'), role => role.dataset.role)");
    assert.deepEqual(await involvedRoles(), ['sense', 'analysis']);
    let openedImage;
    desktop.win.webContents.setWindowOpenHandler(({url}) => {
      openedImage = url;
      return {action: 'deny'};
    });
    await desktop.js(`
      const link = document.querySelector('.evidence-image a[data-glass-host]');
      link.focus();
      link.click();
    `);
    await settle(() => openedImage, Boolean);
    assert.equal(openedImage, site + '/assets/demo-evidence/cabinet-before.jpg');
    assert.equal(await desktop.js("document.activeElement.textContent"), '查看原图');
    await desktop.js(`document.getElementById('play').focus();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));`);
    assert.equal((await desktop.state()).focus, 'next');
    await desktop.click('next');
    assert.match((await desktop.state()).title, /请求告警/);
    await desktop.js("document.querySelector('.reply').click()");
    assert.match((await desktop.state()).title, /首轮证据/);
    await desktop.js("document.querySelector('.reply').click()");
    assert.deepEqual(await involvedRoles(), ['sense']);
    await desktop.js("document.getElementById('play').focus()");
    await desktop.click('play');
    await delay(100);
    await desktop.click('play');
    assert.equal((await desktop.state()).count, 4);
    await delay(1200);
    assert.equal((await desktop.state()).count, 4);
    await desktop.click('play');
    state = await settle(desktop.state, current => current.count === 10 && current.play);
    assert.equal(state.order, '待审批');
    assert.equal(state.focus, 'next');
    assert.deepEqual(state.sources, ['PHOTO-01', 'IOT-01', 'ELEC-01', 'KB-006 · v1']);
    assert.equal(state.report, false);
    await desktop.js("document.querySelector('#order summary').click()");
    assert.equal(await desktop.js("document.getElementById('order').open"), true);
    for (const [action, status] of [
      ['模拟审批', '待签收'], ['模拟签收', '待回执'],
      ['模拟提交回执', '待验收'], ['模拟验收', '已验收'],
    ]) {
      assert.equal((await desktop.state()).next, action);
      await desktop.click('next');
      await desktop.click('next');
      assert.equal((await desktop.state()).order, status);
    }
    await desktop.click('next');
    state = await desktop.state();
    assert.equal(state.count, 19);
    assert.equal(state.visible, 19);
    assert.equal(state.current, 1);
    assert.equal(state.report, true);
    assert.equal(state.sources.at(-1), 'RETURN-01');
    await desktop.js("Array.from(document.querySelectorAll('.reply')).at(-1).click()");
    assert.equal(await desktop.js("document.getElementById('report').open"), true);
    assert.equal(await desktop.js("document.getElementById('order').open"), true);
    assert.equal(await desktop.js("document.activeElement === document.querySelector('#report summary')"), true);
    assert.match(await desktop.js('document.querySelector("#report").textContent'), /维护经验 · 待审核/);
    await desktop.click('reset');
    state = await desktop.state();
    assert.equal(state.count, 2);
    assert.equal(state.order, null);
    assert.equal(state.report, false);
    assert.deepEqual(desktop.failures, []);
    const backLink = await desktop.js("document.querySelector('.topbar a').href");
    await desktop.win.loadURL(backLink);
    assert.match(await desktop.js('document.querySelector("#app h1").textContent'), /配电柜/);
    assert.doesNotMatch(await desktop.js('document.querySelector("#app").textContent'), /Swarm/);
    desktop.win.close();

    const mobile = await seat(site + '/swarm.html', 320, 900);
    state = await mobile.state();
    assert.equal(state.count, 2);
    assert.ok(state.image > 0);
    assert.equal(state.hasOverflow, false);
    assert.equal(await mobile.js(`
      const frame = document.querySelector('.evidence-image').getBoundingClientRect();
      const linkBounds = document.querySelector('.evidence-image a').getBoundingClientRect();
      linkBounds.left >= frame.left && linkBounds.right <= frame.right && linkBounds.bottom <= frame.bottom;
    `), true);
    for (let count = 2; count < 14; count++) await mobile.click('next');
    assert.equal((await mobile.state()).next, '模拟提交回执');
    assert.equal(await mobile.js(`
      document.querySelector('[role=toolbar]').getBoundingClientRect().right <=
      document.querySelector('.playback-controls').getBoundingClientRect().right
    `), true);
    assert.deepEqual(mobile.failures, []);
    mobile.win.close();
    const offline = await seat(pathToFileURL(path.join(root, 'swarm.html')).href, 375, 900);
    await offline.click('next');
    const fileState = await offline.state();
    assert.equal(fileState.count, 3);
    assert.ok(fileState.image > 0);
    assert.deepEqual(offline.failures, []);
    offline.win.close();
    console.log('Swarm replay, keyboard navigation, approval gates, reset, mobile layout and offline demo passed.');
  } finally {
    server.kill();
    await stopped;
  }
}).then(() => app.quit(), error => { console.error(error); app.exit(1); });
