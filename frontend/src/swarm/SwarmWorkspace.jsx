import { useCallback, useRef, useState } from 'react';
import { incident } from './adapters/replay';
import { useSwarmSession } from './hooks/useSwarmSession';
import { WorkspaceHeader } from './components/WorkspaceHeader';
import { CameraViewport } from './components/CameraViewport';
import { TunnelMap } from './components/TunnelMap';
import { AgentSwarm } from './components/AgentSwarm';

export function SwarmWorkspace() {
  const workspace = useRef(null);
  const session = useSwarmSession();
  const [evidence, setEvidence] = useState(null);
  const [messageFocus, setMessageFocus] = useState(null);
  const [locationFocus, setLocationFocus] = useState(null);

  const openEvidence = useCallback(photo => {
    setEvidence(photo);
    if (photo?.locationId) setLocationFocus({ id: photo.locationId, reveal: false });
  }, []);

  function focusLocation(id) {
    if (id) setLocationFocus({ id, reveal: true });
  }

  function focusMessage(id, disclosure) {
    if (id) setMessageFocus({ id, disclosure });
  }

  function reset() {
    setEvidence(null);
    setMessageFocus(null);
    setLocationFocus(null);
    session.dispatch('reset');
  }

  return (
    <div className="rw-workspace" ref={workspace}>
      <WorkspaceHeader workspace={workspace} completed={!session.upcoming} />
      <main className="rw-grid" aria-label="联合处置工作台">
        <CameraViewport evidence={evidence} onEvidence={setEvidence} />
        <TunnelMap run={session.run} locationFocus={locationFocus} workStatus={session.workStatus}
          onSelectIncident={() => focusMessage(session.visible[1].id)} />
        <AgentSwarm session={session} messageFocus={messageFocus} focusMessage={focusMessage}
          onEvidence={openEvidence} onLocation={focusLocation} onReset={reset} incident={incident} />
      </main>
    </div>
  );
}
