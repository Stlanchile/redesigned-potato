'use strict';
const assert = require('node:assert/strict');
const {mkdtempSync, writeFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {app, BrowserWindow} = require('electron');

const profile=mkdtempSync(join(tmpdir(),'roadwatch-sdk-browser-'));
app.setPath('userData',profile);
app.on('window-all-closed',()=>{});
app.on('quit',()=>rmSync(profile,{recursive:true,force:true}));

async function run() {
  const {SDK_ORIGIN:origin, SDK_PROVIDER:provider, SDK_MODE:mode, RW_CHECK_DIR:directory}=process.env;
  assert.match(origin,/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
  assert(['mock','python'].includes(provider));
  assert(['business','empty','disabled','outage'].includes(mode));
  const win=new BrowserWindow({show:false,webPreferences:{
    sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,
    partition:'sdk-'+provider,preload:join(__dirname,'sandbox_preload.cjs'),
  }});
  const web=win.webContents, session=web.session;
  const sandbox=[], violations=[];
  let apiRequests=0;
  web.on('ipc-message',(_,channel,value)=>{
    if(channel==='roadwatch-sandbox') sandbox.push(value);
  });
  web.session.webRequest.onBeforeSendHeaders((details,done)=>{
    const target=new URL(details.url);
    const blocked=target.origin!==origin || Object.keys(details.requestHeaders).some(k=>k.toLowerCase()==='authorization');
    if(blocked) violations.push('Unexpected origin or credential');
    if(target.pathname.startsWith('/api/')) apiRequests++;
    done({cancel:blocked});
  });
  try {
    await win.loadURL(origin+'/sdk.html');
    assert.deepEqual(sandbox,[true]);
    assert.equal(await web.executeJavaScript('typeof window.runSDK'),'function');
    assert.equal(apiRequests,0);
    await web.executeJavaScript(`fetch('/auth/login',{method:'POST',redirect:'manual',
      body:new URLSearchParams({password:'roadwatch-mock-only'})}).then(()=>true)`);
    const cookies=await web.session.cookies.get({url:origin,name:'rw_session'});
    assert.equal(cookies.length,1);
    assert.equal(cookies[0].httpOnly,true);
    const result=await web.executeJavaScript('window.runSDK('+JSON.stringify(provider)+','+JSON.stringify(mode)+')');
    assert.equal(apiRequests,result.sdk.requests+result.fixtureRequests);
    const originalRequests=apiRequests;
    if (mode==='empty') {
      const {report,text}=await web.executeJavaScript('window.doctor()');
      assert.equal(report.exitCode,0);
      assert.match(text,/当前空场/);
      assert.equal(report.deployment.auth,'session');
      assert.equal(report.requests.length,6);
      assert.equal(apiRequests-originalRequests,6);
      writeFileSync(join(directory,provider+'-doctor.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    }
    assert.deepEqual(violations,[]);
    assert.equal(await web.executeJavaScript('document.querySelector("main").textContent'),
      mode==='business'?'演练已完成 · 5 次人工登记':'综合态势 · '+mode);
    writeFileSync(join(directory,provider+'-'+mode+'-browser.json'),JSON.stringify({...result,
      sandbox:true,httpOnly:true,apiRequests:originalRequests,fixtureLogins:1,electron:process.versions.electron,
      chrome:process.versions.chrome},null,2)+'\n',{flag:'wx'});
    console.log('Sandboxed installed SDK session passed',provider,mode,apiRequests);
  } finally {
    win.destroy();
    await session.closeAllConnections();
  }
}

const timer=setTimeout(()=>{console.error('SDK browser timeout');app.exit(1);},45000);
app.whenReady().then(run).then(()=>{clearTimeout(timer);app.quit();},error=>{
  console.error(error);app.exit(1);
});
