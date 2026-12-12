'use strict';
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');

const root = path.join(__dirname, '..');
const children = new Set();

function startPython(args, env = {}) {
  const child = spawn(process.env.PYTHON || 'python3', args, {
    cwd: root,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  child.once('exit', () => children.delete(child));
  return new Promise((resolve, reject) => {
    let output = '', errors = '';
    const timeout = setTimeout(() => reject(new Error('Python startup timed out: ' + errors)), 5000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Python exited with ${code}: ${errors}`)); });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { clearTimeout(timeout); resolve({ child, url: match[0] }); }
    });
  });
}

async function stop(child) {
  if (!children.has(child)) return;
  const stopped = once(child, 'exit');
  child.kill();
  await stopped;
}

function stopAll() {
  return Promise.all([...children].map(stop));
}

module.exports = { root, startPython, stop, stopAll };
