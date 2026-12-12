import { memo, useLayoutEffect, useRef, useState } from 'react';
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group';
import { incident, openingEvidence } from '../adapters/replay';
import { states, streamStates, useRobotCamera } from '../hooks/useRobotCamera';
import { useFullscreen } from './controls';
import { Icon } from './Icon';

function localTime(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString('zh-CN', { hour12: false });
}

function flag(value, yes, no) {
  return value == null ? '—' : value ? yes : no;
}

function DeviceStatus({ camera, onReconnect }) {
  const { status, state, statusError, streamError } = camera;
  const metrics = [
    ['接收 FPS', status?.fps?.toFixed(1)],
    ['编码格式', status?.codec?.toUpperCase()],
    ['ROS Topic', status?.topic],
    ['网关接收帧龄', status?.age_s == null ? null : status.age_s.toFixed(1) + ' 秒'],
    ['机器人 HTTP', flag(status?.http_reachable, '可达', '不可达')],
    ['ROS 图像', flag(status?.camera_fresh, '有效', '无有效图像')],
    ['视频长连接', streamStates[status?.stream_state]],
    ['最近探测', localTime(status?.status_checked_at)],
    ['最近网关帧', localTime(status?.received_at)],
    ['重连', status?.retry_in_s == null ? status?.reconnects : status.retry_in_s.toFixed(1) + ' 秒后重试'],
  ];
  const error = statusError || streamError || status?.status_error || status?.stream_error;
  return (
    <details className="rw-device">
      <summary><i data-state={state} />{states[state]}<Icon name="down" size={13} /></summary>
      <div className="rw-device-pop">
        <strong>设备状态</strong>
        <dl>{metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>
        {error && <p>{error}</p>}
        <button className="rw-link" onClick={onReconnect}><Icon name="reset" size={15} />重新连接</button>
      </div>
    </details>
  );
}

function EvidenceViewer({ evidence }) {
  const [failed, setFailed] = useState(false);
  return failed
    ? <div className="rw-camera-empty"><Icon name="image" size={26} /><strong>原图暂不可用</strong></div>
    : <img className="rw-stack-image" src={evidence.imageUrl} alt={evidence.alt} onError={() => setFailed(true)} />;
}

export const CameraViewport = memo(function CameraViewport({ evidence, onEvidence, sessionId, managed, onCapture }) {
  const viewport = useRef(null);
  const picture = useRef(null);
  const returnButton = useRef(null);
  const evidenceToggle = () => viewport.current.querySelector('[data-camera=evidence]');
  const opener = useRef(null);
  const [library, setLibrary] = useState(false);
  const { active, toggle } = useFullscreen(viewport);
  const camera = useRobotCamera(picture, onEvidence);
  const { mode, state, identity, status } = camera;
  const sample = mode === 'demo';
  const photo = evidence ?? (sample ? openingEvidence : null);
  const isMock = identity?.source === 'mock';
  const robot = photo?.robotId ?? (photo ? null : identity?.id);
  const source = photo
    ? evidence ? photo.provenance === 'replay' ? '演练证据' : photo.type : '演练样本'
    : isMock ? 'Mock 测试流' : '机器人摄像头';
  const live = !photo && state === 'live';
  const viewMode = photo ? evidence ? 'evidence' : 'demo' : isMock ? 'mock' : 'live';
  const fullscreenLabel = active ? '退出画面全屏' : '画面全屏';
  const lastFrame = localTime(status?.received_at);

  useLayoutEffect(() => {
    if (!evidence) return;
    setLibrary(false);
    const rect = viewport.current.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > window.innerHeight) {
      opener.current = document.activeElement;
      viewport.current.scrollIntoView({ block: 'start' });
      returnButton.current.focus({ preventScroll: true });
    }
  }, [evidence]);

  useLayoutEffect(() => { setLibrary(false); }, [sessionId]);

  function closeEvidence() {
    setLibrary(false);
    onEvidence(null);
    const target = opener.current;
    opener.current = null;
    if (target?.isConnected && target !== document.body) target.focus();
    else evidenceToggle()?.focus({ preventScroll: true });
  }

  function escape(event) {
    if (event.key !== 'Escape') return;
    const statusPopup = viewport.current.querySelector('.rw-device[open]');
    if (library) {
      setLibrary(false);
      evidenceToggle()?.focus();
      event.stopPropagation();
    } else if (statusPopup) {
      statusPopup.open = false;
      statusPopup.querySelector('summary').focus();
      event.stopPropagation();
    }
  }

  function choose(next) {
    onEvidence(null);
    camera.choose(next);
  }

  return (
    <section ref={viewport} className="rw-panel rw-camera" aria-labelledby="camera-title" data-mode={viewMode} onKeyDown={escape}>
      <header className="rw-panel-head">
        <div className="rw-panel-title"><Icon name="video" /><h2 id="camera-title">机器人视角</h2></div>
        <div className="rw-camera-head-meta">
          {robot && <span className="rw-id" title={identity?.name ?? incident.robotId}>{robot}</span>}
          <DeviceStatus camera={camera} onReconnect={() => { if (mode === 'live') camera.reconnect(); else choose('live'); }} />
        </div>
      </header>
      <div className="rw-picture">
        <img ref={picture} className="rw-stream-image" hidden alt={isMock ? 'Mock 测试视频帧' : '机器人实时画面'} />
        {photo ? <EvidenceViewer key={photo.id} evidence={photo} /> : !live && (
          <div className="rw-camera-empty">
            <span className="rw-offline-icon"><Icon name="video" size={26} /></span>
            <strong>{states[state]}</strong>
            <span>{state === 'disabled' ? '中台机器人接入未启用' : '等待中台提供可用图像'}</span>
            <button className="rw-picture-link" onClick={() => choose('demo')}>查看演练样本<Icon name="arrowRight" size={14} /></button>
          </div>
        )}
        <div className="rw-picture-top">
          <span className="rw-view-chip" data-live={live}><i />{source}{live && !isMock && ' · LIVE'}</span>
          {evidence && <button ref={returnButton} className="rw-picture-link" onClick={closeEvidence}>返回{sample ? '样本' : '实时画面'}</button>}
        </div>
        <div className="rw-picture-bottom">
          <div className="rw-picture-meta">
            <strong>{photo?.id ?? (lastFrame ? '最近有效帧' : '点位未知')}</strong>
            <small>{photo
              ? [photo.location ?? '点位未知', localTime(photo.time) ?? '采集时间未提供'].join(' · ')
              : lastFrame ? lastFrame + ' · 点位未知' : '等待有效帧'}</small>
          </div>
          <GlassButtonGroup aria-label="机器人画面控制" size="sm" material="tinted" className="rw-camera-tools bg-white">
            <GlassButtonGroupItem data-camera="capture" title={managed ? '任务补拍' : '现场抓拍'}
              aria-label={managed ? '任务补拍' : '现场抓拍'} disabled={state !== 'live' || !!photo || (managed && !onCapture)}
              onClick={managed ? onCapture : () => camera.openEvidence(true)}><Icon name="camera" /></GlassButtonGroupItem>
            <GlassButtonGroupItem data-camera="evidence" title="证据查看" aria-label="证据查看" aria-expanded={library}
              onClick={() => setLibrary(value => !value)}><Icon name="image" /></GlassButtonGroupItem>
            <GlassButtonGroupItem title={sample ? '切换至实时接入' : '切换至演练样本'}
              aria-label={sample ? '切换至实时接入' : '切换至演练样本'}
              onClick={() => choose(sample ? 'live' : 'demo')}><Icon name="video" /></GlassButtonGroupItem>
            <GlassButtonGroupItem title={fullscreenLabel} aria-label={fullscreenLabel} onClick={toggle}
              disabled={!document.fullscreenEnabled}><Icon name={active ? 'collapse' : 'expand'} /></GlassButtonGroupItem>
          </GlassButtonGroup>
        </div>
        {library && (
          <div className="rw-evidence-menu">
            {photo && <a className="rw-link" href={photo.imageUrl} target="_blank" rel="noopener">查看原图<Icon name="arrowRight" size={15} /></a>}
            {(!photo || photo.id !== openingEvidence.id || !evidence) &&
              <button className="rw-link" onClick={() => onEvidence(openingEvidence)}>打开 PHOTO-01</button>}
            {!managed && <button className="rw-link" onClick={() => { setLibrary(false); camera.openEvidence(false); }}>抓拍记录与证据上报</button>}
          </div>
        )}
      </div>
    </section>
  );
});
