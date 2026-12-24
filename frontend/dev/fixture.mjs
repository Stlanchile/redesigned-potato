// Test-only loopback hosts. The mock branch never starts a Python process.
import { spawn } from 'node:child_process';
import { createServer as httpServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
export async function fixture(mock, browser = false, scenario, middleware) {
  if (mock && scenario) {
    const {createMock} = await import('./mock.mjs');
    const route = createMock({requireSession:true, failFirstSession:scenario==='retry', telemetryExercise:scenario==='telemetry',
      readinessFault:({disabled:'LIVE_DISABLED',outage:'CHECK_FAILED'})[scenario]});
    const server = httpServer(middleware ? (req,res)=>middleware(req,res,()=>route(req,res)) : route);
    server.listen(0, '127.0.0.1');
    await once(server,'listening');
    return {url:'http://127.0.0.1:'+server.address().port, close:async()=>{
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }};
  }
  let child, vite, stopped;
  async function close() {
    await vite?.close();
    if (child && child.exitCode === null) {
      child.kill();
      await stopped;
    }
  }
  try {
    if (!mock) {
      const script = scenario === 'telemetry' ? ['tests/telemetry_fixture.py'] :
        ['tests/swarm_live_fixture.py', '--session', ...(scenario ? ['--'+scenario] : [])];
      child = spawn(process.env.PYTHON || root + '.venv/bin/python', script,
        {cwd:root, env:{PYTHONPATH:root, PYTHONDONTWRITEBYTECODE:'1', PATH:process.env.PATH, TMPDIR:tmpdir()},
          stdio:['ignore','pipe','inherit']});
      stopped = once(child,'exit');
      const lines = createInterface({input:child.stdout});
      const [line] = await Promise.race([once(lines,'line'), stopped.then(() => { throw Error('Fixture exited'); })]);
      process.env.ROADWATCH_SERVER_URL = JSON.parse(line).url;
    }
    const plugins = middleware ? [{name:'fixture-assets',configureServer(server) {
      server.middlewares.use(middleware);
    }}] : [];
    vite = await createServer({root:root+'frontend', plugins, mode:mock ? (browser ? 'mock' : 'mock-session') : 'development',
      server:{port:0}, logLevel:'error'});
    await vite.listen();
    return {url:'http://127.0.0.1:'+vite.httpServer.address().port, close};
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = await fixture(process.argv.includes('--mock'), true);
  // Let pending socket close events finish recording the streams' lifetimes.
  // A forced exit here can drop the final camera record after IPC disconnect.
  const stop = async () => {
    process.off('disconnect', stop);
    if (process.connected) process.disconnect();
    await host.close();
  };
  process.once('SIGTERM', stop);
  process.once('disconnect', stop);
  console.log(host.url);
}
