import { GlassButton } from '@/components/liquid-glass/glass-button';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from '@/components/liquid-glass/glass-button-group';
import { messages } from './adapters/replay';
import { Icon } from './components/Icon';

function contextualDetail({ latest, upcoming, visible }, focusMessage) {
  if (!upcoming) return { label: '查看报告', go: () => focusMessage(latest.id, 'report') };
  if (upcoming.action) {
    const submitted = visible.findLast(message => message.evidence?.id === 'RETURN-01');
    if (upcoming.action === '模拟验收' && submitted) {
      return { label: '核对回执', go: () => focusMessage(submitted.id, 'tool') };
    }
    const draft = visible.find(message => message.workStatus === 'draft');
    if (draft) return { label: '查看工单', go: () => focusMessage(draft.id, 'order') };
  }
  if (latest.kind === 'evidence_request') {
    return { label: '补证请求', go: () => focusMessage(latest.id, 'tool') };
  }
  return null;
}

export function ReplayControls({ session, focusMessage, onReset }) {
  const { delivered, label, latest, upcoming, playing, dispatch } = session;
  const action = upcoming?.action;
  const playLabel = playing ? '暂停回放' : '自动回放';
  const detail = contextualDetail(session, focusMessage);

  return (
    <footer className="rw-action-bar" data-gated={Boolean(action)}>
      <div className="rw-action-status">
        <div><span className="rw-action-dot" /><strong id="phase" role="status">{label}</strong>
          <output id="position">{delivered}<span> / {messages.length}</span></output></div>
        <p>{upcoming ? latest.title : '报告与候选经验已生成'}</p>
      </div>
      <div className="rw-action-controls">
        {detail && <button className="rw-link rw-context-detail" onClick={detail.go}>{detail.label}</button>}
        {action && (
          <GlassButton id="operate" size="sm" material="tinted" pull={false}
            className="rw-primary bg-[#285c4a] text-white" onClick={() => dispatch('operate')}>
            {action}
          </GlassButton>
        )}
        <GlassButtonGroup aria-label="回放控制" size="sm" material="tinted" className="rw-replay-group bg-white">
          <GlassButtonGroupItem id="play" aria-label={playLabel} title={playLabel}
            disabled={!upcoming || Boolean(action)} onClick={() => dispatch('toggle')}>
            <Icon name={playing ? 'pause' : 'play'} />
          </GlassButtonGroupItem>
          <GlassButtonGroupItem id="next" aria-label="下一条消息" title="下一条消息"
            disabled={!upcoming || playing || Boolean(action)} onClick={() => dispatch('next')}>
            <Icon name="next" />
          </GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem id="reset" aria-label="重新开始" title="重新开始" onClick={onReset}>
            <Icon name="reset" />
          </GlassButtonGroupItem>
        </GlassButtonGroup>
      </div>
      <progress aria-label="已送达消息进度" value={delivered} max={messages.length} />
    </footer>
  );
}
