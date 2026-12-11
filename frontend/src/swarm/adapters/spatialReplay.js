import { incident } from './replay';

export const workLabels = {
  draft: '待审批',
  approved: '已授权 · 待签收',
  acknowledged: '已签收 · 待现场复核',
  received: '已收回执',
  awaiting_acceptance: '收到回执 · 待验收',
  resolved: '已验收',
};

const queries = {
  evidence_request: '查询现场数据',
  knowledge_request: '查询设备档案',
};

export function spatialTaskFromReplay(visible, workStatus) {
  const latest = visible.at(-1);
  const images = visible.filter(message => message.evidence?.imageUrl &&
    message.evidence.locationId === incident.locationId && message.incidentId === incident.id);
  const work = visible.findLast(message => message.workStatus);
  const report = visible.findLast(message => message.kind === 'incident_report');
  const reading = visible.findLast(message => ['IOT-01', 'ELEC-01', 'RETURN-01'].includes(message.evidence?.id));
  const query = queries[latest.kind];
  const locatedEvidence = latest.evidence?.locationId === incident.locationId;
  const status = latest.evidence?.id === 'RETURN-01' ? 'received' : workStatus;

  return {
    nodeId: incident.locationId, incidentId: incident.id, robotId: incident.robotId,
    provenance: 'demo', images, work, report, reading,
    query: query && { messageId: latest.id, label: query },
    pulse: query || locatedEvidence || latest.workStatus || report?.id === latest.id
      ? latest.id : null,
    status, statusLabel: workLabels[status] ?? '演练待研判',
  };
}
