'use strict';

/**
 * 苦力狗工厂 · 机房消息渠道
 *
 * 一个和平台并列运行的小服务，只做一件事：
 *   远程用户发消息  →  机房电脑每 3 秒拉一次  →  电脑回消息  →  远程用户看到
 *
 * 不依赖 WebSocket，不碰平台数据库；机房电脑只要能用 HTTPS 出网就能接。
 * 零第三方依赖，Node.js 18+。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PORT = Number(process.env.CHANNEL_PORT || 8790);
const HOST = process.env.CHANNEL_HOST || '127.0.0.1';
const DATA_DIR = process.env.CHANNEL_DATA || path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'messages.json');
const TOKEN = String(process.env.CHANNEL_TOKEN || '').trim();
const CHANNEL_NAME = process.env.CHANNEL_NAME || '机房消息渠道';
const ONLINE_WINDOW_MS = 15000;
const MAX_BODY = 12 * 1024 * 1024;
const MAX_MESSAGES = 5000;

if (!TOKEN) {
  console.error('缺少 CHANNEL_TOKEN 环境变量。生成一个：node -e "console.log(require(\'crypto\').randomBytes(24).toString(\'hex\'))"');
  process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

/* ------------------------------------------------------------------ */
/* 数据                                                                */
/* ------------------------------------------------------------------ */

let state = { nextSeq: 1, messages: [], machine: { lastSeen: null, name: '', host: '', version: '' } };

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (raw && Array.isArray(raw.messages)) state = { ...state, ...raw };
  } catch (_) {
    /* 首次启动 */
  }
  if (!Number.isFinite(state.nextSeq) || state.nextSeq < 1) state.nextSeq = 1;
}

let saveTimer = null;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    save();
  }, 150);
}

function save() {
  try {
    const tmp = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, DB_FILE);
  } catch (err) {
    console.error('[channel] 保存失败', err.message);
  }
}

load();

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

function now() {
  return new Date().toISOString();
}

function tokenOk(value) {
  const got = Buffer.from(String(value || ''));
  const want = Buffer.from(TOKEN);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function auth(req, url) {
  const header = req.headers['x-channel-token'] || '';
  const query = url.searchParams.get('token') || '';
  return tokenOk(header) || tokenOk(query);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        reject(Object.assign(new Error('JSON 格式不正确'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function safeText(value, max = 8000) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .slice(0, max);
}

function machineOnline() {
  const seen = state.machine.lastSeen ? new Date(state.machine.lastSeen).getTime() : 0;
  return Boolean(seen) && Date.now() - seen < ONLINE_WINDOW_MS;
}

function addMessage(from, text, attachment) {
  const message = {
    seq: state.nextSeq++,
    id: `msg_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    from,
    senderName: from === 'machine' ? state.machine.name || '机房电脑' : '远程用户',
    text: safeText(text, 8000),
    at: now(),
    attachment: attachment || null,
  };
  state.messages.push(message);
  if (state.messages.length > MAX_MESSAGES) state.messages = state.messages.slice(-MAX_MESSAGES);
  saveSoon();
  return message;
}

function publicState() {
  return {
    channel: CHANNEL_NAME,
    online: machineOnline(),
    machine: state.machine,
    messages: state.messages.length,
    serverTime: now(),
  };
}

/* ------------------------------------------------------------------ */
/* 静态文件                                                            */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
};

function serveFile(res, file, cache = false) {
  fs.readFile(file, (err, content) => {
    if (err) return sendJson(res, 404, { error: '文件不存在' });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': cache ? 'public, max-age=60' : 'no-store',
      'Content-Length': content.length,
    });
    res.end(content);
  });
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

async function handle(req, res) {
  const started = Date.now();
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  res.on('finish', () => {
    console.log(`[channel] ${req.method} ${url.pathname}${url.search} -> ${res.statusCode} ${Date.now() - started}ms`);
  });

  if (p === '/api/health') return sendJson(res, 200, { ok: true, time: now() });

  /* 下拉：机房电脑每 N 秒调一次。after 是已经拿到的最大 seq。 */
  if (p === '/api/poll' && req.method === 'GET') {
    if (!auth(req, url)) return sendJson(res, 401, { error: 'token 不正确' });
    const after = Math.max(0, Number(url.searchParams.get('after') || 0));
    const wait = Math.min(20, Math.max(0, Number(url.searchParams.get('wait') || 0)));
    const name = safeText(url.searchParams.get('name') || '', 80);
    const host = safeText(url.searchParams.get('host') || '', 80);
    state.machine.lastSeen = now();
    if (name) state.machine.name = name;
    if (host) state.machine.host = host;
    saveSoon();

    const encode = () => {
      const messages = state.messages.filter((m) => m.seq > after && m.from !== 'machine');
      return {
        messages,
        cursor: state.messages.length ? state.messages[state.messages.length - 1].seq : after,
        online: machineOnline(),
        serverTime: now(),
      };
    };

    if (!wait) return sendJson(res, 200, encode());

    /* 长轮询：有新消息立刻返回，否则最多等 wait 秒。 */
    const deadline = Date.now() + wait * 1000;
    const tick = () => {
      if (state.messages.some((m) => m.seq > after && m.from !== 'machine')) {
        return sendJson(res, 200, encode());
      }
      if (Date.now() >= deadline) return sendJson(res, 200, encode());
      setTimeout(tick, 500);
    };
    tick();
    return;
  }

  /* 远程用户发消息 */
  if (p === '/api/send' && req.method === 'POST') {
    if (!auth(req, url)) return sendJson(res, 401, { error: 'token 不正确' });
    const body = await readJson(req).catch((err) => err);
    if (body instanceof Error) return sendJson(res, body.status || 400, { error: body.message });
    const text = safeText(body.text, 4000).trim();
    if (!text) return sendJson(res, 400, { error: '消息为空' });
    const message = addMessage('user', text);
    console.log(`[channel] 远程用户: ${text.slice(0, 80)}`);
    return sendJson(res, 200, { message, state: publicState() });
  }

  /* 机房电脑回消息；顺带可带一张截图 */
  if (p === '/api/reply' && req.method === 'POST') {
    if (!auth(req, url)) return sendJson(res, 401, { error: 'token 不正确' });
    const body = await readJson(req).catch((err) => err);
    if (body instanceof Error) return sendJson(res, body.status || 400, { error: body.message });
    const text = safeText(body.text, 6000).trim();
    const attachment = body.attachment && body.attachment.url ? body.attachment : null;
    if (!text && !attachment) return sendJson(res, 400, { error: '回复为空' });
    state.machine.lastSeen = now();
    if (body.name) state.machine.name = safeText(body.name, 80);
    if (body.host) state.machine.host = safeText(body.host, 80);
    if (body.version) state.machine.version = safeText(body.version, 80);
    const message = addMessage('machine', text, attachment);
    console.log(`[channel] 机房电脑: ${text.slice(0, 80)}`);
    return sendJson(res, 200, { message });
  }

  /* 机房电脑上传截图等文件（base64） */
  if (p === '/api/upload' && req.method === 'POST') {
    if (!auth(req, url)) return sendJson(res, 401, { error: 'token 不正确' });
    const body = await readJson(req).catch((err) => err);
    if (body instanceof Error) return sendJson(res, body.status || 400, { error: body.message });
    const name = String(body.name || 'file.bin').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120);
    const data = Buffer.from(String(body.data || ''), 'base64');
    if (!data.length) return sendJson(res, 400, { error: '文件为空' });
    if (data.length > 8 * 1024 * 1024) return sendJson(res, 413, { error: '文件超过 8MB' });
    const stored = `up_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}-${name}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, stored), data);
    state.machine.lastSeen = now();
    saveSoon();
    const mime = String(body.mime || '');
    return sendJson(res, 200, {
      attachment: {
        url: `uploads/${encodeURIComponent(stored)}`,
        name,
        size: data.length,
        kind: mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(name) ? 'image' : 'file',
      },
    });
  }

  /* 浏览器端读取状态和消息 */
  if (p === '/api/state' && req.method === 'GET') {
    if (!auth(req, url)) return sendJson(res, 401, { error: 'token 不正确' });
    return sendJson(res, 200, publicState());
  }

  if (p === '/api/messages' && req.method === 'GET') {
    if (!auth(req, url)) return sendJson(res, 401, { error: 'token 不正确' });
    const after = Math.max(0, Number(url.searchParams.get('after') || 0));
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 200)));
    const all = state.messages.filter((m) => m.seq > after);
    return sendJson(res, 200, {
      messages: all.slice(-limit),
      cursor: state.messages.length ? state.messages[state.messages.length - 1].seq : 0,
      state: publicState(),
    });
  }

  /* 机房电脑拉取本机客户端脚本 */
  if (p === '/poll-client.js') return serveFile(res, path.join(ROOT, 'poll-client.js'), true);

  /* 截图等上传文件的读取（token 放查询参数） */
  if (p.startsWith('/uploads/')) {
    if (!auth(req, url)) return sendJson(res, 401, { error: 'token 不正确' });
    const name = path.basename(decodeURIComponent(p.slice('/uploads/'.length)));
    return serveFile(res, path.join(UPLOAD_DIR, name), true);
  }

  /* 单页界面 */
  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
  }

  return sendJson(res, 404, { error: '接口不存在' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error('[channel] 处理失败', err);
    if (!res.headersSent) sendJson(res, 500, { error: '服务内部错误' });
    else res.end();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[channel] ${CHANNEL_NAME} 已启动 http://${HOST}:${PORT}`);
  console.log(`[channel] 数据目录 ${DATA_DIR}`);
});

process.on('SIGTERM', () => {
  save();
  server.close(() => process.exit(0));
});
