import {mount} from './dispatch.mjs';
import {orderID, route, states, labels, listing, priorities} from './dispatch-ui.mjs';
import {trace} from './order-evidence.mjs';
import {orderStats} from './order-stats.mjs';
import {byId, empty, esc, icon, link, listen, saveFile, short, stamp} from './ui.mjs';

const phases = [
  ['draft','待审批','lDoc','#ffbb71'], ['approved','待签收','oAccept','#6db6ff'],
  ['acknowledged','待反馈','oFix','#5ee3ff'], ['awaiting_acceptance','待验收','oReview','#c2a7ff'],
  ['resolved','已验收','oClose','#4eebcc'], ['other','拒绝 / 复核','oBack','#ff958b'],
];
const stateOf = row => phases.find(([key])=>key===row.status) || phases.at(-1);
const action = (key, content, style = 'link', attr = '') =>
  `<button type="button" class="o-btn ${style}" data-oa="${esc(key)}" ${attr}>${content}</button>`;

// One server snapshot, including all its pages. The queue is a read model only.
export async function orderQueue(get, filters = {}, firstPage) {
  // The shared dashboard's first page binds its cursors to its own filter set and page size.
  const params = new URLSearchParams(filters);
  if (!firstPage) params.set('limit',100);
  const read = () => get('/api/work-orders?'+params);
  const first = firstPage || await read();
  const items = [...first.items];
  let page = first;
  while (page.next_cursor) {
    params.set('cursor',page.next_cursor);
    const next = await read();
    if (!next.items.length || next.total !== first.total || next.next_cursor === page.next_cursor ||
      items.length + next.items.length > first.total) throw Error('工单分页已变化，请重新读取。');
    items.push(...next.items);
    page = next;
  }
  if (first.total !== items.length || !items.every(row=>orderID.test(row.order_id)) ||
    new Set(items.map(row=>row.order_id)).size !== items.length) throw Error('工单清单不完整，请重新读取。');
  return {...first,items};
}

function queueList(items, id) {
  return items.map(row=> action('select:'+row.order_id,
    `<span class="o-line"><strong title="${row.order_id}">WO-…${short(row.order_id)}</strong>
    <span class="o-badge" style="--oc:${stateOf(row)[3]}">${esc(states[row.status])}</span></span>
    <b>${esc(row.title)}</b><small>${esc(row.target_id || '无点位')} · ${row.relation?'补充协作单':row.source==='swarm'?'Swarm':'人工'} · v${row.version}</small>
    <small class="o-line"><span>${esc(row.owner_role)}</span><em>${esc(priorities[row.priority])} · ${stamp(row.created_at)}</em></small>`,
    'ticket'+(row.order_id===id?' on':''))).join('') || empty('暂无匹配工单');
}

function orderFlow(order) {
  const at = phases.findIndex(([key])=>order.status===key);
  if (at<0) return '';
  const follow = order.receipts.at(-1)?.action==='return_for_followup';
  return `<div class="o-flow">${['建单','审批','签收','反馈','验收'].map((label,i)=>
    `<div class="${i<=at?'passed':i===at+1?'active':''}"><i>${i<=at?icon('lCheck'):i+1}</i>
      <span>${follow&&i===3?'补充反馈':(i<=at?'已':'待')+label}</span></div>`).join('')}</div>`;
}

function beijing(value) {
  if (value==null || !Number.isFinite(+new Date(value))) return '';
  return new Date(+new Date(value)+28800000).toISOString().slice(0,19).replace('T',' ');
}

// The last version timestamp is an acceptance time only on an accepted, resolved order.
export function orderMetric(row) {
  if (!states[row.status] || (row.status==='resolved')!==row.accepted) throw Error('工单验收状态不一致，请核对。');
  return {
    id:row.order_id, title:row.title, version:row.version, mission_id:row.mission_id,
    site:row.target_id, team:row.owner_role, priority:priorities[row.priority],
    type:row.relation?'补充协作单':row.source==='swarm'?'Swarm':'人工单',
    stage:states[row.status], created:beijing(row.created_at), due:beijing(row.due_at),
    closed:row.accepted?beijing(row.updated_at):'',
  };
}

export async function orders(ctx) {
  const {root,r,signal,get,go} = ctx;
  root.className = 'o-host';
  if (r.event) {
    root.innerHTML = empty('事件定位 · '+r.event,'请从对应任务或样例回放核对。',link('#inspection','巡检管理')+link('#team','智能体协同'));
    return;
  }
  const {inbox,id,preset} = r.dispatch;
  let event = preset.incident_id;
  let scope = inbox ? preset.mission_id ? {mission_id:preset.mission_id} : {} :
    event ? {related_incident_id:event} : preset;
  const query = () => Object.keys(scope).length ? '?' + new URLSearchParams(scope) : '';
  const mine = r.view==='mine', phase = r.phase || '';
  const ledger = filter => '#orders/' + (mine?'mine':'ledger') + (filter?'/'+filter:'') + query();
  const readQueue = first => orderQueue(get,scope,first);
  let queue = await readQueue();
  let selected, detail, generation=0;
  const filtered = () => queue.items.filter(row=>(!mine || row.pending) && (!phase || stateOf(row)[0]===phase));
  root.innerHTML = `<div class="o-shell"><div class="o-title o-line"><div class="o-inline"><h1><i>08</i>工单闭环</h1>
    <div class="o-nav">${[['all','全部工单','lList'],['mine','我的待办','lUser'],['stats','统计分析','oStat'],
      ['inbox','消息中心','lBell']].map(([k,t,i])=>action('tab:'+k,icon(i)+t,'nav')).join('')}</div></div>
    <div class="o-inline">${action('reload',icon('ixrefresh')+'刷新')+action('new',icon('lPlus')+'新建工单','solid')}</div></div>
    <div class="o-cards"></div><div class="o-stage"><aside class="o-card o-queue">
    <div class="o-line o-h"><h3 id="o-count"></h3>${action('filter',icon('lFilter')+'筛选')}</div>
    <div class="o-items"></div><div class="o-line o-tail"><small id="o-scope"></small>${action('ledger','查看台账')}</div></aside>
    <section class="o-card o-desk"><div class="o-scroll" id="o-content"></div><div class="o-footer o-line" id="o-footer"></div></section></div></div>`;
  const items = root.querySelector('.o-items');

  function draw() {
    const base = queue.items.filter(row=>!mine || row.pending);
    const list = base.filter(row=>!phase || stateOf(row)[0]===phase);
    root.querySelector('.o-cards').innerHTML = phases.map(([key,label,glyph,color])=>action('phase:'+key,
      `<i>${icon(glyph)}</i><span>${label}</span><b>${base.filter(row=>stateOf(row)[0]===key).length}</b>`,
      'phase'+(phase===key?' on':''),`style="--oc:${color}" aria-pressed="${phase===key}"`)).join('');
    root.querySelector('[data-oa="tab:stats"]').disabled=false;
    byId('o-count').textContent = (mine?'待办清单':scope.related_incident_id?'事件协作单':scope.mission_id?'任务工单':'工单清单')+'　'+list.length;
    byId('o-scope').textContent = queue.partial ? '部分来源 · '+queue.count_scope.join('、') :
      `待办 ${queue.pending_count} · 共 ${queue.total} 单`;
    const y = items.scrollTop;
    items.innerHTML = queueList(list,selected);
    items.scrollTop = y;
    root.querySelectorAll('.o-nav button').forEach(el=>el.classList.toggle('on',el.dataset.oa==='tab:'+(mine?'mine':inbox?'inbox':'all')));
    byId('o-related').hidden=!event;
    if (event) {
      byId('heading').textContent='事件主单';
      byId('o-related').innerHTML = (queue.partial ? '协作单结果可能不完整。' : '') +
        (queue.total ? `该事件已有 ${queue.total} 张协作单　${queue.items.map(row=>link('#/work-orders/'+row.order_id,row.title,'')).join('　')}` :
          '未查到关联协作单。请先核对事件主单。');
    }
  }

  function update(first) {
    const mark = ++generation;
    ctx.run(async () => {
      try {
        const next = await readQueue(first);
        if (mark===generation) { queue=next; draw(); }
      } catch (error) {
        if (mark!==generation || signal.aborted) return;
        root.querySelector('[data-oa="tab:stats"]').disabled=true;
        byId('o-count').textContent='清单读取失败';
        items.replaceChildren();
        byId('o-scope').textContent='请刷新后核对';
        root.querySelector('.o-cards').replaceChildren();
        byId('o-related').hidden=true;
        throw error;
      }
    });
  }

  function show(view, open) {
    selected = !view.inbox && view.id;
    const content = byId('o-content');
    content.innerHTML = `<div class="o-case"><div class="o-line"><h2><span id="heading"></span><code id="reference"></code></h2>
      <small id="status" role="status"></small></div><div id="o-meta"></div></div>
      <div id="o-progress"></div><div id="o-evidence"></div><p id="o-related" hidden></p>
      <section id="dispatch"></section>`;
    const footer = byId('o-footer');
    footer.innerHTML = `<div class="o-inline">${action('detail',icon('lDoc')+(view.inbox?'消息详情':'工单详情'))}
      ${selected ? action('log',icon('lTime')+'流转记录')+action('export',icon('ixdown')+'导出') : ''}</div>
      <div class="o-inline" id="o-actions">${action('operate',view.inbox?'消息操作':selected?'办理工单':event?'核对事件':'查看列表','solid')}</div>`;
    draw();
    if (mine || r.view==='ledger') {
      // Both panes use precisely the same snapshot for status groups, including empty results.
      const rows=filtered();
      byId('heading').textContent=mine?'我的待办':'工单台账';
      byId('status').textContent=(queue.partial?'部分来源 · ':'')+'共 '+rows.length+' 单';
      byId('dispatch').append(listing(rows,false));
      return;
    }
    mount(view,signal,{
      onOrder(order) {
        if (signal.aborted) return;
        const changed=detail?.version!==order.version;
        detail=order;
        const actions=[...root.querySelectorAll('#order-action button[data-action]')].map(b=>b.dataset.action);
        const tools=byId('o-actions');
        if (tools.dataset.keys!==actions.join(',')) {
          tools.dataset.keys=actions.join(',');
          tools.innerHTML=actions.length ? actions.map(key=>action('do:'+key,esc(labels[key]),
            ['approve','acknowledge','feedback','accept'].includes(key)?'solid':'line')).join('') :
            action('related','相关消息','solid');
        }
        if (!changed) return;
        byId('heading').textContent=order.title;
        const details=[['责任岗位',order.owner_role],['优先级',priorities[order.priority]],
          ['点位',order.target_id],['办理期限',order.due_at && stamp(order.due_at)]];
        byId('o-meta').innerHTML=`<div class="o-meta">${details.map(([key,value])=>
          `<div class="o-kv"><span>${key}</span><b>${esc(value || '未指定')}</b></div>`).join('')}</div>`;
        byId('o-progress').innerHTML=orderFlow(order);
        if (queue.items.find(row=>row.order_id===order.order_id)?.version!==order.version) update();
        const pane=byId('o-evidence');
        pane.replaceChildren();
        pane.dataset.order=order.order_id;
        pane.dataset.version=String(order.version);
        ctx.run(()=>trace(ctx,order));
      },
      onList(data,filters,cursor) {
        if (signal.aborted) return;
        const compose = byId('compose');
        if (compose) compose.closest('details').hidden = !!data.locator;
        if (!view.inbox && !cursor) {
          event=data.locator?.incident_id;
          if (event) {
            if (scope.related_incident_id!==event) {
              scope={related_incident_id:event};
              update();
            }
          } else {
            byId('heading').textContent='工单中心';
            scope=filters;
            update(data);
          }
        }
        if (open) {
          const form=byId(open);
          if (form) {
            form.closest('details').open=true;
            form.querySelector('input')?.focus();
          }
          open='';
        }
      },
      onReceipt() {
        if (!signal.aborted) {
          content.scrollTop=0;
          update();
        }
      },
    });
  }

  // The shared forms own confirmation and receipt recovery. Don't unmount a submitted form from a side control.
  document.addEventListener('click',e=>{
    if (byId('dispatch')?.inert && e.target.closest('button,a')) {
      e.preventDefault();
      e.stopPropagation();
      window.scene01.note('正在核对回执，请稍候。');
    }
  },{capture:true,signal});
  listen(root,'click','[data-oa]',el=>ctx.run(()=>{
    const [cmd,v] = el.dataset.oa.split(':');
    switch (cmd) {
      case 'tab':
        if (v==='stats') return go('#orders/stats'+query());
        if (v==='inbox') return go('#/notifications');
        if (v==='all') return go('#/work-orders');
        return go('#orders/mine'+query());
      case 'select': return go('#/work-orders/'+v);
      case 'phase': return go(ledger(phase===v?'':v));
      case 'ledger': return go(ledger(phase));
      case 'new': return go('#orders/new');
      case 'filter': return go(inbox?'#orders/messages':'#orders/filter'+query());
      case 'related': return go('#/notifications?order_id='+selected);
      case 'do': {
        const form=byId('order-action');
        const control=[...form?.querySelectorAll('[data-action]')||[]].find(b=>b.dataset.action===v);
        if (!control || control.disabled || control.closest('[inert],[hidden]')) {
          throw Error('办理条件已变化，请刷新后重新确认。');
        }
        form.scrollIntoView({block:'center'});
        control.click();
        return;
      }
      case 'reload': return ctx.refresh();
      case 'detail': byId('o-content').scrollTop=0;break;
      case 'log': {
        const box = [...byId('dispatch').querySelectorAll('details')].find(d=>d.querySelector('summary')?.textContent==='版本与登记时间线');
        if (box) { box.open=true; box.scrollIntoView({block:'nearest'}); }
        break;
      }
      case 'export':
        if (detail) saveFile(detail.order_id+'.json',JSON.stringify({order_id:detail.order_id,
          mission_id:detail.mission_id,incident_id:detail.incident_id||detail.related_incident_id,
          status:detail.status,version:detail.version,receipts:detail.receipts},(_,v)=>typeof v==='bigint'?v.toString():v,2));
        break;
      case 'operate':
        (byId('order-action') || root.querySelector('.locator') || byId('mark-read') ||
          root.querySelector('.entries') || byId('dispatch')).scrollIntoView({block:'nearest'});
        break;
    }
  }),signal);
  if (r.view==='stats') {
    root.querySelector('[data-oa="tab:stats"]').classList.add('on');
    root.querySelector('.o-cards').remove();
    const stage=root.querySelector('.o-stage');
    stage.className='o-stats';
    orderStats(stage, queue.items.map(orderMetric), key=>go('#/work-orders/'+key), {
      esc,download:saveFile,now:beijing(Date.now()),session:true,
      partial:queue.partial?'仅统计可用来源 · '+queue.count_scope.join('、'):'',
    });
    return;
  }
  if (!r.view && !inbox && !id && !Object.keys(preset).length && queue.items.length) {
    const hash='#/work-orders/'+queue.items[0].order_id;
    history.replaceState(null,'',hash);
    show(route(hash));
  } else show(r.dispatch,{new:'compose',filter:'filters',messages:'filters'}[r.view]);
}
