'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const config = require('./config');
const store = require('./store');
const security = require('./security');

const tickets = new Map(); // ticket -> { deviceId, exp, ip }
const resumes = new Map(); // token -> { deviceId, exp }
const agents = new Map(); // deviceId -> WebSocket
const sessions = new Map(); // deviceId -> session
const limiter = new security.RateLimiter();
const agentLimiter = new security.RateLimiter({ windowMs: 5 * 60 * 1000, max: 10, blockMs: 90 * 1000 });

const STARTED_AT = Date.now();
const AGENT_GRACE_MS = 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.exe': 'application/vnd.microsoft.portable-executable',
};

function log(...args) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  console.log(`[${stamp}]`, ...args);
}

function clientIp(req) {
  let ip = req.socket.remoteAddress || '';
  if (config.trustProxy && req.headers['x-forwarded-for']) {
    ip = String(req.headers['x-forwarded-for']).split(',')[0].trim();
  }
  return ip.replace(/^::ffff:/, '') || 'unknown';
}

function baseHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; " +
      "script-src 'self'; connect-src 'self' ws: wss:; font-src 'self' data:; " +
      "frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...baseHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    ...baseHeaders(),
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function readJsonBody(req, maxBytes = 8 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (_) {
        reject(Object.assign(new Error('JSON 格式错误'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // 主机端等非浏览器客户端
  try {
    const parsed = new URL(origin);
    if (parsed.host === req.headers.host) return true;
    if (config.allowedOrigins.includes(parsed.origin)) return true;
    return false;
  } catch (_) {
    return false;
  }
}

function onlineCount() {
  let n = 0;
  for (const ws of agents.values()) {
    if (ws.readyState === WebSocket.OPEN) n += 1;
  }
  return n;
}

function wsSend(ws, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > 4 * 1024 * 1024) return false;
  try {
    ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    return true;
  } catch (_) {
    return false;
  }
}

function toViewer(session, payload) {
  if (!session || !session.viewer) return;
  wsSend(session.viewer, payload);
}

function toAgent(session, payload) {
  if (!session || !session.agent) return false;
  return wsSend(session.agent, payload);
}

function endSession(deviceId, reason, closeViewer = true) {
  const session = sessions.get(deviceId);
  if (!session) return;
  sessions.delete(deviceId);
  if (session.waitingTimer) clearTimeout(session.waitingTimer);
  if (session.agent) {
    wsSend(session.agent, { type: 'viewer-left', sessionId: session.id, reason });
  }
  if (session.viewer) {
    session.viewer.session = null;
    if (closeViewer && session.viewer.readyState === WebSocket.OPEN) {
      wsSend(session.viewer, { type: 'session-end', reason });
      try {
        session.viewer.close(4000, String(reason || 'end').slice(0, 100));
      } catch (_) {}
    }
  }
  store.audit('session-end', {
    deviceId,
    sessionId: session.id,
    reason,
    durationMs: Date.now() - session.startedAt,
    bytesToViewer: session.bytesToViewer || 0,
    bytesToAgent: session.bytesToAgent || 0,
  });
  log(`会话结束 ${deviceId} · ${reason}`);
}

function createSession(device, agentWs, viewerWs, ip) {
  const session = {
    id: crypto.randomBytes(8).toString('hex'),
    deviceId: device.id,
    agent: agentWs,
    viewer: viewerWs,
    ip,
    startedAt: Date.now(),
    bytesToViewer: 0,
    bytesToAgent: 0,
    waitingTimer: null,
  };
  sessions.set(device.id, session);
  viewerWs.session = session;
  return session;
}

function issueResumeToken(deviceId) {
  const token = security.randomToken(32);
  resumes.set(token, { deviceId, exp: Date.now() + 30 * 60 * 1000 });
  return token;
}

function invalidateResumeTokens(deviceId) {
  for (const [token, info] of resumes) {
    if (info.deviceId === deviceId) resumes.delete(token);
  }
}

function failAgent(ws, code, message) {
  wsSend(ws, { type: 'hello-error', code, message });
  try {
    ws.close(4008, code);
  } catch (_) {}
}

function handleAgentHello(ws, msg) {
  const deviceId = security.normalizeDeviceId(msg.deviceId);
  const password = security.normalizePassword(msg.password);
  const token = typeof msg.token === 'string' ? msg.token : '';
  const ip = ws.clientIp;

  if (!security.validDeviceId(deviceId)) {
    return failAgent(ws, 'bad-device', '设备号格式不正确');
  }
  if (password && !security.validPassword(password)) {
    return failAgent(ws, 'bad-password', '访问密码格式不正确');
  }

  const rate = agentLimiter.check(ip, deviceId);
  if (!rate.allowed) {
    store.audit('agent-rate-limited', { deviceId, ip });
    return failAgent(ws, 'rate-limited', `尝试次数过多，请 ${rate.retryAfter} 秒后再试`);
  }

  let device = store.getDevice(deviceId);
  let newToken = security.randomToken(32);
  let created = false;

  if (!device) {
    if (!password) return failAgent(ws, 'bad-password', '首次注册需要提供访问密码');
    device = {
      id: deviceId,
      name: security.sanitizeName(msg.name, 'Windows 设备'),
      passwordHash: security.hashPassword(password),
      tokenHash: security.hashToken(newToken),
      os: String(msg.os || '').slice(0, 64),
      version: String(msg.version || '').slice(0, 32),
      createdAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      lastIp: ip,
    };
    store.putDevice(device);
    created = true;
    store.audit('device-created', { deviceId, name: device.name, ip });
  } else {
    let ok = false;
    let rotate = false;
    if (token && device.tokenHash && security.safeEqual(security.hashToken(token), device.tokenHash)) {
      ok = true;
    } else if (password && security.verifyPassword(password, device.passwordHash)) {
      ok = true;
      rotate = true;
    }
    if (!ok) {
      agentLimiter.fail(ip, deviceId);
      store.audit('agent-auth-failed', { deviceId, ip });
      return failAgent(ws, 'auth-failed', '设备号或访问密码不正确');
    }
    if (password) {
      const passwordUnchanged = security.verifyPassword(password, device.passwordHash);
      if (!passwordUnchanged) {
        device.passwordHash = security.hashPassword(password);
        invalidateResumeTokens(deviceId);
      }
    }
    if (rotate || !token) {
      device.tokenHash = security.hashToken(newToken);
    } else {
      newToken = '';
    }
    device.name = security.sanitizeName(msg.name, device.name);
    device.os = String(msg.os || device.os || '').slice(0, 64);
    device.version = String(msg.version || device.version || '').slice(0, 32);
    device.lastSeen = new Date().toISOString();
    device.lastIp = ip;
    store.putDevice(device);
  }

  const old = agents.get(deviceId);
  if (old && old !== ws) {
    try {
      wsSend(old, { type: 'notice', message: '该设备已在另一处登录主机端' });
      old.close(4001, 'replaced');
    } catch (_) {}
  }

  agentLimiter.succeed(ip, deviceId);
  ws.authed = true;
  ws.role = 'agent';
  ws.deviceId = deviceId;
  agents.set(deviceId, ws);
  store.touchDevice(deviceId, { lastSeen: new Date().toISOString(), lastIp: ip });

  wsSend(ws, {
    type: 'hello-ok',
    deviceId,
    token: newToken || undefined,
    name: device.name,
    serverTime: new Date().toISOString(),
    protocol: 1,
    graceMs: AGENT_GRACE_MS,
  });

  store.audit('agent-online', { deviceId, ip, created, name: device.name });
  log(`主机端上线 ${deviceId} · ${device.name} · ${ip}`);

  const session = sessions.get(deviceId);
  if (session && !session.agent && session.viewer && session.viewer.readyState === WebSocket.OPEN) {
    session.agent = ws;
    if (session.waitingTimer) clearTimeout(session.waitingTimer);
    session.waitingTimer = null;
    toViewer(session, { type: 'agent-online', message: '主机端已重新连接' });
    wsSend(ws, { type: 'viewer-joined', sessionId: session.id, resumed: true });
    store.audit('agent-resumed', { deviceId, sessionId: session.id });
    log(`会话恢复 ${deviceId}`);
  }
}

function handleViewerAuth(ws, msg) {
  const ip = ws.clientIp;
  let deviceId = '';

  if (typeof msg.ticket === 'string' && msg.ticket) {
    const ticket = tickets.get(msg.ticket);
    if (!ticket) {
      wsSend(ws, { type: 'auth-error', code: 'ticket-invalid', message: '连接凭据已失效，请重新连接' });
      return ws.close(4008, 'ticket-invalid');
    }
    tickets.delete(msg.ticket);
    if (ticket.exp < Date.now() || ticket.ip !== ip) {
      wsSend(ws, { type: 'auth-error', code: 'ticket-expired', message: '连接凭据已过期，请重新连接' });
      return ws.close(4008, 'ticket-expired');
    }
    deviceId = ticket.deviceId;
  } else if (typeof msg.resumeToken === 'string' && msg.resumeToken) {
    const info = resumes.get(msg.resumeToken);
    if (!info || info.exp < Date.now()) {
      wsSend(ws, { type: 'auth-error', code: 'resume-invalid', message: '断线恢复凭据已失效，请重新输入密码' });
      return ws.close(4008, 'resume-invalid');
    }
    deviceId = info.deviceId;
  } else {
    wsSend(ws, { type: 'auth-error', code: 'auth-required', message: '缺少连接凭据' });
    return ws.close(4008, 'auth-required');
  }

  const device = store.getDevice(deviceId);
  if (!device) {
    wsSend(ws, { type: 'auth-error', code: 'not-found', message: '设备不存在' });
    return ws.close(4008, 'not-found');
  }
  const agentWs = agents.get(deviceId);
  if (!agentWs || agentWs.readyState !== WebSocket.OPEN) {
    wsSend(ws, { type: 'auth-error', code: 'offline', message: '主机端当前离线，请确认主机端正在运行' });
    return ws.close(4008, 'offline');
  }

  const existing = sessions.get(deviceId);
  if (existing && existing.viewer && existing.viewer.readyState === WebSocket.OPEN) {
    wsSend(ws, { type: 'auth-error', code: 'busy', message: '该设备正在被其他会话控制' });
    return ws.close(4008, 'busy');
  }
  if (existing) endSession(deviceId, 'replaced');

  const session = createSession(device, agentWs, ws, ip);
  ws.authed = true;
  ws.role = 'viewer';
  ws.deviceId = deviceId;
  const resumeToken = issueResumeToken(deviceId);
  ws.resumeToken = resumeToken;

  wsSend(ws, {
    type: 'auth-ok',
    sessionId: session.id,
    device: {
      id: device.id,
      name: device.name,
      os: device.os || '',
      version: device.version || '',
    },
    resumeToken,
    graceMs: AGENT_GRACE_MS,
    serverTime: new Date().toISOString(),
  });
  wsSend(agentWs, { type: 'viewer-joined', sessionId: session.id, resumed: false });
  store.audit('session-start', { deviceId, sessionId: session.id, ip });
  log(`会话开始 ${deviceId} · ${device.name} · ${ip}`);
}

const AGENT_FORWARD = new Set([
  'stats',
  'monitors',
  'clipboard',
  'file-list-result',
  'file-accept',
  'file-progress',
  'file-begin',
  'file-end',
  'file-saved',
  'file-error',
  'pong',
  'notice',
]);

const VIEWER_FORWARD = new Set([
  'input',
  'key',
  'text',
  'clipboard',
  'quality',
  'monitor',
  'keyframe',
  'file-list',
  'file-download',
  'file-start',
  'file-end',
  'file-cancel',
  'fs-open',
  'ping',
]);

function cleanViewerMessage(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return null;
  const type = msg.type;
  if (!VIEWER_FORWARD.has(type)) return null;

  if (type === 'input') {
    const action = String(msg.a || '');
    if (!['m', 'd', 'u', 'w'].includes(action)) return null;
    const x = Number(msg.x);
    const y = Number(msg.y);
    if (action !== 'w') {
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 32768 || y > 32768) return null;
    }
    const button = Number.isInteger(msg.b) ? msg.b : 0;
    if (button < 0 || button > 4) return null;
    return { type, a: action, x: Math.round(x) || 0, y: Math.round(y) || 0, b: button, d: Number(msg.d) || 0 };
  }
  if (type === 'key') {
    const vk = Number(msg.vk);
    if (!Number.isInteger(vk) || vk < 1 || vk > 255) return null;
    return { type, vk, down: !!msg.down, ext: !!msg.ext };
  }
  if (type === 'text') {
    const text = String(msg.text || '');
    if (!text || text.length > 4000) return null;
    return { type, text };
  }
  if (type === 'clipboard') {
    const text = String(msg.text || '');
    if (text.length > 256 * 1024) return null;
    return { type, text };
  }
  if (type === 'quality') {
    const fps = Math.min(30, Math.max(1, Number(msg.fps) || 20));
    const quality = Math.min(95, Math.max(15, Number(msg.quality) || 72));
    const scale = Math.min(1, Math.max(0.25, Number(msg.scale) || 1));
    return { type, fps, quality, scale };
  }
  if (type === 'monitor') {
    const index = Number(msg.index);
    if (!Number.isInteger(index) || index < 0 || index > 15) return null;
    return { type, index };
  }
  if (type === 'file-list') {
    return { type, requestId: String(msg.requestId || '').slice(0, 64), path: String(msg.path || '').slice(0, 512) };
  }
  if (type === 'file-download') {
    return { type, path: String(msg.path || '').slice(0, 512) };
  }
  if (type === 'file-start') {
    const name = String(msg.name || '').slice(0, 180);
    const size = Number(msg.size);
    const id = Number(msg.id);
    if (!name || !Number.isFinite(size) || size < 0 || size > 4 * 1024 * 1024 * 1024) return null;
    if (!Number.isInteger(id) || id <= 0 || id > 0x3fffffff) return null;
    return { type, id, name, size };
  }
  if (type === 'file-end' || type === 'file-cancel') {
    const id = Number(msg.id);
    if (!Number.isInteger(id) || id <= 0 || id > 0x3fffffff) return null;
    return { type, id };
  }
  if (type === 'ping') {
    return { type, t: Number(msg.t) || 0 };
  }
  return { type };
}

function handleViewerMessage(ws, msg) {
  const session = ws.session;
  if (!session) return;
  if (msg.type === 'bye') {
    if (ws.resumeToken) resumes.delete(ws.resumeToken);
    ws.resumeToken = null;
    endSession(session.deviceId, 'viewer-left', false);
    try {
      ws.close(1000, 'bye');
    } catch (_) {}
    return;
  }
  const clean = cleanViewerMessage(msg);
  if (!clean) return;
  clean.sessionId = session.id;
  if (!toAgent(session, clean)) {
    if (!session.lastDropNotice || Date.now() - session.lastDropNotice > 5000) {
      session.lastDropNotice = Date.now();
      log(
        `控制消息未送达 ${clean.type} · agent=${session.agent ? session.agent.readyState : 'null'}` +
          ` · buffered=${session.agent ? session.agent.bufferedAmount : '-'}`
      );
      wsSend(ws, { type: 'notice', message: '主机端暂时不可用，指令未送达' });
    }
  }
}

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 2 * 1024 * 1024,
  perMessageDeflate: false,
  clientTracking: true,
});

wss.on('connection', (ws, req, role) => {
  ws.role = role;
  ws.authed = false;
  ws.clientIp = clientIp(req);
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  const helloTimer =
    role === 'agent'
      ? setTimeout(() => {
          if (!ws.authed) {
            try {
              ws.close(4008, 'hello-timeout');
            } catch (_) {}
          }
        }, 10000)
      : setTimeout(() => {
          if (!ws.authed) {
            try {
              ws.close(4008, 'auth-timeout');
            } catch (_) {}
          }
        }, 15000);

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      if (!ws.authed) return;
      if (ws.role === 'viewer') {
        const session = ws.session;
        if (!session || !session.agent || session.agent.readyState !== WebSocket.OPEN) return;
        if (data.length < 2 || data.length > 128 * 1024) return;
        if (data[0] !== 0x53 || data[1] !== 0x46) return; // "SF"
        session.bytesToAgent = (session.bytesToAgent || 0) + data.length;
        try {
          session.agent.send(data, { binary: true });
        } catch (_) {}
      } else if (ws.role === 'agent') {
        const session = sessions.get(ws.deviceId);
        if (!session || session.agent !== ws || !session.viewer) return;
        if (data.length < 16 || data[0] !== 0x53) return;
        const isFrame = data[1] === 0x52; // SR
        const isFile = data[1] === 0x46; // SF
        if (!isFrame && !isFile) return;
        if (isFrame && data.length < 20) return;
        if (session.viewer.readyState !== WebSocket.OPEN) return;
        if (session.viewer.bufferedAmount > 3 * 1024 * 1024) return;
        session.bytesToViewer = (session.bytesToViewer || 0) + data.length;
        try {
          session.viewer.send(data, { binary: true });
        } catch (_) {}
      }
      return;
    }

    let msg;
    try {
      const text = data.toString('utf8');
      if (text.length > 320 * 1024) return;
      msg = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (!ws.authed) {
      if (role === 'agent' && msg.type === 'hello') {
        clearTimeout(helloTimer);
        handleAgentHello(ws, msg);
      } else if (role === 'viewer' && msg.type === 'auth') {
        clearTimeout(helloTimer);
        handleViewerAuth(ws, msg);
      }
      return;
    }

    if (role === 'viewer') {
      handleViewerMessage(ws, msg);
      return;
    }

    // ---- 已认证的主机端消息 ----
    if (msg.type === 'profile') {
      const device = store.getDevice(ws.deviceId);
      if (!device) return;
      if (typeof msg.name === 'string') device.name = security.sanitizeName(msg.name, device.name);
      if (typeof msg.password === 'string' && security.validPassword(msg.password)) {
        device.passwordHash = security.hashPassword(msg.password);
        invalidateResumeTokens(ws.deviceId);
        store.audit('password-rotated', { deviceId: ws.deviceId, ip: ws.clientIp });
        log(`访问密码已更新 ${ws.deviceId}`);
      }
      store.putDevice(device);
      wsSend(ws, { type: 'profile-ok', name: device.name });
      return;
    }

    if (msg.type === 'monitors-snapshot' && Array.isArray(msg.monitors)) {
      ws.monitors = msg.monitors.slice(0, 16);
      return;
    }

    if (!AGENT_FORWARD.has(msg.type)) return;
    const session = sessions.get(ws.deviceId);
    if (!session || session.agent !== ws) return;
    if (msg.type === 'pong') {
      toViewer(session, msg);
      return;
    }
    toViewer(session, msg);
  });

  ws.on('close', () => {
    clearTimeout(helloTimer);
    const ip = ws.clientIp;
    if (ws.role === 'agent' && ws.deviceId && agents.get(ws.deviceId) === ws) {
      agents.delete(ws.deviceId);
      store.touchDevice(ws.deviceId, { lastSeen: new Date().toISOString() });
      store.audit('agent-offline', { deviceId: ws.deviceId, ip });
      log(`主机端离线 ${ws.deviceId}`);
      const session = sessions.get(ws.deviceId);
      if (session && session.agent === ws) {
        session.agent = null;
        toViewer(session, {
          type: 'agent-offline',
          message: '主机端连接中断，正在等待自动重连…',
          graceMs: AGENT_GRACE_MS,
        });
        session.waitingTimer = setTimeout(() => {
          if (sessions.get(ws.deviceId) === session && !session.agent) {
            endSession(ws.deviceId, 'agent-timeout');
          }
        }, AGENT_GRACE_MS);
      }
    }

    if (ws.role === 'viewer' && ws.session) {
      const session = ws.session;
      if (session.viewer === ws && sessions.get(session.deviceId) === session) {
        endSession(session.deviceId, 'viewer-disconnected', false);
      }
      ws.session = null;
    }
  });

  ws.on('error', (err) => {
    log(`WebSocket 错误 (${role}):`, err.message);
  });
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (_) {
    return sendText(res, 400, 'Bad Request');
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      version: config.version,
      time: new Date().toISOString(),
      uptime: Math.floor((Date.now() - STARTED_AT) / 1000),
      devices: store.listDevices().length,
      online: onlineCount(),
    });
  }

  if (req.method === 'POST' && pathname === '/api/connect') {
    try {
      const body = await readJsonBody(req);
      const deviceId = security.normalizeDeviceId(body.deviceId);
      const password = security.normalizePassword(body.password);
      const ip = clientIp(req);

      if (!security.validDeviceId(deviceId)) {
        return sendJson(res, 400, { error: '请输入 9 位设备号', code: 'bad-id' });
      }
      if (!password) {
        return sendJson(res, 400, { error: '请输入访问密码', code: 'bad-password' });
      }

      const rate = limiter.check(ip, deviceId);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `尝试次数过多，请 ${rate.retryAfter} 秒后再试`,
          code: 'rate-limited',
          retryAfter: rate.retryAfter,
        });
      }

      const device = store.getDevice(deviceId);
      if (!device) {
        security.burnPasswordCheck(password);
        limiter.fail(ip, deviceId);
        store.audit('auth-failed', { deviceId, ip });
        return sendJson(res, 401, { error: '设备号或访问密码不正确', code: 'auth-failed' });
      }
      if (!security.verifyPassword(password, device.passwordHash)) {
        limiter.fail(ip, deviceId);
        store.audit('auth-failed', { deviceId, ip });
        return sendJson(res, 401, { error: '设备号或访问密码不正确', code: 'auth-failed' });
      }
      limiter.succeed(ip, deviceId);

      const agent = agents.get(deviceId);
      if (!agent || agent.readyState !== WebSocket.OPEN) {
        return sendJson(res, 409, {
          error: '主机端当前离线，请确认被控电脑上的曜阳主机端正在运行',
          code: 'offline',
        });
      }

      const existing = sessions.get(deviceId);
      if (existing && existing.viewer && existing.viewer.readyState === WebSocket.OPEN) {
        return sendJson(res, 409, { error: '该设备正在被其他会话控制', code: 'busy' });
      }

      const ticket = security.randomToken(24);
      tickets.set(ticket, { deviceId, exp: Date.now() + 60 * 1000, ip });
      store.audit('auth-ok', { deviceId, ip });
      return sendJson(res, 200, {
        ticket,
        expiresIn: 60,
        device: {
          id: device.id,
          name: device.name,
          os: device.os || '',
          version: device.version || '',
        },
      });
    } catch (err) {
      return sendJson(res, err.status || 500, { error: err.status ? err.message : '服务器内部错误' });
    }
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/download/agent.exe') {
    const exe = path.join(config.agentDir, 'YaoyangAgent.exe');
    if (!fs.existsSync(exe)) {
      return sendText(
        res,
        404,
        '主机端尚未编译。请在项目目录运行：npm run build:agent',
        'text/plain; charset=utf-8'
      );
    }
    const stat = fs.statSync(exe);
    res.writeHead(200, {
      ...baseHeaders(),
      'Content-Type': MIME['.exe'],
      'Content-Length': stat.size,
      'Content-Disposition': 'attachment; filename="YaoyangAgent.exe"',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(exe).pipe(res);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendText(res, 405, 'Method Not Allowed');
  }

  if (pathname === '/session') return res.writeHead(302, { Location: '/session.html' }).end();
  if (pathname === '/download') return res.writeHead(302, { Location: '/#agent' }).end();

  let rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.normalize(path.join(config.publicDir, rel));
  if (!filePath.startsWith(config.publicDir + path.sep) && filePath !== config.publicDir) {
    return sendText(res, 403, 'Forbidden');
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      return sendText(res, 404, '页面不存在', 'text/plain; charset=utf-8');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      ...baseHeaders(),
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
});

server.on('upgrade', (req, socket, head) => {
  let pathname;
  try {
    pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  } catch (_) {
    socket.destroy();
    return;
  }
  if (pathname !== '/ws/agent' && pathname !== '/ws/viewer') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  if (!originAllowed(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  const role = pathname === '/ws/agent' ? 'agent' : 'viewer';
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, role);
  });
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      try {
        ws.terminate();
      } catch (_) {}
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch (_) {}
  }
}, 30000).unref();

setInterval(() => {
  const now = Date.now();
  for (const [ticket, info] of tickets) {
    if (info.exp < now) tickets.delete(ticket);
  }
  for (const [token, info] of resumes) {
    if (info.exp < now) resumes.delete(token);
  }
}, 60 * 1000).unref();

function shutdown(signal) {
  log(`收到 ${signal}，正在关闭服务器…`);
  for (const ws of wss.clients) {
    try {
      ws.close(1001, 'server-shutdown');
    } catch (_) {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  log('未捕获异常：', err.stack || err.message);
});
process.on('unhandledRejection', (err) => {
  log('未处理的 Promise 拒绝：', err && (err.stack || err.message));
});

server.listen(config.port, config.host, () => {
  const urls = [config.localUrl, ...config.lanAddresses.map((ip) => `http://${ip}:${config.port}`)];
  log('==============================================');
  log('  曜阳远控 · YaoYang Remote  v' + config.version);
  log('  服务已启动，浏览器访问：');
  for (const u of urls) log('    ' + u);
  log('  设备数据目录：' + config.dataDir);
  log('==============================================');
});
