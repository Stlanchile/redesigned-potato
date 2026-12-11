import { useEffect, useMemo, useReducer } from 'react';
import { messages, openingCount, phases } from '../adapters/replay';

const initial = { delivered: openingCount, playing: false, run: 0 };

function advance(state, playing) {
  const delivered = state.delivered + 1;
  const upcoming = messages[delivered];
  return { ...state, delivered, playing: playing && Boolean(upcoming && !upcoming.action) };
}

function reduce(state, type) {
  const upcoming = messages[state.delivered];
  switch (type) {
    case 'toggle':
      if (state.playing) return { ...state, playing: false };
      return upcoming && !upcoming.action ? advance(state, true) : state;
    case 'tick':
      return state.playing && upcoming && !upcoming.action ? advance(state, true) : state;
    case 'next':
      return !state.playing && upcoming && !upcoming.action ? advance(state, false) : state;
    case 'operate':
      return !state.playing && upcoming?.action ? advance(state, false) : state;
    case 'reset':
      return { ...initial, run: state.run + 1 };
    default:
      return state;
  }
}

export function useSwarmSession() {
  const [state, dispatch] = useReducer(reduce, initial);
  const visible = useMemo(() => messages.slice(0, state.delivered), [state.delivered]);
  const latest = visible.at(-1);
  const upcoming = messages[state.delivered];

  useEffect(() => {
    if (!state.playing) return;
    const timer = window.setInterval(() => dispatch('tick'), 1000);
    return () => window.clearInterval(timer);
  }, [state.playing]);

  return {
    ...state, visible, latest, upcoming, dispatch,
    workStatus: visible.findLast(message => message.workStatus)?.workStatus,
    label: upcoming?.action ? '等待' + upcoming.action.slice(2) : upcoming ? phases[latest.phase] : '回放完成',
  };
}
