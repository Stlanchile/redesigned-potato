import assert from 'node:assert/strict';
import {spawn, execFile} from 'node:child_process';
import {once} from 'node:events';
import {cpSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {promisify} from 'node:util';
import {fixtures} from './fixtures.mjs';
import {host} from './hosts.mjs';

// Drive the public CLI with explicit synthetic operator input. In particular,
// rendering and inspecting must not implicitly send a decision.
export async function examples(cwd, {archiveService} = {}) {
  if (!archiveService) cpSync('docs/sdk-examples',join(cwd,'examples'),{recursive:true});
  const service=archiveService ?? await host('mock','token');
  const setup=fixtures(service.url, service.token ? {Authorization:'Bearer '+service.token} : {Origin:service.url});
  const env={PATH:process.env.PATH, RW_SDK_URL:service.url, ...(service.token
    ? {RW_SDK_AUTH:'token', RW_SDK_TOKEN:service.token} : {RW_SDK_AUTH:'local_trusted'})};
  const cli=(name,...args)=>promisify(execFile)(process.execPath,['examples/'+name+'.mjs',...args],{cwd,env,timeout:10000});
  let worker, timer;
  try {
    const dashboard=await cli('dashboard');
    assert.match(dashboard.stdout,/当前空场/);
    assert.match(dashboard.stdout,/summarize/);
    const seed=await setup.seed();
    worker=spawn(process.execPath,['examples/workbench.mjs','--incident',seed.incident],{cwd,env});
    const exit=once(worker,'exit');
    timer=setTimeout(()=>worker.kill(),20000);
    let output='', errors='';
    worker.stdout.setEncoding('utf8').on('data',text=>{output+=text;});
    worker.stderr.setEncoding('utf8').on('data',text=>{errors+=text;});
    async function answer(prompt,text) {
      for(let n=0; n<500 && !output.includes(prompt); n++) {
        assert.equal(worker.exitCode,null,'Example exited before prompt');
        await pause(10);
      }
      assert(output.includes(prompt),'Missing example prompt '+prompt);
      const seen=output;
      output='';
      worker.stdin.write(text+'\n');
      return seen;
    }
    const initial=await answer('命令 > ','page');
    const sid=initial.match(/SWARM-[0-9a-f]{32}/)?.[0];
    assert(sid);
    if (archiveService) {
      const active=await cli('dashboard');
      assert(active.stdout.includes(sid) && active.stdout.includes(seed.incident));
      assert.match(active.stdout,/本实例会话 1/);
    }
    const assistant=await cli('assistant',sid);
    assert.match(assistant.stdout,/下一步 operator/);
    let registered=0;
    for(const action of ['supply_photo','approve','acknowledge','feedback','accept']) {
      const previous=await answer('命令 > ','inspect');
      if(previous.includes('操作结果 registered')) registered++;
      const decision=await answer('命令 > ','submit');
      assert(decision.includes('核对依据') && decision.includes(action));
      await answer('选择当前允许的动作 > ',action);
      await answer('说明 > ','已人工核对');
      if(['supply_photo','feedback'].includes(action)) {
        await answer('照片编号 > ',await setup.photo(seed));
      }
      await answer('请输入 YES > ','YES');
    }
    if((await answer('命令 > ','report')).includes('操作结果 registered')) registered++;
    assert.match(await answer('命令 > ','quit'),/报告已生成/);
    const [code]=await exit;
    assert.equal(code,0);
    assert(!errors);
    assert.equal(registered,5);
    return {entries:3,registered,fixtureRequests:setup.count};
  } finally {
    clearTimeout(timer);
    if(worker && worker.exitCode===null && worker.signalCode===null) {
      const stopped=once(worker,'exit');
      worker.kill();
      await stopped;
    }
    if (!archiveService) await service.close();
  }
}
