export {browserDoctor} from './examples/doctor-browser.mjs';
import {createRoadWatch, RoadWatchError} from '@roadwatch/sdk';
import {audit, dashboard, journey} from './journey.mjs';
import {fixtures, withholdReceipt} from './fixtures.mjs';

export async function check(provider, mode) {
  const setup=fixtures('');
  const record=audit(), writes=[];
  const rw=createRoadWatch({baseURL:'/api', onTrace:record.trace,
    async fetch(url,init) {
      if(new URL(url).origin!==location.origin || init.credentials!=='same-origin' ||
          init.headers.has('authorization')) throw Error('Browser credential boundary');
      record.fetch(url,init);
      const response=await fetch(url,init);
      if(writes.length===2 && url.includes('/stream?after=')) return withholdReceipt(response);
      if(url.endsWith('/actions')){
        writes.push(init.body);
        if(writes.length<=2) {
          if(response.status!==202) throw Error('Expected registered action');
          await response.arrayBuffer();
          return new Response('{',{status:202,headers:response.headers});
        }
      }
      return response;
    }});
  try {
    if(mode!=='business') {
      await dashboard(rw,'session',mode);
      document.querySelector('main').textContent='综合态势 · '+mode;
      return {provider,mode,auth:'session',[mode]:true,sdk:record.summary(),fixtureRequests:setup.count};
    }
    const business=await journey(rw,'session',provider,setup,record);
    if(writes[1]!==writes[2]) throw Error('Replay body changed');
    document.querySelector('main').textContent='演练已完成 · '+business.receipts.length+' 次人工登记';
    return {provider,mode,auth:'session',business,sdk:record.summary(),sameBytes:true,fixtureRequests:setup.count};
  } catch(error) {
    if(error instanceof RoadWatchError) throw Error([error.kind,error.status,error.code].join(' '));
    throw error;
  } finally {
    rw.close();
  }
}
