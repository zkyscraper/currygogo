'use strict';

/**
 * 完整端到端测试：鉴权、画面、键鼠、剪贴板、文件上传/下载。
 * 运行前需启动 server 与 YaoyangAgent。
 * 用法：node test/e2e.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');

const base = process.env.YAOYANG_BASE || 'http://127.0.0.1:8686';
const wsBase = base.replace(/^http/, 'ws');

function agentConfig() {
  return JSON.parse(
    fs.readFileSync(path.join(process.env.APPDATA, 'YaoyangRemote', 'agent-config.json'), 'utf8')
  );
}

function ps(script) {
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true }
  ).trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const config = agentConfig();
  const deviceId = process.argv[2] || config.DeviceId;
  const password = process.argv[3] || config.Password;
  const sharedRoot = path.join(os.homedir(), 'Downloads', 'YaoyangRemote');
  fs.mkdirSync(sharedRoot, { recursive: true });

  const health = await (await fetch(`${base}/api/health`)).json();
  console.log('[env] server', health.version, 'online', health.online);
  if (!health.online) throw new Error('主机端不在线');

  const clipboardSeed = `YAOYANG-CLIP-${Date.now()}`;
  ps(`Set-Clipboard -Value '${clipboardSeed}'`);
  await sleep(400);

  const response = await fetch(`${base}/api/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId, password }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error('鉴权失败: ' + JSON.stringify(payload));
  console.log('[ok] 鉴权', payload.device.name);

  const ws = new WebSocket(`${wsBase}/ws/viewer`);
  ws.binaryType = 'arraybuffer';

  let authOk = false;
  let clipboardFromHost = null;
  let frameCount = 0;
  let stats = null;
  let uploadAccept = null;
  let uploadSaved = null;
  let downloadBegin = null;
  let downloadEnd = null;
  const downloads = new Map();
  const waiters = [];

  function waitFor(predicate, timeout = 8000) {
    return new Promise((resolve, reject) => {
      const existing = waiters.find((w) => w.predicate);
      const waiter = { predicate, resolve, reject };
      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error('等待消息超时'));
      }, timeout);
      waiter.resolve = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      waiters.push(waiter);
    });
  }

  function dispatch(msg) {
    for (let i = 0; i < waiters.length; i += 1) {
      if (waiters[i].predicate(msg)) {
        const waiter = waiters.splice(i, 1)[0];
        waiter.resolve(msg);
        return;
      }
    }
  }

  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'auth', ticket: payload.ticket }));
  });

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const buf = Buffer.from(data);
      if (buf[0] === 0x53 && buf[1] === 0x52) {
        frameCount += 1;
        return;
      }
      if (buf[0] === 0x53 && buf[1] === 0x46) {
        const dir = buf[2];
        const id = buf.readUInt32BE(4);
        const offset = buf.readUInt32BE(8);
        const length = buf.readUInt32BE(12);
        if (dir === 2) {
          const dl = downloads.get(id);
          if (dl) {
            if (offset !== dl.received) dl.corrupt = true;
            dl.chunks.push(buf.subarray(16, 16 + length));
            dl.received += length;
          }
        }
        return;
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    switch (msg.type) {
      case 'auth-ok':
        authOk = true;
        break;
      case 'auth-error':
        console.error('[fail] 鉴权错误', msg);
        process.exit(1);
        break;
      case 'clipboard':
        if (clipboardFromHost === null) clipboardFromHost = msg.text;
        break;
      case 'stats':
        stats = msg;
        break;
      case 'file-accept':
        uploadAccept = msg;
        break;
      case 'file-saved':
        uploadSaved = msg;
        break;
      case 'file-begin':
        downloadBegin = msg;
        downloads.set(Number(msg.id), { chunks: [], received: 0, corrupt: false });
        break;
      case 'file-end':
        downloadEnd = msg;
        break;
      default:
        break;
    }
    dispatch(msg);
  });

  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  if (!authOk) await waitFor((msg) => msg.type === 'auth-ok', 10000);
  console.log('[ok] 会话建立');

  ws.send(JSON.stringify({ type: 'quality', fps: 12, quality: 65, scale: 0.85 }));
  ws.send(JSON.stringify({ type: 'keyframe' }));
  await waitFor((msg) => msg.type === 'stats', 10000);
  await sleep(600);
  if (!frameCount) throw new Error('未收到画面帧');
  console.log('[ok] 画面帧', frameCount, '统计', `${stats.fps}fps`, `${stats.width}x${stats.height}`);

  // 剪贴板：主机 -> 浏览器
  if (clipboardFromHost === null) {
    try {
      await waitFor((msg) => msg.type === 'clipboard', 3000);
    } catch (_) {}
  }
  if (clipboardFromHost === null) {
    console.warn('[warn] 未收到主机剪贴板快照（可能本机剪贴板为空或正被占用）');
  } else if (clipboardFromHost !== clipboardSeed) {
    console.warn('[warn] 主机剪贴板内容与预期不同:', JSON.stringify(clipboardFromHost));
  } else {
    console.log('[ok] 剪贴板 主机 -> 浏览器');
  }

  // 剪贴板：浏览器 -> 主机
  const viewerClipboard = `FROM-VIEWER-${Date.now()}`;
  ws.send(JSON.stringify({ type: 'clipboard', text: viewerClipboard }));
  await sleep(900);
  const hostClipboard = ps('Get-Clipboard -Raw').replace(/\r?\n$/, '');
  if (hostClipboard !== viewerClipboard) {
    throw new Error(`浏览器 -> 主机剪贴板失败: ${JSON.stringify(hostClipboard)}`);
  }
  console.log('[ok] 剪贴板 浏览器 -> 主机');

  // 鼠标移动：查看主机光标位置
  ws.send(JSON.stringify({ type: 'input', a: 'm', x: 640, y: 360 }));
  await sleep(500);
  const pos = ps(
    'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; "$($p.X),$($p.Y)"'
  );
  const [cursorX, cursorY] = pos.split(',').map(Number);
  const expectedX = Math.round(640 / 0.85);
  const expectedY = Math.round(360 / 0.85);
  if (Math.abs(cursorX - expectedX) > 4 || Math.abs(cursorY - expectedY) > 4) {
    throw new Error(`鼠标坐标不匹配: 实际 ${pos}，期望约 ${expectedX},${expectedY}`);
  }
  console.log('[ok] 鼠标注入', pos);

  // 文件上传
  const fileName = `yaoyang-e2e-${Date.now()}.bin`;
  const fileData = crypto.randomBytes(180 * 1024 + 731);
  const transferId = (crypto.randomBytes(4).readUInt32BE(0) & 0x3fffffff) || 1;
  ws.send(JSON.stringify({ type: 'file-start', id: transferId, name: fileName, size: fileData.length }));
  if (!uploadAccept) {
    await waitFor((msg) => msg.type === 'file-accept' && Number(msg.id) === transferId, 8000);
  }
  if (!uploadAccept.ok) throw new Error('主机拒绝上传: ' + uploadAccept.error);

  for (let offset = 0; offset < fileData.length; offset += 65536) {
    const slice = fileData.subarray(offset, Math.min(offset + 65536, fileData.length));
    const chunk = Buffer.alloc(16 + slice.length);
    chunk[0] = 0x53;
    chunk[1] = 0x46;
    chunk[2] = 1;
    chunk[3] = 0;
    chunk.writeUInt32BE(transferId, 4);
    chunk.writeUInt32BE(offset, 8);
    chunk.writeUInt32BE(slice.length, 12);
    slice.copy(chunk, 16);
    ws.send(chunk);
    if ((offset / 65536) % 4 === 0) await sleep(3);
  }
  ws.send(JSON.stringify({ type: 'file-end', id: transferId }));
  if (!uploadSaved) {
    await waitFor((msg) => msg.type === 'file-saved' && Number(msg.id) === transferId, 10000);
  }
  if (!uploadSaved.ok) throw new Error('上传保存失败: ' + uploadSaved.error);
  const remotePath = path.join(sharedRoot, uploadSaved.name);
  const remoteData = fs.readFileSync(remotePath);
  if (!remoteData.equals(fileData)) throw new Error('上传文件内容不一致');
  console.log('[ok] 文件上传', uploadSaved.name, remoteData.length, 'bytes');

  // 文件下载
  ws.send(JSON.stringify({ type: 'file-download', path: uploadSaved.name }));
  if (!downloadBegin) await waitFor((msg) => msg.type === 'file-begin', 8000);
  const downloadId = Number(downloadBegin.id);
  if (!downloadEnd || Number(downloadEnd.id) !== downloadId) {
    await waitFor((msg) => msg.type === 'file-end' && Number(msg.id) === downloadId, 20000);
  }
  const dl = downloads.get(downloadId);
  if (!dl || dl.corrupt) throw new Error('下载分块顺序错误');
  const downloaded = Buffer.concat(dl.chunks);
  if (downloaded.length !== fileData.length || !downloaded.equals(fileData)) {
    throw new Error('下载文件内容不一致');
  }
  console.log('[ok] 文件下载', downloadBegin.name, downloaded.length, 'bytes');

  fs.unlinkSync(remotePath);
  try {
    ps("Set-Clipboard -Value ' '");
  } catch (_) {}
  ws.send(JSON.stringify({ type: 'bye' }));
  await sleep(300);
  ws.close();
  console.log('[pass] 端到端测试全部通过');
}

main().catch((err) => {
  console.error('[fail]', err.message || err);
  process.exit(1);
});
