import { GlassButton } from '@/components/liquid-glass/glass-button';
import { incident } from '../adapters/replay';
import { Icon } from './Icon';
import { FullscreenButton } from './controls';

export function WorkspaceHeader({ workspace, completed, live, incidentId, missionId, children }) {
  return (
    <header className="rw-header">
      <div className="rw-brand">
        <span className="rw-brand-mark"><Icon name="road" size={21} /></span>
        <strong>RoadWatch</strong>
        <span className="rw-brand-divider" />
        <span className="rw-breadcrumb">联合处置</span>
      </div>
      <div className="rw-header-actions">
        {children || <span className="rw-chip rw-run-chip" data-complete={completed}><i />{live ? '实时协同' : completed ? '演练完成' : '演练回放'}</span>}
        <GlassButton material="tinted" size="sm" pull={false} asChild className="rw-back bg-white">
          <a href={missionId ? '/index.html?mission='+missionId+'#tunnel' : live ? (incidentId ? '/index.html#event/' + incidentId : '/index.html') : '/index.html#event/' + incident.id} title={missionId?'返回巡检任务':'返回事件处置'} aria-label={missionId?'返回巡检任务':'返回事件处置'}>
            <Icon name="arrowLeft" /><span>{missionId?'返回任务':'返回事件'}</span>
          </a>
        </GlassButton>
        <a className="rw-link" href={live ? '/swarm.html?mode=replay' : '/swarm.html?mode=live'}>{live ? 'Replay' : 'Live'}</a>
        <FullscreenButton target={workspace} label="工作台" />
      </div>
    </header>
  );
}
