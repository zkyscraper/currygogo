'use strict';

/**
 * 曜阳远控 · 30 项验收测试
 * 前置条件：服务端与 YaoyangAgent 均已启动。
 * 用法：node test/qa.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');
const { chromium } = require('playwright-core');
const { findChromium } = require('./browser');

const BASE = process.env.YAOYANG_BASE || 'http://127.0.0.1:8686';
const WS_BASE = BASE.replace(/^http/, 'ws');
const AGENT_CONFIG = path.join(process.env.APPDATA || '', 'YaoyangRemote', 'agent-config.json');
const SHARED_ROOT = path.join(os.homedir(), 'Downloads', 'YaoyangRemote');
const INPUT_FILE = path.join(os.tmpdir(), 'yaoyang-input-test.txt');
const INPUT_READY = INPUT_FILE + '.ready';

const config = JSON.parse(fs.readFileSync(AGENT_CONFIG, 'utf8'));
const DEVICE_ID = config.DeviceId;
const PASSWORD = config.Password;
const DEVICE_NAME = config.Name;

const cases = [];
const results = [];
const activeViewers = new Set();
let browser = null;

function addCase(id, title, fn) {
  cases.push({ id, title, fn });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function ps(command, timeout = 20000) {
  return execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); ${command}`,
    ],
    { encoding: 'utf8', windowsHide: true, timeout }
  ).trim();
}

function psGui(command, timeout = 20000) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  }).trim();
}

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

async function apiConnect(deviceId = DEVICE_ID, password = PASSWORD) {
  const response = await fetch(`${BASE}/api/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId, password }),
  });
  let body = {};
  try {
    body = await response.json();
  } catch (_) {}
  return { status: response.status, body };
}

class Viewer {
  constructor(ws) {
    this.ws = ws;
    this.events = [];
    this.waiters = [];
    this.closed = false;
    this.closeInfo = null;
    this.auth = null;
    activeViewers.add(this);
    ws.on('message', (data, isBinary) => this.onMessage(data, isBinary));
    ws.on('close', (code, reason) => {
      this.closed = true;
      this.closeInfo = { code, reason: String(reason || '') };
      activeViewers.delete(this);
    });
    ws.on('error', () => {});
  }

  onMessage(data, isBinary) {
    if (isBinary) {
      const buf = Buffer.from(data);
      if (buf[0] === 0x53 && buf[1] === 0x52 && buf.length >= 20) {
        const jpegLength = buf.readUInt32BE(16);
        this.push({
          type: 'frame',
          width: buf.readUInt16BE(4),
          height: buf.readUInt16BE(6),
          monitor: buf[3],
          seq: buf.readUInt32BE(8),
          jpegLength,
          rawLength: buf.length,
          jpeg: buf.subarray(20, 20 + jpegLength),
        });
        return;
      }
      if (buf[0] === 0x53 && buf[1] === 0x46 && buf.length >= 16) {
        const direction = buf[2];
        if (direction === 2) {
          this.push({
            type: 'file-chunk',
            id: buf.readUInt32BE(4),
            offset: buf.readUInt32BE(8),
            data: buf.subarray(16, 16 + buf.readUInt32BE(12)),
          });
        }
      }
      return;
    }
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    if (msg.type === 'auth-ok') this.auth = msg;
    this.push(msg);
  }

  push(event) {
    this.events.push(event);
    for (let i = 0; i < this.waiters.length; i += 1) {
      const waiter = this.waiters[i];
      if (waiter.predicate(event)) {
        this.waiters.splice(i, 1);
        event.consumed = true;
        clearTimeout(waiter.timer);
        waiter.resolve(event);
        return;
      }
    }
  }

  waitFor(predicate, timeout = 7000) {
    const existing = this.events.find((event) => !event.consumed && predicate(event));
    if (existing) {
      existing.consumed = true;
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new Error('等待消息超时'));
        }, timeout),
      };
      this.waiters.push(waiter);
    });
  }

  send(payload) {
    this.ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
  }

  async bye() {
    if (this.closed) return;
    try {
      this.send({ type: 'bye' });
    } catch (_) {}
    await sleep(120);
    try {
      this.ws.close();
    } catch (_) {}
    await sleep(120);
  }

  terminate() {
    try {
      this.ws.terminate();
    } catch (_) {}
  }
}

async function openViewer(auth, options = {}) {
  const ws = new WebSocket(`${WS_BASE}/ws/viewer`, options);
  ws.binaryType = 'arraybuffer';
  const viewer = new Viewer(ws);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket 打开超时')), 8000);
    ws.once('open', () => {
      clearTimeout(timer);
      ws.send(JSON.stringify(auth));
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  return viewer;
}

async function newSession() {
  const conn = await apiConnect();
  assert(conn.status === 200, `获取连接票据失败: ${JSON.stringify(conn.body)}`);
  const viewer = await openViewer({ type: 'auth', ticket: conn.body.ticket });
  const auth = await viewer.waitFor((event) => event.type === 'auth-ok', 8000);
  return { viewer, auth, device: conn.body.device };
}

async function closeViewers(viewers) {
  for (const viewer of viewers) {
    if (!viewer) continue;
    try {
      await viewer.bye();
    } catch (_) {}
  }
}

async function cleanupViewers() {
  for (const viewer of [...activeViewers]) {
    try {
      viewer.terminate();
    } catch (_) {}
  }
  activeViewers.clear();
  await sleep(250);
}

function waitForFile(file, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (fs.existsSync(file)) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeout) {
        clearInterval(timer);
        reject(new Error(`等待文件超时: ${file}`));
      }
    }, 150);
  });
}

function stopInputWindow() {
  try {
    psGui(
      "Get-Process | Where-Object {$_.MainWindowTitle -eq 'Yaoyang Input Test'} | Stop-Process -Force -ErrorAction SilentlyContinue"
    );
  } catch (_) {}
}

async function startInputWindow() {
  stopInputWindow();
  for (const file of [INPUT_FILE, INPUT_READY]) {
    try {
      fs.unlinkSync(file);
    } catch (_) {}
  }
  const script = path.join(__dirname, 'input-window.ps1');
  psGui(
    `Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${script}'`
  );
  await waitForFile(INPUT_READY, 15000);
  await sleep(1800);
  psGui(
    "Add-Type -AssemblyName Microsoft.VisualBasic; $p=Get-Process | Where-Object {$_.MainWindowTitle -eq 'Yaoyang Input Test'} | Select-Object -First 1; if($p){ [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id) }"
  );
  await sleep(1200);
}

async function getBrowser() {
  if (!browser) {
    const executablePath = findChromium();
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      headless: true,
      args: ['--force-device-scale-factor=1'],
    });
  }
  return browser;
}

async function openUiSession(page) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.fill('#deviceId', DEVICE_ID);
  await page.fill('#password', PASSWORD);
  await page.click('#connectSubmit');
  await page.waitForURL('**/session.html', { timeout: 15000 });
  await page.waitForFunction(
    () => document.getElementById('overlay').classList.contains('hidden'),
    { timeout: 20000 }
  );
  await page.waitForTimeout(800);
}

/* ============================================================
   A. 服务与 HTTP（1–10）
   ============================================================ */

addCase('A1', '健康检查接口返回服务与在线设备状态', async () => {
  const response = await fetch(`${BASE}/api/health`);
  assertEqual(response.status, 200, '健康检查状态码');
  const body = await response.json();
  assert(body.ok === true, 'ok 应为 true');
  assert(typeof body.version === 'string' && body.version.length > 0, '缺少 version');
  assert(body.online >= 1, `在线设备数应 >= 1，实际 ${body.online}`);
  assert(body.devices >= 1, `设备总数应 >= 1，实际 ${body.devices}`);
});

addCase('A2', '落地页与会话页可访问且带安全响应头', async () => {
  const landing = await fetch(`${BASE}/`);
  assertEqual(landing.status, 200, '落地页状态码');
  const csp = landing.headers.get('content-security-policy') || '';
  assert(csp.includes("script-src 'self'"), 'CSP 应限制脚本为 self');
  assertEqual(landing.headers.get('x-frame-options'), 'DENY', 'X-Frame-Options');
  const html = await landing.text();
  assert(html.includes('连接远程设备'), '落地页缺少连接表单');
  assert(html.includes('/js/landing.js'), '落地页缺少脚本引用');
  assert(!/<script(?![^>]*\bsrc=)/i.test(html), '落地页不应包含内联脚本');

  const session = await fetch(`${BASE}/session.html`);
  assertEqual(session.status, 200, '会话页状态码');
  const sessionHtml = await session.text();
  assert(sessionHtml.includes('远程会话'), '会话页标题缺失');
  assert(sessionHtml.includes('/js/session.js'), '会话页脚本引用缺失');
});

addCase('A3', '主机端下载支持 HEAD/GET 且是有效 PE 文件', async () => {
  const head = await fetch(`${BASE}/download/agent.exe`, { method: 'HEAD' });
  assertEqual(head.status, 200, 'HEAD 状态码');
  const exe = path.join(__dirname, '..', 'agent', 'dist', 'YaoyangAgent.exe');
  const stat = fs.statSync(exe);
  assertEqual(Number(head.headers.get('content-length')), stat.size, 'Content-Length');
  assert(
    (head.headers.get('content-disposition') || '').includes('YaoyangAgent.exe'),
    '缺少下载文件名'
  );

  const get = await fetch(`${BASE}/download/agent.exe`);
  assertEqual(get.status, 200, 'GET 状态码');
  const bytes = Buffer.from(await get.arrayBuffer());
  assertEqual(bytes[0], 0x4d, 'PE 头 M');
  assertEqual(bytes[1], 0x5a, 'PE 头 Z');
  assertEqual(bytes.length, stat.size, '下载文件大小');
});

addCase('A4', '连接接口校验设备号与密码格式', async () => {
  const badId = await fetch(`${BASE}/api/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: '123', password: 'ABCDEF' }),
  });
  assertEqual(badId.status, 400, '错误设备号状态码');
  assertEqual((await badId.json()).code, 'bad-id', '错误设备号错误码');

  const noPassword = await fetch(`${BASE}/api/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: DEVICE_ID, password: '' }),
  });
  assertEqual(noPassword.status, 400, '空密码状态码');
  assertEqual((await noPassword.json()).code, 'bad-password', '空密码错误码');

  const malformed = await fetch(`${BASE}/api/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  assertEqual(malformed.status, 400, '非法 JSON 状态码');
});

addCase('A5', '错误密码与不存在设备返回同一套模糊错误', async () => {
  const wrong = await apiConnect(DEVICE_ID, 'ZZZZZZ');
  assertEqual(wrong.status, 401, '错误密码状态码');
  const unknown = await apiConnect('900000001', 'ZZZZZZ');
  assertEqual(unknown.status, 401, '不存在设备状态码');
  assertEqual(wrong.body.code, unknown.body.code, '错误码应一致');
  assertEqual(wrong.body.error, unknown.body.error, '错误文案应一致');
  assert(!/不存在|未找到|not found/i.test(wrong.body.error), '错误文案不应泄露设备存在性');
});

addCase('A6', '控制端密码失败达到阈值后被限流', async () => {
  const id = `9${String(crypto.randomInt(0, 100000000)).padStart(8, '0')}`;
  assertEqual(id.length, 9, '测试设备号长度');
  for (let i = 0; i < 6; i += 1) {
    const attempt = await apiConnect(id, 'WRONG1');
    assertEqual(attempt.status, 401, `第 ${i + 1} 次失败应为 401`);
  }
  const blocked = await apiConnect(id, 'WRONG1');
  assertEqual(blocked.status, 429, '第 7 次应为 429');
  assertEqual(blocked.body.code, 'rate-limited', '限流错误码');
  assert(Number(blocked.body.retryAfter) > 0, '应返回 retryAfter');
});

addCase('A7', '静态服务器阻止目录穿越', async () => {
  const response = await fetch(`${BASE}/%2e%2e%2fserver%2fserver.js`);
  assert([403, 404].includes(response.status), `目录穿越响应异常: ${response.status}`);
  const body = await response.text();
  assert(!body.includes('require('), '不应返回服务器源码');
});

addCase('A8', '不支持的 HTTP 方法被拒绝', async () => {
  const response = await fetch(`${BASE}/api/health`, { method: 'POST' });
  assertEqual(response.status, 405, 'POST /api/health 应为 405');
});

addCase('A9', '跨站 Origin 的 WebSocket 被拒绝', async () => {
  const url = `${WS_BASE}/ws/viewer`;
  const status = await new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin: 'http://evil.example' });
    const timer = setTimeout(() => reject(new Error('Origin 校验超时')), 5000);
    ws.on('open', () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error('恶意 Origin 被错误接受'));
    });
    ws.on('unexpected-response', (req, res) => {
      clearTimeout(timer);
      res.resume();
      resolve(res.statusCode);
    });
    ws.on('error', () => {});
  });
  assertEqual(status, 403, '跨站 Origin 应返回 403');
});

addCase('A10', '会话与鉴权事件写入审计日志', async () => {
  const { viewer, auth } = await newSession();
  assert(auth.sessionId, '会话 ID 缺失');
  await viewer.bye();
  await sleep(400);
  const log = fs.readFileSync(path.join(__dirname, '..', 'data', 'audit.log'), 'utf8');
  assert(log.includes('"event":"session-start"'), '审计日志缺少 session-start');
  assert(log.includes('"event":"session-end"'), '审计日志缺少 session-end');
  assert(log.includes(`"deviceId":"${DEVICE_ID}"`), '审计日志缺少设备号');
});

/* ============================================================
   B. 会话协议（11–18）
   ============================================================ */

addCase('B11', '伪造连接票据被拒绝', async () => {
  const viewer = await openViewer({ type: 'auth', ticket: 'not-a-real-ticket' });
  const error = await viewer.waitFor((event) => event.type === 'auth-error', 5000);
  assertEqual(error.code, 'ticket-invalid', '伪造票据错误码');
  await viewer.bye();
});

addCase('B12', '有效票据建立会话且只能使用一次', async () => {
  const conn = await apiConnect();
  assertEqual(conn.status, 200, '获取票据');
  const viewer = await openViewer({ type: 'auth', ticket: conn.body.ticket });
  const auth = await viewer.waitFor((event) => event.type === 'auth-ok', 8000);
  assertEqual(auth.device.id, DEVICE_ID, '设备号');
  assert(auth.resumeToken && auth.resumeToken.length >= 32, '缺少恢复令牌');
  await viewer.bye();
  await sleep(250);

  const replay = await openViewer({ type: 'auth', ticket: conn.body.ticket });
  const error = await replay.waitFor((event) => event.type === 'auth-error', 5000);
  assertEqual(error.code, 'ticket-invalid', '票据重放应失败');
  await replay.bye();
});

addCase('B13', '同一设备第二个控制端被拒绝', async () => {
  const first = await apiConnect();
  const second = await apiConnect();
  assertEqual(first.status, 200, '第一张票据');
  assertEqual(second.status, 200, '第二张票据');
  const viewer1 = await openViewer({ type: 'auth', ticket: first.body.ticket });
  await viewer1.waitFor((event) => event.type === 'auth-ok', 8000);
  const viewer2 = await openViewer({ type: 'auth', ticket: second.body.ticket });
  const error = await viewer2.waitFor((event) => event.type === 'auth-error', 5000);
  assertEqual(error.code, 'busy', '第二控制端错误码');
  await viewer2.bye();
  await viewer1.bye();
});

addCase('B14', '首帧包含合法 JPEG 与正确尺寸', async () => {
  const { viewer } = await newSession();
  viewer.send({ type: 'quality', fps: 10, quality: 65, scale: 1 });
  const frame = await viewer.waitFor((event) => event.type === 'frame', 10000);
  assert(frame.width >= 800 && frame.height >= 600, `画面尺寸异常 ${frame.width}x${frame.height}`);
  assert(frame.jpegLength > 1000, `JPEG 太小: ${frame.jpegLength}`);
  assertEqual(frame.rawLength, 20 + frame.jpegLength, '帧总长度');
  assertEqual(frame.jpeg[0], 0xff, 'JPEG SOI 第 1 字节');
  assertEqual(frame.jpeg[1], 0xd8, 'JPEG SOI 第 2 字节');
  assertEqual(frame.jpeg[frame.jpeg.length - 2], 0xff, 'JPEG EOI 第 1 字节');
  assertEqual(frame.jpeg[frame.jpeg.length - 1], 0xd9, 'JPEG EOI 第 2 字节');
  await viewer.bye();
});

addCase('B15', '显示器列表与实时统计字段完整', async () => {
  const { viewer } = await newSession();
  const monitors = await viewer.waitFor((event) => event.type === 'monitors', 8000);
  assert(Array.isArray(monitors.monitors) && monitors.monitors.length >= 1, '显示器列表为空');
  const primary = monitors.monitors[0];
  assert(primary.width > 0 && primary.height > 0, '显示器尺寸无效');
  assert(primary.primary === true, '首显示器应为 primary');

  const stats = await viewer.waitFor((event) => event.type === 'stats', 10000);
  assert(stats.fps > 0, `fps 异常: ${stats.fps}`);
  assert(stats.kbps > 0, `kbps 异常: ${stats.kbps}`);
  assert(stats.width > 0 && stats.height > 0, '统计分辨率无效');
  assert(typeof stats.captureMs === 'number', '缺少 captureMs');
  await viewer.bye();
});

addCase('B16', 'Ping/Pong 往返延迟可测', async () => {
  const { viewer } = await newSession();
  const sentAt = Date.now();
  viewer.send({ type: 'ping', t: sentAt });
  const pong = await viewer.waitFor((event) => event.type === 'pong', 5000);
  assertEqual(pong.t, sentAt, 'pong 应回显时间戳');
  const rtt = Date.now() - sentAt;
  assert(rtt < 1500, `局域网往返延迟过高: ${rtt}ms`);
  await viewer.bye();
});

addCase('B17', '画质预设可改变实际传输分辨率', async () => {
  const { viewer } = await newSession();
  const monitors = await viewer.waitFor((event) => event.type === 'monitors', 8000);
  const monitor = monitors.monitors[0];
  const expectedWidth = Math.round(monitor.width * 0.5);
  const expectedHeight = Math.round(monitor.height * 0.5);
  viewer.send({ type: 'quality', fps: 8, quality: 50, scale: 0.5 });
  viewer.send({ type: 'keyframe' });
  const frame = await viewer.waitFor(
    (event) =>
      event.type === 'frame' && event.width === expectedWidth && event.height === expectedHeight,
    12000
  );
  assertEqual(frame.width, expectedWidth, '缩放后宽度');
  assertEqual(frame.height, expectedHeight, '缩放后高度');
  await viewer.bye();
});

addCase('B18', '控制端掉线后可用恢复令牌继续会话', async () => {
  const { viewer: first, auth } = await newSession();
  const oldSessionId = auth.sessionId;
  await first.waitFor((event) => event.type === 'frame', 8000);
  first.terminate();
  await sleep(600);

  const resumed = await openViewer({ type: 'auth', resumeToken: auth.resumeToken });
  const auth2 = await resumed.waitFor((event) => event.type === 'auth-ok', 8000);
  assert(auth2.sessionId !== oldSessionId, '恢复后应创建新的会话 ID');
  const frame = await resumed.waitFor((event) => event.type === 'frame', 10000);
  assert(frame.width > 0, '恢复后没有画面');
  await resumed.bye();
});

/* ============================================================
   C. 输入、剪贴板与文件（19–26）
   ============================================================ */

addCase('C19', '鼠标移动坐标映射准确', async () => {
  const { viewer } = await newSession();
  const monitors = await viewer.waitFor((event) => event.type === 'monitors', 8000);
  const monitor = monitors.monitors[0];
  viewer.send({ type: 'quality', fps: 8, quality: 50, scale: 1 });
  viewer.send({ type: 'keyframe' });
  await viewer.waitFor(
    (event) => event.type === 'frame' && event.width === monitor.width,
    10000
  );

  const targetX = monitor.x + Math.min(500, monitor.width - 1);
  const targetY = monitor.y + Math.min(300, monitor.height - 1);
  viewer.send({ type: 'input', a: 'm', x: targetX - monitor.x, y: targetY - monitor.y });
  await sleep(500);
  const pos = ps(
    'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; "$($p.X),$($p.Y)"'
  );
  const [actualX, actualY] = pos.split(',').map(Number);
  assert(Math.abs(actualX - targetX) <= 4, `鼠标 X 偏差: 实际 ${actualX}，期望 ${targetX}`);
  assert(Math.abs(actualY - targetY) <= 4, `鼠标 Y 偏差: 实际 ${actualY}，期望 ${targetY}`);
  await viewer.bye();
});

addCase('C20', '中文 Unicode 输入与组合键可用', async () => {
  await startInputWindow();
  const { viewer } = await newSession();
  try {
    viewer.send({ type: 'text', text: 'QA中文输入' });
    await sleep(1600);
    let content = fs.existsSync(INPUT_FILE) ? fs.readFileSync(INPUT_FILE, 'utf8') : '';
    assert(content.includes('QA中文输入'), `中文输入失败: ${JSON.stringify(content)}`);

    viewer.send({ type: 'key', vk: 13, down: true, ext: false });
    viewer.send({ type: 'key', vk: 13, down: false, ext: false });
    await sleep(120);
    viewer.send({ type: 'text', text: 'line2' });
    await sleep(1300);
    content = fs.readFileSync(INPUT_FILE, 'utf8');
    assert(content.includes('\n') && content.includes('line2'), 'Enter 键输入失败');

    viewer.send({ type: 'key', vk: 16, down: true, ext: false });
    viewer.send({ type: 'key', vk: 36, down: true, ext: true });
    viewer.send({ type: 'key', vk: 36, down: false, ext: true });
    viewer.send({ type: 'key', vk: 16, down: false, ext: false });
    await sleep(150);
    viewer.send({ type: 'text', text: 'REPLACED' });
    await sleep(1300);
    content = fs.readFileSync(INPUT_FILE, 'utf8');
    assert(content.includes('REPLACED'), 'Shift+Home 后输入失败');
    assert(!content.includes('line2'), 'Shift+Home 没有选中当前行');
  } finally {
    await viewer.bye();
    stopInputWindow();
  }
});

addCase('C21', '剪贴板主机与浏览器双向同步', async () => {
  const hostSeed = `QA-HOST-${Date.now()}`;
  ps(`Set-Clipboard -Value '${hostSeed}'`);
  await sleep(600);
  const { viewer } = await newSession();
  try {
    const fromHost = await viewer.waitFor((event) => event.type === 'clipboard', 6000);
    assert(fromHost.text.includes(hostSeed), `主机剪贴板未同步: ${JSON.stringify(fromHost.text)}`);

    const viewerSeed = `QA-VIEWER-${Date.now()}`;
    viewer.send({ type: 'clipboard', text: viewerSeed });
    await sleep(1000);
    const hostValue = ps('Get-Clipboard -Raw').replace(/\r?\n$/, '');
    assertEqual(hostValue, viewerSeed, '浏览器到主机剪贴板');
  } finally {
    await viewer.bye();
    try {
      ps("Set-Clipboard -Value ' '");
    } catch (_) {}
  }
});

addCase('C22', '共享目录文件列表可读取', async () => {
  fs.mkdirSync(SHARED_ROOT, { recursive: true });
  const { viewer } = await newSession();
  try {
    viewer.send({ type: 'file-list', requestId: 'qa-list', path: '' });
    const result = await viewer.waitFor(
      (event) => event.type === 'file-list-result' && event.requestId === 'qa-list',
      8000
    );
    assertEqual(result.ok, true, '文件列表应成功');
    assert(result.root.includes('YaoyangRemote'), `共享目录异常: ${result.root}`);
    assert(Array.isArray(result.entries), 'entries 应为数组');
  } finally {
    await viewer.bye();
  }
});

addCase('C23', '文件上传后落盘内容一致', async () => {
  const name = `qa-upload-${Date.now()}.bin`;
  const data = crypto.randomBytes(150 * 1024 + 37);
  const { viewer } = await newSession();
  const id = (crypto.randomBytes(4).readUInt32BE(0) & 0x3fffffff) || 1;
  try {
    viewer.send({ type: 'file-start', id, name, size: data.length });
    const accept = await viewer.waitFor(
      (event) => event.type === 'file-accept' && Number(event.id) === id,
      8000
    );
    assertEqual(accept.ok, true, `主机拒绝上传: ${accept.error || ''}`);
    for (let offset = 0; offset < data.length; offset += 65536) {
      const slice = data.subarray(offset, Math.min(offset + 65536, data.length));
      const chunk = Buffer.alloc(16 + slice.length);
      chunk[0] = 0x53;
      chunk[1] = 0x46;
      chunk[2] = 1;
      chunk.writeUInt32BE(id, 4);
      chunk.writeUInt32BE(offset, 8);
      chunk.writeUInt32BE(slice.length, 12);
      slice.copy(chunk, 16);
      viewer.ws.send(chunk);
      if ((offset / 65536) % 4 === 0) await sleep(3);
    }
    viewer.send({ type: 'file-end', id });
    const saved = await viewer.waitFor(
      (event) => event.type === 'file-saved' && Number(event.id) === id,
      12000
    );
    assertEqual(saved.ok, true, `保存失败: ${saved.error || ''}`);
    const savedPath = path.join(SHARED_ROOT, saved.name);
    assert(fs.existsSync(savedPath), '上传文件未落盘');
    assert(fs.readFileSync(savedPath).equals(data), '上传文件内容不一致');
    fs.unlinkSync(savedPath);
  } finally {
    await viewer.bye();
  }
});

addCase('C24', '文件下载字节完整', async () => {
  fs.mkdirSync(SHARED_ROOT, { recursive: true });
  const name = `qa-download-${Date.now()}.bin`;
  const data = crypto.randomBytes(90 * 1024 + 19);
  fs.writeFileSync(path.join(SHARED_ROOT, name), data);
  const { viewer } = await newSession();
  try {
    viewer.send({ type: 'file-download', path: name });
    const begin = await viewer.waitFor((event) => event.type === 'file-begin', 8000);
    assertEqual(begin.name, name, '下载文件名');
    const id = Number(begin.id);
    const chunks = [];
    let received = 0;
    while (received < data.length) {
      const chunk = await viewer.waitFor(
        (event) => event.type === 'file-chunk' && Number(event.id) === id,
        10000
      );
      chunks.push(chunk.data);
      received += chunk.data.length;
    }
    const end = await viewer.waitFor(
      (event) => event.type === 'file-end' && Number(event.id) === id,
      8000
    );
    assertEqual(end.ok, true, `下载失败: ${end.error || ''}`);
    const downloaded = Buffer.concat(chunks);
    assert(downloaded.equals(data), '下载文件内容不一致');
  } finally {
    await viewer.bye();
    try {
      fs.unlinkSync(path.join(SHARED_ROOT, name));
    } catch (_) {}
  }
});

addCase('C25', '文件接口阻止越权目录访问', async () => {
  const { viewer } = await newSession();
  try {
    viewer.send({ type: 'file-list', requestId: 'qa-traversal', path: '../' });
    const result = await viewer.waitFor(
      (event) => event.type === 'file-list-result' && event.requestId === 'qa-traversal',
      8000
    );
    assertEqual(result.ok, false, '越权目录不应成功');
    assert(result.error && /路径|目录/.test(result.error), `越权错误信息异常: ${result.error}`);

    viewer.send({ type: 'file-download', path: '../server/server.js' });
    const error = await viewer.waitFor((event) => event.type === 'file-error', 8000);
    assert(/路径|目录/.test(error.message || ''), `下载越权错误异常: ${error.message}`);
  } finally {
    await viewer.bye();
  }
});

addCase('C26', '上传字节数不符时拒绝并清理文件', async () => {
  const name = `qa-mismatch-${Date.now()}.bin`;
  const { viewer } = await newSession();
  const id = (crypto.randomBytes(4).readUInt32BE(0) & 0x3fffffff) || 2;
  try {
    viewer.send({ type: 'file-start', id, name, size: 1000 });
    const accept = await viewer.waitFor(
      (event) => event.type === 'file-accept' && Number(event.id) === id,
      8000
    );
    assertEqual(accept.ok, true, '开始上传失败');

    const chunk = Buffer.alloc(16 + 100);
    chunk[0] = 0x53;
    chunk[1] = 0x46;
    chunk[2] = 1;
    chunk.writeUInt32BE(id, 4);
    chunk.writeUInt32BE(0, 8);
    chunk.writeUInt32BE(100, 12);
    viewer.ws.send(chunk);
    viewer.send({ type: 'file-end', id });

    const saved = await viewer.waitFor(
      (event) => event.type === 'file-saved' && Number(event.id) === id,
      10000
    );
    assertEqual(saved.ok, false, '字节不足时应保存失败');
    assert(/大小|size/i.test(saved.error || ''), `错误信息异常: ${saved.error}`);
    const files = fs.readdirSync(SHARED_ROOT);
    assert(!files.includes(name), '失败的上传文件未被清理');
  } finally {
    await viewer.bye();
  }
});

/* ============================================================
   D. 恢复与浏览器 UI（27–30）
   ============================================================ */

addCase('D27', '主机端重启后 60 秒内自动恢复会话', async () => {
  const { viewer } = await newSession();
  try {
    await viewer.waitFor((event) => event.type === 'frame', 8000);
    ps('Stop-Process -Name YaoyangAgent -Force -ErrorAction SilentlyContinue');
    await viewer.waitFor((event) => event.type === 'agent-offline', 10000);

    const exe = path.join(__dirname, '..', 'agent', 'dist', 'YaoyangAgent.exe');
    psGui(
      `Start-Process -FilePath '${exe}' -WorkingDirectory '${path.dirname(
        exe
      )}' -WindowStyle Hidden`
    );
    await viewer.waitFor((event) => event.type === 'agent-online', 15000);
    const frame = await viewer.waitFor(
      (event) => event.type === 'frame' && event.width > 0,
      15000
    );
    assert(frame.width > 0, '重连后没有画面');
    await sleep(500);
    const health = await (await fetch(`${BASE}/api/health`)).json();
    assertEqual(health.online, 1, '重连后在线设备数');
  } finally {
    await viewer.bye();
  }
});

addCase('D28', '浏览器端完成连接、画面与工具栏操作', async () => {
  const b = await getBrowser();
  const page = await b.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    assert((await page.title()).includes('曜阳远控'), '落地页标题');
    await page.click('#connectSubmit');
    await sleep(200);
    const error = await page.textContent('#formError');
    assert(error && error.includes('设备号'), '空表单应提示设备号错误');

    await page.fill('#deviceId', DEVICE_ID);
    await page.fill('#password', PASSWORD);
    await page.click('#connectSubmit');
    await page.waitForURL('**/session.html', { timeout: 15000 });
    await page.waitForFunction(
      () => document.getElementById('overlay').classList.contains('hidden'),
      { timeout: 20000 }
    );
    await page.waitForTimeout(1200);
    const ui = await page.evaluate(() => {
      const canvas = document.getElementById('screen');
      return {
        device: document.getElementById('deviceName').textContent,
        width: canvas.width,
        height: canvas.height,
        fps: Number(document.getElementById('metricFps').textContent),
        monitorOptions: document.getElementById('monitorSelect').options.length,
      };
    });
    assert(ui.device.includes(DEVICE_NAME), `设备名未显示: ${ui.device}`);
    assert(ui.width > 0 && ui.height > 0, 'Canvas 未收到画面');
    assert(ui.fps > 0, `帧率未更新: ${ui.fps}`);
    assert(ui.monitorOptions >= 1, '显示器选项为空');
    await page.selectOption('#qualityPreset', 'smooth');
    assertEqual(await page.inputValue('#qualityPreset'), 'smooth', '画质选择');
    assertEqual(errors.length, 0, `页面错误: ${errors.join('; ')}`);

    await page.click('#disconnectBtn');
    await page.waitForSelector('#disconnectModal.show');
    await page.click('#confirmDisconnect');
    await page.waitForURL(`${BASE}/`, { timeout: 8000 });
  } finally {
    await page.close();
  }
});

addCase('D29', '浏览器端文件/剪贴板面板与断开确认可用', async () => {
  const b = await getBrowser();
  const page = await b.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await openUiSession(page);
    await page.click('#filesBtn');
    await page.waitForFunction(
      () => {
        const list = document.getElementById('fileList');
        return list && (list.querySelector('.file-empty') || list.querySelector('.file-row'));
      },
      { timeout: 10000 }
    );
    const fileUi = await page.evaluate(() => ({
      root: document.getElementById('sharedRoot').textContent,
      loading: !!document.querySelector('.file-loading'),
    }));
    assert(fileUi.root.includes('共享文件夹'), '文件面板标题异常');
    assertEqual(fileUi.loading, false, '文件列表仍在加载');

    await page.click('.panel-tab[data-panel="clipboard"]');
    assert(await page.isVisible('#clipboardText'), '剪贴板面板未打开');
    assert(await page.isVisible('#autoClipboard'), '自动同步选项缺失');

    await page.click('#disconnectBtn');
    await page.waitForSelector('#disconnectModal.show');
    await page.click('#cancelDisconnect');
    await sleep(300);
    const modalOpen = await page.evaluate(() =>
      document.getElementById('disconnectModal').classList.contains('show')
    );
    assertEqual(modalOpen, false, '取消后弹窗应关闭');
    assertEqual(errors.length, 0, `页面错误: ${errors.join('; ')}`);

    await page.click('#disconnectBtn');
    await page.click('#confirmDisconnect');
    await page.waitForURL(`${BASE}/`, { timeout: 8000 });
  } finally {
    await page.close();
  }
});

addCase('D30', '手机视口下落地页无横向溢出', async () => {
  const b = await getBrowser();
  const context = await b.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const layout = await page.evaluate(() => {
      const card = document.querySelector('.connect-card').getBoundingClientRect();
      return {
        innerWidth,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        cardRight: card.right,
        cardWidth: card.width,
      };
    });
    assertEqual(layout.scrollWidth, layout.clientWidth, '页面存在横向溢出');
    assert(layout.cardRight <= layout.innerWidth + 1, '连接卡片超出视口');
    assert(layout.cardWidth > 280, '连接卡片宽度异常');
    assert(await page.isVisible('#connectSubmit'), '手机端连接按钮不可见');
  } finally {
    await context.close();
  }
});

/* ============================================================
   执行
   ============================================================ */

async function main() {
  if (cases.length !== 30) {
    throw new Error(`测试用例数量应为 30，实际 ${cases.length}`);
  }
  console.log(`\n曜阳远控 · 30 项验收测试`);
  console.log(`设备: ${DEVICE_ID} · ${DEVICE_NAME}`);
  console.log('='.repeat(72));

  for (const testCase of cases) {
    const started = Date.now();
    try {
      await testCase.fn();
      const elapsed = Date.now() - started;
      results.push({ id: testCase.id, title: testCase.title, status: 'PASS', ms: elapsed });
      console.log(`PASS  ${testCase.id}  ${testCase.title}  (${elapsed}ms)`);
    } catch (error) {
      const elapsed = Date.now() - started;
      results.push({
        id: testCase.id,
        title: testCase.title,
        status: 'FAIL',
        ms: elapsed,
        error: error.message || String(error),
      });
      console.log(`FAIL  ${testCase.id}  ${testCase.title}  (${elapsed}ms)`);
      console.log(`      ${error.message || error}`);
    } finally {
      await cleanupViewers();
      if (testCase.id === 'C20') stopInputWindow();
    }
  }

  if (browser) await browser.close();
  const passed = results.filter((result) => result.status === 'PASS').length;
  const failed = results.length - passed;
  console.log('='.repeat(72));
  console.log(`总计 ${results.length} 项：通过 ${passed}，失败 ${failed}`);
  fs.writeFileSync(
    path.join(__dirname, 'qa-results.json'),
    JSON.stringify({ device: DEVICE_ID, at: new Date().toISOString(), results }, null, 2)
  );
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('测试运行器异常:', error);
  if (browser) browser.close().catch(() => {});
  process.exit(2);
});
