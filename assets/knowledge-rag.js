'use strict';

(() => {
  let panel;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  async function request(path, data, signal) {
    const response = await fetch(path, {
      signal,
      ...(data && {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(data)
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '维护知识服务暂不可用。');
    return result;
  }

  const categories = {standard:'标准', specification:'技术规范', manufacturer:'厂商资料',
    inspection:'检查准则', sop:'作业规程', maintenance:'维护程序', emergency:'应急预案',
    asset:'设备档案', case:'历史案例', experience:'复盘经验'};
  const stages = {draft:'草稿', incomplete:'提取不完整', pending_review:'待审核', approved:'待核验',
    verified:'待发布', released:'已发布', withdrawn:'已撤回', superseded:'已替代', rejected:'已拒绝',
    expired:'已过期', scheduled:'未生效'};
  const decisions = {import:'导入', migrate:'迁移', submit:'提交审核', approve:'通过审核', reject:'拒绝',
    verify:'核验', release:'发布', withdraw:'撤回', supersede:'替代', conflict:'报告冲突', resolve:'解决冲突',
    permit_embedding:'允许向量化', permit_model:'允许模型使用', revoke_embedding:'撤销向量授权', revoke_model:'撤销模型授权'};

  function button(label, click, className='small') {
    const control = element('button', className, label);
    control.type = 'button';
    control.addEventListener('click', click);
    return control;
  }

  function documentPanel(root) {
    const endpoint = '/api/knowledge/documents';
    const list = root.querySelector('.rag-documents');
    const message = root.querySelector('.rag-document-status');
    const more = root.querySelector('.rag-doc-more');
    const refresh = root.querySelector('.rag-doc-refresh');
    let cursor;
    let loaded = false;
    let generation = 0;

    async function preview(target, item, offset=0) {
      const url = endpoint + '/' + item.revision;
      target.textContent = '正在核对版本…';
      try {
        const doc = await request(url + '?offset=' + offset);
        const labels = doc.scope?.categories
          ? await request('/api/missions/catalog?mode=exercise').then(data => data.categories).catch(() => ({}))
          : {};
        const scope = doc.scope?.all ? '通用' : Object.entries(doc.scope || {})
          .map(([k, v]) => ({asset_ids:'设备',locations:'点位',categories:'巡检类别',spatial_ids:'空间关联'})[k] + ' ' +
            v.map(value => k === 'categories' && Object.hasOwn(labels, value) ? labels[value] : value).join('、')).join(' · ');
        target.replaceChildren(
          element('p', '', [doc.source, doc.identifier, doc.edition || '版次未知', doc.publisher || '发布单位未知'].filter(Boolean).join(' · ')),
          element('p', '', '权威来源 · ' + (doc.authority || '未知') + '　适用范围 · ' + (scope || '待确认')),
          element('p', '', '生效 ' + (doc.effective_from || '未知') + '　到期 ' + (doc.effective_until || '未知')),
          element('p', 'rag-meta', doc.extraction.method + ' · ' + (doc.intact ? '完整性校验通过' : '完整性校验失败')),
          element('p', 'rag-meta', '原件 SHA-256 · ' + doc.source_sha256),
          element('h3', '', '提取预览')
        );
        if (doc.extraction.format === 'pdf') {
          target.append(element('p', 'rag-warning', '对照原件逐页检查表格、公式和分栏。空白页或扫描件须另行转录。'));
        }
        if (doc.extraction.incomplete_pages.length) {
          target.append(element('p', 'rag-warning', '提取不完整 · 第 ' + doc.extraction.incomplete_pages.join('、') + ' 页'));
        }
        for (const c of doc.chunks) {
          const part = element('section','rag-chunk');
          part.append(element('div','rag-meta',[c.id, c.page && '第 ' + c.page + ' 页', c.section,
            '字符 ' + c.start_offset + '–' + c.end_offset].filter(Boolean).join(' · ')),
            element('p','',c.text),element('div','rag-meta','SHA-256 · ' + c.sha256));
          target.append(part);
        }
        const pages = element('div','rag-actions');
        if (offset) pages.append(button('上一页', () => preview(target,item,offset-10)));
        if (doc.next_offset) pages.append(button('下一页', () => preview(target,item,doc.next_offset)));
        const history = element('details','rag-history');
        history.append(element('summary','','修订与审核记录'));
        for (const event of doc.history) {
          history.append(element('p','rag-meta',[event.revision,decisions[event.action] || event.action,
            event.at,event.actor,event.reason].join(' · ')));
        }
        target.append(pages,history);
        for (const pair of doc.conflicts) {
          target.append(element('p','rag-warning','待解决冲突 · ' + pair.revision + ' / ' + pair.other));
        }
        const review = element('div','rag-decision');
        const reason = element('textarea','search-input');
        reason.setAttribute('aria-label','审核或冲突说明');
        reason.placeholder = '填写提取核对结果或矛盾条款';
        reason.maxLength = 500;
        const actions = element('div','rag-actions');
        const other = element('input','search-input');
        other.setAttribute('aria-label','冲突资料版本');
        other.placeholder = '冲突版本，如 ENG-ABC@2';
        other.maxLength = 96;
        const status = element('p','rag-warning');
        status.setAttribute('role','status');
        async function decide(action) {
          const conflict = action === 'conflict';
          if (!reason.value.trim() || (conflict && !other.value.trim())) {
            status.textContent = '请填写说明，报告冲突时须指定另一份资料的版本。';
            return;
          }
          const controls = review.querySelectorAll('button');
          controls.forEach(b => b.disabled = true);
          try {
            await request(url + (conflict ? '/conflict' : '/review'), {
              digest:doc.digest, reason:reason.value.trim(), ...(conflict ? {other:other.value.trim()} : {action})
            });
            await load('', item.revision + ' · ' + (conflict ? '冲突已登记，请管理员核实' :
              action === 'approve' ? '审核通过，等待管理员核验' : '已拒绝'));
          } catch (error) {
            (status.isConnected ? status : message).textContent = error.message;
          } finally {
            controls.forEach(b => b.disabled = false);
          }
        }
        if (doc.status === 'pending_review') {
          if (doc.intact) actions.append(button('已核对提取内容，审核通过', () => decide('approve'), 'teal'));
          actions.append(button('拒绝', () => decide('reject')));
        }
        const conflict = element('div','rag-actions');
        conflict.append(other,button('报告冲突', () => decide('conflict')));
        review.append(reason,actions,conflict,status);
        target.append(review);
      } catch (error) {
        target.textContent = error.message;
      }
    }

    async function load(after='', notice='') {
      // Every committed review needs a list read that started after its write.
      const ticket = ++generation;
      refresh.disabled = more.disabled = true;
      message.textContent = '正在加载服务端版本…';
      try {
        const data = await request(endpoint + (after ? '?' + new URLSearchParams({after}) : ''));
        if (ticket !== generation) return;
        if (!after) list.replaceChildren();
        for (const item of data.documents) {
          const card = element('details','rag-card rag-document');
          const heading = element('summary');
          heading.append(element('strong','',item.title),
            element('span','rag-meta',[item.revision, categories[item.category] || item.category,
              item.fixture && '演练', stages[item.status], item.conflict && '有冲突'].filter(Boolean).join(' · ')));
          const target = element('div','rag-preview');
          card.append(heading,target);
          card.addEventListener('toggle', () => { if (card.open) preview(target,item); });
          list.append(card);
        }
        cursor = data.next_cursor;
        more.hidden = !cursor;
        loaded = true;
        message.textContent = notice || (list.children.length ? '' : '暂无工程资料，请由管理员在本机导入。');
      } catch (error) {
        if (ticket === generation) message.textContent = (notice ? notice + '。刷新失败。' : '') + error.message;
      } finally {
        if (ticket === generation) refresh.disabled = more.disabled = false;
      }
    }
    const panel = root.querySelector('.rag-managed');
    panel.addEventListener('toggle', () => { if (panel.open && !loaded) load(); });
    refresh.addEventListener('click', () => load());
    more.addEventListener('click', () => load(cursor));
  }

  function makePanel() {
    const root = element('section', 'panel rag-panel');
    root.setAttribute('aria-labelledby', 'rag-heading');
    root.innerHTML = `
      <div class="panel-h"><h2 id="rag-heading">服务端知识 · 本地检索</h2></div>
      <div class="rag-panel-body">
        <p class="rag-meta muted">仅供人工查阅。检索已发布资料，尚未核对具体事件的适用范围。</p>
        <form class="rag-search">
          <input class="search-input" type="search" maxlength="600" required
            aria-label="检索问题" placeholder="例如：配电柜红灯亮了，需要核对什么？">
          <button class="primary" type="submit">检索</button>
        </form>
        <p class="rag-status muted" role="status"></p>
        <div class="rag-results"></div>
        <details class="rag-review rag-managed">
          <summary>工程资料与版本审核</summary>
          <div class="rag-review-toolbar"><button type="button" class="small rag-doc-refresh">刷新版本</button>
            <span class="muted">核对提取内容后填写审核意见。发布权限仅限本机管理员。</span></div>
          <p class="rag-document-status muted" role="status"></p>
          <div class="rag-documents"></div>
          <button type="button" class="small rag-doc-more" hidden>加载更多版本</button>
        </details>
        <details class="rag-review rag-lesson-review">
          <summary>服务端经验审核</summary>
          <div class="rag-review-toolbar">
            <button class="small rag-refresh" type="button">刷新列表</button>
          </div>
          <p class="rag-review-status muted" role="status"></p>
          <div class="rag-lessons"></div>
          <button class="small rag-more" type="button" hidden>加载更多</button>
        </details>
      </div>`;
    const search = root.querySelector('.rag-search');
    const queryInput = search.querySelector('input');
    const searchStatus = root.querySelector('.rag-status');
    const results = root.querySelector('.rag-results');
    let searchRequest;

    search.addEventListener('submit', async event => {
      event.preventDefault();
      const query = queryInput.value.trim();
      searchRequest?.abort();
      results.replaceChildren();
      if (!query) {
        searchStatus.textContent = '请输入检索问题。';
        return;
      }
      const current = new AbortController();
      searchRequest = current;
      searchStatus.textContent = '正在检索已入库知识…';
      try {
        const data = await request('/api/knowledge/search', {query}, current.signal);
        if (current.signal.aborted) return;
        for (const hit of data.results) {
          const card = element('article', 'rag-card');
          card.append(
            element('h3', '', hit.title),
            element('p', '', hit.text),
            element('div','rag-meta',[categories[hit.category],hit.edition || '版次未知',hit.section,
              hit.page && '第 ' + hit.page + ' 页',hit.role !== 'guidance' && '仅供参考'].filter(Boolean).join(' · ')),
            element('div', 'rag-meta muted',
              [hit.id, hit.source, hit.fixture ? '演练资料' : ''].filter(Boolean).join(' · '))
          );
          results.append(card);
        }
        searchStatus.textContent = data.results.length
          ? `找到 ${data.results.length} 条相关知识。` : ({
            conflict:'命中未解决的资料冲突，请人工复核。',no_corpus:'暂无可用的已发布资料。',
            insufficient_applicability:'需要核实适用范围，请在工程资料中查看相应版本。',
            integrity_failure:'来源校验失败，请联系管理员。'
          })[data.outcome] || '未找到相关知识。可以换一种问法。';
      } catch (error) {
        if (!current.signal.aborted) searchStatus.textContent = error.message || '检索失败，请重试。';
      }
    });

    documentPanel(root);
    const review = root.querySelector('.rag-lesson-review');
    const reviewStatus = review.querySelector('.rag-review-status');
    const list = review.querySelector('.rag-lessons');
    const refresh = review.querySelector('.rag-refresh');
    const more = review.querySelector('.rag-more');
    let nextCursor;
    let loaded = false;

    function lessonCard(lesson) {
      const card = element('article', 'rag-card');
      const actions = element('div', 'rag-actions');
      card.append(
        element('h3', '', lesson.title),
        element('p', '', lesson.body),
        element('div', 'rag-meta muted',
          [lesson.incident_id, lesson.work_order_id, lesson.fixture ? '演练资料' : ''].filter(Boolean).join(' · ')),
        element('div', 'rag-meta muted', `证据 ${lesson.evidence_refs.join('、')}`),
        element('div','rag-meta muted', (lesson.knowledge_refs || []).join(' · ')),
        actions
      );
      for (const [action, label] of [['approve', '审核通过'], ['reject', '拒绝']]) {
        const button = element('button', action === 'approve' ? 'teal' : 'small', label);
        button.type = 'button';
        button.addEventListener('click', async () => {
          refresh.disabled = more.disabled = true;
          for (const control of list.querySelectorAll('button')) control.disabled = true;
          reviewStatus.textContent = '正在提交审核…';
          try {
            await request(`/api/knowledge/lessons/${encodeURIComponent(lesson.document_id)}/review`,
              {action});
            card.remove();
            reviewStatus.textContent = action === 'approve' ? '已收录为历史先例，仅供参考。' : '已拒绝。';
          } catch (error) {
            reviewStatus.textContent = error.message || '审核失败，请重试。';
          } finally {
            refresh.disabled = more.disabled = false;
            for (const control of list.querySelectorAll('button')) control.disabled = false;
          }
        });
        actions.append(button);
      }
      return card;
    }

    async function loadLessons(after = '') {
      if (refresh.disabled) return;
      refresh.disabled = more.disabled = true;
      for (const control of list.querySelectorAll('button')) control.disabled = true;
      reviewStatus.textContent = '正在加载待审核经验…';
      try {
        const params = new URLSearchParams(after ? {after} : {});
        const data = await request('/api/knowledge/lessons?' + params);
        if (!after) list.replaceChildren();
        list.append(...data.lessons.map(lessonCard));
        nextCursor = data.next_cursor;
        more.hidden = !nextCursor;
        loaded = true;
        reviewStatus.textContent = list.children.length ? '' : '暂无待审核经验。';
      } catch (error) {
        reviewStatus.textContent = error.message || '无法加载待审核经验，请重试。';
      } finally {
        refresh.disabled = more.disabled = false;
        for (const control of list.querySelectorAll('button')) control.disabled = false;
      }
    }

    review.addEventListener('toggle', () => {
      if (review.open && !loaded) loadLessons();
    });
    refresh.addEventListener('click', () => loadLessons());
    more.addEventListener('click', () => {
      if (nextCursor) loadLessons(nextCursor);
    });
    return root;
  }

  window.mountKnowledgeRag = () => {
    const target = document.getElementById('rag-workspace');
    if (!target) return;
    panel ||= makePanel();
    target.append(panel);
  };
})();
