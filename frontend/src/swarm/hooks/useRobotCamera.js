import { useEffect, useRef, useState } from 'react';

const { RobotCameraStream, states, streamStates } = window.RoadWatchRobotCamera;
export { states, streamStates };

export function storedEvidence(record) {
  return {
    id: record.evidence_id,
    imageUrl: record.image_url,
    alt: '机器人抓拍证据原图',
    type: record.source_type === 'mock_robot' ? 'Mock 抓拍' : '机器人抓拍',
    robotId: record.robot_id,
    time: record.received_at,
    location: record.inspection_point_id,
    provenance: record.source_type === 'mock_robot' ? 'mock' : 'robot',
  };
}

export function useRobotCamera(image, onEvidence) {
  const stream = useRef(null);
  const dialog = useRef(null);
  const latest = useRef(null);
  const [view, setView] = useState({ state: 'connecting', mode: 'live' });
  const [controller] = useState(() => new RobotCameraStream());

  useEffect(() => {
    const evidence = new window.InspectionEvidence([], () => {
      const current = latest.current;
      return current?.state === 'live' && current.endpoint ? current.endpoint + '/capture' : null;
    }, {
      onView: record => onEvidence(storedEvidence(record)),
      onEvent: id => { window.location.href = '/index.html#event/' + encodeURIComponent(id); },
    });
    evidence.dialog.classList.add('rw-inspection-dialog');
    dialog.current = evidence;
    stream.current = controller;
    controller.onView = ({ picture, ...snapshot }) => {
      const previous = latest.current;
      latest.current = snapshot;
      if (image.current) {
        const source = snapshot.state === 'live' ? picture : null;
        if (source && image.current.getAttribute('src') !== source) image.current.src = source;
        if (!source) image.current.removeAttribute('src');
        image.current.hidden = !source;
      }
      if (evidence.dialog.open && previous?.state !== snapshot.state) evidence.updateControls();
      // Per-frame DOM writes stay in the camera viewport. React receives link/status changes only.
      if (!previous || ['state','mode','status','identity','statusError','streamError'].some(key => previous[key] !== snapshot[key])) {
        setView(snapshot);
      }
    };
    function stop() {
      evidence.close();
      controller.stop();
      if (image.current) {
        image.current.removeAttribute('src');
        image.current.hidden = true;
      }
    }
    function resume() {
      if (!controller.session) controller.start();
    }
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', resume);
    resume();
    return () => {
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('pageshow', resume);
      stop();
      controller.onView = undefined;
      evidence.dialog.remove();
      dialog.current = null;
      stream.current = null;
    };
  }, [controller, image, onEvidence]);

  return {
    ...view,
    choose: mode => stream.current?.choose(mode),
    reconnect: () => stream.current?.start(),
    openEvidence: capture => dialog.current?.open(capture),
  };
}
