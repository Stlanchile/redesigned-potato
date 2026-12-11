export const { roles, phases, order, task, acceptance, feedback, replay } = window.roadwatchSwarmReplay;

export const incident = {
  id: 'EVT-26002',
  title: '配电柜指示灯状态异常',
  tunnel: '团山隧道',
  locationId: 'P04-CAB',
  location: 'P04 · CAB-01',
  robotId: 'TRON1-01',
};

export function fromContract(message, provenance = 'live') {
  return {
    id: message.id,
    incidentId: message.incident_id,
    sender: message.sender,
    recipient: message.recipient,
    kind: message.kind,
    title: message.title,
    text: message.text,
    replyTo: message.reply_to,
    payload: message.payload,
    provenance,
  };
}

const imageEvidence = {
  'PHOTO-01': { file: 'cabinet-before.jpg', robotId: incident.robotId, alt: incident.title },
  'RETURN-01': { file: 'cabinet-after.jpg', alt: '班组现场复核照片' },
};

export const messages = replay.map((entry, index) => {
  const { from, to, kind, title, text, source, phase, notes, action } = entry;
  const message = fromContract({
    id: incident.id + '-replay-' + (index + 1),
    incident_id: incident.id, sender: from, recipient: to, kind, title, text,
  }, 'replay');
  const [id, type, summary] = source ?? [];
  const image = imageEvidence[id];
  const evidence = id && {
    id, type, summary,
    locationId: id.startsWith('KB-') ? undefined : incident.locationId,
    location: id.startsWith('KB-') ? undefined : incident.location,
    imageUrl: image && '/assets/demo-evidence/' + image.file,
    robotId: image?.robotId,
    alt: image?.alt,
    provenance: 'replay',
  };
  return { ...message, sequence: index + 1, phase, notes, action, workStatus: entry.order, evidence };
});

export const openingCount = 2;
export const openingEvidence = messages[1].evidence;
