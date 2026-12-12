// Opt-in observation of an operator-started local RoadWatch instance.
const assert = require('node:assert/strict');
const {app, BrowserWindow} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const origin = new URL(process.argv.at(-1));
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'roadwatch-field-browser-'));
app.setPath('userData', profile);
app.on('quit', () => fs.rmSync(profile, {recursive:true, force:true}));

async function observe(window) {
  const start = Date.now();
  await window.loadURL(origin.origin + '/swarm.html');
  const observation = await window.webContents.executeJavaScript(`new Promise((resolve,reject) => {
    let first, last, count = 0;
    const timer = setInterval(() => {
      const img = document.querySelector('.rw-stream-image');
      if (img && !img.hidden && img.complete && img.naturalWidth > 0 && img.src !== last) {
        if (!first) first = performance.now();
        last = img.src;
        count++;
        if (count === 10) {
          clearInterval(timer);
          resolve({width:img.naturalWidth,height:img.naturalHeight,
            observed_changes_per_second:9000/(performance.now()-first)});
        }
      }
      if (performance.now() > 20000) {clearInterval(timer); reject(Error('No fresh decoded frames'));}
    }, 16);
  })`);
  return {...observation, ten_frames_ms:Date.now()-start};
}

app.whenReady().then(async () => {
  const seat = () => new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
  const first = seat();
  console.log('first', await observe(first));
  const second = seat();
  console.log('second', await observe(second));
  console.log('refresh', await observe(first));
  first.destroy();
  second.destroy();
}).then(() => app.quit(), e => { console.error(e.message); app.exit(1); });
