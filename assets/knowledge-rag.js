'use strict';

(() => {
  let panel;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  async function request(path, data, signal, token) {
    const response = await fetch(path, {
      signal,
      ...(data && {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...(token && {Authorization: 'Bearer ' + token})},
        body: JSON.stringify(data)
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '维护知识服务暂不可用。');
    return result;
  }

  function makePanel() {
    const root = element('section', 'panel rag-panel');
    root.setAttribute('aria-labelledby', 'rag-heading');
    root.innerHTML = `
      <div class="panel-h"><h2 id="rag-heading">语义检索</h2></div>
      <div class="rag-panel-body">
        <form class="rag-search">
          <input class="search-input" type="search" maxlength="600" required
            aria-label="语义检索问题" placeholder="例如：配电柜红灯亮了，需要核对什么？">
          <button class="primary" type="submit">检索</button>
        </form>
        <p class="rag-status muted" role="status"></p>
        <div class="rag-results"></div>
        <details class="rag-review">
          <summary>服务端经验审核</summary>
          <div class="rag-review-toolbar">
            <label>审核人 <input class="search-input" maxlength="64" autocomplete="off"></label>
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
            element('div', 'rag-meta muted',
              [hit.id, hit.source, hit.fixture ? '演练资料' : ''].filter(Boolean).join(' · '))
          );
          results.append(card);
        }
        searchStatus.textContent = data.results.length
          ? `找到 ${data.results.length} 条相关知识。` : '未找到相关知识。可以换一种问法。';
      } catch (error) {
        if (!current.signal.aborted) searchStatus.textContent = error.message || '检索失败，请重试。';
      }
    });

    const review = root.querySelector('.rag-review');
    const reviewer = review.querySelector('input');
    const reviewStatus = review.querySelector('.rag-review-status');
    const list = review.querySelector('.rag-lessons');
    const refresh = review.querySelector('.rag-refresh');
    const more = review.querySelector('.rag-more');
    let usesToken = false;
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
        actions
      );
      for (const [action, label] of [['approve', '审核通过'], ['reject', '拒绝']]) {
        const button = element('button', action === 'approve' ? 'teal' : 'small', label);
        button.type = 'button';
        button.addEventListener('click', async () => {
          if (!reviewer.value.trim()) {
            reviewStatus.textContent = usesToken ? '请输入部署操作令牌。' : '请填写审核人。';
            reviewer.focus();
            return;
          }
          refresh.disabled = more.disabled = true;
          for (const control of list.querySelectorAll('button')) control.disabled = true;
          reviewStatus.textContent = '正在提交审核…';
          try {
            await request(`/api/knowledge/lessons/${encodeURIComponent(lesson.document_id)}/review`,
              usesToken ? {action} : {action, reviewer: reviewer.value.trim()}, undefined,
              usesToken ? reviewer.value.trim() : undefined);
            card.remove();
            reviewStatus.textContent = action === 'approve' ? '已入库，可在语义检索中查找。' : '已拒绝。';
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
        const requiresToken = data.review_authorization === 'operator_token';
        if (requiresToken !== usesToken) {
          usesToken = requiresToken;
          reviewer.value = '';
          reviewer.type = usesToken ? 'password' : 'text';
          reviewer.maxLength = usesToken ? 1024 : 64;
          reviewer.parentElement.firstChild.textContent = usesToken ? '部署操作令牌 ' : '审核人 ';
        }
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
