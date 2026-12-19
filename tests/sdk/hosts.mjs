// Fixture management stays outside the installed consumer and its bundle.
import {spawn, fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {createMock} from '../../frontend/dev/mock.mjs';

export async function host(provider, mode, {intercept, requireSession = false} = {}) {
  const token = mode === 'token' ? randomUUID() : undefined;
  if (provider === 'mock') {
    const route = createMock({operatorToken:token, requireSession,
      readinessFault:({disabled:'LIVE_DISABLED',outage:'CHECK_FAILED'})[mode], log() {}});
    const server = createServer((req, res) => {
      const proceed = () => route(req, res, () => res.writeHead(404).end());
      return intercept ? intercept(req, res, proceed) : proceed();
    });
    server.listen(0, '127.0.0.1');
    await once(server,'listening');
    return {url:'http://127.0.0.1:'+server.address().port, token, close:async()=>{
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }};
  }
  const child=spawn(process.env.PYTHON || '.venv/bin/python',
    ['tests/swarm_live_fixture.py', token ? '--sdk-token' : '--'+mode], {
      env:{PATH:process.env.PATH,PYTHONPATH:process.cwd(),PYTHONDONTWRITEBYTECODE:'1'},
      stdio:['pipe','pipe','inherit'],
    });
  await once(child, 'spawn');
  child.stdin.on('error', () => child.kill());
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const exit=once(child,'exit');
  const read=async()=>{
    let timer;
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Python SDK fixture timed out')),20000);
    });
    const {value,done}=await Promise.race([lines.next(),timeout]).finally(()=>clearTimeout(timer));
    assert(!done,'Python SDK fixture exited');
    return JSON.parse(value);
  };
  async function stopped() {
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    try { return await exit; }
    finally { clearTimeout(timer); }
  }
  if (token) child.stdin.write(token+'\n');
  try {
    const {url}=await read();
    return {url,token,control:async message=>{
      child.stdin.write(JSON.stringify(message)+'\n');
      return read();
    },close:async()=>{
      if (token) child.stdin.end();
      else child.kill();
      const [code]=await stopped();
      assert.equal(code,0,'Python SDK fixture did not exit cleanly');
    }};
  } catch(error) {
    child.kill();
    await stopped();
    throw error;
  }
}

export async function exerciseNode(cwd, provider, mode, service) {
  const child=fork('check-node.mjs',[],{cwd,execArgv:[],env:{PATH:process.env.PATH,HOME:process.env.HOME},
    stdio:['ignore','inherit','inherit','ipc']});
  const exit=once(child,'exit');
  let result, controlError;
  child.on('message',async message=>{
    if (message.command) {
      try { child.send(await service.control(message)); }
      catch (error) { controlError=error; child.kill(); }
    } else result=message;
  });
  child.send({provider,mode,url:service.url,token:service.token});
  const timeout=setTimeout(()=>child.kill(),45000);
  const [code]=await exit.finally(()=>clearTimeout(timeout));
  if (controlError) throw controlError;
  assert.equal(code,0,'Installed SDK consumer failed '+provider+' '+mode);
  assert(result && result.provider===provider && result.mode===mode,'Missing consumer report');
  return result;
}
