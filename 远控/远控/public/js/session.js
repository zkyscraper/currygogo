'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const el = {
    app: $('sessionApp'),
    stage: $('stage'),
    canvas: $('screen'),
    ctx: null,
    cursor: $('remoteCursor'),
    overlay: $('overlay'),
    overlaySpinner: $('overlaySpinner'),
    overlayIcon: $('overlayIcon'),
    overlayTitle: $('overlayTitle'),
    overlayText: $('overlayText'),
    overlayActions: $('overlayActions'),
    presence: $('presence'),
    deviceName: $('deviceName'),
    deviceMeta: $('deviceMeta'),
    sessionTimer: $('sessionTimer'),
    metricLatency: $('metricLatency'),
    metricFps: $('metricFps'),
    metricRate: $('metricRate'),
    qualityPreset: $('qualityPreset'),
    monitorSelect: $('monitorSelect'),
    clipboardBtn: $('clipboardBtn'),
    filesBtn: $('filesBtn'),
    fullscreenBtn: $('fullscreenBtn'),
    disconnectBtn: $('disconnectBtn'),
    sidePanel: $('sidePanel'),
    panelClose: $('panelClose'),
    panelTabs: Array.from(document.querySelectorAll('.panel-tab')),
    panelViews: Array.from(document.querySelectorAll('.panel-view')),
    refreshFiles: $('refreshFiles'),
    sharedRoot: $('sharedRoot'),
    breadcrumb: $('breadcrumb'),
    dropzone: $('dropzone'),
    chooseFiles: $('chooseFiles'),
    fileInput: $('fileInput'),
    fileList: $('fileList'),
    transfers: $('transfers'),
    clipboardText: $('clipboardText'),
    sendClipboard: $('sendClipboard'),
    readLocalClipboard: $('readLocalClipboard'),
    autoClipboard: $('autoClipboard'),
    textInput: $('textInput'),
    sendText: $('sendText'),
    infoSession: $('infoSession'),
    infoDevice: $('infoDevice'),
    infoServer: $('infoServer'),
    infoSecure: $('infoSecure'),
    infoResolution: $('infoResolution'),
    infoTiming: $('infoTiming'),
    infoTraffic: $('infoTraffic'),
    infoRoot: $('infoRoot'),
    resolutionLabel: $('resolutionLabel'),
    qualityLabel: $('qualityLabel'),
    connectionState: $('connectionState'),
    connectionLabel: $('connectionLabel'),
    controlStatus: $('controlStatus'),
    controlStatusText: $('controlStatusText'),
    keyboardBadge: $('keyboardBadge'),
    clickCapture: $('clickCapture'),
    stageToast: $('stageToast'),
    disconnectModal: $('disconnectModal'),
    cancelDisconnect: $('cancelDisconnect'),
    confirmDisconnect: $('confirmDisconnect'),
    toast: $('toast'),
    toastText: $('toastText'),
  };

  el.ctx = el.canvas.getContext('2d', { alpha: false });

  const PENDING_KEY = 'yaoyang.pending.v1';
  const RESUME_KEY = 'yaoyang.resume.v1';
  const PRESETS = {
    hd: { fps: 20, quality: 80, scale: 1, label: '高清画质' },
    balanced: { fps: 15, quality: 66, scale: 0.85, label: '均衡画质' },
    smooth: { fps: 12, quality: 58, scale: 0.72, label: '流畅画质' },
    saver: { fps: 8, quality: 45, scale: 0.5, label: '省流画质' },
  };
  const EXTENDED_KEYS = new Set([
    33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91, 92, 93, 144, 145, 19, 44, 111,
  ]);
  const CHUNK_SIZE = 64 * 1024;
  const MAX_UPLOAD = 4 * 1024 * 1024 * 1024;

  const state = {
    ws: null,
    ticket: null,
    resumeToken: null,
    sessionId: null,
    device: null,
    authorized: false,
    manualClose: false,
    ended: false,
    agentOffline: false,
    hasFrame: false,
    reconnectAttempts: 0,
    reconnectTimer: null,
    preset: 'balanced',
    monitorIndex: 0,
    monitors: [],
    remoteW: 0,
    remoteH: 0,
    displayScale: 1,
    framePending: null,
    decoding: false,
    frames: 0,
    bytes: 0,
    totalBytes: 0,
    lastStatAt: performance.now(),
    lastFrameAt: 0,
    latency: null,
    pingTimer: null,
    statTimer: null,
    timer: null,
    startedAt: 0,
    pressedKeys: new Set(),
    mouseDown: false,
    mouseButton: 0,
    currentPath: '',
    fileRequestId: 0,
    fileRequestPending: false,
    filesDirty: false,
    filesLoaded: false,
    uploadQueue: [],
    activeUpload: null,
    uploads: new Map(),
    downloads: new Map(),
    transferSeq: 0,
    panel: null,
    stageToastTimer: null,
    lastMoveSent: 0,
    pendingMove: null,
    moveRaf: 0,
    wheelAccum: 0,
    wheelLock: 0,
    noPongWarned: false,
    resumeStored: false,
  };

  try {
    el.canvas.width = 16;
    el.canvas.height = 9;
  } catch (_) {}

  function send(payload) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
    try {
      state.ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  function showToast(message, type = 'info') {
    el.toastText.textContent = message;
    el.toast.className = `toast show ${type}`;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      el.toast.className = 'toast';
    }, 3800);
  }

  function showStageToast(message, duration = 2200) {
    el.stageToast.textContent = message;
    el.stageToast.classList.add('show');
    clearTimeout(state.stageToastTimer);
    state.stageToastTimer = setTimeout(() => el.stageToast.classList.remove('show'), duration);
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function formatId(id) {
    const s = String(id || '');
    return s.length === 9 ? `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6)}` : s;
  }

  function setPresence(kind, label) {
    el.presence.className = `presence ${kind}`;
    el.connectionState.className = `connection-state ${kind}`;
    el.connectionLabel.textContent = label;
  }

  function setControlStatus(kind, label) {
    el.controlStatus.className = `control-status ${kind}`;
    el.controlStatusText.textContent = label;
  }

  function setOverlay({ title, text, spinner = true, icon = false, danger = false, actions = [] }) {
    el.overlay.classList.remove('hidden');
    el.overlayTitle.textContent = title;
    el.overlayText.textContent = text || '';
    el.overlaySpinner.hidden = !spinner;
    el.overlayIcon.hidden = !icon;
    el.overlayIcon.classList.toggle('danger', danger);
    el.overlayActions.replaceChildren();
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn ${action.primary ? 'btn-primary' : 'btn-ghost'}`;
      btn.textContent = action.label;
      btn.addEventListener('click', action.onClick);
      el.overlayActions.append(btn);
    }
  }

  function hideOverlay() {
    el.overlay.classList.add('hidden');
  }

  function fatal(title, text, detail) {
    state.ended = true;
    stopTimers();
    setPresence('offline', '会话已结束');
    setControlStatus('offline', '已断开');
    setOverlay({
      title,
      text: detail ? `${text}（${detail}）` : text,
      spinner: false,
      icon: true,
      danger: true,
      actions: [
        { label: '返回首页', primary: true, onClick: () => window.location.assign('/') },
        { label: '重新加载', onClick: () => window.location.reload() },
      ],
    });
    releaseKeyboard();
    el.cursor.classList.remove('visible');
  }

  function stopTimers() {
    clearInterval(state.pingTimer);
    clearInterval(state.statTimer);
    clearInterval(state.timer);
    state.pingTimer = null;
    state.statTimer = null;
    state.timer = null;
    clearTimeout(state.reconnectTimer);
  }

  /* ---------------- 连接 ---------------- */
  function readBootstrap() {
    let pending = null;
    let resume = null;
    try {
      pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
    } catch (_) {}
    try {
      resume = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null');
    } catch (_) {}

    if (pending && pending.ticket && Date.now() - (pending.createdAt || 0) < 120000) {
      sessionStorage.removeItem(PENDING_KEY);
      state.ticket = pending.ticket;
      state.device = pending.device || null;
      return true;
    }
    sessionStorage.removeItem(PENDING_KEY);

    if (resume && resume.resumeToken) {
      state.resumeToken = resume.resumeToken;
      state.device = resume.device || null;
      return true;
    }
    return false;
  }

  function connect() {
    if (state.ended || state.manualClose) return;
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${scheme}://${window.location.host}/ws/viewer`);
    ws.binaryType = 'arraybuffer';
    state.ws = ws;
    state.authorized = false;

    ws.addEventListener('open', () => {
      if (state.ticket) {
        ws.send(JSON.stringify({ type: 'auth', ticket: state.ticket }));
        state.ticket = null;
      } else if (state.resumeToken) {
        ws.send(JSON.stringify({ type: 'auth', resumeToken: state.resumeToken }));
      } else {
        fatal('无法建立会话', '缺少连接凭据，请从首页重新连接。');
      }
    });

    ws.addEventListener('message', (event) => {
      if (typeof event.data === 'string') {
        handleMessage(event.data);
      } else {
        handleBinary(event.data);
      }
    });

    ws.addEventListener('close', (event) => {
      const wasAuthorized = state.authorized;
      state.authorized = false;
      releaseKeyboard();
      el.cursor.classList.remove('visible');
      if (state.manualClose || state.ended) return;
      if (wasAuthorized && state.resumeToken && state.reconnectAttempts < 5) {
        scheduleReconnect();
      } else if (!state.ended) {
        fatal('连接已断开', '与控制服务器的连接中断。', `code ${event.code}`);
      }
    });

    ws.addEventListener('error', () => {
      // close 事件会统一处理
    });
  }

  function scheduleReconnect() {
    state.reconnectAttempts += 1;
    const attempt = state.reconnectAttempts;
    stopTimers();
    setPresence('connecting', '正在重连');
    setControlStatus('waiting', '正在重连');
    setOverlay({
      title: '连接中断，正在恢复',
      text: `正在第 ${attempt} 次尝试恢复会话，请稍候…`,
      spinner: true,
    });
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = setTimeout(() => {
      if (state.manualClose || state.ended) return;
      connect();
    }, Math.min(6000, 900 * attempt));
  }

  function applyDevice(device) {
    if (!device) return;
    state.device = device;
    el.deviceName.textContent = device.name || 'Windows 设备';
    const parts = [];
    if (device.os) {
      if (/Windows/i.test(device.os)) parts.push('Windows');
      else parts.push(device.os);
    }
    if (device.id) parts.push(`设备号 ${formatId(device.id)}`);
    el.deviceMeta.textContent = parts.join(' · ') || '远程设备';
    el.infoDevice.textContent = formatId(device.id);
    document.title = `${device.name || '远程会话'} · 曜阳远控`;
  }

  function onAuthorized(msg) {
    state.authorized = true;
    state.agentOffline = false;
    state.reconnectAttempts = 0;
    state.sessionId = msg.sessionId;
    state.resumeToken = msg.resumeToken;
    state.hasFrame = false;
    state.startedAt = Date.now();
    applyDevice(msg.device);
    try {
      sessionStorage.setItem(
        RESUME_KEY,
        JSON.stringify({ resumeToken: msg.resumeToken, device: msg.device, savedAt: Date.now() })
      );
    } catch (_) {}

    el.infoSession.textContent = msg.sessionId ? msg.sessionId.slice(0, 12) : '--';
    el.infoServer.textContent = window.location.host;
    el.infoSecure.textContent =
      window.location.protocol === 'https:' ? 'WSS · TLS 加密' : 'WS · 局域网未加密';
    setPresence('connecting', '正在连接');
    setControlStatus('waiting', '等待画面');
    setOverlay({
      title: '正在等待主机端画面',
      text: '会话已建立，正在请求第一帧…',
      spinner: true,
    });
    startTimers();
    sendPreset();
    if (state.monitors.length) sendMonitor(state.monitorIndex);
    send({ type: 'keyframe' });
    setTimeout(() => send({ type: 'ping', t: Date.now() }), 400);
  }

  function startTimers() {
    stopTimers();
    state.startedAt = Date.now();
    el.sessionTimer.textContent = '00:00';
    state.lastStatAt = performance.now();
    state.frames = 0;
    state.bytes = 0;

    state.timer = setInterval(() => {
      el.sessionTimer.textContent = formatDuration(Date.now() - state.startedAt);
    }, 1000);

    state.statTimer = setInterval(() => {
      const now = performance.now();
      const dt = Math.max(0.2, (now - state.lastStatAt) / 1000);
      const fps = state.frames / dt;
      const mbps = (state.bytes * 8) / dt / 1e6;
      state.frames = 0;
      state.bytes = 0;
      state.lastStatAt = now;
      el.metricFps.textContent = String(Math.round(fps));
      el.metricRate.textContent = mbps >= 10 ? mbps.toFixed(1) : mbps.toFixed(2);
      el.infoTraffic.textContent = formatBytes(state.totalBytes);
      if (state.hasFrame && !state.agentOffline) {
        const latency = state.latency || 0;
        if (latency > 0) {
          setPresence(latency > 220 ? 'connecting' : 'online', latency > 220 ? '网络较慢' : '已连接');
        }
      }
    }, 1000);

    state.pingTimer = setInterval(() => {
      if (!state.authorized || state.agentOffline) return;
      send({ type: 'ping', t: Date.now() });
    }, 2500);
  }

  /* ---------------- 消息 ---------------- */
  function handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'auth-ok':
        onAuthorized(msg);
        break;

      case 'auth-error': {
        const code = msg.code;
        let title = '无法建立会话';
        let text = msg.message || '服务器拒绝了连接。';
        if (code === 'offline') {
          title = '主机端当前离线';
          text = '请确认被控电脑上正在运行主机端，然后重新连接。';
        } else if (code === 'busy') {
          title = '设备正在被控制';
          text = '同一台设备同时只允许一个控制端。请稍后再试。';
        } else if (code === 'ticket-expired' || code === 'ticket-invalid') {
          title = '连接凭据已失效';
          text = '请返回首页，重新输入设备号和密码。';
        } else if (code === 'resume-invalid') {
          title = '恢复凭据已失效';
          text = '请返回首页重新连接。';
        }
        fatal(title, text);
        break;
      }

      case 'agent-offline':
        state.agentOffline = true;
        setPresence('offline', '主机端离线');
        setControlStatus('offline', '等待主机端');
        el.cursor.classList.remove('visible');
        el.clickCapture.hidden = true;
        el.stageToast.classList.remove('show');
        releaseKeyboard();
        setOverlay({
          title: '主机端连接中断',
          text: msg.message || '正在等待主机端自动重连，最多等待 60 秒…',
          spinner: true,
        });
        break;

      case 'agent-online':
        state.agentOffline = false;
        state.hasFrame = false;
        setPresence('connecting', '正在恢复');
        setControlStatus('waiting', '正在恢复画面');
        setOverlay({ title: '主机端已重新连接', text: '正在恢复画面与输入通道…', spinner: true });
        sendPreset();
        send({ type: 'keyframe' });
        break;

      case 'session-end':
        fatal('会话已结束', reasonText(msg.reason));
        break;

      case 'notice':
        showToast(msg.message || '服务器提示');
        break;

      case 'monitors':
        handleMonitors(msg);
        break;

      case 'stats':
        handleStats(msg);
        break;

      case 'clipboard':
        handleRemoteClipboard(msg.text || '');
        break;

      case 'pong':
        handlePong(msg);
        break;

      case 'file-list-result':
        handleFileList(msg);
        break;

      case 'file-accept':
        handleFileAccept(msg);
        break;

      case 'file-begin':
        handleFileBegin(msg);
        break;

      case 'file-end':
        handleFileEnd(msg);
        break;

      case 'file-saved':
        handleFileSaved(msg);
        break;

      case 'file-error':
        handleFileError(msg);
        break;

      default:
        break;
    }
  }

  function reasonText(reason) {
    switch (reason) {
      case 'viewer-left':
        return '控制端主动结束了会话。';
      case 'agent-timeout':
        return '主机端在 60 秒内没有恢复连接。';
      case 'agent-disconnected':
        return '主机端已离线。';
      case 'server-shutdown':
        return '服务器已关闭。';
      case 'replaced':
        return '会话被新的连接取代。';
      default:
        return '连接已关闭。';
    }
  }

  function handleMonitors(msg) {
    const list = Array.isArray(msg.monitors) ? msg.monitors : [];
    state.monitors = list;
    if (!list.length) return;
    const active = Number.isInteger(msg.active) ? msg.active : state.monitorIndex;
    el.monitorSelect.replaceChildren();
    list.forEach((monitor, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = `${index + 1}/${list.length}`;
      option.title = `${monitor.name || '显示器'} · ${monitor.width}×${monitor.height}`;
      el.monitorSelect.append(option);
    });
    if (active >= 0 && active < list.length) {
      state.monitorIndex = active;
      el.monitorSelect.value = String(active);
    }
    el.monitorSelect.title = `${list.length} 台显示器`;
  }

  function handleStats(msg) {
    if (Number.isFinite(msg.width) && Number.isFinite(msg.height)) {
      const text = `${msg.width}×${msg.height}`;
      el.resolutionLabel.textContent = text;
      el.infoResolution.textContent = text;
    }
    if (Number.isFinite(msg.captureMs) || Number.isFinite(msg.encodeMs)) {
      el.infoTiming.textContent = `${Number(msg.captureMs || 0).toFixed(1)} / ${Number(
        msg.encodeMs || 0
      ).toFixed(1)} ms`;
    }
    if (Number.isFinite(msg.scale)) {
      const preset = PRESETS[state.preset];
      el.qualityLabel.textContent = `${preset ? preset.label : '自定义'} · ${Math.round(msg.scale)}%`;
    }
  }

  function handlePong(msg) {
    const sent = Number(msg.t);
    if (!sent) return;
    const rtt = Math.max(0, Date.now() - sent);
    state.latency = rtt;
    state.noPongWarned = false;
    el.metricLatency.textContent = String(Math.round(rtt));
    if (!state.agentOffline) {
      setPresence(rtt > 220 ? 'connecting' : 'online', rtt > 220 ? '网络较慢' : '已连接');
    }
  }

  /* ---------------- 画面 ---------------- */
  function handleBinary(buffer) {
    const view = new DataView(buffer);
    if (view.byteLength < 4) return;
    const magicA = view.getUint8(0);
    const magicB = view.getUint8(1);

    if (magicA === 0x53 && magicB === 0x52) {
      if (view.byteLength < 20) return;
      const width = view.getUint16(4);
      const height = view.getUint16(6);
      const jpegLength = view.getUint32(16);
      if (width < 2 || height < 2 || 20 + jpegLength > view.byteLength) return;
      state.bytes += view.byteLength;
      state.totalBytes += view.byteLength;
      state.lastFrameAt = performance.now();
      state.framePending = new Uint8Array(buffer, 20, jpegLength);
      if (!state.decoding) decodeFrame();
      return;
    }

    if (magicA === 0x53 && magicB === 0x46) {
      handleFileChunk(view, buffer);
    }
  }

  async function decodeFrame() {
    if (!state.framePending || state.decoding) return;
    state.decoding = true;
    const jpeg = state.framePending;
    state.framePending = null;
    try {
      let bitmap;
      if (typeof createImageBitmap === 'function') {
        bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
      } else {
        bitmap = await loadImageBitmap(jpeg);
      }
      if (el.canvas.width !== bitmap.width || el.canvas.height !== bitmap.height) {
        el.canvas.width = bitmap.width;
        el.canvas.height = bitmap.height;
        state.remoteW = bitmap.width;
        state.remoteH = bitmap.height;
        layoutCanvas();
      }
      const frameWidth = bitmap.width;
      const frameHeight = bitmap.height;
      el.ctx.drawImage(bitmap, 0, 0);
      if (bitmap.close) bitmap.close();
      onFrameRendered(frameWidth, frameHeight);
    } catch (_) {
      // 单帧解码失败不打断会话
    } finally {
      state.decoding = false;
      if (state.framePending) decodeFrame();
    }
  }

  function loadImageBitmap(jpeg) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([jpeg], { type: 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        if (typeof createImageBitmap === 'function') {
          createImageBitmap(image).then(resolve).catch(reject);
        } else {
          resolve(image);
        }
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('image decode failed'));
      };
      image.src = url;
    });
  }

  function onFrameRendered(width, height) {
    const first = !state.hasFrame;
    state.hasFrame = true;
    state.agentOffline = false;
    state.frames += 1;
    if (first) {
      hideOverlay();
      setPresence('online', '已连接');
      setControlStatus('live', '画面实时');
      showStageToast('画面已连接，点击画面开始控制', 3200);
      if (document.activeElement !== el.canvas) {
        el.clickCapture.hidden = false;
      }
      setTimeout(() => send({ type: 'ping', t: Date.now() }), 300);
    }
    el.infoResolution.textContent = `${width}×${height}`;
    el.resolutionLabel.textContent = `${width}×${height}`;
  }

  function layoutCanvas() {
    if (!state.remoteW || !state.remoteH) return;
    const rect = el.stage.getBoundingClientRect();
    const compact = window.innerWidth < 720;
    const padding = compact ? 8 : 18;
    const availableW = Math.max(50, rect.width - padding * 2);
    const availableH = Math.max(50, rect.height - padding * 2);
    const scale = Math.min(availableW / state.remoteW, availableH / state.remoteH);
    state.displayScale = scale;
    el.canvas.style.width = `${Math.max(1, Math.floor(state.remoteW * scale))}px`;
    el.canvas.style.height = `${Math.max(1, Math.floor(state.remoteH * scale))}px`;
    el.canvas.style.maxWidth = 'none';
    el.canvas.style.maxHeight = 'none';
  }

  function resizeCanvasToStage() {
    layoutCanvas();
  }

  /* ---------------- 输入 ---------------- */
  function canvasPoint(event) {
    const rect = el.canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * state.remoteW;
    const y = ((event.clientY - rect.top) / rect.height) * state.remoteH;
    return {
      x: Math.max(0, Math.min(state.remoteW - 1, Math.round(x))),
      y: Math.max(0, Math.min(state.remoteH - 1, Math.round(y))),
      localX: event.clientX - el.stage.getBoundingClientRect().left,
      localY: event.clientY - el.stage.getBoundingClientRect().top,
    };
  }

  function updateCursor(event) {
    const point = canvasPoint(event);
    el.cursor.style.transform = `translate3d(${point.localX}px, ${point.localY}px, 0)`;
    el.cursor.classList.add('visible');
  }

  function canControl() {
    return state.authorized && !state.agentOffline && state.hasFrame && !state.ended;
  }

  function queueMove(event) {
    if (!canControl()) return;
    updateCursor(event);
    state.pendingMove = canvasPoint(event);
    if (state.moveRaf) return;
    state.moveRaf = requestAnimationFrame(() => {
      state.moveRaf = 0;
      const point = state.pendingMove;
      if (!point || !canControl()) return;
      send({ type: 'input', a: 'm', x: point.x, y: point.y });
      state.lastMoveSent = performance.now();
    });
  }

  el.canvas.addEventListener('pointermove', (event) => {
    queueMove(event);
  });

  el.canvas.addEventListener('pointerenter', (event) => {
    if (canControl()) updateCursor(event);
  });

  el.canvas.addEventListener('pointerleave', () => {
    if (!state.mouseDown) el.cursor.classList.remove('visible');
  });

  el.canvas.addEventListener('pointerdown', (event) => {
    if (!canControl()) return;
    event.preventDefault();
    el.canvas.focus({ preventScroll: true });
    if (!state.hasFrame) return;
    updateCursor(event);
    const point = canvasPoint(event);
    state.mouseDown = true;
    state.mouseButton = event.button;
    el.cursor.classList.add('pressed');
    try {
      el.canvas.setPointerCapture(event.pointerId);
    } catch (_) {}
    send({ type: 'input', a: 'm', x: point.x, y: point.y });
    send({ type: 'input', a: 'd', b: event.button, x: point.x, y: point.y });
  });

  function endPointer(event) {
    if (!state.mouseDown) return;
    state.mouseDown = false;
    el.cursor.classList.remove('pressed');
    const point = state.remoteW ? canvasPoint(event) : { x: 0, y: 0 };
    send({ type: 'input', a: 'u', b: state.mouseButton, x: point.x, y: point.y });
    try {
      if (el.canvas.hasPointerCapture(event.pointerId)) {
        el.canvas.releasePointerCapture(event.pointerId);
      }
    } catch (_) {}
  }

  el.canvas.addEventListener('pointerup', endPointer);
  el.canvas.addEventListener('pointercancel', endPointer);

  el.canvas.addEventListener('wheel', (event) => {
    if (!canControl()) return;
    event.preventDefault();
    const now = performance.now();
    state.wheelAccum += event.deltaY;
    if (now - state.wheelLock < 28) return;
    const notches = Math.trunc(-state.wheelAccum / 100);
    if (!notches) return;
    state.wheelAccum = 0;
    state.wheelLock = now;
    const clamped = Math.max(-6, Math.min(6, notches));
    send({ type: 'input', a: 'w', d: clamped });
  }, { passive: false });

  el.canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  el.canvas.addEventListener('focus', () => {
    el.canvas.classList.add('capture');
    el.keyboardBadge.hidden = false;
    el.clickCapture.hidden = true;
    if (state.hasFrame) showStageToast('键盘已捕获，按 Esc 释放', 1800);
  });

  el.canvas.addEventListener('blur', () => {
    releaseKeyboard();
    el.canvas.classList.remove('capture');
    el.keyboardBadge.hidden = true;
    if (state.hasFrame && !state.ended && !state.agentOffline) {
      el.clickCapture.hidden = false;
    }
  });

  function releaseKeyboard() {
    if (state.pressedKeys.size && state.authorized) {
      for (const vk of state.pressedKeys) {
        send({ type: 'key', vk, down: false, ext: EXTENDED_KEYS.has(vk) });
      }
    }
    state.pressedKeys.clear();
    el.keyboardBadge.hidden = true;
    el.canvas.classList.remove('capture');
  }

  el.canvas.addEventListener('keydown', (event) => {
    if (!canControl()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      el.canvas.blur();
      return;
    }
    if (event.key === 'F11') {
      event.preventDefault();
      toggleFullscreen();
      return;
    }
    if (event.ctrlKey && event.altKey && event.key === 'Delete') {
      event.preventDefault();
      showToast('Ctrl + Alt + Delete 由系统安全桌面保护，浏览器无法发送', 'error');
      return;
    }

    const vk = event.keyCode || event.which;
    if (!vk || vk < 1 || vk > 255) return;
    event.preventDefault();
    event.stopPropagation();

    const ext = EXTENDED_KEYS.has(vk) || /^(Arrow|Insert|Delete|Home|End|Page|NumpadDivide)/.test(event.code);
    if (!event.repeat) state.pressedKeys.add(vk);
    send({ type: 'key', vk, down: true, ext });
  });

  el.canvas.addEventListener('keyup', (event) => {
    const vk = event.keyCode || event.which;
    if (!vk) return;
    event.preventDefault();
    event.stopPropagation();
    if (state.pressedKeys.has(vk)) {
      state.pressedKeys.delete(vk);
      send({ type: 'key', vk, down: false, ext: EXTENDED_KEYS.has(vk) });
    }
  });

  el.keyboardBadge.addEventListener('pointerdown', (event) => {
    event.preventDefault();
  });

  el.keyboardBadge.addEventListener('click', () => {
    if (!canControl()) return;
    send({ type: 'key', vk: 27, down: true, ext: false });
    send({ type: 'key', vk: 27, down: false, ext: false });
    showStageToast('已发送 Esc 键到远端', 1400);
    el.canvas.focus({ preventScroll: true });
  });

  el.clickCapture.addEventListener('click', () => {
    el.canvas.focus({ preventScroll: true });
    el.clickCapture.hidden = true;
  });

  window.addEventListener('blur', () => {
    if (state.mouseDown) {
      state.mouseDown = false;
      send({ type: 'input', a: 'u', b: state.mouseButton, x: 0, y: 0 });
    }
    releaseKeyboard();
  });

  /* ---------------- 画质与显示器 ---------------- */
  function sendPreset() {
    const preset = PRESETS[state.preset] || PRESETS.balanced;
    send({ type: 'quality', fps: preset.fps, quality: preset.quality, scale: preset.scale });
    el.qualityLabel.textContent = preset.label;
  }

  el.qualityPreset.addEventListener('change', () => {
    state.preset = el.qualityPreset.value;
    sendPreset();
    send({ type: 'keyframe' });
    showStageToast(`已切换到${PRESETS[state.preset].label}`, 1600);
  });

  function sendMonitor(index) {
    state.monitorIndex = index;
    send({ type: 'monitor', index });
    send({ type: 'keyframe' });
  }

  el.monitorSelect.addEventListener('change', () => {
    const index = Number(el.monitorSelect.value) || 0;
    sendMonitor(index);
    setControlStatus('waiting', '正在切换显示器');
    showStageToast(`正在切换到显示器 ${index + 1}…`, 1800);
  });

  /* ---------------- 剪贴板 ---------------- */
  function handleRemoteClipboard(text) {
    el.clipboardText.value = text;
    if (el.autoClipboard.checked && navigator.clipboard && document.hasFocus()) {
      navigator.clipboard.writeText(text).catch(() => {
        showToast('浏览器阻止了剪贴板写入，请手动复制', 'error');
        el.autoClipboard.checked = false;
      });
    }
    if (state.panel !== 'clipboard') {
      showStageToast('远端剪贴板已同步', 1600);
    }
  }

  el.sendClipboard.addEventListener('click', () => {
    const text = el.clipboardText.value;
    if (!text) {
      showToast('剪贴板内容为空');
      return;
    }
    if (text.length > 200000) {
      showToast('文本过长，最多 200,000 字符', 'error');
      return;
    }
    if (send({ type: 'clipboard', text })) showToast('已发送到远端剪贴板', 'success');
  });

  el.readLocalClipboard.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      el.clipboardText.value = text;
      if (text) {
        send({ type: 'clipboard', text });
        showToast('已读取并发送本机剪贴板', 'success');
      } else {
        showToast('本机剪贴板为空');
      }
    } catch (_) {
      showToast('浏览器未授权读取剪贴板，请手动粘贴', 'error');
    }
  });

  el.autoClipboard.addEventListener('change', () => {
    if (!el.autoClipboard.checked) return;
    if (!navigator.clipboard) {
      el.autoClipboard.checked = false;
      showToast('当前页面不是安全上下文，无法自动写入剪贴板', 'error');
      return;
    }
    showToast('已开启自动同步；首次写入时浏览器可能请求授权', 'success');
  });

  el.sendText.addEventListener('click', () => {
    const text = el.textInput.value;
    if (!text) {
      showToast('请输入要发送的文字');
      return;
    }
    if (send({ type: 'text', text })) {
      showToast(`已向远端输入 ${text.length} 个字符`, 'success');
    }
  });

  /* ---------------- 文件 ---------------- */
  function normalizePath(value) {
    return String(value || '')
      .replace(/\\/g, '/')
      .split('/')
      .filter((part) => part && part !== '.' && part !== '..')
      .join('/');
  }

  function joinPath(base, name) {
    return normalizePath(`${base || ''}/${name || ''}`);
  }

  function requestFileList(path) {
    state.currentPath = normalizePath(path);
    state.fileRequestPending = true;
    const requestId = String(++state.fileRequestId);
    state.currentRequestId = requestId;
    el.fileList.replaceChildren();
    const loading = document.createElement('div');
    loading.className = 'file-loading';
    loading.innerHTML = '<span class="spinner"></span> 正在读取共享文件夹…';
    el.fileList.append(loading);
    if (!send({ type: 'file-list', requestId, path: state.currentPath })) {
      showToast('连接不可用，无法读取文件列表', 'error');
    }
  }

  function handleFileList(msg) {
    if (String(msg.requestId) !== String(state.currentRequestId)) return;
    state.fileRequestPending = false;
    state.filesDirty = false;
    state.filesLoaded = true;
    if (msg.root) {
      el.sharedRoot.title = msg.root;
      el.sharedRoot.textContent = '与远端共享文件夹互传文件';
      el.infoRoot.textContent = msg.root;
    }
    if (!msg.ok) {
      el.fileList.replaceChildren();
      const error = document.createElement('div');
      error.className = 'file-empty';
      error.textContent = msg.error || '无法读取共享文件夹';
      el.fileList.append(error);
      return;
    }
    state.currentPath = normalizePath(msg.path || '');
    renderBreadcrumb();
    renderFiles(Array.isArray(msg.entries) ? msg.entries : []);
  }

  function renderBreadcrumb() {
    el.breadcrumb.replaceChildren();
    const rootButton = document.createElement('button');
    rootButton.type = 'button';
    rootButton.textContent = '共享文件夹';
    rootButton.addEventListener('click', () => requestFileList(''));
    el.breadcrumb.append(rootButton);
    const parts = state.currentPath ? state.currentPath.split('/') : [];
    let prefix = '';
    parts.forEach((part, index) => {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '/';
      el.breadcrumb.append(sep);
      prefix = prefix ? `${prefix}/${part}` : part;
      if (index === parts.length - 1) {
        const current = document.createElement('span');
        current.textContent = part;
        current.style.color = 'var(--text-2)';
        el.breadcrumb.append(current);
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = part;
        const target = prefix;
        button.addEventListener('click', () => requestFileList(target));
        el.breadcrumb.append(button);
      }
    });
  }

  function fileIcon(dir, name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    if (dir) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M3 8.5A2.5 2.5 0 015.5 6H10l2 2.5h6.5A2.5 2.5 0 0121 11v6.5a2.5 2.5 0 01-2.5 2.5h-13A2.5 2.5 0 013 17.5v-9z');
      path.setAttribute('stroke-linejoin', 'round');
      svg.append(path);
    } else {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M6 3h8l4 4v14H6V3z');
      path.setAttribute('stroke-linejoin', 'round');
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      line.setAttribute('d', 'M14 3v4h4M9 12h6M9 16h4');
      line.setAttribute('stroke-linecap', 'round');
      svg.append(path, line);
      if (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) svg.style.color = '#7fb6ff';
      else if (/\.(zip|rar|7z|tar|gz)$/i.test(name)) svg.style.color = '#ffc46a';
      else if (/\.(txt|md|pdf|docx?|xlsx?|pptx?)$/i.test(name)) svg.style.color = '#84dda0';
    }
    return svg;
  }

  function formatDate(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function renderFiles(entries) {
    el.fileList.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'file-empty';
      empty.textContent = '这个文件夹还是空的，上传一个文件试试。';
      el.fileList.append(empty);
      return;
    }
    for (const entry of entries) {
      const row = document.createElement(entry.dir ? 'button' : 'div');
      row.className = 'file-row';
      if (entry.dir) row.type = 'button';

      const icon = document.createElement('span');
      icon.className = `file-icon${entry.dir ? ' dir' : ''}`;
      icon.append(fileIcon(entry.dir, entry.name));

      const info = document.createElement('span');
      info.className = 'file-info';
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = entry.name;
      const meta = document.createElement('span');
      meta.className = 'file-meta';
      meta.textContent = entry.dir
        ? `文件夹 · ${formatDate(entry.modified)}`
        : `${formatBytes(entry.size)} · ${formatDate(entry.modified)}`;
      info.append(name, meta);

      row.append(icon, info);

      if (entry.dir) {
        const chevron = document.createElement('span');
        chevron.className = 'file-action';
        chevron.style.opacity = '1';
        chevron.innerHTML =
          '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 5l5 5-5 5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        row.append(chevron);
        row.addEventListener('click', () =>
          requestFileList(joinPath(state.currentPath, entry.name))
        );
      } else {
        const download = document.createElement('button');
        download.type = 'button';
        download.className = 'file-action';
        download.title = `下载 ${entry.name}`;
        download.setAttribute('aria-label', `下载 ${entry.name}`);
        download.innerHTML =
          '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 3v9M6.5 9l3.5 3.5L13.5 9M4 16h12" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        download.addEventListener('click', () => startDownload(joinPath(state.currentPath, entry.name)));
        row.append(download);
        row.addEventListener('dblclick', () =>
          startDownload(joinPath(state.currentPath, entry.name))
        );
      }
      el.fileList.append(row);
    }
  }

  function createTransfer(name, status) {
    el.transfers.hidden = false;
    const wrap = document.createElement('div');
    wrap.className = 'transfer';
    const head = document.createElement('div');
    head.className = 'transfer-head';
    const nameEl = document.createElement('span');
    nameEl.className = 'transfer-name';
    nameEl.textContent = name;
    const statusEl = document.createElement('span');
    statusEl.className = 'transfer-status';
    statusEl.textContent = status;
    head.append(nameEl, statusEl);
    const bar = document.createElement('div');
    bar.className = 'transfer-bar';
    const fill = document.createElement('i');
    bar.append(fill);
    wrap.append(head, bar);
    el.transfers.append(wrap);
    return { wrap, statusEl, fill };
  }

  function setTransferProgress(item, ratio, status) {
    if (!item || !item.ui) return;
    const percent = Math.max(0, Math.min(1, ratio));
    item.ui.fill.style.width = `${percent * 100}%`;
    item.ui.statusEl.textContent = status || `${Math.round(percent * 100)}%`;
  }

  function finishTransfer(item, status, done) {
    if (!item || !item.ui) return;
    item.ui.fill.style.width = done ? '100%' : item.ui.fill.style.width;
    item.ui.statusEl.textContent = status;
    item.ui.wrap.classList.toggle('done', !!done);
    setTimeout(() => {
      item.ui.wrap.remove();
      if (!el.transfers.children.length) el.transfers.hidden = true;
    }, done ? 6000 : 10000);
  }

  function randomTransferId() {
    const bytes = new Uint32Array(1);
    crypto.getRandomValues(bytes);
    let id = bytes[0] & 0x3fffffff;
    if (id === 0) id = 1;
    if (state.uploads.has(id) || state.downloads.has(id)) id += 1;
    return id;
  }

  function queueFiles(files) {
    if (!files || !files.length) return;
    openPanel('files');
    for (const file of files) {
      const item = {
        file,
        name: file.name,
        size: file.size,
        id: 0,
        accepted: false,
        ui: createTransfer(file.name, '排队中'),
        timer: null,
      };
      if (file.size > MAX_UPLOAD) {
        finishTransfer(item, '超过 4 GB 限制', false);
        continue;
      }
      state.uploadQueue.push(item);
    }
    processUploadQueue();
  }

  function processUploadQueue() {
    if (state.activeUpload || !state.uploadQueue.length) return;
    if (!state.authorized || state.agentOffline) {
      showToast('连接尚未就绪，稍后再上传', 'error');
      return;
    }
    const item = state.uploadQueue.shift();
    state.activeUpload = item;
    item.id = randomTransferId();
    state.uploads.set(item.id, item);
    setTransferProgress(item, 0, '等待主机端接收…');
    send({ type: 'file-start', id: item.id, name: item.name, size: item.size });
    item.timer = setTimeout(() => {
      if (state.activeUpload !== item) return;
      uploadFailed(item, '主机端响应超时');
    }, 15000);
  }

  function handleFileAccept(msg) {
    const item = state.uploads.get(Number(msg.id));
    if (!item) return;
    clearTimeout(item.timer);
    if (!msg.ok) {
      uploadFailed(item, msg.error || '主机端拒绝了文件');
      return;
    }
    item.accepted = true;
    item.remoteName = msg.name || item.name;
    sendUploadChunks(item);
  }

  async function sendUploadChunks(item) {
    try {
      let offset = 0;
      const file = item.file;
      setTransferProgress(item, 0, '上传中 0%');
      while (offset < file.size) {
        if (!state.authorized || state.agentOffline || !state.ws || state.ws.readyState !== WebSocket.OPEN) {
          throw new Error('连接已断开');
        }
        if (state.ws.bufferedAmount > 1.5 * 1024 * 1024) {
          await new Promise((resolve) => setTimeout(resolve, 35));
          continue;
        }
        const buffer = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
        const chunk = new Uint8Array(16 + buffer.byteLength);
        chunk[0] = 0x53;
        chunk[1] = 0x46;
        chunk[2] = 1;
        chunk[3] = 0;
        const view = new DataView(chunk.buffer);
        view.setUint32(4, item.id);
        view.setUint32(8, offset);
        view.setUint32(12, buffer.byteLength);
        chunk.set(new Uint8Array(buffer), 16);
        state.ws.send(chunk);
        offset += buffer.byteLength;
        setTransferProgress(item, offset / Math.max(1, file.size), `上传中 ${Math.round((offset / Math.max(1, file.size)) * 100)}%`);
      }
      if (state.activeUpload === item) {
        setTransferProgress(item, 1, '等待主机端写入…');
        send({ type: 'file-end', id: item.id });
      }
    } catch (err) {
      uploadFailed(item, err.message || '上传失败');
    }
  }

  function uploadFailed(item, message) {
    clearTimeout(item.timer);
    if (item.accepted) send({ type: 'file-cancel', id: item.id });
    state.uploads.delete(item.id);
    finishTransfer(item, message, false);
    showToast(`上传失败：${message}`, 'error');
    if (state.activeUpload === item) {
      state.activeUpload = null;
      processUploadQueue();
    }
    refreshFilesSoon();
  }

  function handleFileSaved(msg) {
    const item = state.uploads.get(Number(msg.id));
    if (!item) return;
    state.uploads.delete(item.id);
    if (state.activeUpload === item) state.activeUpload = null;
    if (msg.ok) {
      finishTransfer(item, '已完成', true);
      showToast(`文件已保存到远端：${msg.name || item.name}`, 'success');
      state.filesDirty = true;
    } else {
      finishTransfer(item, msg.error || '写入失败', false);
      showToast(`保存失败：${msg.error || '未知错误'}`, 'error');
    }
    refreshFilesSoon();
    processUploadQueue();
  }

  function startDownload(path) {
    if (!state.authorized || state.agentOffline) {
      showToast('连接尚未就绪', 'error');
      return;
    }
    if (state.pendingDownload || state.downloads.size) {
      showToast('请等待当前下载完成', 'error');
      return;
    }
    const name = path.split('/').pop();
    const item = { path, name, ui: createTransfer(name, '准备下载…') };
    state.pendingDownload = item;
    send({ type: 'file-download', path });
    setTimeout(() => {
      if (state.pendingDownload === item) {
        state.pendingDownload = null;
        finishTransfer(item, '主机端未响应', false);
      }
    }, 12000);
  }

  function handleFileBegin(msg) {
    const item = state.pendingDownload;
    if (!item) return;
    state.pendingDownload = null;
    const id = Number(msg.id);
    state.downloads.set(id, {
      id,
      name: msg.name || item.name,
      size: Number(msg.size) || 0,
      received: 0,
      chunks: [],
      ui: item.ui,
    });
    setTransferProgress(item, 0, '下载中 0%');
  }

  function handleFileChunk(view, buffer) {
    const direction = view.getUint8(2);
    if (direction !== 2) return;
    const id = view.getUint32(4);
    const offset = view.getUint32(8);
    const length = view.getUint32(12);
    if (16 + length > view.byteLength) return;
    const download = state.downloads.get(id);
    if (!download) return;
    if (offset !== download.received) {
      finishTransfer(download.ui, '分块顺序错误', false);
      state.downloads.delete(id);
      return;
    }
    download.chunks.push(new Uint8Array(buffer, 16, length));
    download.received += length;
    const ratio = download.size ? download.received / download.size : 0;
    setTransferProgress(download.ui, ratio, `下载中 ${Math.round(ratio * 100)}%`);
  }

  function handleFileEnd(msg) {
    const id = Number(msg.id);
    const download = state.downloads.get(id);
    if (!download) return;
    state.downloads.delete(id);
    if (!msg.ok) {
      finishTransfer(download.ui, msg.error || '下载失败', false);
      return;
    }
    setTransferProgress(download.ui, 1, '正在保存…');
    const blob = new Blob(download.chunks, { type: 'application/octet-stream' });
    download.chunks = [];
    if (blob.size > 800 * 1024 * 1024) {
      showToast('文件较大，浏览器可能占用较多内存', 'error');
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = download.name || 'download.bin';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    finishTransfer(download.ui, '已下载', true);
    showToast(`已下载：${download.name}`, 'success');
  }

  function handleFileError(msg) {
    const id = Number(msg.id || 0);
    if (id && state.downloads.has(id)) {
      const download = state.downloads.get(id);
      state.downloads.delete(id);
      finishTransfer(download.ui, msg.message || '下载失败', false);
      showToast(msg.message || '下载失败', 'error');
      return;
    }
    if (id && state.uploads.has(id)) {
      uploadFailed(state.uploads.get(id), msg.message || '传输失败');
      return;
    }
    if (state.pendingDownload) {
      finishTransfer(state.pendingDownload, msg.message || '下载失败', false);
      state.pendingDownload = null;
    }
    showToast(msg.message || '文件传输失败', 'error');
  }

  function refreshFilesSoon() {
    if (state.panel === 'files') {
      setTimeout(() => requestFileList(state.currentPath), 600);
    }
  }

  el.refreshFiles.addEventListener('click', () => requestFileList(state.currentPath));
  el.chooseFiles.addEventListener('click', () => el.fileInput.click());
  el.fileInput.addEventListener('change', () => {
    queueFiles(Array.from(el.fileInput.files || []));
    el.fileInput.value = '';
  });

  ['dragenter', 'dragover'].forEach((name) => {
    el.dropzone.addEventListener(name, (event) => {
      event.preventDefault();
      event.stopPropagation();
      el.dropzone.classList.add('dragover');
    });
  });
  el.dropzone.addEventListener('dragleave', () => el.dropzone.classList.remove('dragover'));
  el.dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    el.dropzone.classList.remove('dragover');
    queueFiles(Array.from(event.dataTransfer.files || []));
  });

  window.addEventListener('dragover', (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) {
      event.preventDefault();
    }
  });
  window.addEventListener('drop', (event) => {
    if (!event.dataTransfer || !event.dataTransfer.files || !event.dataTransfer.files.length) return;
    event.preventDefault();
    if (state.panel !== 'files') openPanel('files');
    queueFiles(Array.from(event.dataTransfer.files));
  });

  /* ---------------- 面板 ---------------- */
  function openPanel(name) {
    state.panel = name;
    el.sidePanel.hidden = false;
    for (const tab of el.panelTabs) tab.classList.toggle('active', tab.dataset.panel === name);
    for (const view of el.panelViews) view.hidden = view.dataset.panelView !== name;
    el.filesBtn.classList.toggle('active', name === 'files');
    el.clipboardBtn.classList.toggle('active', name === 'clipboard');
    if (document.activeElement === el.canvas) el.canvas.blur();
    if (name === 'files' && (state.filesDirty || !state.filesLoaded)) {
      requestFileList(state.currentPath);
    }
    if (name === 'clipboard') {
      setTimeout(() => el.clipboardText.focus({ preventScroll: true }), 80);
    }
    requestAnimationFrame(resizeCanvasToStage);
    setTimeout(resizeCanvasToStage, 240);
  }

  function closePanel() {
    state.panel = null;
    el.sidePanel.hidden = true;
    el.filesBtn.classList.remove('active');
    el.clipboardBtn.classList.remove('active');
    requestAnimationFrame(resizeCanvasToStage);
    setTimeout(resizeCanvasToStage, 240);
  }

  el.filesBtn.addEventListener('click', () => {
    if (state.panel === 'files' && !el.sidePanel.hidden) closePanel();
    else openPanel('files');
  });

  el.clipboardBtn.addEventListener('click', () => {
    if (state.panel === 'clipboard' && !el.sidePanel.hidden) closePanel();
    else openPanel('clipboard');
  });

  el.panelClose.addEventListener('click', closePanel);

  for (const tab of el.panelTabs) {
    tab.addEventListener('click', () => {
      const name = tab.dataset.panel;
      openPanel(name);
    });
  }

  /* ---------------- 全屏 / 断开 ---------------- */
  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await el.app.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (_) {
      showToast('当前浏览器不允许进入全屏', 'error');
    }
  }

  el.fullscreenBtn.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    el.fullscreenBtn.classList.toggle('active', !!document.fullscreenElement);
    el.fullscreenBtn.title = document.fullscreenElement ? '退出全屏 (F11)' : '全屏 (F11)';
    setTimeout(resizeCanvasToStage, 120);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'F11' && document.activeElement !== el.canvas) {
      event.preventDefault();
      toggleFullscreen();
    }
    if (event.key === 'Escape' && el.disconnectModal.classList.contains('show')) {
      el.disconnectModal.classList.remove('show');
    }
  });

  function openDisconnectModal() {
    if (state.ended) {
      window.location.assign('/');
      return;
    }
    el.disconnectModal.classList.add('show');
  }

  el.disconnectBtn.addEventListener('click', openDisconnectModal);
  document.querySelector('.session-brand').addEventListener('click', (event) => {
    event.preventDefault();
    openDisconnectModal();
  });
  el.cancelDisconnect.addEventListener('click', () => el.disconnectModal.classList.remove('show'));
  el.disconnectModal.addEventListener('click', (event) => {
    if (event.target === el.disconnectModal) el.disconnectModal.classList.remove('show');
  });

  el.confirmDisconnect.addEventListener('click', () => {
    state.manualClose = true;
    state.ended = true;
    el.disconnectModal.classList.remove('show');
    try {
      sessionStorage.removeItem(RESUME_KEY);
    } catch (_) {}
    send({ type: 'bye' });
    stopTimers();
    releaseKeyboard();
    if (state.ws) {
      try {
        state.ws.close(1000, 'bye');
      } catch (_) {}
    }
    setOverlay({ title: '会话已结束', text: '正在返回首页…', spinner: true });
    setTimeout(() => window.location.assign('/'), 500);
  });

  /* ---------------- 生命周期 ---------------- */
  new ResizeObserver(() => resizeCanvasToStage()).observe(el.stage);
  window.addEventListener('resize', resizeCanvasToStage);

  window.addEventListener('beforeunload', () => {
    releaseKeyboard();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.authorized) {
      send({ type: 'keyframe' });
      send({ type: 'ping', t: Date.now() });
    }
  });

  function boot() {
    if (!readBootstrap()) {
      setOverlay({
        title: '没有可用的会话凭据',
        text: '请从首页输入设备号和访问密码后重新连接。',
        spinner: false,
        icon: true,
        danger: true,
        actions: [{ label: '返回首页', primary: true, onClick: () => window.location.assign('/') }],
      });
      setPresence('offline', '未连接');
      setControlStatus('offline', '未连接');
      return;
    }
    if (state.device) applyDevice(state.device);
    el.infoServer.textContent = window.location.host;
    el.infoSecure.textContent =
      window.location.protocol === 'https:' ? 'WSS · TLS 加密' : 'WS · 局域网未加密';
    el.infoSession.textContent = '--';
    el.infoDevice.textContent = state.device && state.device.id ? formatId(state.device.id) : '--';
    setPresence('connecting', '正在连接');
    setControlStatus('waiting', '正在连接');
    setOverlay({
      title: '正在建立远程会话',
      text: '正在校验设备身份与连接票据…',
      spinner: true,
    });
    connect();
  }

  boot();
})();
