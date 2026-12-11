import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import { GlassCard } from '@/components/liquid-glass/glass-card';
import { ReplayControls } from './ReplayControls';
import './swarm.css';

const { roles, phases, order, task, acceptance, feedback, replay } = window.roadwatchSwarmReplay;
const openingCount = 2;
const initialState = { delivered: openingCount, selected: openingCount - 1, playing: false };
const photo = '/assets/demo-evidence/cabinet-before.jpg';
const team = [
  ['sense', '感知', '采集与补证'],
  ['analysis', '研判', '检索与拟定方案'],
  ['handle', '处置', '工单与验收'],
  ['summarize', '复盘', '报告与经验'],
];
const panelOptics = { borderColor: '#ffffff', borderAlpha: 0.52, borderWidth: 1 };

function advance(state, playing) {
  const delivered = state.delivered + 1;
  const upcoming = replay[delivered];
  return { delivered, selected: delivered - 1, playing: playing && Boolean(upcoming && !upcoming.action) };
}

function reducer(state, event) {
  const upcoming = replay[state.delivered];
  switch (event.type) {
    case 'toggle':
      if (state.playing) return { ...state, playing: false };
      return upcoming && !upcoming.action ? advance(state, true) : state;
    case 'tick':
      return state.playing && upcoming && !upcoming.action ? advance(state, true) : state;
    case 'next':
      return !state.playing && upcoming ? advance(state, false) : state;
    case 'select':
      return { ...state, selected: event.index };
    case 'reset':
      return initialState;
    default:
      return state;
  }
}

function Header() {
  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-logo">
          <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 18L8 5h8l5 13M9 18l3-7 3 7M4 14h16" />
          </svg>
        </div>
        <div><strong>路域智巡</strong><small>ROADWATCH · 智能交通 AI 平台</small></div>
      </div>
      <a href="/index.html#event/EVT-26002">返回事件处置</a>
    </header>
  );
}

function SwarmPanel({ titleId, className = '', emphasis = false, children }) {
  return (
    <section className="swarm-panel" aria-labelledby={titleId}>
      <GlassCard
        material="clear"
        tint={emphasis ? 0.73 : 0.53}
        blur={5}
        optics={panelOptics}
        className={`rounded-[20px] [&>span[aria-hidden]]:opacity-35 ${className}`}
      >
        {children}
      </GlassCard>
    </section>
  );
}

function EvidencePanel() {
  return (
    <SwarmPanel titleId="evidence-title" className="evidence-panel">
      <div className="panel-h">
        <div><h2 id="evidence-title">现场检测证据</h2><div className="subtitle">模拟机器人采集图像</div></div>
        <span className="tag demo">模拟样本</span>
      </div>
      <div className="evidence-image">
        <img src={photo} alt="配电柜指示灯状态异常" />
        <span className="image-label"><span className="dot" />TRON1-01 · 模拟采集</span>
        <GlassButton asChild material="clear" size="sm" tint={0.3} pull={false} className="absolute right-2.5 bottom-2.5 no-underline">
          <a href={photo} target="_blank" rel="noopener">查看原图</a>
        </GlassButton>
      </div>
      <div className="evidence-caption"><strong>图像证据</strong>发现红色指示灯，需结合设备档案和仪表读数判断。</div>
      <div className="meta-grid">
        <div className="meta-cell"><small>上报终端</small><strong className="mono">TRON1-01</strong></div>
        <div className="meta-cell"><small>巡检点位</small><strong>团山隧道 · P04</strong></div>
      </div>
    </SwarmPanel>
  );
}

function Artifacts({ visible, workOrder, report }) {
  const sources = visible.flatMap(message => message.source ? [message.source] : []);
  const workState = visible.findLast(message => message.order)?.order;
  const hasFeedback = visible.some(message => message.action === '模拟提交回执');
  const hasReport = visible.some(message => message.kind === 'incident_report');

  return (
    <SwarmPanel titleId="sources-title">
      <div className="panel-h"><h2 id="sources-title">证据与知识引用</h2><span id="source-count" className="tag demo">{sources.length} 条</span></div>
      <ul id="sources" className="source-list">
        {sources.map(([id, type, note]) => (
          <li key={id}><strong className="mono">{id}</strong><span>{type}</span><p>{note}</p></li>
        ))}
      </ul>
      <details ref={workOrder} id="order" className="artifact" hidden={!workState}>
        <summary>复核工单 <span id="order-status" className="tag warn">{order[workState]}</span></summary>
        <div id="order-details">
          <p className="mono">WO-EVT-26002 · 机电维护班组</p>
          <p>{task}</p>
          <p>{acceptance}</p>
          {hasFeedback && <p>{feedback}</p>}
        </div>
      </details>
      <details ref={report} id="report" className="artifact" hidden={!hasReport}>
        <summary>事件报告与维护经验</summary>
        <div id="report-details">
          <h3>事件报告 · EVT-26002</h3>
          <p>现场证据 PHOTO-01、IOT-01 和 ELEC-01 已核对，处置方案引用 KB-006 v1。</p>
          <p>{feedback} 值班席已验收复核工单。告警原因待进一步确认。</p>
          <a href="/assets/demo-evidence/cabinet-after.jpg" target="_blank" rel="noopener">查看复核照片</a>
          <h3>维护经验 · 待审核</h3>
          <p>同类告警复核时，同时留存告警时间、实测电流和现场照片，以便交叉核对。</p>
          <p>引用 IOT-01、RETURN-01。</p>
        </div>
      </details>
    </SwarmPanel>
  );
}

function Handoff({ message, previous, onPrevious, onReport }) {
  return (
    <article id="handoff" className="handoff" aria-label="所选消息">
      <div className="handoff-route">
        <span className="role" data-role={message.from}>{roles[message.from]}</span>
        <span className="arrow">→</span>
        <span className="role" data-role={message.to}>{roles[message.to]}</span>
      </div>
      <h3>{message.title}</h3>
      <p>{message.text}</p>
      {message.notes && <ul>{message.notes.map(note => <li key={note}>{note}</li>)}</ul>}
      <div className="handoff-actions">
        {previous && (
          <button className="reply" type="button" onClick={onPrevious}>回复 · {previous.title}</button>
        )}
        {message.kind === 'incident_report' && (
          <button className="reply" type="button" onClick={onReport}>查看报告与维护经验</button>
        )}
      </div>
    </article>
  );
}

function App() {
  const [{ delivered, selected, playing }, dispatch] = useReducer(reducer, initialState);
  const log = useRef(null);
  const workOrder = useRef(null);
  const report = useRef(null);
  const previousFocus = useRef(null);
  const visible = replay.slice(0, delivered);
  const message = replay[selected];
  const upcoming = replay[delivered];
  const phase = phases[visible.at(-1).phase];
  const label = upcoming?.action ? `等待${upcoming.action.slice(2)}` : upcoming ? phase : '回放完成';

  function dispatchPlayback(type) {
    previousFocus.current = document.activeElement.id;
    dispatch({ type });
  }

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => dispatchPlayback('tick'), 1000);
    return () => window.clearInterval(timer);
  }, [playing]);

  useLayoutEffect(() => {
    log.current.scrollTop = delivered === openingCount ? 0 : log.current.scrollHeight;
    if (delivered === replay.length && ['play', 'next'].includes(previousFocus.current)) {
      document.getElementById('reset').focus();
    } else if (replay[delivered]?.action && previousFocus.current === 'play') {
      document.getElementById('next').focus();
    }
  }, [delivered]);

  function reset() {
    workOrder.current.open = false;
    report.current.open = false;
    log.current.scrollTop = 0;
    dispatch({ type: 'reset' });
  }

  function showPrevious() {
    const index = selected - 1;
    dispatch({ type: 'select', index });
    log.current.children[index].firstElementChild.focus();
  }

  function showReport() {
    report.current.open = true;
    report.current.querySelector('summary').focus();
  }

  return (
    <>
      <Header />
      <main className="page">
        <div className="page-heading detail-heading">
          <div>
            <div className="eyebrow">SWARM / 智能体协同</div>
            <div className="detail-title"><h1>配电柜指示灯状态异常</h1></div>
            <p><span className="mono">EVT-26002</span> · 团山隧道 · P04 附属机电设备 · 演练回放</p>
          </div>
        </div>
        <div className="detail-layout">
          <div className="column">
            <EvidencePanel />
            <Artifacts visible={visible} workOrder={workOrder} report={report} />
          </div>
          <SwarmPanel titleId="workspace-title" className="workspace" emphasis>
            <div className="panel-h">
              <div><h2 id="workspace-title">Swarm 协同工作台</h2><div className="subtitle">查看四个智能体如何传递证据、方案与处置回执</div></div>
            </div>
            <ul className="team" aria-label="智能体角色">
              {team.map(([id, name, description]) => (
                <li key={id} data-role={id} className={[message.from, message.to].includes(id) ? 'is-involved' : undefined}>
                  <strong>{name}</strong><small>{description}</small>
                </li>
              ))}
            </ul>
            <ReplayControls
              delivered={delivered} total={replay.length} label={label} upcoming={upcoming} playing={playing}
              onToggle={() => dispatchPlayback('toggle')} onNext={() => dispatchPlayback('next')} onReset={reset}
            />
            <Handoff message={message} previous={replay[selected - 1]} onPrevious={showPrevious} onReport={showReport} />
            <div className="log-heading"><h3>协同消息</h3><span>选择消息查看交接内容</span></div>
            <ol ref={log} id="messages" className="message-log" aria-label="协同消息">
              {visible.map((entry, index) => (
                <li key={entry.title}>
                  <button type="button" aria-current={index === selected ? 'true' : undefined} onClick={() => dispatch({ type: 'select', index })}>
                    <span className="mono">{String(index + 1).padStart(2, '0')}</span>
                    <span>{entry.title}</span>
                    <small>{roles[entry.from]} → {roles[entry.to]}</small>
                  </button>
                </li>
              ))}
            </ol>
          </SwarmPanel>
        </div>
        <footer className="footer">路域智巡 · 演练回放使用示例观测、知识摘录和工单回执。</footer>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
