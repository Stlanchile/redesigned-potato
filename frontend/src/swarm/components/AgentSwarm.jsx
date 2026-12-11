import { useLayoutEffect, useRef } from 'react';
import { ReplayControls } from '../ReplayControls';
import { AgentRoster } from './AgentRoster';
import { AgentThread } from './AgentThread';
import { Icon } from './Icon';

export function AgentSwarm({ session, messageFocus, focusMessage, onEvidence, onLocation, onReset, incident }) {
  const previous = useRef(session);
  const panel = useRef(null);
  const focus = useRef(null);
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = session;
    if (prior.delivered === session.delivered || !['play', 'next', 'operate'].includes(focus.current)) return;
    const id = !session.upcoming ? 'reset' : session.upcoming.action ? 'operate' : focus.current === 'operate' ? 'next' : null;
    if (id) panel.current.querySelector('#' + id)?.focus({ preventScroll: true });
  }, [session]);

  return (
    <section ref={panel} className="rw-panel rw-agents" aria-labelledby="swarm-title"
      onFocusCapture={event => { focus.current = event.target.id; }}
      onBlurCapture={event => {
        if (event.relatedTarget && !panel.current.contains(event.relatedTarget)) focus.current = null;
      }}>
      <header className="rw-swarm-head">
        <div className="rw-swarm-heading"><h2 id="swarm-title">Agent Swarm</h2><span className="rw-id">{incident.id}</span></div>
        <h1>{incident.title}</h1>
        <button className="rw-link rw-incident-link" onClick={() => onLocation(incident.locationId)}>
          <Icon name="pin" size={15} />{incident.tunnel} · {incident.location}
        </button>
        <AgentRoster {...session} />
      </header>
      <AgentThread key={session.run} visible={session.visible} workStatus={session.workStatus} messageFocus={messageFocus}
        focusMessage={focusMessage} onEvidence={onEvidence} onLocation={onLocation} />
      <ReplayControls session={session} focusMessage={focusMessage} onReset={onReset} />
    </section>
  );
}
