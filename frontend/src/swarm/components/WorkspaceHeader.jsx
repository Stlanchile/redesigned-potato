import { GlassButton } from '@/components/liquid-glass/glass-button';
import { incident } from '../adapters/replay';
import { Icon } from './Icon';
import { FullscreenButton } from './controls';

export function WorkspaceHeader({ workspace, completed }) {
  return (
    <header className="rw-header">
      <div className="rw-brand">
        <span className="rw-brand-mark"><Icon name="road" size={21} /></span>
        <strong>RoadWatch</strong>
        <span className="rw-brand-divider" />
        <span className="rw-breadcrumb">联合处置</span>
      </div>
      <div className="rw-header-actions">
        <span className="rw-chip rw-run-chip" data-complete={completed}><i />{completed ? '演练完成' : '演练回放'}</span>
        <GlassButton material="tinted" size="sm" pull={false} asChild className="rw-back bg-white">
          <a href={'/index.html#event/' + incident.id} title="返回事件处置" aria-label="返回事件处置">
            <Icon name="arrowLeft" /><span>返回事件</span>
          </a>
        </GlassButton>
        <FullscreenButton target={workspace} label="工作台" />
      </div>
    </header>
  );
}
