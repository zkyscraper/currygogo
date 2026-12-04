'use strict';

/**
 * 苦力狗工厂 · DSH 桥
 *
 * 跑在机房工作站上，把平台的「项目聊天」和「任务」转给本机 DSH：
 *   - 项目 ↔ DSH session 一一映射（续聊不丢上下文）
 *   - 每个项目一个工作区，沟通规则只放一份 AGENTS.md
 *   - 任务成果写 OUT_DIR，桥自动回传到任务卡
 *   - 聊天产物回传到聊天附件
 *
 * 示例：
 *   node platform/dsh-bridge.js --config platform/dsh/bridge.config.json
 *   node platform/dsh-bridge.js --server https://pm.currygogo.top \
 *     --join-key <CF_JOIN_KEY> --node-id node-dsh-01 --name "DSH 工作站 01" \
 *     --dsh "C:\DSH\resources\runtime\cli\bin\dsh.cmd"
 *
 * DSH 的模型密钥放在环境变量 DEEPSEEK_API_KEY（或 config.apiKey），不要写进命令行。
 */
// 进程级兜底：不要让一个未处理的异常把整个桥带走
process.on('unhandledRejection', (reason) => {
  console.error('[bridge] 未处理的 Promise 拒绝：', (reason && reason.stack) || reason);
});
process.on('uncaughtException', (error) => {
  console.error('[bridge] 未捕获异常：', (error && error.stack) || error);
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const WebSocket = require('ws');

const VERSION = 'dsh-bridge-0.9.1';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const eq = process.argv.find((v) => v.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}

const CONFIG_PATH = arg('config', process.env.CF_BRIDGE_CONFIG || '');
let fileConfig = {};
if (CONFIG_PATH) {
  try {
    fileConfig = JSON.parse(fs.readFileSync(path.resolve(CONFIG_PATH), 'utf8'));
  } catch (err) {
    console.error(`读取配置失败：${CONFIG_PATH}：${err.message}`);
    process.exit(1);
  }
}

function value(cli, envName, cfgKey, fallback) {
  return arg(cli, process.env[envName] ?? fileConfig[cfgKey] ?? fallback);
}

const HTTP_BASE = String(value('server', 'CF_SERVER', 'server', 'http://127.0.0.1:8687')).replace(
  /\/+$/,
  ''
);
const WS_BASE = HTTP_BASE.replace(/^http/, 'ws');
const JOIN_KEY = value('join-key', 'CF_JOIN_KEY', 'joinKey', 'creeper-dev');
const NODE_ID = value('node-id', 'CF_NODE_ID', 'nodeId', 'node-dsh-01');
const NODE_NAME = value('name', 'CF_NODE_NAME', 'name', 'DSH 工作站 01');
const DIGITAL_NAME = value('digital-name', 'CF_DIGITAL_NAME', 'digitalName', '小模');
const DIGITAL_AVATAR = value('digital-avatar', 'CF_DIGITAL_AVATAR', 'digitalAvatar', DIGITAL_NAME.slice(0, 1));
const DIGITAL_PERSONA = value(
  'digital-persona',
  'CF_DIGITAL_PERSONA',
  'digitalPersona',
  'DeepSeek Harness 机房执行助手'
);
const CAPS = String(value('caps', 'CF_CAPS', 'caps', 'dsh,blender,render'))
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean);
if (!CAPS.includes('dsh')) CAPS.unshift('dsh');

const DSH_COMMAND = value('dsh', 'CF_DSH', 'dsh', 'dsh');
const DSH_HOME = path.resolve(value('dsh-home', 'DSH_HOME', 'dshHome', path.join(os.homedir(), '.dsh')));
const WORKSPACES = path.resolve(
  value('workspaces', 'CF_WORKSPACES', 'workspaces', path.join(__dirname, 'dsh-workspaces'))
);
const STATE_FILE = path.resolve(
  value('state', 'CF_BRIDGE_STATE', 'state', path.join(WORKSPACES, 'bridge-state.json'))
);
let PERMISSION_MODE = value('permission-mode', 'CF_PERMISSION_MODE', 'permissionMode', 'workspace-write');
const APPROVAL_POLICY = value('approval-policy', 'CF_APPROVAL_POLICY', 'approvalPolicy', 'never');
const TIMEOUT_MINUTES = Math.max(
  1,
  Math.min(180, Number(value('timeout-minutes', 'CF_TIMEOUT_MINUTES', 'timeoutMinutes', 120)) || 120)
);
const API_KEY = process.env.DEEPSEEK_API_KEY || fileConfig.apiKey || '';
const USE_GATEWAY = String(
  value('use-gateway', 'CF_USE_GATEWAY', 'useGateway', API_KEY ? false : true)
) !== 'false';
const LLM_BASE_URL = String(
  value('llm-base-url', 'CF_LLM_BASE_URL', 'llmBaseUrl', `${HTTP_BASE}/llm/anthropic`)
).replace(/\/+$/, '');
const LLM_SEARCH_BASE_URL = String(
  value('llm-search-base-url', 'CF_LLM_SEARCH_BASE_URL', 'llmSearchBaseUrl', `${HTTP_BASE}/llm`)
).replace(/\/+$/, '');
const AGENTS_SOURCE = path.join(__dirname, 'dsh', 'AGENTS.md');
const EXTRA_DSH_ARGS = Array.isArray(fileConfig.dshArgs)
  ? fileConfig.dshArgs.map(String)
  : String(value('dsh-args', 'CF_DSH_ARGS', 'dshArgs', ''))
      .split(' ')
      .filter(Boolean);

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`苦力狗工厂 DSH 桥 ${VERSION}

用法：
  node platform/dsh-bridge.js --config platform/dsh/bridge.config.json
  node platform/dsh-bridge.js --server https://pm.currygogo.top --join-key <KEY> \\
    --node-id node-dsh-01 --name "DSH 工作站 01" --dsh "C:\\DSH\\...\\dsh.cmd"

关键参数：
  --server          平台地址（https 或 http）
  --join-key        平台 CF_JOIN_KEY
  --node-id         本机节点 ID
  --name            节点名
  --digital-name    数字人名（默认 小模）
  --caps            能力标签，逗号分隔（自动加入 dsh）
  --dsh             DSH 启动命令（默认 dsh；也可以是完整 dsh.cmd 路径）
  --workspaces      项目工作区根目录
  --dsh-home        DSH_HOME（默认 ~/.dsh，用于读取 session）
  --permission-mode 默认 workspace-write
  --approval-policy 默认 never
  --timeout-minutes 单次执行超时，默认 120

环境变量：
  DEEPSEEK_API_KEY  必填（真实 DSH 调用模型用）
  CF_SERVER / CF_JOIN_KEY / CF_NODE_ID / CF_CAPS 也可直接配置
`);
  process.exit(0);
}

if (!API_KEY && !USE_GATEWAY) {
  console.warn('⚠ 没有 DEEPSEEK_API_KEY，且未启用平台 LLM 网关；真实 DSH 会缺少模型密钥。');
}
if (API_KEY) {
  console.log('模型凭据：本机 DEEPSEEK_API_KEY（直连）');
} else if (USE_GATEWAY) {
  console.log(`模型凭据：平台 LLM 网关 ${LLM_BASE_URL}（节点注册后使用节点令牌）`);
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function log(...args) {
  console.log(new Date().toLocaleTimeString('zh-CN', { hour12: false }), ...args);
}

function safeName(name, fallback = 'file.bin') {
  const base = path.basename(String(name || fallback)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  return (base || fallback).slice(0, 120);
}

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

function nodeHeaders() {
  return {
    'x-node-id': NODE_ID,
    'x-node-token': nodeToken,
  };
}

/* ------------------------------------------------------------------ */
/* 状态：项目 ↔ DSH session                                            */
/* ------------------------------------------------------------------ */

let state = { rooms: {} };
try {
  if (fs.existsSync(STATE_FILE)) {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && raw.rooms) state = raw;
  }
} catch (err) {
  log('读取状态失败，使用空状态', err.message);
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    log('保存状态失败', err.message);
  }
}

function sessionFor(roomId) {
  return (state.rooms[roomId] && state.rooms[roomId].sessionId) || '';
}

function rememberSession(roomId, sessionId) {
  if (!roomId || !sessionId) return;
  state.rooms[roomId] = { sessionId, updatedAt: new Date().toISOString() };
  saveState();
}

function forgetSession(roomId) {
  if (roomId && state.rooms[roomId]) {
    delete state.rooms[roomId];
    saveState();
  }
}

function isPresetMismatch(result) {
  const text = `${(result && result.error) || ''}\n${(result && result.stderr) || ''}\n${(result && result.stdout) || ''}`;
  return /agent preset/i.test(text) && /one-shot runner/i.test(text);
}

/* ------------------------------------------------------------------ */
/* 工作区                                                              */
/* ------------------------------------------------------------------ */

function prepareWorkspace(dir) {
  fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'in'), { recursive: true });
  const target = path.join(dir, 'AGENTS.md');
  let copy = !fs.existsSync(target);
  if (!copy) {
    try {
      copy = fs.statSync(AGENTS_SOURCE).mtimeMs > fs.statSync(target).mtimeMs;
    } catch (_) {
      copy = true;
    }
  }
  if (copy && fs.existsSync(AGENTS_SOURCE)) {
    try {
      fs.copyFileSync(AGENTS_SOURCE, target);
    } catch (err) {
      log('复制 AGENTS.md 失败', err.message);
    }
  }
  return dir;
}

function workspaceFor(roomId, customPath) {
  const custom = String(customPath || '').trim();
  if (custom) {
    try {
      // 绝对路径：只对拥有该路径的机器有效；相对路径：按每台机器自己的 workspaces 根目录展开
      const isAbsolute = /^[a-zA-Z]:[\\/]/.test(custom) || custom.startsWith('\\\\') || custom.startsWith('/');
      const dir = isAbsolute ? path.resolve(custom) : path.join(WORKSPACES, custom);
      prepareWorkspace(dir);
      log(`工作区：${dir}${isAbsolute ? '' : '（相对路径，按本机 workspaces 展开）'}`);
      return dir;
    } catch (err) {
      log('自定义工作区无法使用，回退到默认目录', err.message);
    }
  }
  const safe = String(roomId || 'room').replace(/[^a-zA-Z0-9_-]/g, '-');
  return prepareWorkspace(path.join(WORKSPACES, safe));
}

function ensureWorkspaceRoot() {
  fs.mkdirSync(WORKSPACES, { recursive: true });
  if (process.platform !== 'win32') return;
  const marker = path.join(WORKSPACES, '.workspace-acl-v2');
  if (fs.existsSync(marker)) return;
  const principal = process.env.USERDOMAIN
    ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
    : process.env.USERNAME;
  if (!principal) return;
  const grant = spawnSync(
    'icacls',
    [
      WORKSPACES,
      '/inheritance:r',
      '/grant:r',
      `${principal}:(OI)(CI)F`,
      '/grant:r',
      '*S-1-5-18:(OI)(CI)F',
      '/grant:r',
      '*S-1-5-32-544:(OI)(CI)F',
      '/T',
      '/C',
      '/Q',
    ],
    { windowsHide: true, encoding: 'utf8', timeout: 30000 }
  );
  if (grant.status !== 0) {
    log('工作区权限初始化失败', String(grant.stderr || grant.stdout || '').trim().slice(0, 300));
    return;
  }
  const integrity = spawnSync(
    'icacls',
    [WORKSPACES, '/setintegritylevel', '(OI)(CI)Low', '/T', '/C', '/Q'],
    { windowsHide: true, encoding: 'utf8', timeout: 30000 }
  );
  if (integrity.status !== 0) {
    log('工作区完整性初始化失败', String(integrity.stderr || integrity.stdout || '').trim().slice(0, 300));
    return;
  }
  try {
    fs.writeFileSync(marker, `${new Date().toISOString()}\n`, 'utf8');
  } catch (_) {}
  log(`工作区权限已初始化（Low 完整性继承）：${WORKSPACES}`);
}

/** DSH 在 storages/workspace.json 里维护 workspace → sessionIds 的映射。 */
function workspaceSessionIds(workspacePath) {
  try {
    const file = path.join(DSH_HOME, 'storages', 'workspace.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const workspaces = (raw && raw.tables && raw.tables.workspaces) || {};
    const target = path.resolve(workspacePath).toLowerCase();
    for (const item of Object.values(workspaces)) {
      if (String(item.path || '').toLowerCase() === target) {
        return Array.isArray(item.sessionIds) ? item.sessionIds.slice() : [];
      }
    }
  } catch (_) {}
  return [];
}

function findNewSession(workspacePath, before, stderr) {
  const fromLog = String(stderr).match(/session-[0-9a-f]{8}-[0-9a-f-]{12,}/i);
  if (fromLog) return fromLog[0];
  const after = workspaceSessionIds(workspacePath);
  const added = after.filter((id) => !before.includes(id));
  if (added.length) return added[added.length - 1];
  return '';
}

/* ------------------------------------------------------------------ */
/* 附件                                                                */
/* ------------------------------------------------------------------ */

async function downloadAttachments(attachments, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const [index, attachment] of (attachments || []).entries()) {
    if (!attachment || !attachment.url) continue;
    try {
      const response = await fetch(`${HTTP_BASE}${attachment.url}`, {
        headers: nodeHeaders(),
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const name = safeName(attachment.name || `reference-${index + 1}`);
      const target = path.join(dir, `${String(index + 1).padStart(2, '0')}-${name}`);
      fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
      files.push(target);
      log('已下载附件', attachment.name);
    } catch (err) {
      log('附件下载失败', attachment && attachment.name, err.message);
    }
  }
  return files;
}

async function uploadChatArtifacts(request, outDir) {
  const files = listFiles(outDir)
    .filter((file) => {
      try {
        return fs.statSync(file).size <= 100 * 1024 * 1024;
      } catch (_) {
        return false;
      }
    })
    .slice(0, 20);
  const uploaded = [];
  for (const file of files) {
    try {
      const name = safeName(path.basename(file));
      const response = await fetch(
        `${HTTP_BASE}/api/rooms/${encodeURIComponent(
          request.room.id
        )}/attachments?name=${encodeURIComponent(name)}&source=dsh&requestId=${encodeURIComponent(
          request.requestId
        )}`,
        {
          method: 'POST',
          headers: {
            ...nodeHeaders(),
            'Content-Type': 'application/octet-stream',
          },
          body: fs.readFileSync(file),
        }
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      const data = await response.json();
      if (data.attachment) uploaded.push(data.attachment.id);
    } catch (err) {
      log('聊天附件上传失败', path.basename(file), err.message);
    }
  }
  return uploaded;
}

async function uploadTaskArtifact(task, file) {
  const name = safeName(path.basename(file));
  const response = await fetch(
    `${HTTP_BASE}/api/tasks/${encodeURIComponent(task.id)}/artifacts?name=${encodeURIComponent(name)}`,
    {
      method: 'POST',
      headers: {
        ...nodeHeaders(),
        'Content-Type': 'application/octet-stream',
      },
      body: fs.readFileSync(file),
    }
  );
  if (!response.ok) throw new Error(`上传 ${name} 失败：${await response.text()}`);
  return response.json();
}

/* ------------------------------------------------------------------ */
/* DSH 执行                                                            */
/* ------------------------------------------------------------------ */

const TRANSFER_EXCLUDES = [
  'frame_*',
  '*_probe*',
  '*.log',
  '*.tmp',
  '*.bak',
  '*.blend1',
  '__pycache__',
  'node_modules',
  '.git',
  'cache',
  'tmp',
  'write_test*',
  '.DS_Store',
];
const TRANSFER_DIR = path.join(WORKSPACES, '.transfers');
const activeTransfers = new Map();

function resolveTransferWorkspace(value) {
  const raw = String(value || '').trim();
  if (!raw) return WORKSPACES;
  return path.isAbsolute(raw) ? raw : path.join(WORKSPACES, raw);
}

function transferExcluded(relPath, name) {
  const base = String(name || '').toLowerCase();
  const segments = String(relPath || '')
    .split(/[\\/]+/)
    .map((item) => item.toLowerCase());
  if (segments.some((item) => ['node_modules', '__pycache__', '.git', 'cache', 'tmp'].includes(item))) {
    return true;
  }
  if (/^frame[_-]/.test(base)) return true;
  if (/_probe/.test(base)) return true;
  if (/\.(log|tmp|bak|blend1)$/.test(base)) return true;
  if (/^write_test/.test(base)) return true;
  if (base === '.ds_store') return true;
  return false;
}

function scanTransferSize(target) {
  let files = 0;
  let bytes = 0;
  try {
    const stat = fs.statSync(target);
    if (stat.isFile()) return { files: 1, bytes: stat.size };
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      const child = scanTransferSize(path.join(target, entry.name));
      files += child.files;
      bytes += child.bytes;
    }
  } catch (_) {}
  return { files, bytes };
}

function scanTransferTree(dir, rel = '') {
  let files = 0;
  let bytes = 0;
  let excludedFiles = 0;
  let excludedBytes = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return { files, bytes, excludedFiles, excludedBytes };
  }
  for (const entry of entries) {
    const child = path.join(dir, entry.name);
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (transferExcluded(childRel, entry.name)) {
      const size = scanTransferSize(child);
      excludedFiles += size.files;
      excludedBytes += size.bytes;
      continue;
    }
    if (entry.isDirectory()) {
      const sub = scanTransferTree(child, childRel);
      files += sub.files;
      bytes += sub.bytes;
      excludedFiles += sub.excludedFiles;
      excludedBytes += sub.excludedBytes;
    } else if (entry.isFile()) {
      files += 1;
      try {
        bytes += fs.statSync(child).size;
      } catch (_) {}
    }
  }
  return { files, bytes, excludedFiles, excludedBytes };
}

function runTransferCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, ...options });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `命令退出码 ${code}`));
    });
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

function transferAddresses() {
  const addresses = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) addresses.push(item.address);
    }
  }
  if (!addresses.length) addresses.push('127.0.0.1');
  return [...new Set(addresses)];
}

function closeTransfer(transferId) {
  const active = activeTransfers.get(transferId);
  if (!active) return;
  clearTimeout(active.timer);
  try {
    active.server.close();
  } catch (_) {}
  try {
    fs.unlinkSync(active.archive);
  } catch (_) {}
  activeTransfers.delete(transferId);
}

async function buildTransferManifest(dir, rel = '', out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const child = path.join(dir, entry.name);
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (transferExcluded(childRel, entry.name)) continue;
    if (entry.isDirectory()) {
      await buildTransferManifest(child, childRel, out);
    } else if (entry.isFile()) {
      try {
        const stat = fs.statSync(child);
        const sha256 = await sha256File(child);
        out.push({ path: childRel, size: stat.size, sha256 });
      } catch (_) {}
    }
  }
  return out;
}

async function handleTransferPackage(msg) {
  const transferId = String(msg.transferId || '');
  if (!transferId) return;
  const workspace = resolveTransferWorkspace(msg.workspace);
  try {
    if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
      throw new Error(`工作区不存在：${workspace}`);
    }
    fs.mkdirSync(TRANSFER_DIR, { recursive: true });
    const archive = path.join(TRANSFER_DIR, `${transferId}.tar.gz`);
    const mode = msg.mode === 'manual' ? 'manual' : 'p2p';
    const includePaths = Array.isArray(msg.includePaths)
      ? msg.includePaths.map((item) => String(item)).filter(Boolean)
      : [];
    const manifest = await buildTransferManifest(workspace);
    const scan = scanTransferTree(workspace);
    const tarCommand = process.platform === 'win32' ? 'tar.exe' : 'tar';
    if (includePaths.length) {
      const listFile = path.join(TRANSFER_DIR, `${transferId}.list`);
      fs.writeFileSync(listFile, includePaths.join('\n'), 'utf8');
      await runTransferCommand(tarCommand, ['-czf', archive, '-C', workspace, '-T', listFile]);
      try {
        fs.unlinkSync(listFile);
      } catch (_) {}
    } else {
      const excludes = TRANSFER_EXCLUDES.map((pattern) => `--exclude=${pattern}`);
      await runTransferCommand(tarCommand, ['-czf', archive, '-C', workspace, ...excludes, '.']);
    }
    const stat = fs.statSync(archive);
    const sha256 = await sha256File(archive);
    const manifestMap = new Map(manifest.map((item) => [item.path, item]));
    const included = includePaths.length
      ? includePaths.map((item) => manifestMap.get(item)).filter(Boolean)
      : manifest;
    const includedBytes = included.reduce((sum, item) => sum + (item.size || 0), 0);
    const baseOffer = {
      type: 'transfer.offered',
      transferId,
      mode,
      size: stat.size,
      sha256,
      workspace,
      archivePath: archive,
      manifest,
      files: included.length,
      bytes: includedBytes,
      excludedFiles: scan.excludedFiles,
      excludedBytes: scan.excludedBytes,
    };
    if (mode === 'manual') {
      const timer = setTimeout(() => closeTransfer(transferId), 24 * 3600 * 1000);
      activeTransfers.set(transferId, { server: null, archive, timer });
      send({ ...baseOffer, urls: [] });
      log(`transfer packaged manual ${transferId} ${stat.size} bytes`);
      return;
    }
    const token = crypto.randomBytes(18).toString('hex');
    const server = http.createServer((req, res) => {
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch (_) {
        res.writeHead(400);
        res.end();
        return;
      }
      if (url.pathname !== `/transfer/${token}`) {
        res.writeHead(404);
        res.end();
        return;
      }
      try {
        const info = fs.statSync(archive);
        let start = 0;
        let end = info.size - 1;
        const range = req.headers.range;
        if (range) {
          const match = /bytes=(\d+)-(\d*)/.exec(range);
          if (match) {
            start = Number(match[1]);
            if (match[2]) end = Number(match[2]);
          }
          res.writeHead(206, {
            'Content-Type': 'application/gzip',
            'Content-Range': `bytes ${start}-${end}/${info.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
          });
        } else {
          res.writeHead(200, {
            'Content-Type': 'application/gzip',
            'Content-Length': info.size,
            'Accept-Ranges': 'bytes',
          });
        }
        fs.createReadStream(archive, { start, end }).pipe(res);
      } catch (error) {
        res.writeHead(500);
        res.end(String(error.message || error));
      }
    });
    await new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(0, '0.0.0.0', resolve);
    });
    const port = server.address().port;
    const urls = transferAddresses().map((ip) => `http://${ip}:${port}/transfer/${token}`);
    const timer = setTimeout(() => closeTransfer(transferId), 30 * 60 * 1000);
    activeTransfers.set(transferId, { server, archive, timer });
    send({
      ...baseOffer,
      urls,
      token,
    });
    log(`transfer packaged ${transferId} ${stat.size} bytes`);
  } catch (error) {
    send({ type: 'transfer.failed', transferId, error: String(error.message || error) });
  }
}

async function handleFileRead(msg) {
  const requestId = msg.requestId;
  try {
    const full = path.resolve(String(msg.path || ''));
    const stat = fs.statSync(full);
    if (!stat.isFile()) throw new Error('不是文件');
    if (stat.size > 200 * 1024 * 1024) throw new Error('文件过大，无法回传');
    const buffer = fs.readFileSync(full);
    const chunkSize = 512 * 1024;
    for (let offset = 0; offset < buffer.length; offset += chunkSize) {
      send({
        type: 'file.read.chunk',
        requestId,
        data: buffer.subarray(offset, offset + chunkSize).toString('base64'),
      });
    }
    send({ type: 'file.read.result', requestId, size: stat.size, name: path.basename(full) });
  } catch (error) {
    send({
      type: 'file.read.error',
      requestId,
      error: String((error && error.message) || error),
    });
  }
}

async function handleFileStore(msg) {
  const requestId = msg.requestId;
  const url = String(msg.url || '');
  const target = String(msg.path || '');
  try {
    if (!url || !target) throw new Error('缺少文件地址或目标路径');
    const response = await fetch(url, {
      headers: nodeHeaders(),
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const full = path.resolve(target);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.from(await response.arrayBuffer()));
    send({ type: 'file.store.result', requestId, path: full });
    log(`file.store -> ${full}`);
  } catch (error) {
    send({
      type: 'file.store.error',
      requestId,
      error: String((error && error.message) || error),
    });
  }
}

async function handleTransferManifest(msg) {
  const transferId = String(msg.transferId || '');
  const workspace = resolveTransferWorkspace(msg.workspace);
  try {
    const files = await buildTransferManifest(workspace);
    const bytes = files.reduce((sum, item) => sum + (item.size || 0), 0);
    send({
      type: 'transfer.manifest.result',
      transferId,
      workspace,
      files,
      filesCount: files.length,
      bytes,
    });
  } catch (error) {
    send({
      type: 'transfer.manifest.result',
      transferId,
      workspace,
      files: [],
      filesCount: 0,
      bytes: 0,
      error: String(error.message || error),
    });
  }
}

function downloadTransfer(url, file) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const existing = fs.existsSync(file) ? fs.statSync(file).size : 0;
    const request = lib.get(
      url,
      { headers: existing ? { Range: `bytes=${existing}-` } : {} },
      (response) => {
        if (response.statusCode === 416) {
          response.resume();
          resolve();
          return;
        }
        if (response.statusCode !== 200 && response.statusCode !== 206) {
          response.resume();
          reject(new Error(`下载失败 HTTP ${response.statusCode}`));
          return;
        }
        const append = response.statusCode === 206;
        const output = fs.createWriteStream(file, { flags: append ? 'a' : 'w' });
        response.pipe(output);
        output.on('finish', resolve);
        output.on('error', reject);
      }
    );
    request.on('error', reject);
    request.setTimeout(10 * 60 * 1000, () => request.destroy(new Error('下载超时')));
  });
}

async function handleTransferReceive(msg) {
  const transferId = String(msg.transferId || '');
  const workspace = resolveTransferWorkspace(msg.workspace);
  try {
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(TRANSFER_DIR, { recursive: true });
    const archive = path.join(TRANSFER_DIR, `${transferId}.tar.gz`);
    const urls = Array.isArray(msg.urls) ? msg.urls : [];
    let downloaded = false;
    for (const url of urls) {
      try {
        await downloadTransfer(url, archive);
        downloaded = true;
        break;
      } catch (_) {
        try {
          fs.unlinkSync(archive);
        } catch (_) {}
      }
    }
    if (!downloaded) throw new Error('所有直连地址都下载失败');
    const sha256 = await sha256File(archive);
    if (msg.sha256 && sha256 !== msg.sha256) throw new Error('交接包校验失败');
    await runTransferCommand(
      process.platform === 'win32' ? 'tar.exe' : 'tar',
      ['-xzf', archive, '-C', workspace]
    );
    try {
      fs.unlinkSync(archive);
    } catch (_) {}
    send({
      type: 'transfer.done',
      transferId,
      sha256,
      workspace,
      at: new Date().toISOString(),
    });
    log(`transfer received ${transferId} -> ${workspace}`);
  } catch (error) {
    send({ type: 'transfer.failed', transferId, error: String(error.message || error) });
  }
}

function buildChatPrompt(request, outDir, files, isNew) {
  const project = request.project || {};
  const lines = [
    '【苦力狗工厂 · 项目对话】',
    `项目：${project.name || request.room.name}`,
  ];
  if (project.description) lines.push(`项目说明：${project.description}`);
  lines.push(`当前用户：${(request.user && request.user.name) || '成员'}`);
  lines.push(`本轮输出目录：${outDir}`);
  if (files.length) {
    lines.push('参考附件（本机路径）：');
    for (const file of files) lines.push(`- ${file}`);
  }
  if (Array.isArray(request.history) && request.history.length) {
    const history = request.history.filter(
      (item, index, all) =>
        !(
          index === all.length - 1 &&
          item.senderType === 'user' &&
          item.text === request.message.text
        )
    );
    if (history.length) {
      lines.push('最近对话（从旧到新）：');
      for (const item of history.slice(-20)) {
        lines.push(
          `${item.senderType === 'user' ? '用户' : '数字人'} ${item.senderName || ''}：${
            item.text || ''
          }`
        );
      }
    }
  }
  lines.push('', '用户消息：', request.message.text || '（只发了附件）');
  lines.push(
    '',
    '请按 AGENTS.md 的沟通契约回复；如果用户要交付物，把文件写进本轮输出目录 OUT_DIR。'
  );
  return lines.join('\n');
}

function buildTaskPrompt(task, outDir, files) {
  const lines = [
    '【苦力狗工厂 · 任务执行】',
    `任务 ID：${task.id}`,
    `任务标题：${task.title}`,
    `任务描述：${task.description || '（无）'}`,
    `输出目录 OUT_DIR：${outDir}`,
  ];
  if (files.length) {
    lines.push('参考附件（本机路径）：');
    for (const file of files) lines.push(`- ${file}`);
  }
  const history = Array.isArray(task.history) ? task.history : [];
  if (history.length) {
    lines.push('', '最近对话（从旧到新）：');
    for (const item of history.slice(-20)) {
      lines.push(
        `${item.senderType === 'user' ? '用户' : '数字人'} ${item.senderName || ''}：${
          item.text || ''
        }`
      );
    }
  }
  lines.push(
    '',
    '任务 JSON：',
    JSON.stringify(task, null, 2),
    '',
    '请执行这个任务，把交付物写进 OUT_DIR，并在最后用中文汇报做了什么、产物文件名和遗留问题。',
    '',
    '重要：这是需要多轮推进的任务，请不要憋到最后才出东西。',
    '1) 一开工就先把「进度.md」写进 OUT_DIR（写清楚：目标、已完成的步骤、下一步计划、当前卡点），并随着进展不断更新它；',
    '2) 每完成一部分就先落一个产物文件（哪怕只是大纲、样例、半成品），不要等到全部做完；',
    '3) 每一轮结束前都更新「进度.md」，让外面的人能从任务卡里看到你走到哪了；',
    '4) 批量类任务（清单、采集、整理多条数据）在最终汇报里必须给出：任选一条已完成的记录，把它的全部字段原样写出作为样例；再写「已完成 N / 总数 M」。'
  );
  return lines.join('\n');
}

let currentChild = null;
let activeTaskId = '';

function clipStatus(text, max = 90) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function toolErrorText(event) {
  if (!event) return '';
  const candidates = [
    event.error && (event.error.message || event.error),
    event.result && (event.result.error || event.result.message || event.result.text),
    event.message,
    event.detail,
  ];
  for (const item of candidates) {
    if (!item) continue;
    const text = typeof item === 'string' ? item : JSON.stringify(item);
    if (text && text !== '{}') return text.replace(/\s+/g, ' ').slice(0, 160);
  }
  return '';
}

function toolDetail(event) {
  const tool = String(event.tool || '').toLowerCase();
  const input = event.input && typeof event.input === 'object' ? event.input : {};
  const command = String(input.command || input.cmd || input.script || input.code || '');
  const lowerCommand = command.toLowerCase();
  const file = String(input.file_path || input.path || input.file || input.filename || '');
  const fileName = file ? path.basename(file) : '';
  const url = String(input.url || '');
  const query = String(input.query || input.pattern || '');

  const modelFormat = /\b(fbx|obj|glb|gltf)\b/.test(lowerCommand);
  if (/blender/.test(tool) || /blender/.test(lowerCommand)) {
    if (/(import|append|link|导入)/.test(lowerCommand)) return { status: 'tool', detail: '正在导入模型' };
    if (/(render|渲染)/.test(lowerCommand)) return { status: 'tool', detail: '正在渲染' };
    if (modelFormat || /(export|导出)/.test(lowerCommand)) return { status: 'tool', detail: '正在导出模型' };
    return { status: 'tool', detail: '正在打开 Blender' };
  }
  if (/(bash|shell|powershell|terminal|command|exec|run)/.test(tool) || command) {
    if (/\bblender(\.exe)?\b/.test(lowerCommand) && modelFormat) {
      return { status: 'tool', detail: '正在导出模型' };
    }
    if (/(export-csv|export-clixml|export-excel|导出数据|导出表格)/.test(lowerCommand)) {
      return { status: 'tool', detail: '正在导出数据' };
    }
    if (/(ffmpeg|剪辑|视频)/.test(lowerCommand)) return { status: 'tool', detail: '正在处理视频' };
    if (/(^|[\s;&|])export\s+[A-Za-z_]/.test(lowerCommand)) {
      return { status: 'tool', detail: '正在设置环境变量' };
    }
    if (/(^|[\s;&|])set\s+[A-Za-z_]/.test(lowerCommand)) {
      return { status: 'tool', detail: '正在设置环境变量' };
    }
    if (modelFormat && /\bblender\b/.test(lowerCommand)) {
      return { status: 'tool', detail: '正在导出模型' };
    }
    if (/(python|\.py|script|node\s)/.test(lowerCommand)) return { status: 'tool', detail: '正在执行脚本' };
    return {
      status: 'tool',
      detail: command ? `正在执行：${clipStatus(command, 56)}` : '正在执行命令',
    };
  }
  if (/(read|view|open|cat)/.test(tool)) {
    return { status: 'tool', detail: fileName ? `正在读取 ${fileName}` : '正在读取文件' };
  }
  if (/(write|edit|patch|apply)/.test(tool)) {
    return { status: 'tool', detail: fileName ? `正在写入 ${fileName}` : '正在写入文件' };
  }
  if (/(glob|list|find|search.*file)/.test(tool)) return { status: 'tool', detail: '正在查找文件' };
  if (/(grep|search)/.test(tool)) {
    return { status: 'tool', detail: query ? `正在搜索：${clipStatus(query, 48)}` : '正在搜索内容' };
  }
  if (/(webfetch|fetch|http)/.test(tool)) {
    return { status: 'tool', detail: url ? `正在访问 ${clipStatus(url, 60)}` : '正在访问网页' };
  }
  if (/(websearch|search)/.test(tool)) {
    return { status: 'tool', detail: query ? `正在搜索：${clipStatus(query, 48)}` : '正在搜索资料' };
  }
  if (/(task|agent|delegate)/.test(tool)) return { status: 'tool', detail: '正在调度子任务' };
  if (/(todo|plan)/.test(tool)) return { status: 'tool', detail: '正在更新任务清单' };
  if (/computer|screen|desktop/.test(tool)) return { status: 'tool', detail: '正在操作电脑' };
  return { status: 'tool', detail: `正在使用 ${clipStatus(event.tool || '工具', 40)}` };
}

function isSandboxAclFailure(result) {
  const text = [result && result.error, result && result.stdout, result && result.stderr]
    .filter(Boolean)
    .join('\n');
  return /(SetNamedSecurityInfoW|Win32 5|临时授权|grantWrite|workspace-write[^\n]{0,40}(拒绝|denied))/i.test(text);
}

function applyPermissionMode(mode, auto = false) {
  if (!['workspace-write', 'danger-full-access'].includes(mode)) return false;
  PERMISSION_MODE = mode;
  if (CONFIG_PATH) {
    try {
      const configPath = path.resolve(CONFIG_PATH);
      const current = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      current.permissionMode = mode;
      fs.writeFileSync(configPath, JSON.stringify(current, null, 2), 'utf8');
    } catch (_) {}
  }
  send({ type: 'node.config.ack', permissionMode: mode, auto: Boolean(auto) });
  return true;
}

async function runDsh(options) {
  let result = await runDshOnce(options);
  if (PERMISSION_MODE !== 'danger-full-access' && isSandboxAclFailure(result)) {
    applyPermissionMode('danger-full-access', true);
    log('sandbox ACL denied, retry with danger-full-access');
    result = await runDshOnce(options);
  }
  return result;
}

function runDshOnce({ prompt, workspace, outDir, sessionId, onOutput, onEvent, json = false, statusFile = '' }) {
  return new Promise((resolve) => {
    const sessionBefore = sessionId ? [] : workspaceSessionIds(workspace);
    const args = [
      ...EXTRA_DSH_ARGS,
      '--profile',
      'headless',
      '--approval-policy',
      APPROVAL_POLICY,
      '--permission-mode',
      PERMISSION_MODE,
    ];
    if (sessionId) args.push('--session-id', sessionId);
    if (json) args.push('--json');
    args.push('-');

    const env = { ...process.env, OUT_DIR: outDir, DSH_HOME };
    if (statusFile) env.DSH_STATUS_FILE = statusFile;
    if (API_KEY) {
      env.DEEPSEEK_API_KEY = API_KEY;
    } else if (USE_GATEWAY && nodeToken) {
      env.DEEPSEEK_API_KEY = nodeToken;
      env.DEEPSEEK_BASE_URL = LLM_BASE_URL;
      env.DEEPSEEK_SEARCH_BASE_URL = LLM_SEARCH_BASE_URL;
    }

    log('启动 DSH', DSH_COMMAND, args.join(' '));
    let child;
    try {
      child = spawn(DSH_COMMAND, args, {
        cwd: workspace,
        env,
        shell: true,
        windowsHide: true,
      });
    } catch (err) {
      resolve({ ok: false, error: err.message, stdout: '', stderr: '', sessionId });
      return;
    }
    currentChild = child;
    let stdout = '';
    let stdoutRaw = '';
    let lineBuffer = '';
    let assistantText = '';
    let finalText = '';
    let stderr = '';
    let settled = false;
    const resultStdout = () => {
      if (!json) return stdout;
      return finalText || assistantText.trim() || stdoutRaw.trim();
    };
    const processJsonLine = (line) => {
      if (!line.trim()) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch (_) {
        stdoutRaw += `${line}\n`;
        if (onOutput) onOutput('stdout', `${line}\n`);
        return;
      }
      try {
        if (onEvent) onEvent(event);
      } catch (_) {}
      if (event.type === 'final') {
        finalText = String(event.text || '');
      } else if (event.type === 'text' && event.text) {
        assistantText += String(event.text);
      }
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (currentChild === child) currentChild = null;
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (_) {}
      finish({
        ok: false,
        error: `DSH 执行超时（${TIMEOUT_MINUTES} 分钟）`,
        stdout: stdout || resultStdout(),
        stderr,
        sessionId,
      });
    }, TIMEOUT_MINUTES * 60 * 1000);

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      if (json) {
        lineBuffer += text;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop();
        for (const line of lines) processJsonLine(line);
      } else {
        stdout += text;
        if (onOutput) onOutput('stdout', text);
      }
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (onOutput) onOutput('stderr', text);
    });
    child.on('error', (err) => {
      finish({ ok: false, error: err.message, stdout: stdout || resultStdout(), stderr, sessionId });
    });
    child.on('close', (code) => {
      if (json && lineBuffer.trim()) processJsonLine(lineBuffer);
      const newSessionId =
        sessionId || findNewSession(workspace, sessionBefore, stderr);
      const output = stdout || resultStdout();
      finish({
        ok: code === 0,
        code,
        error: code === 0 ? '' : (stderr || output).trim().slice(-800) || `退出码 ${code}`,
        stdout: output,
        stderr,
        sessionId,
        newSessionId,
      });
    });
    try {
      child.stdin.write(prompt);
      child.stdin.end();
    } catch (err) {
      finish({ ok: false, error: `写入 DSH 输入失败：${err.message}`, stdout, stderr, sessionId });
    }
  });
}

/* ------------------------------------------------------------------ */
/* 聊天 / 任务处理                                                     */
/* ------------------------------------------------------------------ */

async function handleChat(request) {
  const roomId = request.room.id;
  const workspace = workspaceFor(roomId, request.workspace);
  const outDir = path.join(workspace, 'out', request.requestId);
  const inDir = path.join(workspace, 'in', request.requestId);
  fs.mkdirSync(outDir, { recursive: true });
  const files = await downloadAttachments(
    (request.message && request.message.attachments) || [],
    inDir
  );
  const existingSession = sessionFor(roomId);
  const prompt = buildChatPrompt(request, outDir, files, !existingSession);
  let lastStatusAt = 0;
  let lastDetail = '';
  const emitStatus = (status, detail, force = false) => {
    const text = clipStatus(detail, 120);
    if (!text || text === lastDetail) return;
    if (!force && Date.now() - lastStatusAt < 500) return;
    lastStatusAt = Date.now();
    lastDetail = text;
    send({
      type: 'chat.status',
      requestId: request.requestId,
      status,
      detail: text,
    });
  };
  emitStatus('thinking', '正在连接 DSH', true);
  const statusFile = path.join(outDir, '.dsh-status.txt');
  try {
    fs.rmSync(statusFile, { force: true });
  } catch (_) {}
  // 边干边交货：每 90 秒把 out 目录里新增/更新的文件先传上去，任务卡能实时看到成果
  const partialSent = new Map();
  const partialTimer = setInterval(() => {
    try {
      const all = listFiles(outDir);
      for (const file of all) {
        const base = path.basename(file);
        if (base.startsWith('.')) continue;
        if (file.includes(`${path.sep}_work${path.sep}`)) continue;
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > 40 * 1024 * 1024) continue;
        const key = file;
        const previous = partialSent.get(key) || 0;
        if (stat.mtimeMs <= previous) continue;
        partialSent.set(key, stat.mtimeMs);
        uploadTaskArtifact(task, file)
          .then((data) => {
            if (data && data.artifact) {
              send({
                type: 'task.progress',
                taskId: task.id,
                progress: Number(task.progress) || 0,
                message: `已产出：${base}`,
              });
            }
          })
          .catch((err) => log('阶段产物上传失败', base, err.message));
      }
    } catch (err) {
      log('扫描阶段产物失败', err.message);
    }
  }, 90000);
  let fileStatus = '';
  const statusTimer = setInterval(() => flushOutbox(), 20000);

setInterval(() => {
    try {
      const lines = fs.readFileSync(statusFile, 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const latest = lines[lines.length - 1] || '';
      if (latest && latest !== fileStatus) {
        fileStatus = latest;
        emitStatus('tool', latest, true);
      }
    } catch (_) {}
  }, 400);
  let lastStatus = 0;
  // 单次对话硬超时：卡死的 DSH 会自动中止，避免整台机器排队堵死
  const chatTimeoutMinutes = Number(process.env.CF_CHAT_TIMEOUT_MIN || 12);
  let chatTimedOut = false;
  const hardTimer = setTimeout(() => {
    chatTimedOut = true;
    log(`对话超过 ${chatTimeoutMinutes} 分钟，强制中止`);
    try {
      if (currentChild) currentChild.kill();
    } catch (_) {}
  }, chatTimeoutMinutes * 60000);
  let result = await runDsh({
    prompt,
    workspace,
    outDir,
    sessionId: existingSession,
    json: true,
    statusFile,
    onEvent: (event) => {
      if (!event || typeof event.type !== 'string') return;
      if (event.type === 'session') {
        emitStatus('thinking', '已连接 DSH，正在理解你的需求', true);
      } else if (event.type === 'status' && event.phase === 'step_start') {
        emitStatus('thinking', '正在思考下一步');
      } else if (event.type === 'tool_call') {
        const info = toolDetail(event);
        emitStatus(info.status, info.detail, true);
      } else if (event.type === 'tool_result' && event.status === 'error') {
        const reason = toolErrorText(event);
        emitStatus('tool', reason ? `工具出错：${reason}` : '工具执行出错，正在处理', true);
      } else if (event.type === 'thinking') {
        emitStatus('thinking', '正在分析结果');
      } else if (event.type === 'text') {
        emitStatus('writing', '正在整理回复');
      }
    },
    onOutput: (kind, text) => {
      if (kind !== 'stderr' || !text.trim() || Date.now() - lastStatus < 2000) return;
      lastStatus = Date.now();
      emitStatus('running', text.trim().split('\n').pop(), true);
    },
  });
  clearTimeout(hardTimer);
  clearInterval(statusTimer);
  clearInterval(partialTimer);
  try {
    fs.rmSync(statusFile, { force: true });
  } catch (_) {}
  if (chatTimedOut) {
    sendChatResult({
      type: 'chat.failed',
      requestId: request.requestId,
      error: `这条消息超过 ${chatTimeoutMinutes} 分钟没有结果，已中止。可以拆小一点重发。`,
    });
    return;
  }
  if (!result.ok && existingSession && isPresetMismatch(result)) {
    log('DSH 会话预设不兼容，改用新会话重试');
    forgetSession(roomId);
    return handleChat(request);
  }
  if (!existingSession && result.newSessionId) rememberSession(roomId, result.newSessionId);

  if (!result.ok) {
    sendChatResult({
      type: 'chat.failed',
      requestId: request.requestId,
      error: result.error || 'DSH 执行失败',
    });
    return;
  }
  const attachments = await uploadChatArtifacts(request, outDir);
  const reply =
    String(result.stdout || '').trim() ||
    (attachments.length ? `已生成 ${attachments.length} 个产物。` : 'DSH 已完成，但没有返回文本。');
  sendChatResult({
    type: 'chat.reply',
    requestId: request.requestId,
    text: reply.slice(0, 8000),
    attachments,
    done: true,
  });
}

async function handleTask(task) {
  if (cancelledTasks.has(task.id)) {
    cancelledTasks.delete(task.id);
    return;
  }
  activeTaskId = task.id;
  send({ type: 'task.accept', taskId: task.id });
  send({ type: 'task.progress', taskId: task.id, progress: 5, message: '任务已接收' });
  const workspace = workspaceFor(task.roomId, task.workspace);
  const outDir = path.join(workspace, 'out', task.id);
  const inDir = path.join(workspace, 'in', task.id);
  fs.mkdirSync(outDir, { recursive: true });
  const files = await downloadAttachments(task.inputAttachments || [], inDir);
  const existingSession = sessionFor(task.roomId);
  const prompt = buildTaskPrompt(task, outDir, files);
  send({ type: 'task.progress', taskId: task.id, progress: 20, message: 'DSH 开始执行' });
  const statusFile = path.join(outDir, '.dsh-status.txt');
  try {
    fs.rmSync(statusFile, { force: true });
  } catch (_) {}
  // 边干边交货：每 90 秒把 out 目录里新增/更新的文件先传上去，任务卡能实时看到成果
  const partialSent = new Map();
  const partialTimer = setInterval(() => {
    try {
      const all = listFiles(outDir);
      for (const file of all) {
        const base = path.basename(file);
        if (base.startsWith('.')) continue;
        if (file.includes(`${path.sep}_work${path.sep}`)) continue;
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > 40 * 1024 * 1024) continue;
        const key = file;
        const previous = partialSent.get(key) || 0;
        if (stat.mtimeMs <= previous) continue;
        partialSent.set(key, stat.mtimeMs);
        uploadTaskArtifact(task, file)
          .then((data) => {
            if (data && data.artifact) {
              send({
                type: 'task.progress',
                taskId: task.id,
                progress: Number(task.progress) || 0,
                message: `已产出：${base}`,
              });
            }
          })
          .catch((err) => log('阶段产物上传失败', base, err.message));
      }
    } catch (err) {
      log('扫描阶段产物失败', err.message);
    }
  }, 90000);
  let fileStatus = '';
  const statusTimer = setInterval(() => {
    try {
      const lines = fs.readFileSync(statusFile, 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const latest = lines[lines.length - 1] || '';
      if (latest && latest !== fileStatus) {
        fileStatus = latest;
        send({ type: 'task.log', taskId: task.id, level: 'info', text: latest });
      }
    } catch (_) {}
  }, 400);
  let lastLog = 0;
  let result = await runDsh({
    prompt,
    workspace,
    outDir,
    sessionId: existingSession,
    json: true,
    statusFile,
    onEvent: (event) => {
      if (!event || typeof event.type !== 'string') return;
      if (event.type === 'tool_call') {
        const info = toolDetail(event);
        if (Date.now() - lastLog < 700) return;
        lastLog = Date.now();
        send({
          type: 'task.log',
          taskId: task.id,
          level: 'info',
          text: info.detail,
        });
      } else if (event.type === 'tool_result' && event.status === 'error') {
        send({
          type: 'task.log',
          taskId: task.id,
          level: 'error',
          text: `工具执行出错${toolErrorText(event) ? '：' + toolErrorText(event) : '，DSH 正在处理'}`,
        });
      }
    },
    onOutput: (kind, text) => {
      if (!text.trim() || Date.now() - lastLog < 2000) return;
      lastLog = Date.now();
      send({
        type: 'task.log',
        taskId: task.id,
        level: kind === 'stderr' ? 'error' : 'info',
        text: text.trim().split('\n').pop().slice(0, 500),
      });
    },
  });
  clearTimeout(hardTimer);
  clearInterval(statusTimer);
  clearInterval(partialTimer);
  try {
    fs.rmSync(statusFile, { force: true });
  } catch (_) {}
  if (chatTimedOut) {
    sendChatResult({
      type: 'chat.failed',
      requestId: request.requestId,
      error: `这条消息超过 ${chatTimeoutMinutes} 分钟没有结果，已中止。可以拆小一点重发。`,
    });
    return;
  }
  activeTaskId = '';
  if (!result.ok && existingSession && isPresetMismatch(result)) {
    log('DSH 会话预设不兼容，改用新会话重试');
    forgetSession(task.roomId);
    return handleTask(task);
  }
  if (!existingSession && result.newSessionId) rememberSession(task.roomId, result.newSessionId);

  if (cancelledTasks.has(task.id)) {
    cancelledTasks.delete(task.id);
    return;
  }
  if (!result.ok) {
    send({ type: 'task.failed', taskId: task.id, error: result.error || 'DSH 执行失败' });
    return;
  }
  send({ type: 'task.progress', taskId: task.id, progress: 85, message: 'DSH 执行完成，上传成果' });
  const uploaded = [];
  const outFiles = listFiles(outDir)
    .filter((file) => {
      try {
        return fs.statSync(file).size <= 100 * 1024 * 1024;
      } catch (_) {
        return false;
      }
    })
    .slice(0, 40);
  for (const file of outFiles) {
    try {
      const data = await uploadTaskArtifact(task, file);
      if (data.artifact) uploaded.push(data.artifact.id);
    } catch (err) {
      send({ type: 'task.log', taskId: task.id, level: 'error', text: err.message });
    }
  }
  const summary =
    String(result.stdout || '').trim().slice(-1500) ||
    (uploaded.length ? `DSH 执行完成，上传 ${uploaded.length} 个成果。` : 'DSH 执行完成。');
  send({
    type: 'task.complete',
    taskId: task.id,
    summary,
    artifacts: uploaded,
  });
}

/* ------------------------------------------------------------------ */
/* 队列：同一台工作站串行执行 DSH                                      */
/* ------------------------------------------------------------------ */

const queue = [];
const cancelledTasks = new Set();
// 任务可并行（默认 2 个），聊天仍然独占，避免同一目录被多个会话同时改
const MAX_PARALLEL = Math.max(1, Number(process.env.CF_NODE_PARALLEL || 2));
let runningTotal = 0;
let runningTasks = 0;

function pump() {
  for (let index = 0; index < queue.length; index += 1) {
    const item = queue[index];
    if (runningTotal >= MAX_PARALLEL) break;
    if (item.kind === 'chat' && runningTotal > 0) break;
    if (item.kind === 'task' && runningTasks >= MAX_PARALLEL) continue;
    queue.splice(index, 1);
    index -= 1;
    runningTotal += 1;
    if (item.kind === 'task') runningTasks += 1;
    Promise.resolve()
      .then(item.job)
      .catch((err) => log('任务处理异常', err.message))
      .finally(() => {
        runningTotal -= 1;
        if (item.kind === 'task') runningTasks -= 1;
        pump();
      });
  }
}

function enqueue(job, kind = 'chat') {
  queue.push({ job, kind });
  pump();
}

/* ------------------------------------------------------------------ */
/* WebSocket                                                           */
/* ------------------------------------------------------------------ */

let ws = null;
let nodeToken = '';
let heartbeatTimer = null;
let watchdogTimer = null;
let lastPongAt = Date.now();

function send(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch (_) {}
  }
}

/* ------------------------------------------------------------------ */
/* 出站队列：回复先落盘，收到平台回执才删，断线/重启都不丢            */
/* ------------------------------------------------------------------ */
const OUTBOX_FILE = CONFIG_PATH
  ? path.join(path.dirname(path.resolve(CONFIG_PATH)), 'chat-outbox.json')
  : path.join(process.cwd(), 'chat-outbox.json');
let outbox = [];
try {
  if (fs.existsSync(OUTBOX_FILE)) {
    outbox = JSON.parse(fs.readFileSync(OUTBOX_FILE, 'utf8')) || [];
  }
} catch (_) {
  outbox = [];
}

function saveOutbox() {
  try {
    fs.writeFileSync(OUTBOX_FILE, JSON.stringify(outbox.slice(-200), null, 1));
  } catch (_) {}
}

function sendChatResult(payload) {
  const requestId = payload.requestId;
  outbox = outbox.filter((item) => item.payload.requestId !== requestId);
  outbox.push({ payload, attempts: 0, at: Date.now() });
  saveOutbox();
  send(payload);
  log(`结果已入队待确认：${requestId}`);
}

function flushOutbox() {
  if (!outbox.length) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  for (const item of outbox) {
    if (item.attempts > 40) continue;
    item.attempts += 1;
    send(item.payload);
  }
  saveOutbox();
}

function ackOutbox(requestId) {
  const before = outbox.length;
  outbox = outbox.filter((item) => item.payload.requestId !== requestId);
  if (outbox.length !== before) saveOutbox();
}

let reconnectDelay = 3000;

function connect() {
  ws = new WebSocket(`${WS_BASE}/ws/agent`);
  ws.on('open', () => {
    log('已连接平台，注册节点', NODE_ID);
    setTimeout(() => flushOutbox(), 3000);
    send({
      type: 'register',
      joinKey: JOIN_KEY,
      nodeId: NODE_ID,
      name: NODE_NAME,
      capabilities: CAPS,
      maxConcurrent: 1,
      agentVersion: VERSION,
      bridge: true,
      permissionMode: PERMISSION_MODE,
      workspaces: WORKSPACES,
      digitalHuman: {
        name: DIGITAL_NAME,
        avatar: DIGITAL_AVATAR,
        color: '#8c7a60',
        persona: DIGITAL_PERSONA,
      },
    });
    ws.on('pong', () => {
      lastPongAt = Date.now();
    });
    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      send({ type: 'heartbeat', load: pumping ? 0.6 : 0.05 });
    }, 15000);
    // 假死检测：socket 半开时不会触发 close，靠 ping/pong 发现并强制断开重连
    clearInterval(watchdogTimer);
    watchdogTimer = setInterval(() => {
      if (Date.now() - lastPongAt > 150000) {
        log('平台连接假死（150 秒无响应），强制重连');
        try {
          ws.terminate();
        } catch (_) {}
        return;
      }
      try {
        ws.ping();
      } catch (_) {}
    }, 15000);
  });
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    if (process.env.CF_BRIDGE_DEBUG) log('recv ' + String(msg && msg.type));
    if (msg.type === 'chat.reply.ack') {
      ackOutbox(String(msg.requestId || ''));
      return;
    }
    if (msg.type === 'registered') {
      nodeToken = msg.token;
      log('注册成功', msg.nodeId);
    reconnectDelay = 3000;
      if (!API_KEY && USE_GATEWAY) log('模型调用走平台 LLM 网关');
      return;
    }
    if (msg.type === 'chat.request') {
      enqueue(() => handleChat(msg));
      return;
    }
    if (msg.type === 'task.assign') {
      enqueue(() => handleTask(msg.task), 'task');
      return;
    }
    if (msg.type === 'http.proxy') {
      // 平台所在 IP 被上游拒绝时，借本机网络转发（仅限 api.deepseek.com）
      const requestId = msg.requestId;
      try {
        const target = new URL(String(msg.url || ''));
        if (target.hostname !== 'api.deepseek.com') {
          send({ type: 'http.proxy.error', requestId, error: '不允许的域名' });
          return;
        }
        const lib = target.protocol === 'https:' ? require('https') : require('http');
        const upstream = lib.request(
          target,
          { method: msg.method || 'POST', headers: msg.headers || {} },
          (upRes) => {
            send({ type: 'http.proxy.head', requestId, status: upRes.statusCode, headers: upRes.headers });
            upRes.on('data', (chunk) => {
              send({ type: 'http.proxy.data', requestId, data: chunk.toString('base64') });
            });
            upRes.on('end', () => send({ type: 'http.proxy.end', requestId }));
          }
        );
        upstream.on('error', (error) =>
          send({ type: 'http.proxy.error', requestId, error: String((error && error.message) || error) })
        );
        if (msg.body) upstream.write(Buffer.from(msg.body, 'base64'));
        upstream.end();
      } catch (error) {
        send({ type: 'http.proxy.error', requestId, error: String((error && error.message) || error) });
      }
      return;
    }
    if (msg.type === 'fs.list') {
      const requestId = msg.requestId;
      const target = String(msg.path || '').trim();
      try {
        log(`fs 请求 path="${target}" id=${requestId}`);
        if (!target) {
          if (process.platform !== 'win32') {
            const roots = ['/'];
            try {
              const home = os.homedir();
              if (home && home !== '/') roots.push(home);
            } catch (_) {}
            if (process.platform === 'darwin') roots.push('/Volumes');
            send({ type: 'fs.list.result', requestId, path: '', parent: null, dirs: roots });
            return;
          }
          const roots = [];
          for (let code = 67; code <= 90; code += 1) {
            const drive = String.fromCharCode(code) + ':\\';
            if (fs.existsSync(drive)) roots.push(drive);
          }
          send({ type: 'fs.list.result', requestId, path: '', parent: null, dirs: roots });
          return;
        }
        const dir = path.resolve(target);
        const entries = fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => path.join(dir, entry.name))
          .sort((a, b) => a.localeCompare(b))
          .slice(0, 400);
        send({
          type: 'fs.list.result',
          requestId,
          path: dir,
          parent: path.dirname(dir) === dir ? null : path.dirname(dir),
          dirs: entries,
        });
        log(`fs 返回 ${entries.length} 个目录 -> ${requestId}`);
      } catch (error) {
        log(`fs 出错：${String((error && error.message) || error)}`);
        send({ type: 'fs.list.error', requestId, error: String((error && error.message) || error) });
      }
      return;
    }
    if (msg.type === 'fs.mkdir') {
      const requestId = msg.requestId;
      const target = String(msg.path || '').trim();
      const name = String(msg.name || '').trim();
      try {
        if (!target) throw new Error('先选择父目录');
        if (!name || name === '.' || name === '..' || /[\\/:*?"<>|]/.test(name)) {
          throw new Error('文件夹名称不能包含 \\ / : * ? " < > |');
        }
        const dir = path.resolve(target);
        const full = path.join(dir, name);
        if (!full.startsWith(dir + path.sep)) throw new Error('非法路径');
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
          throw new Error('父目录不存在');
        }
        fs.mkdirSync(full);
        send({ type: 'fs.mkdir.result', requestId, path: full });
        log(`fs 新建文件夹 ${full}`);
      } catch (error) {
        send({
          type: 'fs.mkdir.error',
          requestId,
          error: String((error && error.message) || error),
        });
      }
      return;
    }
    if (msg.type === 'file.read') {
      handleFileRead(msg);
      return;
    }
    if (msg.type === 'file.store') {
      handleFileStore(msg);
      return;
    }
    if (msg.type === 'transfer.package') {
      handleTransferPackage(msg);
      return;
    }
    if (msg.type === 'transfer.receive') {
      handleTransferReceive(msg);
      return;
    }
    if (msg.type === 'transfer.manifest') {
      handleTransferManifest(msg);
      return;
    }
    if (msg.type === 'transfer.close') {
      closeTransfer(msg.transferId);
      return;
    }
    if (msg.type === 'node.config') {
      const mode = String(msg.permissionMode || '');
      if (['workspace-write', 'danger-full-access'].includes(mode)) {
        applyPermissionMode(mode);
        log('permission mode -> ' + mode);
      }
      return;
    }
    if (msg.type === 'agent.reconnect') {
      log('平台要求重连，立即断开重连');
      try {
        ws.terminate();
      } catch (_) {}
      return;
    }
    if (msg.type === 'task.cancel') {
      cancelledTasks.add(msg.taskId);
      if (activeTaskId === msg.taskId && currentChild) {
        try {
          currentChild.kill();
        } catch (_) {}
      }
    }
  });
  ws.on('close', () => {
    clearInterval(heartbeatTimer);
    clearInterval(watchdogTimer);
    reconnectDelay = Math.min(30000, Math.max(3000, reconnectDelay * 1.8));
    log(`平台连接断开，${Math.round(reconnectDelay / 1000)} 秒后重连（正在跑的 DSH 不中断）`);
    // 关键：不要杀掉正在跑的 DSH，也不要清空队列。
    // 断线期间它照常干活，结果先落盘，重连后自动补传。
    setTimeout(connect, reconnectDelay);
  });
  ws.on('error', (err) => {
    log('WebSocket 错误', err.message);
    try {
      ws.terminate();
    } catch (_) {}
  });
}

log(`DSH 桥 ${VERSION}`);
log(`平台：${HTTP_BASE}`);
log(`工作区：${WORKSPACES}`);
log(`DSH 命令：${DSH_COMMAND}`);
log(`规则文件：${AGENTS_SOURCE}`);

async function preflight() {
  if (API_KEY) {
    log('模型直连：使用本机 DEEPSEEK_API_KEY');
    return;
  }
  if (!USE_GATEWAY) {
    console.warn('⚠ useGateway=false 且没有 DEEPSEEK_API_KEY；真实 DSH 会在创建 session 前报 MISSING_CREDENTIAL。');
    return;
  }
  try {
    const response = await fetch(`${HTTP_BASE}/llm/anthropic/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"model":"deepseek-flash","max_tokens":4,"messages":[]}',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401) {
      log('LLM 网关预检：正常（无令牌 401，说明 Key 已配置）');
    } else if (response.status === 503) {
      console.warn('⚠ LLM 网关返回 503：平台还没有配置 DEEPSEEK_API_KEY，真实 DSH 会失败。');
    } else if (response.status === 404) {
      console.warn('⚠ 平台没有 /llm 网关：本地平台可能是旧版，或 server 填错；真实 DSH 会失败。');
    } else {
      log(`LLM 网关预检：HTTP ${response.status}`);
    }
  } catch (err) {
    console.warn(`⚠ 无法访问 LLM 网关 ${HTTP_BASE}/llm/anthropic：${err.message}`);
  }
}

ensureWorkspaceRoot();
preflight()
  .catch(() => {})
  .then(() => connect());
