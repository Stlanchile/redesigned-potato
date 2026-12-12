(() => {
  'use strict';

  const LIMIT = 32 * 1024 * 1024;
  const MIME = {1: 'image/jpeg', 2: 'image/png'};
  const SAMPLE = 'assets/demo-evidence/patrol-jk-launch.jpg';
  const STATES = {
    connecting: '连接中', live: '在线', offline: '离线', stale: '图像过期',
    camera_unavailable: '摄像头暂无有效图像', reconnecting: '重连中',
    waiting: '等待视频帧', disabled: '接入未启用', demo: '模拟演示'
  };
  const STREAM_STATES = {connecting: '连接中', streaming: '已连接', reconnecting: '重连中', disabled: '未启用'};

  // HTTP chunks can divide the header or the payload and can contain many frames.
  class FrameParser {
    constructor(onFrame) {
      this.onFrame = onFrame;
      this.header = new Uint8Array(5);
      this.view = new DataView(this.header.buffer);
      this.data = null;
      this.offset = 0;
    }

    push(chunk) {
      let start = 0;
      while (start < chunk.length) {
        const target = this.data || this.header;
        const count = Math.min(chunk.length - start, target.length - this.offset);
        target.set(chunk.subarray(start, start + count), this.offset);
        this.offset += count;
        start += count;
        if (this.offset !== target.length) continue;
        this.offset = 0;
        if (this.data) {
          const data = this.data;
          this.data = null;
          this.onFrame(MIME[this.kind], data);
          continue;
        }
        this.kind = this.header[0];
        const size = this.view.getUint32(1);
        if (this.kind === 0 && size === 0) continue;
        if (!MIME[this.kind] || size === 0 || size > LIMIT) throw new Error('中台视频帧格式无效');
        this.data = new Uint8Array(size);
      }
    }
  }

  function put(element, value) {
    const text = String(value);
    if (element.textContent !== text) element.textContent = text;
  }

  function readableTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', {hour12: false});
  }

  class RobotCameraStream {
    constructor() {
      this.hasHttp = /^https?:$/.test(location.protocol);
      this.mode = this.hasHttp ? 'live' : 'demo';
      this.explicitMode = !this.hasHttp;
    }

    choose(mode) {
      this.explicitMode = true;
      if (mode !== this.mode) {
        this.mode = mode;
        this.start();
      }
    }

    start() {
      this.stop();
      const session = new AbortController();
      this.session = session;
      this.status = null;
      this.statusError = '';
      this.streamError = '';
      this.endpoint = null;
      this.paint();
      if (this.mode === 'live') this.refresh(session);
    }

    stop() {
      this.session?.abort();
      this.session = null;
      clearTimeout(this.pollTimer);
      this.stopStream();
    }

    stopStream() {
      this.stream?.abort();
      this.stream = null;
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      clearTimeout(this.idleTimer);
      this.clearVideo();
    }

    async refresh(session) {
      try {
        const signal = AbortSignal.any([session.signal, AbortSignal.timeout(3000)]);
        const response = await fetch(this.endpoint ? this.endpoint + '/status' : '/api/robots',
          {signal, cache: 'no-store'});
        if (session.signal.aborted) return;
        if (response.status === 404) {
          this.endpoint = null;
          this.stopStream();
        }
        if (!response.ok) throw new Error(`中台状态接口 HTTP ${response.status}`);
        const result = await response.json();
        if (session.signal.aborted) return;
        const status = this.endpoint ? result : result.robots?.[0];
        if (!status || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(status.id)) {
          throw new Error('中台未提供机器人配置');
        }
        if (!this.explicitMode) {
          this.explicitMode = true;
          if (!status.enabled) {
            this.mode = 'demo';
            this.start();
            return;
          }
        }
        if (status.state !== 'live' || (this.status && status.reconnects !== this.status.reconnects)) {
          this.stopStream();
        }
        this.status = status;
        this.identity = {id: status.id, name: status.name, source: status.source};
        this.statusError = '';
        this.endpoint = '/api/robots/' + encodeURIComponent(status.id);
        if (status.state === 'live' && !this.stream && !this.retryTimer) this.connectStream(session);
      } catch (error) {
        if (session.signal.aborted) return;
        this.stopStream();
        this.status = null;
        this.statusError = error.message;
      }
      this.paint();
      this.pollTimer = setTimeout(() => this.refresh(session), 1000);
    }

    async connectStream(session) {
      const stream = new AbortController();
      this.stream = stream;
      this.streamError = '';
      const parser = new FrameParser((mime, data) => this.receivePicture(mime, data, stream));
      let reader;
      try {
        this.idleTimer = setTimeout(() => stream.abort(new Error('中台视频连接超时')), 5000);
        const response = await fetch(this.endpoint + '/stream', {
          signal: stream.signal, cache: 'no-store'
        });
        if (!response.ok || !response.body) throw new Error(`视频接口不可用（HTTP ${response.status}）`);
        reader = response.body.getReader();
        while (!stream.signal.aborted) {
          clearTimeout(this.idleTimer);
          this.idleTimer = setTimeout(() => stream.abort(new Error('中台视频连接超时')), 5000);
          const {value, done} = await reader.read();
          if (done) throw new Error('中台视频连接已断开');
          if (!stream.signal.aborted) parser.push(value);
        }
      } catch (error) {
        if (this.stream === stream) this.streamError = error.message;
      } finally {
        reader?.releaseLock();
        if (this.stream === stream) {
          this.stopStream();
          this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            if (this.session === session && this.status?.state === 'live') this.connectStream(session);
          }, 1000);
          this.paint();
        }
      }
    }

    receivePicture(mime, data, stream) {
      this.pending = {mime, data, at: performance.now(), stream};
      if (!this.decoding) this.decodePicture();
    }

    async decodePicture() {
      const pending = this.pending;
      this.pending = null;
      const image = new Image();
      const url = URL.createObjectURL(new Blob([pending.data], {type: pending.mime}));
      const decoding = {image, url};
      this.decoding = decoding;
      image.src = url;
      try {
        await image.decode();
        if (this.decoding !== decoding || this.stream !== pending.stream) return;
        const previous = this.picture;
        this.picture = {url, at: pending.at};
        this.streamError = '';
        this.paint();
        if (previous) URL.revokeObjectURL(previous.url);
      } catch {
        if (this.decoding === decoding) {
          URL.revokeObjectURL(url);
          this.streamError = '浏览器无法解码视频帧';
          this.paint();
        }
      } finally {
        if (this.decoding === decoding) {
          this.decoding = null;
          if (this.pending) this.decodePicture();
        }
      }
    }

    clearVideo() {
      clearTimeout(this.expireTimer);
      this.pending = null;
      if (this.decoding) {
        this.decoding.image.removeAttribute('src');
        URL.revokeObjectURL(this.decoding.url);
        this.decoding = null;
      }
      if (this.picture) URL.revokeObjectURL(this.picture.url);
      this.picture = null;
    }

    paint() {
      const demo = this.mode === 'demo', status = this.status;
      const pictureAge = this.picture ? (performance.now() - this.picture.at) / 1000 : null;
      let state = demo ? 'demo' : status?.state || (this.statusError ? 'offline' : 'connecting');
      clearTimeout(this.expireTimer);
      if (state === 'live') {
        if (this.streamError) state = 'reconnecting';
        else if (pictureAge === null) state = 'waiting';
        else if (pictureAge >= status.max_frame_age_s) state = 'stale';
        else this.expireTimer = setTimeout(() => this.paint(), (status.max_frame_age_s - pictureAge) * 1000 + 1);
      }
      const picture = demo ? SAMPLE : state === 'live' ? this.picture.url : null;
      this.onView?.({state, picture, status, identity: this.identity, endpoint: this.endpoint,
        mode: this.mode, statusError: this.statusError, streamError: this.streamError});
    }
  }

  window.RoadWatchRobotCamera = {RobotCameraStream, states: STATES, streamStates: STREAM_STATES};

  class RobotCamera extends RobotCameraStream {
    constructor(points) {
      super();
      this.onView = view => this.renderView(view);
      this.root = document.createElement('section');
      this.root.className = 'panel robot-camera';
      this.root.setAttribute('aria-label', '机器人实时感知');
      this.root.innerHTML = `
        <div class="panel-h robot-camera-head">
          <div><h2>机器人实时感知</h2><div class="subtitle" data-camera="identity">TRON1 · D435i</div></div>
          <div class="seg" role="group" aria-label="机器人画面模式">
            <button type="button" data-camera="live">实时接入</button>
            <button type="button" data-camera="demo">模拟演示</button>
          </div>
        </div>
        <div class="robot-camera-body">
          <div class="robot-camera-view">
            <img data-camera="image" alt="机器人画面" hidden>
            <div class="robot-camera-empty" data-camera="empty">连接中</div>
            <span class="robot-camera-source" data-camera="source"></span>
          </div>
          <div class="robot-camera-details">
            <div class="robot-camera-status">
              <span class="tag" data-camera="state" role="status"></span>
              <div class="robot-camera-actions">
                <button type="button" class="small" data-camera="capture" disabled>现场抓拍</button>
                <button type="button" class="small" data-camera="evidence">证据上报</button>
                <button type="button" class="small" data-camera="reconnect">重新连接</button>
                <button type="button" class="small" data-camera="fullscreen" disabled>全屏预览</button>
              </div>
            </div>
            <dl class="robot-camera-metrics" data-camera="metrics">
              <div><dt>接收 FPS</dt><dd data-camera="fps">—</dd></div>
              <div><dt>编码 / 帧大小</dt><dd data-camera="codec">—</dd></div>
              <div><dt>最近接收</dt><dd data-camera="received">—</dd></div>
              <div><dt>帧龄</dt><dd data-camera="age">—</dd></div>
              <div><dt>机器人 HTTP</dt><dd data-camera="http">—</dd></div>
              <div><dt>ROS 图像</dt><dd data-camera="ros">—</dd></div>
              <div><dt>网关帧</dt><dd data-camera="gateway">—</dd></div>
              <div><dt>视频长连接</dt><dd data-camera="stream">—</dd></div>
            </dl>
            <p class="robot-camera-error" data-camera="error" hidden></p>
            <a data-camera="replay" href="#dispatch/show/fire" hidden>打开吉坑巡检演示回放</a>
          </div>
        </div>`;

      this.dialog = document.createElement('dialog');
      this.dialog.className = 'robot-camera-fullscreen';
      this.dialog.setAttribute('aria-label', '机器人画面全屏预览');
      this.dialog.innerHTML = `
        <div class="robot-camera-fullscreen-bar">
          <span data-camera="label"></span><button type="button" class="small">关闭全屏</button>
        </div>
        <div class="robot-camera-view">
          <img alt="机器人全屏画面" hidden><div class="robot-camera-empty"></div>
        </div>`;
      document.body.append(this.dialog);
      this.fullImage = this.dialog.querySelector('img');
      this.fullEmpty = this.dialog.querySelector('.robot-camera-empty');
      this.fullLabel = this.dialog.querySelector('[data-camera="label"]');
      this.parts = Object.fromEntries(
        Array.from(this.root.querySelectorAll('[data-camera]'), el => [el.dataset.camera, el])
      );
      this.evidence = new window.InspectionEvidence(points, () =>
        this.mode === 'live' && this.status?.enabled && this.endpoint ? this.endpoint + '/capture' : null);
      this.parts.capture.addEventListener('click', () => {
        if (!window.captureMissionTarget?.()) this.evidence.open(true);
      });
      this.parts.evidence.addEventListener('click', () => this.evidence.open());

      this.parts.live.disabled = !this.hasHttp;
      this.parts.live.addEventListener('click', () => this.choose('live'));
      this.parts.demo.addEventListener('click', () => this.choose('demo'));
      this.parts.reconnect.addEventListener('click', () => this.start());
      this.parts.fullscreen.addEventListener('click', () => this.enterFullscreen());
      this.dialog.querySelector('button').addEventListener('click', () => this.dialog.close());
      this.dialog.addEventListener('close', () => {
        this.setPicture(this.fullImage, null);
        if (document.fullscreenElement === this.dialog) document.exitFullscreen().catch(() => {});
      });
      window.addEventListener('pagehide', () => this.stop());
      window.addEventListener('pageshow', () => {
        if (this.root.isConnected && !this.session) this.start();
      });
    }

    mount(slot) {
      if (!slot) {
        if (this.root.isConnected || this.session) this.stop();
        this.root.remove();
        return;
      }
      if (this.root.parentNode !== slot) slot.append(this.root);
      if (!this.session) this.start();
    }

    stop() {
      super.stop();
      this.setPicture(this.parts.image, null);
      this.setPicture(this.fullImage, null);
      this.evidence.close();
      if (this.dialog.open) this.dialog.close();
    }

    setPicture(img, src) {
      if (src && img.getAttribute('src') !== src) img.src = src;
      if (!src && img.hasAttribute('src')) img.removeAttribute('src');
      img.hidden = !src;
    }

    enterFullscreen() {
      this.dialog.showModal();
      this.paint();
      if (this.dialog.requestFullscreen) this.dialog.requestFullscreen().catch(() => {});
    }

    renderView({state, picture, status, identity, mode}) {
      const p = this.parts;
      const demo = mode === 'demo';
      this.setPicture(p.image, picture);
      const mock = identity?.source === 'mock';
      p.image.alt = demo ? '吉坑巡检演练照片' : mock ? 'Mock 测试视频帧' : 'TRON1 D435i 实时画面';
      p.empty.hidden = !!picture;
      put(p.empty, STATES[state]);
      put(p.source, demo ? '演示图像' : mock ? 'Mock 测试流' : 'TRON1 摄像头');
      put(p.identity, identity && !demo ? `${identity.name} · ${identity.id} · D435i` : 'TRON1 · D435i');
      put(p.state, STATES[state]);
      p.state.dataset.tone = state;
      p.capture.hidden = demo;
      p.capture.disabled = !status?.enabled;
      p.evidence.hidden = !this.hasHttp;
      if (this.evidence.dialog.open) this.evidence.updateControls();
      p.reconnect.hidden = demo;
      p.fullscreen.disabled = !picture;
      p.metrics.hidden = demo;
      p.replay.hidden = !demo;
      for (const mode of ['live', 'demo']) {
        p[mode].classList.toggle('active', mode === this.mode);
        p[mode].setAttribute('aria-pressed', String(mode === this.mode));
      }
      put(p.fps, status ? status.fps.toFixed(1) : '—');
      put(p.codec, status?.codec ? `${status.codec.toUpperCase()} / ${status.frame_bytes.toLocaleString('zh-CN')} B` : '—');
      put(p.received, readableTime(status?.received_at));
      put(p.age, status?.age_s == null ? '—' : `${status.age_s.toFixed(1)} 秒`);
      put(p.http, status?.http_reachable == null ? '—' : status.http_reachable ? '可达' : '不可达');
      put(p.ros, status?.camera_fresh == null ? '—' : status.camera_fresh ? '有效' : '无有效图像');
      put(p.gateway, !status?.received_at ? '未收到' : status.gateway_frame_fresh ? '新鲜' : '已过期');
      const retry = status?.retry_in_s == null ? '' : ` · ${status.retry_in_s.toFixed(1)} 秒后重试`;
      put(p.stream, status ? (STREAM_STATES[status.stream_state] || '—') + retry : '—');
      const error = demo ? '' : [this.statusError || status?.status_error, status?.stream_error,
        status?.source_status?.last_error, this.streamError].filter(Boolean).join(' · ');
      p.error.hidden = !error;
      put(p.error, error);
      if (this.dialog.open) {
        this.setPicture(this.fullImage, picture);
        this.fullImage.alt = p.image.alt;
        this.fullEmpty.hidden = !!picture;
        put(this.fullEmpty, STATES[state]);
        put(this.fullLabel, `${p.identity.textContent} · ${p.source.textContent} · ${STATES[state]}`);
      }
    }
  }

  let camera;
  window.mountRobotCamera = (slot, points) => {
    if (slot && !camera) camera = new RobotCamera(points);
    camera?.mount(slot);
  };
})();
