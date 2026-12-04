'use strict';

/**
 * 端到端冒烟测试：用真实的主机端验证鉴权、画面、统计、文件列表与剪贴板。
 * 用法：node test/smoke.js [设备号] [访问密码]
 */
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const config = require('../server/config');

const base = process.env.YAOYANG_BASE || `http://127.0.0.1:${config.port}`;
const wsBase = base.replace(/^http/, 'ws');

function loadAgentConfig() {
  const file = path.join(
    process.env.APPDATA || '',
    'YaoyangRemote',
    'agent-config.json'
  );
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function main() {
  const agentConfig = loadAgentConfig();
  const deviceId = process.argv[2] || agentConfig.DeviceId;
  const password = process.argv[3] || agentConfig.Password;

  const response = await fetch(`${base}/api/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId, password }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`连接接口失败: ${JSON.stringify(payload)}`);
  console.log('[ok] 鉴权通过:', payload.device);

  const ws = new WebSocket(`${wsBase}/ws/viewer`);
  ws.binaryType = 'arraybuffer';
  let frameCount = 0;
  let firstFrame = null;
  let monitors = null;
  let stats = null;
  let fileList = null;
  let clipboard = null;
  const started = Date.now();

  const timeout = setTimeout(() => {
    console.error('[fail] 超时');
    process.exit(1);
  }, 25000);

  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'auth', ticket: payload.ticket }));
  });

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const buf = Buffer.from(data);
      if (buf[0] !== 0x53 || buf[1] !== 0x52) return;
      const width = buf.readUInt16BE(4);
      const height = buf.readUInt16BE(6);
      const jpegLength = buf.readUInt32BE(16);
      frameCount += 1;
      if (!firstFrame) {
        firstFrame = buf.subarray(20, 20 + jpegLength);
        fs.writeFileSync(path.join(__dirname, '..', 'data', 'frame-test.jpg'), firstFrame);
        console.log(`[ok] 首帧 ${width}x${height}, JPEG ${jpegLength} bytes, 头 ${buf.length - jpegLength} bytes`);
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    if (msg.type === 'auth-ok') {
      console.log('[ok] 会话建立:', msg.device.name, msg.device.os);
      ws.send(JSON.stringify({ type: 'quality', fps: 20, quality: 75, scale: 1 }));
      ws.send(JSON.stringify({ type: 'monitor', index: 0 }));
      ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
      setTimeout(() => ws.send(JSON.stringify({ type: 'file-list', requestId: 'smoke', path: '' })), 800);
    } else if (msg.type === 'monitors') {
      monitors = msg.monitors;
      console.log('[ok] 显示器:', JSON.stringify(monitors));
    } else if (msg.type === 'stats') {
      stats = msg;
    } else if (msg.type === 'pong') {
      console.log('[ok] 端到端延迟:', Date.now() - msg.t, 'ms');
    } else if (msg.type === 'file-list-result') {
      fileList = msg;
      console.log('[ok] 共享目录:', msg.root, '条目', (msg.entries || []).length);
    } else if (msg.type === 'clipboard') {
      clipboard = msg.text;
    } else if (msg.type === 'auth-error') {
      console.error('[fail] 鉴权失败:', msg);
      process.exit(1);
    }
  });

  setTimeout(() => {
    console.log('[info] 帧数:', frameCount, '统计:', JSON.stringify(stats));
    if (!firstFrame) {
      console.error('[fail] 没有收到画面帧');
      process.exit(1);
    }
    if (!monitors) {
      console.error('[fail] 没有收到显示器信息');
      process.exit(1);
    }
    if (!stats) {
      console.error('[fail] 没有收到统计信息');
      process.exit(1);
    }
    if (!fileList || !fileList.ok) {
      console.error('[fail] 文件列表失败:', fileList);
      process.exit(1);
    }
    console.log('[ok] 剪贴板:', clipboard === null ? '未收到（可忽略）' : JSON.stringify(clipboard).slice(0, 80));
    console.log(`[pass] 冒烟测试通过，用时 ${Date.now() - started} ms`);
    clearTimeout(timeout);
    ws.send(JSON.stringify({ type: 'bye' }));
    setTimeout(() => process.exit(0), 300);
  }, 6000);
}

main().catch((err) => {
  console.error('[fail]', err);
  process.exit(1);
});
