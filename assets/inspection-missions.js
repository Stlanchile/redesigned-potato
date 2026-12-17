'use strict';

(() => {
  const base = '/api/missions';
  const modes = {exercise:'演练', field:'现场'};
  const phases = {planned:'已计划', active:'执行中', closed:'已结束', cancelled:'已取消'};
  const reasons = {missed:'漏检', abnormal:'异常待复查', maintenance:'工单待跟进'};
  const orders = {draft:'待审批', approved:'待签收', acknowledged:'待反馈', awaiting_acceptance:'待验收',
    resolved:'已验收', rejected:'已拒绝', needs_review:'待复核'};
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const time = value => value ? new Date(value).toLocaleString('zh-CN', {hour12:false}) : '未知';
  const localNow = () => new Date(Date.now() - new Date().getTimezoneOffset()*60000).toISOString().slice(0,19);
  const options = (pairs, selected) => pairs.map(([key,label]) =>
    '<option value="'+esc(key)+'" '+(key===selected?'selected':'')+'>'+esc(label)+'</option>').join('');
  const button = (action,label,style='') =>
    '<button type="button" class="'+style+'" data-im="'+action+'">'+esc(label)+'</button>';
  const row = content => '<div class="im-row">'+content+'</div>';
  const line = content => '<div class="im-line">'+content+'</div>';
  const link = id => '/swarm.html?mode=live&session='+encodeURIComponent(id);
  const orderState = i => i.order ? '工单 v'+i.order.version+' · '+(orders[i.order.status] || '状态未知')
    : i.session_status==='unavailable' ? '工单状态未知' : '暂无工单';
  const status = m => modes[m.mode]+' · '+phases[m.status];
  const actionId = () => crypto.randomUUID?.() || Date.now()+'-'+Math.random();

  async function request(url, body, signal) {
    const response = await fetch(url, {signal, cache:'no-store', ...(body && {method:'POST',
      headers:{'Content-Type':'application/json', ...(url.endsWith('/captures') && {'X-RoadWatch-Capture':'1'})},
      body:JSON.stringify(body)})});
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || '请求失败'), {status:response.status});
    return data;
  }

  function original(photo,label) {
    const source = photo.source_type==='mock_robot' ? '演练相机' : '现场相机';
    const image = photo.image_url
      ? '<a href="'+esc(photo.image_url)+'" target="_blank" rel="noopener"><img alt="'+label+'" src="'+esc(photo.image_url)+'"></a>'
      : '<strong>'+(photo.integrity==='integrity_failed'?'原图校验失败':'原图不可用')+'</strong>';
    const spatial = photo.operations?.spatial;
    const marker = spatial?.associations[0];
    return '<figure><b>'+label+' · '+source+'</b>'+image+'<figcaption>'+esc(photo.evidence_id)+
      '<br>采集 '+time(photo.source_capture_time)+'<br>接收 '+time(photo.received_at)+
      (spatial ? '<br>历史空间记录 '+(spatial.available ? esc(spatial.pin.dataset_id) : '不可用') : '')+
      (marker ? ' · 定位误差 ±'+esc(marker.uncertainty_m)+' m' : '')+
      (photo.operations?.sensor?.available===false?' · 传感批次不可用':'')+'</figcaption></figure>';
  }

  function comparison(pair) {
    const reading = r => esc(r.value)+' '+esc(r.unit)+' ±'+esc(r.uncertainty ?? '未知')+' · '+time(r.observed_at)+
      '<small>'+esc(r.event_id)+' / '+esc(r.batch_digest)+' / '+esc(r.observation_id)+'</small>';
    return '<h3>原图对照 · '+(pair.identical===null?'无法核验内容':pair.identical?'图像内容相同':'图像内容不同')+
      '</h3><div class="im-pair">'+original(pair.previous,'历史')+original(pair.current,'本次')+'</div>'+
      pair.measurements.map(({previous,current}) => line('<b>'+esc(current.asset_id)+' · '+esc(current.metric)+' · '+
        esc(current.source_id)+'</b><div>历史 '+reading(previous)+'</div><div>本次 '+reading(current)+'</div>')).join('');
  }

  function mount(root) {
    const query = new URLSearchParams(location.search);
    let login=false;
    let mission, list=[], catalogs={}, target, pending=[], generation=0, controller, busy=false, retry;
    let editing=false, draft, offset=0, reference, saved;
    const find = selector => root.querySelector(selector);
    const camera = root.parentElement.querySelector('[data-camera="capture"]');
    const legacy = root.parentElement.querySelector('[data-camera="evidence"]');
    const selected = () => mission?.status==='active' && !editing && !saved;
    const photoLabel = photo => time(photo.received_at)+' · '+photo.evidence_id.slice(-8);
    const active = () => root.isConnected && !controller?.signal.aborted;
    function message(value, error=false) {
      const note = find('[role=status]');
      note.textContent = value;
      note.classList.toggle('im-error', error);
    }
    function setCamera() {
      if (legacy) legacy.textContent = '独立证据上报';
      if (camera) camera.textContent = selected() ? '任务抓拍 · '+target : '独立抓拍';
    }
    function shell(contents) {
      root.innerHTML = '<div class="im-row im-head"><div><small>团山隧道 · 服务端记录</small><h1>巡检任务中心</h1></div>'+
        (editing ? button('back','返回任务') : button('new','新建任务','teal'))+
        '</div><div role="status" aria-live="polite"></div>'+contents;
      setCamera();
    }

    async function load(mid, notice='') {
      const ticket = ++generation;
      controller?.abort();
      controller = new AbortController();
      const get = url => request(url, null, controller.signal);
      const [missions, exercise, field, follow] = await Promise.all([get(base), get(base+'/catalog?mode=exercise'),
        get(base+'/catalog?mode=field'), get(base+'/follow-ups')]);
      if (ticket!==generation || !active()) return;
      const id = missions.missions.find(m => m.mission_id===mid)?.mission_id || missions.missions[0]?.mission_id;
      const detail = id ? await get(base+'/'+id) : null;
      if (ticket!==generation || !active()) return;
      list=missions.missions;
      catalogs={exercise,field};
      pending=follow.follow_ups;
      if (id!==mission?.mission_id || !detail?.targets.some(t=>t.target_id===target)) {
        target=null;
        draft=null;
      }
      mission=detail;
      editing=false;
      saved=null;
      if (id) {
        target ||= mission.targets.find(t=>!t.covered)?.target_id || mission.targets[0].target_id;
        const url = new URL(location.href);
        url.searchParams.set('mission',id);
        url.searchParams.delete('view');
        history.replaceState(history.state,'',url);
      }
      render();
      message(notice);
      if (query.get('view')==='report' && mission?.status==='closed') {
        query.delete('view');
        find('[data-report]').open=true;
      }
    }

    function edit(existing, mode=existing?.mode || 'exercise') {
      const title = find('[name=title]')?.value ?? existing?.title ?? '';
      editing=true;
      const carry = pending.filter(f=>f.mode===mode && (!existing || f.created_at<=existing.created_at));
      const selected = new Set(existing?.follow_ups.map(f=>f.follow_up_id));
      const choices = catalogs[mode].targets.map(t => {
        const past = existing?.targets.find(p=>p.target_id===t.target_id);
        return '<div class="im-choice"><label><input type="checkbox" name="target" value="'+esc(t.target_id)+'" '+
          (past?'checked':'')+'> '+esc(t.target_id+' · '+t.name)+(t.provenance==='demo'?'（演练）':'')+'</label>'+
          '<input name="requirement" aria-label="'+esc(t.target_id)+' 巡检要求" maxlength="300" value="'+
          esc(past?.requirement || '目视检查并记录结果')+'"></div>';
      }).join('');
      shell('<form data-im-form="plan" data-existing="'+(existing?'yes':'no')+'">'+row(
        '<label>任务名称<input name="title" placeholder="例：北线早班巡检" maxlength="100" required value="'+esc(title)+'"></label>'+
        '<label>巡检模式<select name="mode" '+(existing?'disabled':'')+'>'+options(Object.entries(modes),mode)+'</select></label>')+
        (carry.length?'<details><summary>带入待复检要求 · '+carry.length+'</summary>'+carry.map(f=>
          '<label class="im-check"><input name="carry" type="checkbox" data-target="'+esc(f.target_id)+'" value="'+
          esc(f.follow_up_id)+'" '+(selected.has(f.follow_up_id)?'checked':'')+'>'+esc(f.target_id)+' · '+reasons[f.reason]+
          ' · '+time(f.created_at)+' · '+esc(f.follow_up_id.slice(-8))+'</label>').join('')+'</details>':'')+
        '<h3>计划目标与巡检要求</h3><div class="im-choices">'+choices+'</div>'+
        '<button class="teal" type="submit">保存计划</button></form>');
    }

    function categoryLabel(mode, code) {
      const labels = catalogs[mode].categories;
      return Object.hasOwn(labels, code) ? labels[code] : code || '正常';
    }

    function observationForm() {
      const available = mission.evidence.filter(p=>p.target_id===target && !p.observation_id);
      const corrections = mission.observations.filter(o=>o.target_id===target && !o.superseded_by);
      const fields = '<label>观察结果<select name="category">'+options([['','正常'],...Object.entries(catalogs[mission.mode].categories)],
        draft?.category)+'</select></label><label>观察时间<input type="datetime-local" step="1" required name="observed" value="'+
        esc(draft?.observed || localNow())+'"></label>';
      return '<form data-im-form="observe">'+row(fields)+
        '<label>观察说明<textarea rows="2" required maxlength="800" name="note" placeholder="记录现场所见，照片选填">'+
        esc(draft?.note)+'</textarea></label>'+
        (corrections.length ? '<select name="supersedes" aria-label="新增或更正观察">'+options([['','新增观察'],
          ...corrections.map(o=>[o.observation_id,'更正 '+time(o.observed_at)+' · '+o.note])],draft?.supersedes)+'</select>':'')+
        (available.length ? '<div class="im-photos">'+available.map(p=>'<label class="im-check"><input type="checkbox" name="photo" value="'+
          esc(p.evidence_id)+'" '+(!draft?.photos || draft.photos.includes(p.evidence_id)?'checked':'')+'><img alt="抓拍原图" src="'+
          esc(p.image_url)+'">'+esc(photoLabel(p))+'</label>').join('')+'</div>':'')+
        row(button('capture','任务抓拍')+'<button type="submit" class="teal">记录观察</button>')+'</form>';
    }

    function observation(o) {
      const files = mission.evidence.filter(p=>p.observation_id===o.observation_id && p.purpose==='observation');
      const canReport = selected() && !o.superseded_by && o.result==='abnormal';
      return line('<b>'+esc(o.target_id)+' · '+esc(categoryLabel(mission.mode, o.category))+
        (o.superseded_by?' · 已更正':o.supersedes?' · 更正记录':'')+'</b> · '+time(o.observed_at)+
        '<p>'+esc(o.note)+'</p><small>登记 '+time(o.recorded_at)+' · '+esc(o.operator)+'</small>'+
        files.map(p=>row('<a href="'+esc(p.image_url)+'" target="_blank" rel="noopener">查看原图 · '+esc(p.evidence_id.slice(-8))+'</a>'+
          (canReport && !p.event_id ? '<form data-im-form="report" data-oid="'+esc(o.observation_id)+'" data-eid="'+esc(p.evidence_id)+
          '"><select name="risk" aria-label="初步风险">'+options(Object.entries(catalogs[mission.mode].risks),'unassessed')+
          '</select><button type="submit">上报事件</button></form>':''))).join(''));
    }

    function followUp(f) {
      const later = mission.observations.filter(o=>o.target_id===f.target_id && !o.superseded_by && o.observed_at>f.created_at);
      return line('<b>'+esc(f.target_id)+' · '+reasons[f.reason]+'</b> · '+time(f.created_at)+
        '<small>'+esc(f.follow_up_id)+(f.order_id?' · '+esc(f.order_id):'')+'</small>'+
        (f.outcome ? '<p>已复核 · '+esc(f.outcome)+'</p>' : later.length && f.mission_id!==mission.mission_id ?
          '<form data-im-form="review" data-fid="'+esc(f.follow_up_id)+'"><select name="link" aria-label="复检观察">'+
          options(later.map(o=>[o.observation_id,time(o.observed_at)+' · '+o.note]))+
          '</select><input required name="outcome" aria-label="复核结论" placeholder="填写复核结论" maxlength="800">'+
          '<button type="submit">确认复核</button></form>' : '<small>待复检 · 在后续任务中关联新观察并复核</small>'));
    }

    function render() {
      if (!mission) {
        shell('<div class="im-empty"><h3>尚无巡检任务</h3><p>新建计划，选取点位或设施。启动后可逐项记录观察。</p></div>');
        return;
      }
      const m=mission, c=m.coverage;
      const current=m.targets.find(t=>t.target_id===target);
      const choice = '<select aria-label="选择任务" name="mission">'+options(list.map(i=>[i.mission_id,
        i.title+' · '+status(i)]),m.mission_id)+'</select>';
      const targets = m.targets.map(t=>'<button type="button" data-pick="'+esc(t.target_id)+'" aria-pressed="'+
        (target===t.target_id)+'">'+(t.covered?'✓ ':'')+esc(t.target_id)+(t.planned?'':' · 计划外')+'</button>').join('');
      const others = catalogs[m.mode].targets.filter(t=>!m.targets.some(p=>p.target_id===t.target_id));
      const controls = row(choice+button('refresh','刷新'))+
        '<div class="im-progress">'+row('<strong>覆盖 '+c.covered+'/'+c.planned+'</strong><span>'+status(m)+
        '</span><span>隐患消除未核实</span>')+'<progress aria-label="计划覆盖" max="'+c.planned+'" value="'+c.covered+'"></progress></div>'+
        '<div class="im-targets">'+targets+'</div>'+
        row('<b>'+esc(current?.name || target)+'</b><span>'+esc(current?.requirement || '计划外观察，不计入覆盖')+'</span>'+
          (selected() && others.length ? '<select name="unplanned" aria-label="计划外目标">'+options([['','添加计划外观察'],
            ...others.map(t=>[t.target_id,t.target_id+' · '+t.name])],target)+'</select>':''));
      const actions = m.status==='planned' ? row(button('edit','编辑计划')+button('cancel','取消任务')+button('activate','启动任务','teal')) :
        m.status==='active' ? '<details><summary>结束任务</summary><form data-im-form="close"><p>结束后覆盖记录将锁定，工单继续独立流转。</p>'+
        '<input name="reason" maxlength="800" placeholder="'+(c.missed?'请填写漏检原因':'结束说明（选填）')+'" '+(c.missed?'required':'')+
        '><button type="submit">确认结束并生成报告</button></form></details>' : '';
      const observed = m.observations.filter(o=>o.target_id===target);
      const incidents = m.incidents.map(i=>line(row('<b>'+esc(i.target_id)+'</b>'+esc(orderState(i))+
        (i.assessment?'<small>批次 r'+esc(i.assessment.revision)+' · '+esc(i.assessment.batch_digest.slice(0,12))+
          (i.assessment.status==='corroborated'?' · 独立印证':' · 禁止执行')+'</small>':'')+
        (i.session_id ? '<a href="'+link(i.session_id)+'">进入 Swarm ↗</a>' :
          '<button type="button" data-launch="'+esc(i.event_id)+'">启动 Swarm</button>')+
          '<a data-device href="/swarm.html?mode=live&amp;mission='+encodeURIComponent(m.mission_id)+
          '&amp;deviceEvent='+encodeURIComponent(i.event_id)+'">设备操作 ↗</a>')+
          '<small>'+esc(i.event_id)+' · '+time(i.reported_at)+'</small>')).join('');
      shell(controls+(selected()?observationForm():'')+
        (observed.length?'<details open><summary>本目标观察 · '+observed.length+'</summary>'+observed.reverse().map(observation).join('')+'</details>':'')+
        (incidents?'<details open><summary>关联事件与当前工单 · '+m.incidents.length+'</summary>'+incidents+'</details>':'')+
        '<details data-history><summary>目标历史与原图对照</summary><div class="im-history"></div></details>'+
        '<details><summary>复检要求 · '+m.follow_ups.filter(f=>!f.outcome).length+' 项待复核</summary>'+
        (m.follow_ups.map(followUp).join('') || '<p>此任务暂无关联复检要求。</p>')+'</details>'+actions+
        (m.status==='closed'?'<details data-report><summary>任务报告 · 结束时快照</summary><div></div></details>':''));
      draft=null;
      for (const panel of root.querySelectorAll('[data-history],[data-report]')) {
        panel.addEventListener('toggle',()=>{
          if (panel.open && panel.isConnected) run(()=>panel.hasAttribute('data-report') ? report(panel) : past(0));
        });
      }
    }

    async function report(panel) {
      const {snapshot:m,sha256} = await request(base+'/'+mission.mission_id+'/report',null,controller.signal);
      if (!panel.isConnected) return;
      panel.querySelector('div').innerHTML = '<h3>'+esc(m.title)+' · 覆盖 '+m.coverage.covered+'/'+m.coverage.planned+
        '</h3><p>生成 '+time(m.generated_at)+' · 隐患消除未核实</p><p>漏检 '+esc(m.missed_targets.join('、') || '无')+
        ' '+esc(m.reason)+'</p>'+m.observations.map(o=>line(esc(o.target_id)+' · '+time(o.observed_at)+' · '+
          esc(categoryLabel(m.mode, o.category))+(o.superseded_by?'（已更正）':'')+' · '+esc(o.note))).join('')+
        m.incidents.map(i=>line(esc(i.event_id)+' · '+esc(orderState(i))+' · '+esc(i.report?.report_id || '暂无事件报告'))).join('')+
        '<p>结束时待复检 '+m.follow_ups.length+' 项</p><small>SHA-256 · '+esc(sha256)+'</small>'+
        '<a href="'+base+'/'+m.mission_id+'/report" target="_blank" rel="noopener">查看完整快照与来源引用 ↗</a>';
    }

    async function past(page, observationId) {
      offset=page;
      const area=find('.im-history');
      const params=new URLSearchParams({target_id:target,offset});
      if (observationId) params.set('observation_id',observationId);
      const path=base+'/'+mission.mission_id+'/history?';
      const data=await request(path+params,null,controller.signal);
      if (!area.isConnected) return;
      const r=data.recurrence;
      const previous=data.observations.flatMap(o=>o.evidence);
      reference=data.observation_id;
      const observations=mission.observations.filter(o=>o.target_id===target && !o.superseded_by);
      const selectReference=observations.length>1?'<label>本次观察<select name="reference">'+
        options(observations.map(o=>[o.observation_id,time(o.observed_at)+' · '+o.note]),reference)+'</select></label>':'';
      const photos=mission.evidence.filter(p=>reference && p.observation_id===reference && p.purpose==='observation');
      const compare=photos.length && previous.length ?
        '<form data-im-form="compare"><label>本次原图<select name="current">'+options(photos.map(p=>[p.evidence_id,photoLabel(p)]))+
        '</select></label><label>历史原图<select name="previous">'+options(previous.map(p=>[p.evidence_id,photoLabel(p)]))+
        '</select></label><button type="submit">对照原图</button></form><div data-pair></div>':'';
      const lessons=(data.precedents || []).map(item=>{
        const choice=mission.lesson_choices?.findLast(c=>c.document_id===item.document_id && c.observation_id===reference);
        const decide=(adopt,label)=>'<button type="button" data-lesson="'+esc(item.document_id)+
          '" data-version="'+esc(item.version)+'" data-adopt="'+adopt+'">'+label+'</button>';
        return line('<b>已审经验 · 仅供参考</b><p>'+esc(item.body)+'</p><small>'+esc(item.event_id)+' · '+
          esc(item.document_id)+' v'+esc(item.version)+'</small>'+item.returns.map(note=>'<p>上次退回 · '+esc(note)+'</p>').join('')+
          (choice?'<p>'+(choice.adopt?'已采纳':'未采纳')+'</p>':mission.status==='active'?
            row(decide(true,'采纳建议')+decide(false,'不采纳')):''));
      }).join('');
      area.innerHTML=selectReference+lessons+(r?'<p><b>'+(r.recurring?'30 天内重复出现':'未达到重复条件')+'</b> · '+esc(categoryLabel(mission.mode, r.category))+
        ' · '+r.occurrences+' 次 / '+r.distinct_missions+' 个任务（含本次）<br>UTC 日期 · '+esc(r.dates.join('、'))+'</p>':'')+
        '<small>截至 '+time(data.reference_time)+' · 同一目标和来源。历史记录不能证明当前状态。</small>'+
        compare+(data.observations.map(o=>line('<b>'+esc(o.title)+'</b> · '+time(o.observed_at)+' · '+
          esc(categoryLabel(mission.mode, o.category))+'<p>'+esc(o.note)+'</p><small>登记 '+time(o.recorded_at)+
          ' · '+modes[o.provenance]+'</small>')).join('') || '<p>暂无可用历史观察。</p>')+
        row((offset ? button('previous','上一页'):'')+(data.has_more?button('next','下一页'):''));
    }

    async function run(fn) {
      if (busy) return;
      busy=true;
      root.inert=true;
      root.setAttribute('aria-busy','true');
      try {
        message('');
        await fn();
      } catch (error) {
        if (error.name!=='AbortError' && root.isConnected) {
          if (saved || !catalogs.exercise || error.status===403) {
            if (error.status===403) {
              try {
                const info=await request('/api/runtime/capabilities',null,controller.signal);
                login=info.authentication.mode==='session';
              } catch { /* The service may also be offline. */ }
            }
            root.innerHTML='<h1>巡检任务中心</h1><div role="status"></div>'+row(button('refresh',saved?'刷新任务':'重试')+
              (login?'<a href="/auth/login?next=missions">操作员登录</a>':''));
            if (error.status===403) mission=null;
            setCamera();
          }
          const detail=error.status===403 ? '查看服务端任务需要操作员授权。' :
            (error.message || '任务服务不可用')+(error.status===409?' 请刷新后核对。':'');
          message((saved ? saved.notice+' 刷新失败，请重新加载。' : '')+detail,true);
        }
      } finally {
        busy=false;
        root.inert=false;
        root.removeAttribute('aria-busy');
      }
    }

    async function save(resource, data, notice) {
      const path=resource===''?base:resource==='follow-ups'?base+'/follow-ups':base+'/'+mission.mission_id+'/'+resource;
      const input={expected_revision:resource===''?0:mission.revision,...data};
      const key=JSON.stringify([path,input]);
      if (retry?.key!==key) retry={key,id:actionId()};
      const result=await request(path,{...input,action_id:retry.id},controller.signal);
      retry=null;
      if (!active()) return;
      // Acknowledged writes are complete. Recovery retries only the reads.
      saved={id:result.mission_id,notice};
      if (resource==='captures') draft.photos.push(result.evidence_id);
      if (resource==='observations') draft=null;
      await load(result.mission_id,notice);
    }
    function capture() {
      if (!selected()) return;
      const form=new FormData(find('[data-im-form=observe]'));
      draft={...Object.fromEntries(form),photos:form.getAll('photo')};
      return save('captures',{target_id:target},'已保存任务原图，请登记观察。')
        .finally(()=>{if (!saved) draft=null;});
    }
    window.captureMissionTarget=()=>{
      if (!root.isConnected) return false;
      if (selected()) {run(capture); return true;}
      return busy;
    };

    root.addEventListener('change',({target:el})=>{
      if (el.name==='mode') edit(null,el.value);
      if (el.name==='mission') run(()=>load(el.value));
      if (el.name==='reference') run(()=>past(0,el.value));
      if (el.name==='unplanned' && el.value) {target=el.value; render();}
      if (el.name==='carry' && el.checked) find('[name=target][value="'+el.dataset.target+'"]').checked=true;
    });
    root.addEventListener('click',event=>{
      const el=event.target.closest('button[type=button]');
      if (!el) return;
      run(async ()=>{
        if (el.dataset.pick) {target=el.dataset.pick; render(); return;}
        if (el.dataset.lesson) return save('actions',{action:'choose_lesson',document_id:el.dataset.lesson,
          version:Number(el.dataset.version),observation_id:reference,adopt:el.dataset.adopt==='true'},'已记录经验选择');
        if (el.dataset.launch) {
          const result=await request('/api/swarm/sessions',{incident_id:el.dataset.launch},controller.signal);
          if (active()) location.assign(link(result.session_id));
          return;
        }
        switch (el.dataset.im) {
          case 'new': return edit(null);
          case 'edit': return edit(mission);
          case 'back': editing=false; return render();
          case 'refresh': return load(saved?.id ?? mission?.mission_id,saved?.notice);
          case 'capture': return capture();
          case 'previous': return past(offset-50,reference);
          case 'next': return past(offset+50,reference);
          case 'activate': return save('actions',{action:'activate'},'任务已启动，计划目标已锁定。');
          case 'cancel': return save('actions',{action:'cancel'},'任务已取消。');
        }
      });
    });
    root.addEventListener('submit',event=>{
      event.preventDefault();
      const form=event.target, data=new FormData(form);
      run(async ()=>{
        switch (form.dataset.imForm) {
          case 'plan': {
            const targets=[...form.querySelectorAll('[name=target]:checked')].map(box=>({
              target_id:box.value,requirement:box.closest('.im-choice').querySelector('[name=requirement]').value}));
            if (!targets.length) throw Error('请至少选择一个目标');
            const plan={title:data.get('title'),targets,follow_up_ids:data.getAll('carry')};
            return form.dataset.existing==='yes' ? save('actions',{...plan,action:'edit'},'计划已更新。') :
              save('',{...plan,mode:data.get('mode')},'计划已创建。');
          }
          case 'observe': {
            const category=data.get('category') || null;
            return save('observations',{target_id:target,category,result:category?'abnormal':'normal',note:data.get('note'),
              observed_at:new Date(data.get('observed')).toISOString(),supersedes:data.get('supersedes')||null,
              evidence_ids:data.getAll('photo')},'观察已登记。');
          }
          case 'report': return save('incidents',{observation_id:form.dataset.oid,evidence_id:form.dataset.eid,
            risk_level:data.get('risk')},'事件已上报，可独立启动 Swarm。');
          case 'close': return save('actions',{action:'close',reason:data.get('reason')},'任务已结束，报告已保存。');
          case 'review': return save('follow-ups',{mission_id:mission.mission_id,action:'review',follow_up_id:form.dataset.fid,
            observation_id:data.get('link'),outcome:data.get('outcome')},'已登记复核结论。');
          case 'compare': {
            const params=new URLSearchParams({target_id:target,offset,observation_id:reference,current_evidence_id:data.get('current'),
              previous_evidence_id:data.get('previous')});
            const result=await request(base+'/'+mission.mission_id+'/history?'+params,null,controller.signal);
            if (form.isConnected) find('[data-pair]').innerHTML=comparison(result.comparison);
          }
        }
      });
    });
    root.addEventListener('error',event=>{
      if (event.target.tagName==='IMG') event.target.replaceWith('原图不可用或校验失败');
    },true);
    root.innerHTML='<h1>巡检任务中心</h1><div role="status"></div>';
    if (location.protocol==='file:') message('通过 RoadWatch 服务打开以管理任务。');
    else run(()=>load(query.get('mission')));
    return ()=>{
      controller?.abort();
      window.captureMissionTarget=null;
      if (camera) camera.textContent='现场抓拍';
      if (legacy) legacy.textContent='证据上报';
    };
  }

  let unmount, mounted;
  window.mountInspectionMissions = root => {
    // Chart and map changes rebuild the tunnel view. Preserve the active
    // form, pending requests and camera binding until we leave the view.
    if (root && mounted) {
      if (root!==mounted) root.replaceWith(mounted);
      return;
    }
    unmount?.();
    mounted=root;
    unmount=root ? mount(root) : null;
  };
})();
