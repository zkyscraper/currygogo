'use strict';

/**
 * 苦力狗工厂 · 机房端轮询客户端
 *
 * 放在机房电脑上跑。每 N 秒向 pm.currygogo.top 的「机房消息渠道」拉一次新消息，
 * 处理后在同一个渠道里回复。只用 HTTPS 出网，不需要 WebSocket，也不需要开入站端口。
 *
 * 用法：
 *   node poll-client.js --url https://pm.currygogo.top/channel --token <渠道令牌> \
 *        --name "MICROSO-D8GM63D" --interval 3000
 *
 * 支持的消息：
 *   /help            命令列表
 *   /status          主机、系统、运行时长、内存、磁盘、Node 版本
 *   /dir [路径]      列目录（默认当前目录）
 *   /shot            截一张当前屏幕并发回渠道
 *   其他文字         按关键词回答；都不命中就回显「收到」
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

/* ------------------------------------------------------------------ */
/* 参数                                                                */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith('--')) continue;
    const key = item.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const BASE = String(args.url || process.env.CHANNEL_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
const TOKEN = String(args.token || process.env.CHANNEL_TOKEN || '');
const NAME = String(args.name || os.hostname());
const INTERVAL = Math.max(1000, Number(args.interval || process.env.CHANNEL_INTERVAL || 3000));
const WAIT = Math.max(0, Math.min(20, Number(args.wait || 0)));
const STATE_FILE = path.resolve(String(args.state || path.join(__dirname, 'poll-client-state.json')));
const LOG_FILE = path.resolve(String(args.log || path.join(__dirname, 'poll-client.log')));
const REPLAY = Boolean(args.replay);
const VERSION = '1.0.0';

if (!TOKEN) {
  console.error('缺少 --token（渠道令牌）。');
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* 日志与状态                                                          */
/* ------------------------------------------------------------------ */

function stamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function log(...parts) {
  const line = `[${stamp()}] ${parts.join(' ')}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch (_) {}
}

function loadCursor() {
  try {
    const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (Number.isFinite(data.cursor)) return data.cursor;
  } catch (_) {}
  return null;
}

function saveCursor(cursor) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ cursor, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  } catch (_) {}
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

async function api(pathname, options = {}) {
  const url = `${BASE}${pathname}`;
  const headers = { 'x-channel-token': TOKEN, ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options.timeout || 45000),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }
  if (!response.ok) {
    throw Object.assign(new Error(data && data.error ? data.error : `HTTP ${response.status}`), {
      status: response.status,
    });
  }
  return data;
}

async function reply(text, attachment) {
  return api('/api/reply', {
    method: 'POST',
    body: { text, attachment: attachment || null, name: NAME, host: os.hostname(), version: VERSION },
  });
}

/* ------------------------------------------------------------------ */
/* 本机能力                                                            */
/* ------------------------------------------------------------------ */

function bytes(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Number(n) || 0;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)}${units[index]}`;
}

function statusText() {
  const memTotal = os.totalmem();
  const memFree = os.freemem();
  let disk = '未知';
  try {
    const stat = fs.statfsSync(process.platform === 'win32' ? 'C:\\' : '/');
    disk = `${bytes(stat.bavail * stat.bsize)} 可用 / ${bytes(stat.blocks * stat.bsize)}`;
  } catch (_) {}
  const lines = [
    `主机：${os.hostname()}`,
    `系统：${os.type()} ${os.release()} (${os.arch()})`,
    `用户：${os.userInfo().username}`,
    `Node：${process.version}`,
    `运行：${(os.uptime() / 3600).toFixed(1)} 小时`,
    `内存：${bytes(memFree)} 可用 / ${bytes(memTotal)}`,
    `磁盘：${disk}`,
    `时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    `客户端：${NAME} v${VERSION}`,
  ];
  return lines.join('\n');
}

function listDir(target) {
  const dir = path.resolve(target || process.cwd());
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const rows = entries.slice(0, 60).map((entry) => {
    if (entry.isDirectory()) return `[目录] ${entry.name}`;
    let size = '';
    try {
      size = bytes(fs.statSync(path.join(dir, entry.name)).size);
    } catch (_) {}
    return `[文件] ${entry.name}${size ? `  ${size}` : ''}`;
  });
  const more = entries.length > rows.length ? `\n……还有 ${entries.length - rows.length} 项` : '';
  return `目录：${dir}\n${rows.join('\n') || '（空）'}${more}`;
}

function runPowerShellFile(scriptFile, timeout = 25000) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile],
      { stdio: 'ignore', windowsHide: true }
    );
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (_) {}
      reject(new Error('PowerShell 超时'));
    }, timeout);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`PowerShell 退出码 ${code}`));
    });
  });
}

async function screenshot() {
  if (process.platform !== 'win32') throw new Error('截图只支持 Windows');
  const target = path.join(os.tmpdir(), `channel-shot-${Date.now()}.png`);
  const scriptFile = path.join(os.tmpdir(), `channel-shot-${Date.now()}.ps1`);
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds',
    '$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height',
    '$g = [System.Drawing.Graphics]::FromImage($bmp)',
    '$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)',
    `$bmp.Save('${target.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    '$g.Dispose(); $bmp.Dispose()',
  ].join('\n');
  fs.writeFileSync(scriptFile, script, 'utf8');
  try {
    await runPowerShellFile(scriptFile);
    return fs.readFileSync(target);
  } finally {
    try {
      fs.unlinkSync(scriptFile);
    } catch (_) {}
    try {
      fs.unlinkSync(target);
    } catch (_) {}
  }
}

/* ------------------------------------------------------------------ */
/* 处理消息                                                            */
/* ------------------------------------------------------------------ */

async function handle(message) {
  const text = String(message.text || '').trim();
  const lower = text.toLowerCase();

  if (text === '/help' || text === '帮助') {
    return [
      '可用命令：',
      '/status  主机、系统、内存、磁盘、时间',
      '/dir [路径]  列目录',
      '/shot  截当前屏幕发回',
      '/quit  退出轮询客户端',
      '其他文字：按关键词回答，没命中就回显。',
    ].join('\n');
  }

  if (text === '/quit') return '收到，客户端即将退出。';

  if (text === '/status' || text.includes('状态') || text.includes('主机')) {
    return statusText();
  }

  if (text.startsWith('/dir')) {
    const target = text.slice(4).trim();
    try {
      return listDir(target);
    } catch (err) {
      return `列目录失败：${err.message}`;
    }
  }

  if (text === '/shot' || text.includes('截图') || text.includes('屏幕')) {
    try {
      const image = await screenshot();
      const uploaded = await api('/api/upload', {
        method: 'POST',
        body: { name: `shot-${Date.now()}.png`, mime: 'image/png', data: image.toString('base64') },
      });
      return { text: `截图完成（${bytes(image.length)}），来自 ${os.hostname()}`, attachment: uploaded.attachment };
    } catch (err) {
      return `截图失败：${err.message}`;
    }
  }

  if (lower.startsWith('/echo ')) return text.slice(6);

  if (text.includes('时间') || text.includes('几点')) {
    return `现在是 ${new Date().toLocaleString('zh-CN', { hour12: false })}（${os.hostname()}）`;
  }

  if (text.includes('你好') || text.includes('在吗') || text.includes('喂')) {
    return `在。${os.hostname()} 在线，每 ${INTERVAL / 1000} 秒检查一次渠道。发 /help 看命令。`;
  }

  if (text.includes('名字') || text.includes('叫什么')) {
    return `这台电脑叫 ${os.hostname()}，当前用户 ${os.userInfo().username}。`;
  }

  return `收到：${text}\n—— 来自 ${os.hostname()}，第 ${message.seq} 条`;
}

/* ------------------------------------------------------------------ */
/* 主循环                                                              */
/* ------------------------------------------------------------------ */

let cursor = REPLAY ? 0 : loadCursor();
let stopping = false;

async function bootstrapCursor() {
  if (cursor !== null) return cursor;
  const data = await api('/api/messages?after=0&limit=1');
  log(`首次启动，从最新位置开始（cursor=${data.cursor}）。需要回放旧消息用 --replay。`);
  return data.cursor || 0;
}

async function loop() {
  log(`机房端已启动：${NAME} → ${BASE}，每 ${INTERVAL}ms 拉一次`);
  cursor = await bootstrapCursor();
  saveCursor(cursor);

  let failures = 0;
  while (!stopping) {
    try {
      const data = await api(
        `/api/poll?after=${cursor}${WAIT ? `&wait=${WAIT}` : ''}&name=${encodeURIComponent(NAME)}&host=${encodeURIComponent(
          os.hostname()
        )}`
      );
      failures = 0;
      const messages = Array.isArray(data.messages) ? data.messages : [];
      if (messages.length) {
        for (const message of messages) {
          cursor = Math.max(cursor, message.seq);
          saveCursor(cursor);
          log(`收到 #${message.seq}：${String(message.text || '').slice(0, 80)}`);
          let answer;
          try {
            answer = await handle(message);
          } catch (err) {
            answer = `处理失败：${err.message}`;
          }
          const text = typeof answer === 'string' ? answer : answer.text;
          const attachment = typeof answer === 'string' ? null : answer.attachment;
          await reply(text, attachment);
          log(`已回复 #${message.seq}：${String(text || '').slice(0, 80)}`);
          if (String(message.text || '').trim() === '/quit') {
            log('收到 /quit，退出。');
            process.exit(0);
          }
        }
        continue;
      }
      if (WAIT) continue;
    } catch (err) {
      failures += 1;
      const backoff = Math.min(30000, INTERVAL * Math.min(8, failures));
      log(`拉取失败（${err.status || ''}${err.message}），${backoff}ms 后重试`);
      await new Promise((resolve) => setTimeout(resolve, backoff));
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, INTERVAL));
  }
}

function stop(signal) {
  stopping = true;
  saveCursor(cursor || 0);
  log(`收到 ${signal}，已停止。`);
  setTimeout(() => process.exit(0), 200);
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

loop().catch((err) => {
  log(`启动失败：${err.message}`);
  process.exit(1);
});
