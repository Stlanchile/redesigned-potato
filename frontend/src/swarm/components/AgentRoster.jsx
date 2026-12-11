import { roles } from '../adapters/replay';
import { Icon } from './Icon';

const core = {
  sense: ['Sense', '采集与补证'],
  analysis: ['Analysis', '检索与研判'],
  handle: ['Handle', '协调与验收'],
  summarize: ['Summarize', '报告与归档'],
};
export const agentName = id => core[id]?.[0] || roles[id];

export function AgentAvatar({ id, active = false }) {
  const icon = id === 'rag' ? 'book' : id;
  return <span className="rw-avatar" data-agent={id} data-active={active}><Icon name={icon} /></span>;
}

export function AgentRoster({ latest, upcoming, playing }) {
  return (
    <ul className="rw-roster" aria-label="智能体成员 · 演练回放状态">
      {Object.entries(core).map(([id, [name, duty]]) => {
        const active = playing && upcoming?.sender === id;
        const involved = latest.sender === id || latest.recipient === id;
        const presence = active ? '回放执行中' : involved ? '最近参与' : '待命';
        return (
          <li key={id} data-agent={id} data-presence={presence} title={roles[id] + ' · ' + duty + ' · ' + presence}>
            <AgentAvatar id={id} active={active} />
            <span><strong>{name}</strong><small>{presence}</small></span>
          </li>
        );
      })}
    </ul>
  );
}
