import { useCallback, useMemo, useRef, useState } from 'react';
import { incident } from './adapters/replay';
import { spatialTaskFromReplay } from './adapters/spatialReplay';
import { useSwarmSession } from './hooks/useSwarmSession';
import { WorkspaceHeader } from './components/WorkspaceHeader';
import { CameraViewport } from './components/CameraViewport';
import { useSpatialMap } from './components/map/MetricMap';
import { TunnelMap } from './components/TunnelMap';
import { AgentSwarm } from './components/AgentSwarm';

export function SwarmWorkspace() {
  const workspace = useRef(null);
  const session = useSwarmSession();
  const spatial = useSpatialMap('replay');
  const [evidence, setEvidence] = useState(null);
  const [messageFocus, setMessageFocus] = useState(null);
  const [locationFocus, setLocationFocus] = useState(null);
  const task = useMemo(() => spatialTaskFromReplay(session.visible, session.workStatus), [session.visible, session.workStatus]);

  const openEvidence = useCallback(photo => {
    setEvidence(photo);
    if (photo?.locationId) setLocationFocus({ id: photo.locationId, reveal: false });
  }, []);

  const focusLocation = useCallback(id => {
    if (id) setLocationFocus({ id, reveal: true });
  }, []);

  const focusMessage = useCallback((id, disclosure) => {
    if (id) setMessageFocus({ id, disclosure });
  }, []);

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
        <TunnelMap spatial={spatial} key={session.run} locationFocus={locationFocus} task={task} selectedEvidenceId={evidence?.id}
          onEvidence={setEvidence} onMessage={focusMessage} />
        <AgentSwarm session={session} messageFocus={messageFocus} focusMessage={focusMessage}
          onEvidence={openEvidence} onLocation={focusLocation} onReset={reset} incident={incident} />
      </main>
    </div>
  );
}
