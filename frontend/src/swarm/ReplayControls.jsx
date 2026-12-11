import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from '@/components/liquid-glass/glass-button-group';

export function ReplayControls({ delivered, total, label, upcoming, playing, onToggle, onNext, onReset }) {
  const action = upcoming?.action;
  const playLabel = playing ? '暂停回放' : '自动回放';
  const nextLabel = action || '下一条消息';

  return (
    <div className="playback">
      <div className="playback-meta">
        <strong id="phase" role="status">{label}</strong>
        <output id="position">{delivered} / {total} 条消息</output>
      </div>
      <progress id="progress" aria-label="已送达消息进度" value={delivered} max={total} />
      <div className="playback-controls">
        <GlassButtonGroup
          aria-label="回放控制"
          size="md"
          material="tinted"
          className="bg-blue-100 text-blue-950 max-[380px]:[&_button]:px-1"
        >
          <GlassButtonGroupItem id="play" data-swarm-glass="" aria-label={playLabel} disabled={!upcoming || Boolean(action)} onClick={onToggle}>
            {playLabel}
          </GlassButtonGroupItem>
          <GlassButtonGroupItem
            id="next"
            data-swarm-glass=""
            aria-label={nextLabel}
            className={action ? 'font-bold text-blue-800' : ''}
            disabled={!upcoming || playing}
            onClick={onNext}
          >
            {nextLabel}
          </GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem id="reset" data-swarm-glass="" onClick={onReset}>
            重新开始
          </GlassButtonGroupItem>
        </GlassButtonGroup>
      </div>
    </div>
  );
}
