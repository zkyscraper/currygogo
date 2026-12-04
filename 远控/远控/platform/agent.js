'use strict';

/**
 * 真实工作站 Agent（通用命令适配器）。
 * 任务到来时执行固定配置的命令/脚本，把任务 JSON 通过环境变量传入，
 * 扫描输出目录中的文件并上传，最后上报完成/失败。
 *
 * 示例：
 * node platform/agent.js --node-id node-real-01 --name "3D 工作站 02" \
 *   --caps blender,render --command "node platform/demo-runner.js" \
 *   --cwd "G:\周老师2\远控" --out "platform/data/agent-out"
 *
 * 接 DeepSeek Harness 时，把 --command 指向你的包装脚本即可；Agent 不执行
 * 任务正文里的任意命令，只执行启动时配置的固定命令。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const eq = process.argv.find((v) => v.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}

const HTTP_BASE = arg('server', process.env.CF_SERVER || 'http://127.0.0.1:8687');
const WS_BASE = HTTP_BASE.replace(/^http/, 'ws');
const JOIN_KEY = arg('join-key', process.env.CF_JOIN_KEY || 'creeper-dev');
const NODE_ID = arg('node-id', process.env.CF_NODE_ID || 'node-real-01');
const NODE_NAME = arg('name', process.env.CF_NODE_NAME || '工作站 02');
const CAPS = arg('caps', process.env.CF_CAPS || 'blender,render').split(',').map((s) => s.trim()).filter(Boolean);
const COMMAND = arg('command', process.env.CF_COMMAND || '');
const CWD = arg('cwd', process.env.CF_CWD || process.cwd());
const OUT_ROOT = path.resolve(arg('out', process.env.CF_OUT || path.join(__dirname, 'data', 'agent-out')));
const DIGITAL_NAME = arg('digital-name', process.env.CF_DIGITAL_NAME || NODE_NAME.slice(0, 6) + '助手');

let ws = null;
let nodeToken = '';
const running = new Map();

function log(...args) {
  console.log(new Date().toLocaleTimeString('zh-CN', { hour12: false }), ...args);
}

function send(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

async function upload(task, file) {
  const name = path.basename(file);
  const response = await fetch(
    `${HTTP_BASE}/api/tasks/${encodeURIComponent(task.id)}/artifacts?name=${encodeURIComponent(name)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'x-node-id': NODE_ID,
        'x-node-token': nodeToken,
      },
      body: fs.readFileSync(file),
    }
  );
  if (!response.ok) throw new Error(`上传 ${name} 失败：${await response.text()}`);
  return response.json();
}

async function prepareInputs(task) {
  const dir = path.join(OUT_ROOT, task.id, 'inputs');
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const [index, attachment] of (task.inputAttachments || []).entries()) {
    try {
      const response = await fetch(`${HTTP_BASE}${attachment.url}`, {
        headers: { 'x-node-id': NODE_ID, 'x-node-token': nodeToken },
      });
      if (!response.ok) throw new Error(await response.text());
      const safeName = path
        .basename(attachment.name || `reference-${index + 1}`)
        .replace(/[<>:"/\\|?*]/g, '_');
      const target = path.join(dir, `${String(index + 1).padStart(2, '0')}-${safeName}`);
      fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
      files.push(target);
      log('已下载参考素材', attachment.name);
    } catch (err) {
      log('参考素材下载失败', attachment.name, err.message);
      send({ type: 'task.log', taskId: task.id, level: 'error', text: `参考素材下载失败：${attachment.name}` });
    }
  }
  return { dir, files };
}

function runCommand(task, inputs) {
  return new Promise((resolve) => {
    const outDir = path.join(OUT_ROOT, task.id);
    fs.mkdirSync(outDir, { recursive: true });
    const env = {
      ...process.env,
      TASK_ID: task.id,
      TASK_TITLE: task.title,
      TASK_DESCRIPTION: task.description || '',
      TASK_JSON: JSON.stringify(task),
      OUT_DIR: outDir,
      INPUT_DIR: inputs.dir,
      INPUT_FILES: inputs.files.join(';'),
    };
    log('执行', COMMAND, '任务', task.id);
    const child = spawn(COMMAND, {
      shell: true,
      cwd: CWD,
      env,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (_) {}
      resolve({ ok: false, error: '任务超时（30 分钟）', stdout, stderr, outDir });
    }, 30 * 60 * 1000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      send({ type: 'task.log', taskId: task.id, text: chunk.toString().slice(-1000) });
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      send({ type: 'task.log', taskId: task.id, level: 'error', text: chunk.toString().slice(-1000) });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message, stdout, stderr, outDir });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        error: code === 0 ? '' : `退出码 ${code}: ${(stderr || stdout).slice(-600)}`,
        stdout,
        stderr,
        outDir,
      });
    });
  });
}

async function handleTask(task) {
  running.set(task.id, true);
  send({ type: 'task.accept', taskId: task.id });
  send({ type: 'task.progress', taskId: task.id, progress: 5, message: '任务已接收' });
  const inputs = await prepareInputs(task);
  const result = await runCommand(task, inputs);
  running.delete(task.id);
  if (!result.ok) {
    send({ type: 'task.failed', taskId: task.id, error: result.error || '执行失败' });
    return;
  }
  const files = walkFiles(result.outDir)
    .filter((file) => !file.startsWith(inputs.dir + path.sep) && file !== inputs.dir)
    .slice(0, 40);
  const uploaded = [];
  for (const file of files) {
    try {
      const stat = fs.statSync(file);
      if (stat.size > 100 * 1024 * 1024) continue;
      const res = await upload(task, file);
      if (res.artifact) uploaded.push(res.artifact.id);
    } catch (err) {
      send({ type: 'task.log', taskId: task.id, level: 'error', text: err.message });
    }
  }
  send({
    type: 'task.complete',
    taskId: task.id,
    summary: (result.stdout || '执行完成').slice(-1500),
    artifacts: uploaded,
  });
}

function connect() {
  ws = new WebSocket(WS_BASE + '/ws/agent');
  ws.on('open', () => {
    send({
      type: 'register',
      joinKey: JOIN_KEY,
      nodeId: NODE_ID,
      name: NODE_NAME,
      capabilities: CAPS,
      maxConcurrent: 1,
      agentVersion: 'command-0.1.0',
      digitalHuman: {
        name: DIGITAL_NAME,
        avatar: DIGITAL_NAME.slice(0, 1),
        color: '#93682a',
        persona: '工作站执行助手',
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
      log('已注册', msg.nodeId);
    } else if (msg.type === 'task.assign') {
      if (!COMMAND) {
        send({ type: 'task.failed', taskId: msg.task.id, error: 'Agent 未配置 --command' });
      } else {
        handleTask(msg.task).catch((err) => {
          send({ type: 'task.failed', taskId: msg.task.id, error: err.message });
        });
      }
    } else if (msg.type === 'task.cancel') {
      running.delete(msg.taskId);
    }
  });
  ws.on('close', () => setTimeout(connect, 3000));
  ws.on('error', (err) => log('WS 错误', err.message));
}

if (!COMMAND) {
  log('警告：没有配置 --command，收到任务会直接失败。');
}
connect();
setInterval(() => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    send({ type: 'heartbeat', load: running.size ? 0.6 : 0.05 });
  }
}, 15000);
