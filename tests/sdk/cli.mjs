import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';

export function cli(cwd, args, env = {}) {
  const child = spawn(process.execPath, args, {cwd, env:{PATH:process.env.PATH, HOME:process.env.HOME, ...env}});
  const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
  let stdout = '', stderr = '', offset = 0;
  child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  const exit = once(child, 'close').then(([code, signal]) => ({stdout, stderr, code, signal}))
    .finally(() => clearTimeout(timer));
  return {
    child, exit,
    async wait(text) {
      const deadline = performance.now() + 10000;
      while (!stdout.slice(offset).includes(text)) {
        assert(child.exitCode === null && child.signalCode === null && performance.now() < deadline,
          'CLI 未出现预期提示 ' + text);
        await pause(10);
      }
      return stdout.slice(offset);
    },
    input(answer) {
      offset = stdout.length;
      child.stdin.write(answer + '\n');
    },
    async stop(signal = 'SIGTERM') {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      return exit;
    },
  };
}

export function local(url) {
  return {RW_SDK_URL:url, RW_SDK_AUTH:'local_trusted'};
}
