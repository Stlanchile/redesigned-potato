// The second reconciliation sees a genuine handshake but no receipt. Close
// the upstream before delivering an empty stream, leaving the result unknown.
export async function withholdReceipt(response) {
  if (response.status!==200 || !response.body) throw Error('Expected an open proof stream');
  await response.body.cancel();
  return new Response('',{headers:response.headers});
}

// Test setup only. These HTTP calls are counted separately from SDK traffic.
export function fixtures(base, headers = {}) {
  let count=0;
  async function request(path, method='GET', data, capture=false) {
    count++;
    const response=await fetch(base+path,{method,redirect:'error',headers:{
      ...headers, ...(capture && {'X-RoadWatch-Capture':'1'}),
      ...(data && {'Content-Type':'application/json'}),
    },...(data && {body:JSON.stringify(data)})});
    if(!response.ok) throw Error('Fixture failed '+method+' '+response.status);
    return response.json();
  }
  return {
    get count(){return count;},
    async seed() {
      const {events:[event]}=await request('/api/events');
      return {incident:event.id,evidence:event.evidence_id,location:event.location,mission:event.mission_id};
    },
    async photo(seed) {
      const photo=await request('/api/robots/TRON1-01/capture','POST',undefined,true);
      await request('/api/evidence/'+photo.evidence_id,'PATCH',{
        inspection_point_id:seed.location,mission_id:seed.mission,
      });
      return photo.evidence_id;
    },
    async managed() {
      const target_id='P02-LIN';
      const step=(path,expected_revision,data)=>request(path,'POST',{
        action_id:crypto.randomUUID(),expected_revision,...data,
      },path.endsWith('/captures'));
      const mission=await step('/api/missions',0,{title:'SDK 演练',mode:'exercise',
        targets:[{target_id,requirement:'核对'}]});
      const root='/api/missions/'+mission.mission_id;
      await step(root+'/actions',1,{action:'activate'});
      const {evidence_id}=await step(root+'/captures',2,{target_id});
      const {observation_id}=await step(root+'/observations',3,{target_id,observed_at:new Date().toISOString(),
        category:'lining_crack',result:'abnormal',note:'核对',evidence_ids:[evidence_id]});
      const {event_id}=await step(root+'/incidents',4,{observation_id,evidence_id,risk_level:'low'});
      return {incident:event_id,evidence:evidence_id};
    },
  };
}
