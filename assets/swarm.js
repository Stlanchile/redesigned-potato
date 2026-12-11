'use strict';

(() => {
  const {roles, phases, order, task, acceptance, feedback, replay} = window.roadwatchSwarmReplay;
  const get = id => document.getElementById(id);
  const play = get('play');
  const next = get('next');
  const reset = get('reset');
  const handoff = get('handoff');
  const log = get('messages');
  const sourceList = get('sources');
  const report = get('report');
  const workOrder = get('order');
  const roleCards = [...document.querySelectorAll('.team li')];
  const openingCount = 2;
  let delivered = openingCount;
  let selected = delivered - 1;
  let timer = null;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  const messageButtons = replay.map((message, index) => {
    const row = element('li');
    const button = element('button');
    button.type = 'button';
    button.append(
      element('span', String(index + 1).padStart(2, '0'), 'mono'),
      element('span', message.title),
      element('small', roles[message.from] + ' → ' + roles[message.to]),
    );
    button.addEventListener('click', () => select(index));
    row.append(button);
    log.append(row);
    return button;
  });

  function role(name) {
    const badge = element('span', roles[name], 'role');
    badge.dataset.role = name;
    return badge;
  }

  function select(index) {
    selected = index;
    const message = replay[index];
    for (const card of roleCards) {
      card.classList.toggle('is-involved', [message.from, message.to].includes(card.dataset.role));
    }
    for (const [i, button] of messageButtons.entries()) {
      if (i === selected) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    const route = element('div', '', 'handoff-route');
    route.append(role(message.from), element('span', '→', 'arrow'), role(message.to));
    handoff.replaceChildren(route, element('h3', message.title), element('p', message.text));
    if (message.notes) {
      const list = element('ul');
      for (const note of message.notes) list.append(element('li', note));
      handoff.append(list);
    }
    if (index > 0) {
      const reply = element('button', '回复 · ' + replay[index - 1].title, 'reply');
      reply.type = 'button';
      reply.addEventListener('click', () => {
        select(index - 1);
        messageButtons[index - 1].focus();
      });
      handoff.append(reply);
    }
    if (message.kind === 'incident_report') {
      const open = element('button', '查看报告与维护经验', 'reply');
      open.type = 'button';
      open.addEventListener('click', () => {
        report.open = true;
        report.querySelector('summary').focus();
      });
      handoff.append(open);
    }
  }

  function updateArtifacts() {
    const visible = replay.slice(0, delivered);
    const sources = visible.flatMap(message => message.source ? [message.source] : []);
    sourceList.replaceChildren(...sources.map(([id, type, note]) => {
      const row = element('li');
      row.append(element('strong', id, 'mono'), element('span', type), element('p', note));
      return row;
    }));
    get('source-count').textContent = sources.length + ' 条';
    const workState = visible.findLast(message => message.order)?.order;
    workOrder.hidden = !workState;
    if (workState) {
      get('order-status').textContent = order[workState];
      get('order-details').replaceChildren(
        element('p', 'WO-EVT-26002 · 机电维护班组', 'mono'),
        element('p', task),
        element('p', acceptance),
      );
      if (visible.some(message => message.action === '模拟提交回执')) {
        get('order-details').append(element('p', feedback));
      }
    }
    report.hidden = !visible.some(message => message.kind === 'incident_report');
  }

  function updateControls() {
    const upcoming = replay[delivered];
    const action = upcoming?.action;
    const phase = phases[replay[delivered - 1].phase];
    const label = action ? '等待' + action.slice(2) : upcoming ? phase : '回放完成';
    get('phase').textContent = label;
    get('position').textContent = delivered + ' / ' + replay.length + ' 条消息';
    get('progress').value = delivered;
    play.textContent = timer === null ? '自动回放' : '暂停回放';
    play.disabled = !upcoming || Boolean(action);
    next.textContent = action || '下一条消息';
    next.classList.toggle('primary', Boolean(action));
    next.disabled = !upcoming || timer !== null;
  }

  function update(follow = false) {
    for (const [index, button] of messageButtons.entries()) {
      button.parentElement.hidden = index >= delivered;
    }
    select(delivered - 1);
    updateArtifacts();
    updateControls();
    if (follow) log.scrollTop = log.scrollHeight;
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    updateControls();
  }

  function advance() {
    if (delivered >= replay.length) return;
    const focus = document.activeElement;
    delivered++;
    if (!replay[delivered] || replay[delivered].action) pause();
    update(true);
    if (focus === play && play.disabled && !next.disabled) next.focus();
    if ((focus === play || focus === next) && next.disabled && play.disabled) reset.focus();
  }

  play.addEventListener('click', () => {
    if (timer !== null) {
      pause();
      return;
    }
    timer = setInterval(advance, 1000);
    advance();
  });
  next.addEventListener('click', advance);
  reset.addEventListener('click', () => {
    pause();
    delivered = openingCount;
    report.open = false;
    workOrder.open = false;
    update();
    log.scrollTop = 0;
  });

  const photo = element('a', '查看复核照片');
  photo.href = 'assets/demo-evidence/cabinet-after.jpg';
  photo.target = '_blank';
  photo.rel = 'noopener';
  get('report-details').append(
    element('h3', '事件报告 · EVT-26002'),
    element('p', '现场证据 PHOTO-01、IOT-01 和 ELEC-01 已核对，处置方案引用 KB-006 v1。'),
    element('p', feedback + ' 值班席已验收复核工单。告警原因待进一步确认。'),
    photo,
    element('h3', '维护经验 · 待审核'),
    element('p', '同类告警复核时，同时留存告警时间、实测电流和现场照片，以便交叉核对。'),
    element('p', '引用 IOT-01、RETURN-01。'),
  );
  get('progress').max = replay.length;
  update();
})();
