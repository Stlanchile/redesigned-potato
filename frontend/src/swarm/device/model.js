export const states = {
  proposed:'提案待提交', pending_authorization:'等待人工授权', authorized:'已授权，等待下发',
  dispatched:'已下发，等待设备响应', acknowledged:'已确认接收，等待回读', readback_received:'已收到回读，等待核验',
  verified:'核验通过', verification_failed:'核验未通过', failed:'设备拒绝执行',
  unknown:'执行结果未知', timed_out:'执行超时', rejected:'提案已拒绝', revoked:'授权已撤销', expired:'提案已过期',
};
export const actions = {proposed:['submit'], pending_authorization:['authorize','reject'], authorized:['dispatch','revoke']};
export const active = state => Object.hasOwn(actions,state) || ['dispatched','acknowledged','readback_received'].includes(state);
export const reviewable = state => ['verification_failed','failed','unknown','timed_out'].includes(state);
export const indicators = {off:'关灯',amber:'琥珀色',green:'绿色'};
export const scenarios = {'sim-success':'正常回读','sim-refusal':'设备拒绝','sim-timeout':'延迟超时',
  'sim-ambiguous':'结果未知','sim-mismatch':'状态偏差','sim-unavailable':'暂不可用'};
export const reasons = {
  match:'有效回读与目标一致', mismatch:'实际回读与目标不一致', device_refused:'设备明确拒绝指令',
  ack_timeout:'等待设备确认超时', readback_timeout:'等待回读超时', verification_timeout:'等待核验超时',
  correlation_mismatch:'反馈与操作、命令、设备、授权或事件不匹配', invalid_ack:'确认缺少命令编号或接收标记无效',
  invalid_source:'来源不是模拟设备', invalid_quality:'回读质量不合格', invalid_timestamp:'反馈时间格式、范围或先后顺序异常',
  invalid_state:'回读状态格式或灯值无效', conflicting_ack:'重复确认存在冲突', conflicting_readback:'重复回读存在冲突',
  verifier_error:'核验器异常', verifier_inconsistent:'核验器与内置判断不一致', reported_uncertain:'设备报告结果不确定',
  restart_interrupted:'服务重启中断执行', outcome_unknown:'无法确认投递或保存结果', legacy_unavailable:'历史核验依据缺失',
};
export const opinions = {consistent:'一致',inconsistent:'不一致',inconclusive:'无法判断'};
export function validNote(value) {
  const note = value.trim();
  return !!note && [...note].length<=500 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/u.test(note);
}

const point = 'P04-SENSOR';
export function evidenceProblem({event,photo,mission,mid,incident,binding}) {
  if (!incident) return '请选择已上报事件，或在巡检任务中上报异常';
  if (!event || !photo || photo.status!=='reported' || photo.event_id!==incident ||
      photo.evidence_id!==event.evidence_id || !photo.sha256) return '上报事件与证据记录不匹配';
  if (photo.source_type!=='mock_robot') return '仅支持模拟机器人证据';
  if (photo.inspection_point_id!==point || (mid ? event.target_id : event.location)!==point)
    return '当前点位 '+(photo.inspection_point_id || '未知')+'，仅支持 P04-SENSOR';
  if (!mid) return photo.managed || event.id!==incident ? '事件归属不符' : '';
  if (mission?.mode!=='exercise') return '仅支持演练任务';
  const obs = mission.observations.find(o=>o.observation_id===event.observation_id);
  const image = mission.evidence.find(p=>p.evidence_id===photo.evidence_id);
  if (obs?.superseded_by) return '原观察已更正';
  if (!photo.managed || photo.mission_id!==mid || mission.mission_id!==mid || event.event_id!==incident ||
      obs?.target_id!==point || obs.mission_id!==mid || obs.result!=='abnormal' ||
      image?.sha256!==photo.sha256 || image.target_id!==point || image.mission_id!==mid ||
      image.observation_id!==obs.observation_id || image.purpose!=='observation' ||
      (binding && (binding.mission_id!==mid || binding.observation_id!==obs.observation_id ||
        binding.target_id!==point || binding.evidence_id!==photo.evidence_id || binding.catalog_version!==mission.catalog_version)))
    return '任务、观察、点位或证据摘要不匹配';
  return '';
}

export function deviceProblem(d,mission) {
  if (!d) return '请选择模拟设备';
  if (d.provenance!=='simulation' || d.asset_id!==point || d.capability?.action!=='set_indicator' ||
      !Object.hasOwn(scenarios,d.device_id)) return '未登记或不支持设置指示灯';
  if (mission && d.catalog_version!==mission.catalog_version) return '目录版本不一致';
  if (d.hold) return '已锁定 · 上次执行结果未知或超时，人工核查不会解除锁定';
  if (d.outstanding) return '占用中 · 等待上一条命令完成';
  return d.available ? '' : '设备不可用';
}

export function scopeProblem(op,d,{photo,event,mid,mission}) {
  if (!op) return '';
  const {context:c,scope,expected_revision,parameters} = op.proposal;
  if (c.evidence_id!==photo?.evidence_id || c.sha256!==photo?.sha256 || c.source_type!==photo?.source_type ||
      (mid ? c.mission?.mission_id!==mid || c.mission.observation_id!==event?.observation_id ||
        c.mission.catalog_version!==mission.catalog_version || c.mission.evidence_id!==photo.evidence_id ||
        c.mission.target_id!==point || c.mission.mode!=='exercise' : !!c.mission)) return '原提案的证据绑定已变化';
  if (expected_revision!==d.revision || scope.registration_revision!==d.registration_revision ||
      scope.asset_id!==d.asset_id || scope.catalog_version!==d.catalog_version ||
      scope.capability.action!==d.capability.action || !d.capability.parameters.indicator.includes(parameters.indicator))
    return '设备修订或能力已变化，请重新创建提案';
  if (op.state==='authorized') {
    const a = op.authorization;
    if (!a || a.decision!=='authorized' || a.consumed_by || a.operation_id!==op.operation_id ||
        a.revision+1!==op.revision || a.expires_at!==op.proposal.expires_at ||
        JSON.stringify(a.proposal)!==JSON.stringify(op.proposal)) return '授权范围不匹配';
  }
  return '';
}

export function mergeRegistry(previous,rows) {
  return rows.map(row=>{
    const old = previous?.find(d=>d.device_id===row.device_id);
    return old?.revision>row.revision ? old : row;
  });
}

const transitions = {
  proposed:['pending_authorization','expired'], pending_authorization:['authorized','rejected','expired'],
  authorized:['dispatched','revoked','expired'], dispatched:['acknowledged','failed','unknown','timed_out'],
  acknowledged:['readback_received','unknown','timed_out'],
  readback_received:['verified','verification_failed','unknown','timed_out'],
};

export function mergeDetail(old,next,{incident,device,operation,first}) {
  const {proposal:p,events,command,reviews=[],revision,state} = next;
  const invalid = () => { throw Error('操作归属或日志不符，模拟记录可能已清空'); };
  if (next.operation_id!==operation || next.provenance!=='simulation' || p.incident_id!==incident ||
      p.device_id!==device || p.capability!=='set_indicator' || !Object.hasOwn(indicators,p.parameters.indicator) ||
      !events.length || events.length!==revision || events[0].state!=='proposed' || events.at(-1).state!==state ||
      (first && events[0].action_id!==first) || (command && (command.operation_id!==operation ||
        command.device_id!==device || command.authorization_id!==next.authorization?.authorization_id ||
        command.command_id!==next.authorization?.consumed_by || command.desired.indicator!==p.parameters.indicator))) invalid();
  let dispatched = false;
  for (const [i,e] of events.entries()) {
    if (e.state==='dispatched') dispatched = true;
    if (e.operation_id!==operation || e.incident_id!==incident || e.device_id!==device ||
        e.sequence!==i+1 || e.event_id!==operation+'/'+(i+1) || e.provenance!=='simulation' ||
        (i>0 && !transitions[e.previous]?.includes(e.state)) ||
        e.previous!==(events[i-1]?.state ?? null) || !Object.hasOwn(states,e.state) ||
        e.command_id!==(dispatched ? command?.command_id : null)) invalid();
  }
  if (next.acknowledgment && next.acknowledgment.command_id!==command?.command_id) invalid();
  if (next.readback && (next.readback.command_id!==command?.command_id || next.readback.device_id!==device)) invalid();
  if (next.verification_summary && (next.verification_summary.command_id!==command?.command_id ||
      next.verification_summary.terminal_revision!==revision)) invalid();
  if (dispatched!==!!command || reviews.some((r,i)=>r.sequence!==i+1 || r.operation_id!==operation ||
      r.command_id!==command?.command_id || r.terminal_revision!==revision)) invalid();
  if (!old) return next;
  if (old.operation_id!==operation || old.events.some((e,i)=>events[i] &&
      (e.state!==events[i].state || e.action_id!==events[i].action_id || e.command_id!==events[i].command_id)) ||
      old.reviews.some((r,i)=>reviews[i] && r.review_id!==reviews[i].review_id)) invalid();
  if (old.revision>revision || (old.revision===revision && old.reviews.length>reviews.length)) return old;
  return next;
}
