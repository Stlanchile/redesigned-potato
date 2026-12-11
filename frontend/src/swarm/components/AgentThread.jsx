import { useLayoutEffect, useRef, useState } from 'react';
import { incident, phases, roles } from '../adapters/replay';
import { AgentAvatar, agentName } from './AgentRoster';
import { IncidentReport, LocationButton, ToolInvocation, WorkOrder } from './Artifacts';
import { Icon } from './Icon';

function AgentMessage({ message, previous, reply, selected, select, focusMessage, onEvidence, onLocation, returnEvidence, workStatus }) {
  const { id, sender, recipient, text, title, kind, notes, sequence, phase } = message;
  const reference = reply ?? previous;
  return (
    <li className="rw-message-item">
      <article className="rw-message" data-selected={selected} aria-labelledby={id + '-title'}>
        <AgentAvatar id={sender} />
        <div className="rw-message-body">
          <div className="rw-message-meta">
            <strong>{agentName(sender)}</strong>
            {roles[sender] !== agentName(sender) && <span>{roles[sender]}</span>}
            <span className="rw-recipient"><Icon name="arrowRight" size={13} />{agentName(recipient)}</span>
            {sequence && <span aria-label={'回放顺序 ' + sequence} title={phases[phase]} className="rw-sequence">{String(sequence).padStart(2, '0')}</span>}
          </div>
          <h3 id={id + '-title'}>
            <button id={id} data-message-title aria-current={selected ? 'true' : undefined} onClick={() => select(id)}>
              {title ?? kind}
            </button>
          </h3>
          <p>{text}</p>
          {!message.evidence && kind !== 'evidence_request' && kind !== 'incident_report' && notes &&
            <ul className="rw-notes">{notes.map(note => <li key={note}>{note}</li>)}</ul>}
          <ToolInvocation message={message} onEvidence={onEvidence} onLocation={onLocation} />
          {message.workStatus && <WorkOrder message={message} currentStatus={workStatus} onLocation={onLocation} />}
          {kind === 'plan' && <LocationButton location={incident.location} locationId={incident.locationId} onLocation={onLocation} />}
          {kind === 'incident_report' && <IncidentReport message={message} evidence={returnEvidence} onEvidence={onEvidence} />}
          {reference && (
            <button className="rw-reference" onClick={() => focusMessage(reference.id)}>
              <Icon name="reply" size={13} />{reply ? '回复' : '前序交接'} · {reference.title ?? reference.kind}
            </button>
          )}
        </div>
      </article>
    </li>
  );
}

export function AgentThread({ visible, messageFocus, focusMessage, onEvidence, onLocation, workStatus }) {
  const scroller = useRef(null);
  const following = useRef(true);
  const handledFocus = useRef(null);
  const [unread, setUnread] = useState(false);
  const [selected, setSelected] = useState(null);
  const selectedId = selected ?? visible.at(-1).id;
  const returnEvidence = visible.find(message => message.evidence?.id === 'RETURN-01')?.evidence;

  useLayoutEffect(() => {
    const list = scroller.current;
    if (following.current) list.scrollTop = list.scrollHeight;
    else setUnread(true);
    if (following.current) setSelected(null);
  }, [visible.length]);

  useLayoutEffect(() => {
    if (!messageFocus || handledFocus.current === messageFocus) return;
    const list = scroller.current;
    const button = document.getElementById(messageFocus.id);
    if (!button || !list.contains(button)) return;
    handledFocus.current = messageFocus;
    const disclosure = messageFocus.disclosure && document.getElementById(button.id + '-' + messageFocus.disclosure);
    if (disclosure) {
      disclosure.dataset.jump = '';
      disclosure.open = true;
    }
    const target = disclosure?.querySelector('summary') ?? button;
    setSelected(button.id);
    target.focus({ preventScroll: true });
    const panel = list.closest('.rw-agents');
    const rect = panel.getBoundingClientRect();
    if (rect.top < 0 || rect.top >= window.innerHeight) panel.scrollIntoView({ block: 'start' });
    const item = disclosure?.closest('article').getBoundingClientRect();
    const top = item && item.height < list.clientHeight - 28 ? item.top : target.getBoundingClientRect().top;
    list.scrollTop += top - list.getBoundingClientRect().top - 14;
    if (disclosure) delete disclosure.dataset.jump;
  }, [messageFocus]);

  function trackScroll() {
    const list = scroller.current;
    following.current = list.scrollHeight - list.scrollTop - list.clientHeight < 28;
    if (following.current) setUnread(false);
  }

  function jumpToLatest() {
    following.current = true;
    setUnread(false);
    setSelected(null);
    const list = scroller.current;
    list.scrollTop = list.scrollHeight;
    list.focus({ preventScroll: true });
  }

  function navigate(event) {
    if (!event.target.matches('[data-message-title]')) return;
    const index = visible.findIndex(message => message.id === event.target.id);
    const target = {
      ArrowDown: visible[index + 1],
      ArrowUp: visible[index - 1],
      Home: visible[0],
      End: visible.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    focusMessage(target.id);
  }

  return (
    <div className="rw-thread-shell">
      <div className="rw-thread" ref={scroller} tabIndex={0} role="log" aria-label="协作消息"
        aria-live="polite" onScroll={trackScroll} onKeyDown={navigate}>
        <ol id="messages">
          {visible.map((message, index) => (
            <AgentMessage key={message.id} message={message}
              previous={message.provenance === 'replay' && visible[index - 1]}
              reply={message.replyTo && visible.find(entry => entry.id === message.replyTo)}
              selected={message.id === selectedId} select={setSelected}
              focusMessage={focusMessage} onEvidence={onEvidence} onLocation={onLocation} returnEvidence={returnEvidence} workStatus={workStatus} />
          ))}
        </ol>
      </div>
      {unread && <button className="rw-latest" onClick={jumpToLatest}><Icon name="down" size={15} />返回最新消息</button>}
    </div>
  );
}
