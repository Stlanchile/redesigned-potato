import {useInspectionLabel} from '../InspectionCategories';
import {useState} from 'react';
import {GlassButton} from '@/components/liquid-glass/glass-button';
import {Disclosure} from './Artifacts';

const categories = {standard:'标准', specification:'技术规范', manufacturer:'厂商资料',
  inspection:'检查准则', sop:'作业规程', maintenance:'维护程序', emergency:'应急预案',
  asset:'设备档案', case:'历史案例', experience:'复盘经验'};
const roles = {guidance:'工程依据', context:'事实背景', precedent:'历史先例'};
const warnings = {withdrawn:'本版已撤回', superseded:'本版已被替代', expired:'本版已过期',
  scheduled:'尚未生效', released:'本版仍在发布中'};
const scopes = {asset_ids:'设备', locations:'点位', categories:'巡检类别', spatial_ids:'空间关联'};

function Citation({hit, match}) {
  const label = useInspectionLabel();
  const [current, setCurrent] = useState('');
  const [busy, setBusy] = useState(false);
  const version = hit.document_id + '@' + hit.version;
  const scope = hit.scope?.all ? '通用' : Object.entries(hit.scope || {})
    .map(([key, values]) => scopes[key] + ' ' + (key === 'categories' ? values.map(label) : values).join('、')).join(' · ');
  async function check() {
    setBusy(true);
    try {
      const res = await fetch('/api/knowledge/documents/' + encodeURIComponent(hit.document_id) + '@' + hit.version);
      if (!res.ok) throw new Error();
      const info = await res.json();
      if (info.revision !== version || info.digest !== hit.revision_digest || !info.intact) {
        setCurrent('本版完整性未通过核验');
      } else {
        setCurrent(info.conflict ? '存在未解决的冲突' : warnings[info.status] || '当前未发布');
      }
    } catch {
      setCurrent('无法确认当前状态');
    } finally {
      setBusy(false);
    }
  }
  return <Disclosure icon="book" className="rw-citation" title={hit.title || hit.id}
    meta={hit.fixture ? '演练' : roles[hit.role] || '历史引用'}>
    <div data-citation={hit.id}>
      <strong>{hit.id} · {categories[hit.category] || '类别未知'}</strong>
      <p>{hit.authority || '权威来源未知'} · {hit.edition || '版次未知'}</p>
      <p>{[hit.section, hit.page && '第 ' + hit.page + ' 页'].filter(Boolean).join(' · ') || '未标章节'}</p>
      <blockquote>{hit.text}</blockquote>
      <p>来源 · {hit.source || '未登记'} {hit.publisher} {hit.identifier}</p>
      <p>适用范围 · {scope || '未登记'}</p>
      {match && <p>匹配 · {match.applicability} · 第 {match.rank} 项</p>}
      {hit.fixture ? <p className="rw-source-warning">演练资料，仅用于模拟研判</p>
        : <p>引用时 · {hit.review === 'approved' && hit.release === 'released' ? '已审核并发布' : '历史快照，状态未知'}</p>}
      {hit.role && hit.role !== 'guidance' && <p className="rw-source-warning">仅供参考，不能作为工程依据</p>}
      {hit.sha256 && <p className="rw-citation-digest">SHA-256 · {hit.sha256}</p>}
      {hit.document_id.startsWith('ENG-') && hit.revision_digest &&
        <GlassButton size="sm" material="tinted" className="bg-white" disabled={busy} onClick={check}>
          {busy ? '核对中' : '核对当前状态'}
        </GlassButton>}
      {current && <p role="status" className="rw-source-warning">{current} · 保留原引用</p>}
    </div>
  </Disclosure>;
}

export function citationIndex(events) {
  const index = new Map();
  for (const event of events) {
    const message = event.payload;
    if (event.type !== 'agent.message' || message.kind !== 'knowledge_result') continue;
    const {excerpts, matches} = message.payload;
    for (const hit of excerpts) {
      if (!index.has(hit.id)) index.set(hit.id, {hit, match:matches?.find(item => item.id === hit.id)});
    }
  }
  return index;
}

export function Citations({index, refs, excerpts, matches}) {
  return (refs || excerpts?.map(k => k.id) || []).map(id => {
    const hit = excerpts?.find(k => k.id === id) || index.get(id)?.hit;
    const match = matches?.find(m => m.id === id) || index.get(id)?.match;
    return hit ? <Citation key={id} hit={hit} match={match}/> : <p key={id}>{id} · 历史摘录不可用</p>;
  });
}
