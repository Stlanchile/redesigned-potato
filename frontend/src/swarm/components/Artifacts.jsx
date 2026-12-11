import { acceptance, feedback, incident, order, task } from '../adapters/replay';
import { Icon } from './Icon';

export function Disclosure({ icon, title, meta, children, id, className = '' }) {
  return (
    <details id={id} className={'rw-disclosure ' + className}>
      <summary>
        <span className="rw-disclosure-icon"><Icon name={icon} size={16} /></span>
        <strong>{title}</strong>
        {meta && <span className="rw-disclosure-meta">{meta}</span>}
        <span className="rw-chevron"><Icon name="right" size={15} /></span>
      </summary>
      <div className="rw-disclosure-content">{children}</div>
    </details>
  );
}

export function LocationButton({ locationId, location, onLocation }) {
  return locationId
    ? <button className="rw-link" onClick={() => onLocation(locationId)}><Icon name="pin" size={15} />{location}</button>
    : <span className="rw-secondary">点位未知</span>;
}

export function ToolInvocation({ message, onEvidence, onLocation }) {
  const { evidence, kind, notes, text } = message;
  if (kind === 'evidence_request' || kind === 'knowledge_request') {
    return (
      <Disclosure id={message.id + '-tool'} icon={kind === 'knowledge_request' ? 'book' : 'signal'}
        title={kind === 'knowledge_request' ? '设备档案查询' : '补证查询条件'} meta="已请求">
        {notes ? <ul className="rw-notes">{notes.map(note => <li key={note}>{note}</li>)}</ul> : <p>{text}</p>}
      </Disclosure>
    );
  }
  if (!evidence) return null;
  const knowledge = kind === 'knowledge_result';
  const icon = knowledge ? 'book' : evidence.imageUrl ? 'image' : 'signal';
  return (
    <div className="rw-tool">
      <Disclosure id={message.id + '-tool'} icon={icon} title={evidence.type} meta={evidence.id} className="rw-evidence-ref">
        <p>{evidence.summary}</p>
        {notes && <ul className="rw-notes">{notes.map(note => <li key={note}>{note}</li>)}</ul>}
        {!knowledge && <LocationButton {...evidence} onLocation={onLocation} />}
        {evidence.imageUrl && (
          <button className="rw-link rw-inline-image" onClick={() => onEvidence(evidence)}>
            <Icon name="image" size={15} />在画面中查看
          </button>
        )}
      </Disclosure>
      {evidence.imageUrl && (
        <button className="rw-evidence-open" onClick={() => onEvidence(evidence)} aria-label={'查看图像 ' + evidence.id}
          title={'查看图像 ' + evidence.id}><img src={evidence.imageUrl} alt="" loading="lazy" /></button>
      )}
    </div>
  );
}

export function WorkOrder({ message, currentStatus, onLocation }) {
  const { workStatus, id } = message;
  const badge = <span className="rw-work-badge" data-state={workStatus}>{order[workStatus]}</span>;
  if (workStatus !== 'draft') {
    return <div className="rw-work-event" data-order={workStatus}><Icon name="doc" size={15} /><span>WO-{incident.id}</span>{badge}</div>;
  }
  return (
    <Disclosure id={id + '-order'} icon="doc" title="现场复核工单" meta={badge} className="rw-work-card">
      <div className="rw-work-details" data-order={workStatus}>
        <span className="rw-id">WO-{incident.id}</span><strong>机电维护班组</strong>
        {currentStatus !== workStatus && <p>当前状态 · {order[currentStatus]}</p>}
        <p>{task}</p><p>{acceptance}</p>
        <p className="rw-secondary">PHOTO-01 · IOT-01 · ELEC-01 · KB-006 v1</p>
        <LocationButton locationId={incident.locationId} location={incident.location} onLocation={onLocation} />
      </div>
    </Disclosure>
  );
}

export function IncidentReport({ message, evidence, onEvidence }) {
  return (
    <Disclosure id={message.id + '-report'} icon="doc" title="事件报告与候选经验" meta={incident.id} className="rw-report">
      <h4>事件报告 · {incident.id}</h4>
      <p>现场证据 PHOTO-01、IOT-01 和 ELEC-01 已核对，处置方案引用 KB-006 v1。</p>
      <p>{feedback} 值班席已验收复核工单。告警原因待进一步确认。</p>
      {evidence && <button className="rw-link" onClick={() => onEvidence(evidence)}><Icon name="image" size={16} />查看复核照片</button>}
      <h4>维护经验 · 待审核</h4>
      <p>同类告警复核时，同时留存告警时间、实测电流和现场照片，以便交叉核对。引用 IOT-01、RETURN-01。</p>
    </Disclosure>
  );
}
