'use strict';

/**
 * 模拟工作站 Agent：证明聊天 -> 调度 -> 执行 -> 成果回流闭环。
 * 不执行任何本机命令，只生成一份 HTML 任务报告并上传。
 *
 * 用法：node platform/agent-sim.js
 * 环境变量：CF_SERVER（默认 http://127.0.0.1:8687）、CF_JOIN_KEY、CF_NODE_ID
 */
const WebSocket = require('ws');

const HTTP_BASE = process.env.CF_SERVER || 'http://127.0.0.1:8687';
const WS_BASE = HTTP_BASE.replace(/^http/, 'ws');
const JOIN_KEY = process.env.CF_JOIN_KEY || 'creeper-dev';
const NODE_ID = process.env.CF_NODE_ID || 'node-sim-3d';
const NODE_NAME = process.env.CF_NODE_NAME || '3D 工作站 01';
const CAPS = (process.env.CF_CAPS || 'blender,3d-modeling,render').split(',').map((s) => s.trim()).filter(Boolean);

let ws = null;
let nodeToken = '';
let cancelled = new Set();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(...args) {
  console.log(new Date().toLocaleTimeString('zh-CN', { hour12: false }), ...args);
}

function send(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

async function uploadArtifact(task, name, content, mime = 'text/html; charset=utf-8') {
  const url = `${HTTP_BASE}/api/tasks/${encodeURIComponent(task.id)}/artifacts?name=${encodeURIComponent(name)}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': mime,
      'x-node-id': NODE_ID,
      'x-node-token': nodeToken,
    },
    body: content,
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`上传失败 ${response.status}: ${text}`);
  }
  return response.json();
}

function reportHtml(task) {
  const esc = (value) =>
    String(value || '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>${esc(task.title)} · 苦力狗工厂</title>
<style>
body{font-family:"Microsoft YaHei",sans-serif;background:#f2f0ea;color:#2b2721;padding:40px;line-height:1.8}
.card{max-width:760px;margin:0 auto;border:1px solid #ded7cb;border-radius:16px;background:#fbfaf7;padding:32px}
h1{color:#3b332a;font-size:26px;margin:0 0 8px}.tag{display:inline-block;border:1px solid #d8d0c1;color:#6f5f49;border-radius:999px;padding:2px 10px;font-size:12px}
pre{white-space:pre-wrap;background:#efeae0;border:1px solid #e0d9cd;padding:16px;border-radius:10px}
.footer{margin-top:24px;color:#8a8172;font-size:12px}
</style></head><body><div class="card">
<span class="tag">模拟工作站 · ${esc(NODE_NAME)}</span>
<h1>${esc(task.title)}</h1>
<p>任务 ID：<code>${esc(task.id)}</code></p>
<pre>${esc(task.description || '（无补充描述）')}</pre>
<p>本报告由模拟 Agent 生成，用于验证「聊天下发 → 调度 → 执行 → 成果回流」闭环。</p>
<div class="footer">苦力狗工厂 · ${new Date().toLocaleString('zh-CN')}</div>
</div></body></html>`;
}

function previewSvg(task) {
  const esc = (value) =>
    String(value || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]));
  const title = esc(String(task.title || '未命名任务').slice(0, 52));
  const stamp = new Date().toLocaleString('zh-CN');
  const grid = [];
  for (let i = 0; i < 18; i += 1) {
    const y = 470 + i * 14;
    grid.push(`<line x1="0" y1="${y}" x2="1280" y2="${y}" stroke="#c2a982" stroke-opacity="${0.05 + i * 0.006}" />`);
  }
  for (let i = 0; i < 20; i += 1) {
    const x = i * 70;
    grid.push(`<line x1="${x}" y1="470" x2="640" y2="720" stroke="#c2a982" stroke-opacity="0.055" />`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <radialGradient id="bg" cx="72%" cy="18%" r="80%">
      <stop offset="0" stop-color="#3b342b"/>
      <stop offset="0.45" stop-color="#211d18"/>
      <stop offset="1" stop-color="#15120f"/>
    </radialGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#e8dcc6"/>
      <stop offset="0.5" stop-color="#b8a07c"/>
      <stop offset="1" stop-color="#7a6041"/>
    </linearGradient>
    <linearGradient id="poly" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#cbb28c" stop-opacity=".85"/>
      <stop offset="1" stop-color="#6b5337" stop-opacity=".22"/>
    </linearGradient>
    <filter id="glow"><feGaussianBlur stdDeviation="6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <rect width="1280" height="720" fill="url(#bg)"/>
  <circle cx="980" cy="120" r="190" fill="#d8c3a0" opacity=".06" filter="url(#glow)"/>
  <g>${grid.join('')}</g>
  <g opacity=".85">
    <polygon points="640,250 820,330 780,540 640,600 500,540 460,330" fill="url(#poly)" stroke="#d8c3a0" stroke-opacity=".55"/>
    <polyline points="640,250 640,600" stroke="#e6d8c0" stroke-opacity=".45"/>
    <polyline points="460,330 820,330" stroke="#e6d8c0" stroke-opacity=".3"/>
    <polyline points="500,540 780,540" stroke="#e6d8c0" stroke-opacity=".3"/>
    <polygon points="500,540 640,600 640,700 500,650" fill="#3a2f24" opacity=".7"/>
    <polygon points="780,540 640,600 640,700 780,650" fill="#2a231b" opacity=".8"/>
    <g fill="#d8c3a0" opacity=".75">
      <rect x="590" y="330" width="28" height="28" rx="3"/>
      <rect x="654" y="330" width="28" height="28" rx="3"/>
      <rect x="622" y="370" width="30" height="12" rx="3"/>
      <rect x="606" y="388" width="12" height="28" rx="3"/>
      <rect x="654" y="388" width="12" height="28" rx="3"/>
    </g>
  </g>
  <g font-family="Microsoft YaHei, Segoe UI, sans-serif">
    <rect x="48" y="44" width="1184" height="632" rx="18" fill="none" stroke="#d8c3a0" stroke-opacity=".16"/>
    <text x="76" y="90" fill="#b5a891" font-size="13" letter-spacing="3">KULI DOG FACTORY / TASK PREVIEW</text>
    <text x="76" y="136" fill="#f4efe6" font-size="30" font-weight="600">${title}</text>
    <text x="76" y="178" fill="#8a8172" font-size="14">模拟渲染预览 · Blender / 3D Modeling / Render</text>
    <g transform="translate(76,560)">
      <rect width="330" height="8" rx="4" fill="#3a332a"/>
      <rect width="330" height="8" rx="4" fill="url(#accent)"/>
      <text x="0" y="42" fill="#d8c3a0" font-size="13">TASK COMPLETE · 100%</text>
      <text x="0" y="64" fill="#8a8172" font-size="11">${esc(stamp)}</text>
    </g>
    <g transform="translate(940,560)" font-size="11" fill="#8a8172">
      <text x="0" y="0">NODE 3D-01</text>
      <text x="0" y="22">SIMULATED WORKSTATION</text>
      <text x="0" y="44" fill="#d8c3a0">STATUS / REVIEW READY</text>
    </g>
    <g transform="translate(1040,80)">
      <circle cx="34" cy="34" r="34" fill="none" stroke="#d8c3a0" stroke-opacity=".25"/>
      <path d="M18 36l11 11 22-25" fill="none" stroke="#d8c3a0" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
  </g>
</svg>`;
}

async function handleTask(task) {
  if (cancelled.has(task.id)) return;
  log('收到任务', task.id, task.title);
  send({ type: 'task.accept', taskId: task.id });
  for (const [progress, message] of [
    [18, '解析任务参数'],
    [46, '准备 Blender 场景'],
    [78, '渲染预览与报告'],
  ]) {
    await sleep(700);
    if (cancelled.has(task.id)) return;
    send({ type: 'task.progress', taskId: task.id, progress, message });
    log('进度', progress, message);
  }
  await sleep(700);
  if (cancelled.has(task.id)) return;
  const name = `任务报告-${task.id}.html`;
  const previewName = `渲染预览-${task.id}.svg`;
  try {
    const preview = await uploadArtifact(task, previewName, previewSvg(task), 'image/svg+xml');
    const uploaded = await uploadArtifact(task, name, reportHtml(task), 'text/html; charset=utf-8');
    log('已上传成果', preview.artifact && preview.artifact.name, uploaded.artifact && uploaded.artifact.name);
    send({
      type: 'task.complete',
      taskId: task.id,
      summary: '模拟执行完成，已生成渲染预览与任务报告。',
      artifacts: [preview.artifact, uploaded.artifact].filter(Boolean).map((item) => item.id),
    });
    log('任务完成', task.id);
  } catch (err) {
    log('任务失败', err.message);
    send({ type: 'task.failed', taskId: task.id, error: err.message });
  }
}

function connect() {
  log('连接', WS_BASE + '/ws/agent');
  ws = new WebSocket(WS_BASE + '/ws/agent');
  ws.on('open', () => {
    send({
      type: 'register',
      joinKey: JOIN_KEY,
      nodeId: NODE_ID,
      name: NODE_NAME,
      capabilities: CAPS,
      maxConcurrent: 1,
      agentVersion: 'sim-0.1.0',
      digitalHuman: {
        name: '小模',
        avatar: '模',
        color: '#8c7a60',
        persona: '3D 建模与渲染助手',
      },
    });
  });
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    if (msg.type === 'registered') {
      nodeToken = msg.token;
      log('已注册为', msg.nodeId, '数字人小模');
      return;
    }
    if (msg.type === 'task.assign') {
      handleTask(msg.task).catch((err) => log('任务异常', err));
      return;
    }
    if (msg.type === 'task.cancel') {
      cancelled.add(msg.taskId);
      log('任务被取消', msg.taskId);
    }
  });
  ws.on('close', () => {
    log('连接断开，3 秒后重连');
    setTimeout(connect, 3000);
  });
  ws.on('error', (err) => log('WS 错误', err.message));
}

connect();
setInterval(() => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    send({ type: 'heartbeat', load: 0.1 });
  }
}, 15000);
