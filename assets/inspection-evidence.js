(() => {
  'use strict';

  const FIELDS = ['mission_id', 'inspection_point_id', 'category', 'description', 'risk_level', 'reported_by'];

  async function jsonRequest(path, signal, {method = 'GET', data, headers = {}} = {}) {
    const options = {method, signal, headers, cache: 'no-store'};
    if (data !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(data);
    }
    const response = await fetch(path, options);
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || `中台 HTTP ${response.status}`),
      {code: result.code});
    return result;
  }

  class InspectionEvidence {
    constructor(points, getCapturePath, {onView, onEvent} = {}) {
      this.getCapturePath = getCapturePath;
      this.items = [];
      this.dialog = document.createElement('dialog');
      this.dialog.className = 'panel inspection-evidence';
      this.dialog.setAttribute('aria-labelledby', 'inspection-evidence-title');
      this.dialog.innerHTML = `
        <div class="panel-h">
          <h2 id="inspection-evidence-title">巡检证据采集</h2>
          <button type="button" class="small" data-evidence="close">关闭</button>
        </div>
        <div class="inspection-evidence-body">
          <label class="inspection-evidence-history">最近证据
            <select data-evidence="history"><option value="">选择已保存证据</option></select>
          </label>
          <p class="inspection-feedback" data-evidence="feedback" role="status" aria-live="polite"></p>
          <div class="inspection-evidence-preview" data-evidence="preview" hidden>
            <img data-evidence="image" alt="巡检证据原图">
            <dl>
              <dt>来源设备</dt><dd data-evidence="robot"></dd>
              <dt>证据编号</dt><dd data-evidence="id"></dd>
              <dt>数据来源</dt><dd data-evidence="source"></dd>
              <dt>中台接收时间（UTC）</dt><dd data-evidence="time"></dd>
              ${onView ? '<dd><button type="button" class="small" data-evidence="view">在工作台查看</button></dd>' : ''}
            </dl>
          </div>
          <form>
            <fieldset data-evidence="fields" hidden>
              <label>巡检任务编号<input name="mission_id" maxlength="100" placeholder="可选"></label>
              <label>巡检点位（人工标注）<input name="inspection_point_id" maxlength="100" list="inspection-point-list" required></label>
              <datalist id="inspection-point-list"></datalist>
              <label>异常类别<select name="category" required><option value="">请选择</option></select></label>
              <label>初步风险等级<select name="risk_level" required><option value="">请选择</option></select></label>
              <label class="inspection-evidence-description">异常描述<textarea name="description" maxlength="800" rows="3" required></textarea></label>
              <label>上报人员<input name="reported_by" maxlength="64" placeholder="可选，人工填写"></label>
            </fieldset>
            <div class="inspection-evidence-actions">
              <button type="button" class="small" data-evidence="capture">现场抓拍</button>
              <button type="button" class="small" data-evidence="save" hidden>保存证据</button>
              <button type="submit" class="primary" data-evidence="report" hidden>上报事件</button>
              <button type="button" class="primary" data-evidence="event" hidden>查看事件</button>
            </div>
          </form>
        </div>`;
      document.body.append(this.dialog);
      this.parts = Object.fromEntries(Array.from(this.dialog.querySelectorAll('[data-evidence]'),
        el => [el.dataset.evidence, el]));
      this.form = this.dialog.querySelector('form');
      this.dialog.querySelector('datalist').replaceChildren(...points.map(point => new Option(point.title, point.id)));
      this.parts.close.addEventListener('click', () => this.close());
      this.parts.capture.addEventListener('click', () => this.capture());
      this.parts.save.addEventListener('click', () => this.save());
      this.parts.event.addEventListener('click', () => {
        const id = this.record.event_id;
        this.close();
        (onEvent || window.openInspectionEvent)(id);
      });
      this.parts.view?.addEventListener('click', () => {
        const record = this.record;
        this.close();
        onView(record);
      });
      this.parts.history.addEventListener('change', () => this.select(this.parts.history.value));
      this.form.addEventListener('submit', event => {
        event.preventDefault();
        this.report();
      });
      this.dialog.addEventListener('cancel', event => {
        event.preventDefault();
        this.close();
      });
    }

    open(capture = false) {
      if (this.dialog.open) return;
      this.dialog.showModal();
      this.showRecord();
      this.message(this.record ? '原图已保存。' : '可选择已保存证据或进行现场抓拍。');
      this.refreshHistory(!capture);
      if (capture) this.capture();
    }

    close() {
      this.operation?.abort();
      this.historyRequest?.abort();
      this.operation = null;
      this.historyRequest = null;
      if (this.dialog.open) this.dialog.close();
      this.parts.image.removeAttribute('src');
    }

    message(text, error = false) {
      this.parts.feedback.textContent = text;
      this.parts.feedback.classList.toggle('inspection-error', error);
    }

    updateControls() {
      const busy = Boolean(this.operation);
      const {fields, capture, save, report, event, history} = this.parts;
      const hasRecord = Boolean(this.record);
      const locked = this.record?.status === 'reported';
      fields.hidden = !hasRecord;
      fields.disabled = busy || locked;
      history.disabled = busy;
      capture.disabled = busy || !this.getCapturePath();
      capture.textContent = hasRecord ? '重新抓拍' : '现场抓拍';
      save.hidden = report.hidden = !hasRecord || locked;
      save.disabled = busy;
      report.disabled = busy || !this.options;
      event.hidden = !locked;
      event.disabled = busy;
    }

    async refreshHistory(syncSelection = false) {
      const request = new AbortController();
      const selected = this.record;
      this.historyRequest?.abort();
      this.historyRequest = request;
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
        const result = await jsonRequest('/api/evidence', signal);
        if (request.signal.aborted) return;
        this.items = result.evidence;
        this.options = {category: result.categories, risk_level: result.risk_levels};
        for (const [key, options] of Object.entries(this.options)) {
          const field = this.form.elements.namedItem(key);
          const value = field.value || this.record?.[key] || '';
          field.replaceChildren(new Option('请选择', ''), ...Object.entries(options).map(
            ([code, label]) => new Option(label, code)
          ));
          field.value = value;
        }
        this.showHistory();
        if (syncSelection && selected && this.record === selected && !this.operation && !selected.event_id) {
          const reported = this.items.find(item => item.evidence_id === selected.evidence_id && item.event_id);
          if (reported) {
            this.record = reported;
            this.showRecord();
            this.message(`证据已上报，事件 ${reported.event_id}。`);
          }
        }
      } catch (error) {
        if (!request.signal.aborted && !this.operation) this.message(`证据列表读取失败：${error.message}。可关闭后重新打开。`, true);
      } finally {
        if (this.historyRequest === request) {
          this.historyRequest = null;
          this.updateControls();
        }
      }
    }

    showHistory() {
      const items = this.items.slice();
      if (this.record && !items.some(item => item.evidence_id === this.record.evidence_id)) items.unshift(this.record);
      this.parts.history.replaceChildren(new Option('选择已保存证据', ''),
        ...items.map(item => new Option(
          `${item.received_at} · ${item.robot_id} · ${item.status === 'reported' ? '已上报' : '待登记'} · ${item.evidence_id.slice(-8)}`,
          item.evidence_id
        )));
      this.parts.history.value = this.record?.evidence_id || '';
    }

    showRecord() {
      const p = this.parts, record = this.record;
      p.preview.hidden = !record;
      if (record) {
        p.image.src = record.image_url;
        p.robot.textContent = record.robot_id;
        p.id.textContent = record.evidence_id;
        p.source.textContent = record.source_type === 'mock_robot' ? 'Mock 测试机器人' : '真实机器人';
        p.image.alt = record.source_type === 'mock_robot' ? 'Mock 测试证据原图' : '机器人抓拍证据原图';
        p.time.textContent = record.received_at;
        for (const field of FIELDS) this.form.elements.namedItem(field).value = record[field] ?? '';
      } else {
        p.image.removeAttribute('src');
        this.form.reset();
      }
      this.showHistory();
      this.updateControls();
    }

    async perform(pending, failure, request, success) {
      if (this.operation) return;
      const operation = new AbortController();
      this.operation = operation;
      this.updateControls();
      this.message(pending);
      try {
        const signal = AbortSignal.any([operation.signal, AbortSignal.timeout(45000)]);
        const result = await request(signal);
        if (!operation.signal.aborted) success(result);
      } catch (error) {
        if (!operation.signal.aborted) {
          const prefix = error.code === 'evidence_image_invalid' ? '事件未创建' : failure;
          this.message(`${prefix}：${error.message}`, true);
        }
      } finally {
        if (this.operation === operation) {
          this.operation = null;
          this.updateControls();
        }
      }
    }

    select(id) {
      if (!id) {
        this.record = null;
        this.showRecord();
        this.message('请选择已保存证据或重新抓拍。');
        return;
      }
      this.perform('正在读取证据…', '读取失败', signal => jsonRequest('/api/evidence/' + id, signal), record => {
        this.record = record;
        this.showRecord();
        this.message(record.event_id ? `证据已上报，事件 ${record.event_id}。` : '原图已保存，可填写登记信息。');
      });
    }

    capture() {
      const path = this.getCapturePath();
      if (!path) return;
      const options = {method: 'POST', headers: {'X-RoadWatch-Capture': '1'}};
      this.perform('正在抓拍…', '抓拍失败', signal => jsonRequest(path, signal, options), record => {
        this.record = record;
        this.showRecord();
        this.message('抓拍成功，原图已保存。');
        this.refreshHistory();
      });
    }

    annotation() {
      return Object.fromEntries(FIELDS.map(field => [field, this.form.elements.namedItem(field).value.trim()]));
    }

    save() {
      if (!this.record || this.record.event_id) return;
      const input = this.annotation();
      const path = '/api/evidence/' + this.record.evidence_id;
      this.perform('正在保存登记信息…', '登记保存失败，已抓拍原图仍保留',
        signal => jsonRequest(path, signal, {method: 'PATCH', data: input}), record => {
          this.record = record;
          this.showRecord();
          this.message('原图和登记信息均已保存。');
        });
    }

    report() {
      if (!this.record || this.record.event_id || !this.form.reportValidity()) return;
      const input = {...this.annotation(), evidence_id: this.record.evidence_id};
      this.perform('正在上报事件…', '上报失败，原图已保存，可重试',
        signal => jsonRequest('/api/events', signal, {method: 'POST', data: input}), ({id, event}) => {
          this.record = {...this.record, ...input, event_id: id, status: 'reported'};
          this.showRecord();
          this.message(`上报成功，事件 ${id} 已进入待研判。`);
          window.receiveInspectionEvent?.(event);
          this.refreshHistory();
        });
    }
  }

  window.InspectionEvidence = InspectionEvidence;
})();
