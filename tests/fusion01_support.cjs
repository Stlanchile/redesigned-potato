'use strict';
// No test credentials in arguments, logs, browser storage or screenshots.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const {createServer} = require('node:net');
const {join} = require('node:path');
const {setTimeout: pause} = require('node:timers/promises');
const {app,BrowserWindow} = require('electron');
const {root,startPython,stop,stopAll} = require('./browser_support.cjs');

const directory=join(root,'data/development');
mkdirSync(directory,{recursive:true});
const state=mkdtempSync(join(directory,'fusion01-browser-'));
const output=process.env.RW_FUSION_SHOTS;
if (output) mkdirSync(output,{recursive:true});
// Chromium rewrites its storage on quit. The shell owns the profile until after Electron exits.
const profile=process.env.RW_FUSION_PROFILE || join(state,'profile');
mkdirSync(profile,{recursive:true});
app.setPath('userData',profile);
app.on('window-all-closed',()=>{});
app.on('quit',()=>rmSync(state,{recursive:true,force:true}));

function evidence(name,data) {
  if (output) writeFileSync(join(output,name),data);
}

async function ports(number) {
  const servers=[];
  try {
    for (let i=0;i<number;i++) {
      const server=createServer();
      servers.push(server);
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
    }
    return servers.map(server=>server.address().port);
  } finally { for (const server of servers) server.close(); }
}

function launch(storage, args) {
  return startPython(['-B','-u','-c',
    'import sys; from pathlib import Path; from scripts import isolated_dev; '+
    'raise SystemExit(isolated_dev.main(state=Path(sys.argv.pop(1))))',storage,...args]);
}

async function fixture() {
  const [backend,sim,live,port]=await ports(4);
  const {serve}=await import('../fusion01/proxy.mjs');
  const base='http://127.0.0.1:'+backend;
  const simulator='http://127.0.0.1:'+sim;
  let source,service,proxy;
  async function startSim() {
    source=spawn(join(root,'.venv-fusion01/bin/python'),['-B',join(root,'fusion01/simulator/run.py'),
      '--port',sim,'--live-port',live],{cwd:state,stdio:['ignore','ignore','pipe'],env:{HOME:state,PATH:process.env.PATH}});
    let failure;
    source.on('error',error=>{failure=error;});
    source.stderr.on('data',()=>{});
    for (let i=0;i<100;i++) {
      if (failure) throw failure;
      assert.equal(source.exitCode,null,'检查独立模拟器依赖');
      if (await fetch(simulator+'/sim').then(res=>res.ok).catch(()=>false)) return;
      await pause(80);
    }
    throw Error('模拟器启动超时');
  }
  async function stopSim() {
    if (source?.exitCode===null && !source.signalCode) {
      const exit=once(source,'exit');
      source.kill();
      await exit;
    }
    source=undefined;
  }
  async function start(camera=true,bundled=false) {
    if (service) await stop(service);
    const {child}=await launch(state,['backend','--port',String(backend),'--dashboard-mode',bundled?'bundled':'external',
      '--auth','session','--simulate-devices',...(camera?['--fusion-sim',String(sim)]:[])]);
    service=child;
    assert.equal((await fetch(base+'/api/health')).status,200);
    if (!proxy && !bundled) proxy=await serve(base,0,join(state,'site'));
    return bundled?base:'http://127.0.0.1:'+proxy.address().port;
  }
  async function managed(camera) {
    const directory=join(state,'managed');
    mkdirSync(directory,{recursive:true});
    const {child,url}=await launch(directory,['fusion01','--port',String(port),'--backend-port',String(backend),
      '--simulate-devices',...(camera?['--with-sim','--sim-port',String(sim),'--live-port',String(live)]:[])]);
    service=child;
    const origin='http://127.0.0.1:'+port;
    assert.equal(url,origin);
    return {origin,directory};
  }
  async function trigger(name) {
    const res=await fetch(simulator+'/sim/'+name,{method:'POST',headers:{'X-Inspection-Control':'1'}});
    assert.equal(res.status,200);
  }
  async function close() {
    if (proxy) { proxy.closeAllConnections();proxy.close(); }
    await stopAll();
    await stopSim();
  }
  return {startSim,stopSim,trigger,start,managed,close,base,simulator,
    async stopBackend() { await stop(service); service=undefined; }};
}

async function browser(origin,name) {
  const win=new BrowserWindow({width:1440,height:900,show:true,useContentSize:true,webPreferences:{
    sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:name,
    preload:join(__dirname,'sandbox_preload.cjs'),
  }});
  const web=win.webContents;
  const js=code=>web.executeJavaScript(code,true);
  const sandbox=[],network=[],failures=[],errors=[],violations=[],posts=[],paths=[],captures=[],redirects=[];
  web.on('ipc-message',(_,channel,value)=>{if(channel==='roadwatch-sandbox') sandbox.push(value);});
  web.on('console-message',details=>{
    if (details.level==='error' && !details.message.startsWith('Failed to load resource')) {
      errors.push(details.message.slice(0,240)+' @'+details.lineNumber);
    }
  });
  web.on('render-process-gone',(_,details)=>errors.push(details.reason));
  web.session.webRequest.onBeforeRequest((req,done)=>{
    const url=new URL(req.url);
    if (!['blob:','data:','about:'].includes(url.protocol)) {
      if (url.origin!==origin) violations.push('different origin');
      paths.push(url.pathname);
      if (url.pathname.startsWith('/api/')&&req.method==='POST') {
        posts.push({path:url.pathname,body:req.uploadData?.[0]?.bytes?.toString()});
      }
    }
    done({cancel:!!violations.length});
  });
  web.session.webRequest.onBeforeSendHeaders((req,done)=>{
    const headers=Object.entries(req.requestHeaders);
    if (headers.some(([k])=>k.toLowerCase()==='authorization')) violations.push('unexpected credential');
    if (req.url.endsWith('/captures')) captures.push(headers.find(([k])=>k.toLowerCase()==='x-roadwatch-capture')?.[1]);
    done({cancel:!!violations.length});
  });
  // Electron's webRequest can report ERR_FAILED even on an intentional stream abort.
  // Chromium identifies the request and whether cancellation actually occurred.
  const active=new Map(), canceled=[];
  await win.loadURL('about:blank');
  web.debugger.attach('1.3');
  web.debugger.on('message',(_,method,d)=>{
    if (method==='Network.requestWillBeSent') {
      const url=new URL(d.request.url);
      active.set(d.requestId,['http:','https:','file:'].includes(url.protocol)?url.pathname:url.protocol);
    }
    if (method==='Network.loadingFailed') {
      const item=[active.get(d.requestId),d.errorText];
      if (d.canceled && d.errorText==='net::ERR_ABORTED') canceled.push(item);
      else network.push(item);
    }
    if (method==='Network.loadingFinished'||method==='Network.loadingFailed') active.delete(d.requestId);
  });
  await web.debugger.sendCommand('Network.enable');
  web.session.webRequest.onHeadersReceived((req,done)=>{
    const url=new URL(req.url);
    const header=name=>Object.entries(req.responseHeaders||{}).find(([k])=>k.toLowerCase()===name)?.[1][0];
    if (req.statusCode>=400) failures.push([url.pathname,req.statusCode,header('x-roadwatch-error-code')]);
    if (req.statusCode===303) redirects.push(header('location'));
    done({});
  });
  async function wait(condition,ms=10000) {
    const deadline=Date.now()+ms;
    do {
      if (await js('Boolean('+condition+')')) return;
      await pause(60);
    } while (Date.now()<deadline);
    throw Error('等待超时 '+condition);
  }
  const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const exists=selector=>wait(q(selector));
  const text=selector=>js(q(selector)+'.textContent.trim()');
  async function click(selector,exact) {
    const select=exact?`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(exact)})`:q(selector);
    await wait(`(el=>el && !el.disabled && !el.closest('[inert]') && el.checkVisibility({visibilityProperty:true})) ( ${select} )`);
    const hit=await js(`(el=>{
      el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
      const r=el.getBoundingClientRect();
      const x=Math.floor(r.left+r.width/2),y=Math.floor(r.top+r.height/2);
      const top=document.elementFromPoint(x,y);
      if (!el.contains(top)) return {blocked:true,x,y,by:top?.id||top?.className||top?.tagName||'outside'};
      return {x,y};
    })(${select})`);
    assert(!hit.blocked,'按钮被遮挡 '+selector+' '+JSON.stringify(hit));
    for (const type of ['mouseMove','mouseDown','mouseUp']) {
      web.sendInputEvent({type,...hit,button:'left',clickCount:1});
    }
    await pause(55);
  }
  async function input(selector,value) {
    await exists(selector);
    await js(`(el=>{el.value=${JSON.stringify(value)};el.dispatchEvent(new Event("input",{bubbles:true}));
      el.dispatchEvent(new Event("change",{bubbles:true}));})(${q(selector)})`);
  }
  async function navigate(action) {
    const loaded=once(web,'did-finish-load',{signal:AbortSignal.timeout(15000)});
    await action();
    await loaded;
  }
  async function login(bundled=false,directory=state) {
    await exists('input[type=password]');
    const password=readFileSync(join(directory,'session'),'utf8').split('\n')[1];
    await navigate(()=>js(q('input[type=password]')+'.value='+JSON.stringify(password)+';document.forms[0].requestSubmit()'));
    if (bundled) await exists('.rw-overview [data-missions]');
    else await wait('location.pathname==="/" && !document.body.classList.contains("rw-blocked")');
    assert.equal(redirects.at(-1),'/index.html#tunnel');
    assert.equal(await js('document.cookie'),'');
    assert(sandbox.length>0 && sandbox.every(Boolean));
  }
  async function api(path,data) {
    return js(`(async()=>{
      const r=await fetch(${JSON.stringify(path)},${JSON.stringify(data?{method:'POST',body:JSON.stringify(data),
        headers:{'Content-Type':'application/json'}}:{})});
      return {status:r.status,code:r.headers.get('X-RoadWatch-Error-Code'),body:await r.json()};
    })()`);
  }
  async function layout(width,height=840) {
    win.setContentSize(width,height);
    await wait('innerWidth==='+width+' && innerHeight==='+height);
    await pause(120);
    assert(await js('document.documentElement.scrollWidth<=innerWidth'));
  }
  async function shot(label) {
    if (!output) return;
    await wait('!document.querySelector("#toast.up")',5000);
    await js('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))');
    web.invalidate();
    await pause(240);
    evidence(label+'.png',(await web.capturePage()).toPNG());
  }
  async function diagnostic() {
    console.error('Console',errors,'HTTP',failures.slice(-7),'origin',violations,'Network',network);
    if (!win.isDestroyed()) {
      console.error(await js('({hash:location.hash,body:document.body.className,tail:document.body.innerText.slice(-650)})'));
      await shot('last-failure-'+name);
    }
  }
  return {win,web,js,wait,exists,q,text,click,input,login,api,navigate,layout,shot,diagnostic,
    sandbox,errors,network,canceled,failures,violations,posts,captures,paths,origin};
}

module.exports={fixture,browser,evidence,state,pause,root};
