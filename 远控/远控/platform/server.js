'use strict';

/**
 * 苦力狗工厂 · 工作站集群任务调度平台
 * Node.js + ws，单文件后端。零构建、JSON 持久化、本机磁盘存储。
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');

const ROOT = __dirname;
const DATA_DIR = process.env.CF_DATA || path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const AVATAR_DIR = path.join(DATA_DIR, 'avatars');
const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
const PORT = Number(process.env.PLATFORM_PORT || process.env.CF_PORT || 8687);
const HOST = process.env.CF_HOST || '0.0.0.0';
const JOIN_KEY = process.env.CF_JOIN_KEY || 'creeper-dev';
const VERSION = '0.1.0';
// 支持多把 DeepSeek Key 轮换：任何一把报 401/402 就换下一把
const LLM_KEYS = [
  process.env.DEEPSEEK_API_KEY,
  process.env.DEEPSEEK_API_KEY_2,
  process.env.CF_LLM_KEY,
]
  .map((item) => String(item || '').trim())
  .filter(Boolean);
const LLM_KEY = LLM_KEYS[0] || '';
const LLM_UPSTREAM = String(process.env.CF_LLM_UPSTREAM || 'https://api.deepseek.com').replace(
  /\/+$/,
  ''
);
const DASHSCOPE_KEY = String(process.env.DASHSCOPE_API_KEY || '').trim();
const ASR_MODEL = String(process.env.CF_ASR_MODEL || 'fun-asr-flash-2026-06-15');
// 语音识别票据：App 壳没有 Cookie，用一次性票据上传音频，页面再凭票据取结果
const asrTickets = new Map();

function createAsrTicket(userId) {
  const id = require('crypto').randomBytes(16).toString('hex');
  asrTickets.set(id, { userId, exp: Date.now() + 3 * 60 * 1000, status: 'pending', text: '', error: '' });
  if (asrTickets.size > 200) {
    for (const [key, value] of asrTickets) {
      if (value.exp < Date.now()) asrTickets.delete(key);
    }
  }
  return { ticket: id, expiresIn: 180 };
}

function getAsrTicket(id) {
  const item = asrTickets.get(String(id || ''));
  if (!item) return null;
  if (item.exp < Date.now()) {
    asrTickets.delete(String(id));
    return null;
  }
  return item;
}
const ASR_API_URL = String(
  process.env.CF_ASR_URL ||
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
);
const TTS_MODEL = String(process.env.CF_TTS_MODEL || 'qwen-audio-3.0-tts-plus');
const TTS_VOICE = String(process.env.CF_TTS_VOICE || 'longanhuan_v3.6');
const TTS_WS_URL = String(
  process.env.CF_TTS_WS_URL || 'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
);

/* 默认配色：暖灰石色系，低饱和、不使用绿色。前端还会把旧数据里的绿色映射过来。 */
const COLOR = {
  ink: '#6f5f49',
  sand: '#8c7a60',
  clay: '#96785c',
  blue: '#52718d',
  amber: '#93682a',
  violet: '#7b6687',
};

function defaultProjectFields() {
  return [
    { id: 'cf_software', name: '软件版本' },
    { id: 'cf_output', name: '输出规格' },
    { id: 'cf_accept', name: '验收口径' },
  ];
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(AVATAR_DIR, { recursive: true });
fs.mkdirSync(THUMB_DIR, { recursive: true });

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function now() {
  return new Date().toISOString();
}

function id(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(String(password), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [algo, saltHex, hashHex] = String(stored || '').split('$');
    if (algo !== 'scrypt') return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N: 16384,
      r: 8,
      p: 1,
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (_) {
    return false;
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function token(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function safeText(value, max = 4000) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .slice(0, max);
}

function safeFileName(name) {
  const base = path.basename(String(name || 'artifact.bin')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  return (base || 'artifact.bin').slice(0, 160);
}

function guessMime(name) {
  const ext = path.extname(name).toLowerCase();
  return (
    {
      '.txt': 'text/plain; charset=utf-8',
      '.md': 'text/markdown; charset=utf-8',
      '.markdown': 'text/markdown; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.csv': 'text/csv; charset=utf-8',
      '.tsv': 'text/tab-separated-values; charset=utf-8',
      '.log': 'text/plain; charset=utf-8',
      '.xml': 'application/xml; charset=utf-8',
      '.yaml': 'text/yaml; charset=utf-8',
      '.yml': 'text/yaml; charset=utf-8',
      '.ini': 'text/plain; charset=utf-8',
      '.conf': 'text/plain; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.bmp': 'image/bmp',
      '.svg': 'image/svg+xml',
      '.pdf': 'application/pdf',
      '.mp4': 'video/mp4',
      '.webm': 'video/webm',
      '.mov': 'video/quicktime',
      '.m4v': 'video/x-m4v',
      '.ogv': 'video/ogg',
      '.mp3': 'audio/mpeg',
      '.zip': 'application/zip',
      '.7z': 'application/x-7z-compressed',
      '.rar': 'application/vnd.rar',
      '.tar': 'application/x-tar',
      '.gz': 'application/gzip',
      '.tgz': 'application/gzip',
      '.bz2': 'application/x-bzip2',
      '.xz': 'application/x-xz',
      '.blend': 'application/octet-stream',
      '.fbx': 'application/octet-stream',
      '.obj': 'text/plain; charset=utf-8',
      '.glb': 'model/gltf-binary',
      '.gltf': 'model/gltf+json',
      '.usd': 'application/octet-stream',
      '.usda': 'text/plain; charset=utf-8',
      '.usdc': 'application/octet-stream',
      '.usdz': 'model/vnd.usdz+zip',
      '.abc': 'application/octet-stream',
      '.stl': 'model/stl',
      '.ps1': 'text/plain; charset=utf-8',
      '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.doc': 'application/msword',
      '.xls': 'application/vnd.ms-excel',
      '.ppt': 'application/vnd.ms-powerpoint',
    }[ext] || 'application/octet-stream'
  );
}

const ATTACHMENT_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp',
  'mp4', 'webm', 'mov', 'm4v', 'ogv',
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml', 'ini', 'conf',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz',
  'blend', 'fbx', 'obj', 'glb', 'gltf', 'usd', 'usda', 'usdc', 'usdz', 'abc', 'stl',
]);

function isSupportedAttachment(name) {
  const ext = path.extname(String(name || '')).toLowerCase().slice(1);
  return ATTACHMENT_EXTENSIONS.has(ext);
}

function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = Number(bytes) || 0;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

/* ------------------------------------------------------------------ */
/* 数据库                                                              */
/* ------------------------------------------------------------------ */

let db = null;

function defaultDb() {
  const admin = {
    id: 'user_admin',
    username: 'admin',
    passwordHash: hashPassword(process.env.CF_ADMIN_PASSWORD || 'admin123'),
    name: '周老师',
    role: 'admin',
    color: COLOR.ink,
    external: false,
    avatarFile: '',
    avatarUpdatedAt: null,
    createdAt: now(),
  };
  const member = {
    id: 'user_member',
    username: 'member',
    passwordHash: hashPassword(process.env.CF_MEMBER_PASSWORD || 'member123'),
    name: '协作成员',
    role: 'member',
    color: COLOR.blue,
    external: false,
    avatarFile: '',
    avatarUpdatedAt: null,
    createdAt: now(),
  };
  const rooms = [
    {
      id: 'room_general',
      name: '总控项目',
      type: 'project',
      members: [admin.id, member.id],
      createdAt: now(),
    },
    {
      id: 'room_3d',
      name: '3D 工坊',
      type: 'project',
      members: [admin.id, member.id],
      createdAt: now(),
    },
  ];
  const projects = [
    {
      id: 'proj_general',
      name: '总控项目',
      description: '跨工作站任务、验收与交付的主线',
      roomId: 'room_general',
      color: COLOR.ink,
      createdBy: admin.id,
      createdAt: now(),
    },
    {
      id: 'proj_3d',
      name: '3D 工坊',
      description: 'Blender 建模 / 渲染 / 资产导出',
      roomId: 'room_3d',
      color: COLOR.amber,
      createdBy: admin.id,
      createdAt: now(),
    },
  ];
  const nodes = [
    {
      id: 'node-sim-3d',
      name: '3D 工作站 01',
      capabilities: ['blender', '3d-modeling', 'render'],
      status: 'offline',
      load: 0,
      currentTaskId: null,
      lastSeen: null,
      maxConcurrent: 1,
      agentVersion: '',
      tokenHash: '',
      digitalHuman: {
        name: '小模',
        avatar: '模',
        color: COLOR.sand,
        persona: '3D 建模与渲染助手',
      },
    },
  ];
  const messages = [
    {
      id: id('msg'),
      roomId: 'room_general',
      senderType: 'system',
      senderId: 'system',
      senderName: '苦力狗工厂',
      text: '欢迎来到苦力狗工厂。在群里 @数字人 下发任务，或点击右上角「新建任务」。',
      createdAt: now(),
    },
  ];
  return {
    meta: { version: VERSION, createdAt: now() },
    users: [admin, member],
    rooms,
    projects,
    nodes,
    tasks: [],
    artifacts: [],
    attachments: [],
    messages,
    invites: [],
    dataItems: [],
  };
}

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } else {
      db = defaultDb();
      saveDb();
    }
    db.users = db.users || [];
    db.rooms = db.rooms || [];
    db.projects = db.projects || [];
    db.nodes = db.nodes || [];
    db.tasks = db.tasks || [];
    db.artifacts = db.artifacts || [];
    db.attachments = db.attachments || [];
    db.messages = db.messages || [];
    db.pendingChats = Array.isArray(db.pendingChats) ? db.pendingChats : [];
    db.invites = db.invites || [];
    db.dataItems = db.dataItems || [];
    db.notifications = db.notifications || [];
    for (const user of db.users) user.external = Boolean(user.external);
    for (const user of db.users) {
      user.pinnedProjects = Array.isArray(user.pinnedProjects)
        ? user.pinnedProjects.filter((projectId) => typeof projectId === 'string').slice(0, 100)
        : [];
    }
    for (const room of db.rooms) {
      if (!Array.isArray(room.members)) room.members = db.users.map((user) => user.id);
    }
    for (const project of db.projects) {
      if (!Array.isArray(project.customFields)) project.customFields = defaultProjectFields();
      project.milestones = Array.isArray(project.milestones) ? project.milestones : [];
      project.automationLogs = Array.isArray(project.automationLogs)
        ? project.automationLogs.slice(-50)
        : [];
      project.automation =
        project.automation && typeof project.automation === 'object'
          ? {
              reviewNotifyCreator: project.automation.reviewNotifyCreator !== false,
              failureNotifyCreator: project.automation.failureNotifyCreator !== false,
            }
          : { reviewNotifyCreator: true, failureNotifyCreator: true };
    }
    for (const task of db.tasks) {
      task.inputAttachments = task.inputAttachments || [];
      task.comments = task.comments || [];
      task.subtasks = task.subtasks || [];
      task.tags = task.tags || [];
      task.watchers = task.watchers || [];
      task.blockedBy = task.blockedBy || [];
      task.reminderSoonSent = task.reminderSoonSent || null;
      task.reminderOverdueSent = task.reminderOverdueSent || null;
      task.reviewNotifiedAt = task.reviewNotifiedAt || null;
      task.failureNotifiedAt = task.failureNotifiedAt || null;
      task.customFields = task.customFields && typeof task.customFields === 'object' ? task.customFields : {};
      task.milestoneId = task.milestoneId || null;
    }
    if (!db.projects.length) {
      db.projects = db.rooms.map((room, index) => ({
        id: `proj_${room.id.replace(/^room_/, '')}`,
        name: room.name,
        description: '',
        roomId: room.id,
        color: index % 2 ? COLOR.amber : COLOR.ink,
        createdBy: 'user_admin',
        createdAt: room.createdAt || now(),
      }));
      saveDb();
    }
    if (!db.users.some((u) => u.username === 'admin')) {
      db.users.push(defaultDb().users[0]);
      saveDb();
    }
  } catch (err) {
    console.error('[db] load failed:', err.message);
    const broken = DB_FILE + '.broken-' + Date.now();
    try {
      fs.copyFileSync(DB_FILE, broken);
    } catch (_) {}
    db = defaultDb();
    saveDb();
  }
}

// 数据库保存：节流 + 异步，避免大库时把事件循环卡死
let dbDirty = false;
let dbSaveTimer = null;
let dbSaving = false;

function flushDbNow() {
  if (!dbDirty || dbSaving) return;
  dbDirty = false;
  dbSaving = true;
  let payload = '';
  try {
    payload = JSON.stringify(db);
  } catch (error) {
    dbSaving = false;
    console.error('[db] 序列化失败', error.message);
    return;
  }
  const tmp = DB_FILE + '.tmp';
  fs.writeFile(tmp, payload, 'utf8', (error) => {
    if (error) {
      dbSaving = false;
      console.error('[db] 写盘失败', error.message);
      return;
    }
    fs.rename(tmp, DB_FILE, (renameError) => {
      dbSaving = false;
      if (renameError) console.error('[db] 替换失败', renameError.message);
      else if (dbDirty) setTimeout(flushDbNow, 200);
    });
  });
}

function saveDb(immediate = false) {
  dbDirty = true;
  if (immediate) {
    if (dbSaveTimer) {
      clearTimeout(dbSaveTimer);
      dbSaveTimer = null;
    }
    flushDbNow();
    return;
  }
  if (dbSaveTimer) return;
  dbSaveTimer = setTimeout(() => {
    dbSaveTimer = null;
    flushDbNow();
  }, 1200);
}

// 退出前把没落盘的写掉
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try {
      flushDbNow();
    } catch (_) {}
    process.exit(0);
  });
}

loadDb();

// 启动瘦身：把 30 天前的聊天消息归档到单独文件，主库不再无限增长
function archiveOldMessages(days = 30) {
  try {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const keep = [];
    const archived = [];
    for (const message of db.messages || []) {
      const at = Date.parse(message.createdAt || '');
      if (at && at < cutoff) archived.push(message);
      else keep.push(message);
    }
    if (!archived.length) return;
    const archiveFile = path.join(DATA_DIR, `messages-archive-${now().slice(0, 10)}.json`);
    let existing = [];
    if (fs.existsSync(archiveFile)) {
      try {
        existing = JSON.parse(fs.readFileSync(archiveFile, 'utf8'));
      } catch (_) {}
    }
    fs.writeFileSync(archiveFile, JSON.stringify(existing.concat(archived)), 'utf8');
    db.messages = keep;
    saveDb(true);
    console.log(`[db] 归档 ${archived.length} 条历史消息到 ${path.basename(archiveFile)}`);
  } catch (error) {
    console.error('[db] 归档失败', error.message);
  }
}
archiveOldMessages(30);

/* ------------------------------------------------------------------ */
/* 内存状态                                                            */
/* ------------------------------------------------------------------ */

const sessions = new Map(); // token -> { userId, exp }
const agents = new Map(); // nodeId -> ws
const appSockets = new Set();
const loginAttempts = new Map(); // ip -> { count, resetAt }
const chatRequests = new Map(); // requestId -> { nodeId, roomId, messageId, userId, createdAt }
const fsRequests = new Map(); // requestId -> { resolve, reject, timer }
const llmTunnels = new Map(); // requestId -> { res, timer }
const PENDING_CHAT_FILE = path.join(DATA_DIR, 'pending-chats.json');
const llmRate = new Map(); // nodeId -> { windowStart, count }
const enrollmentCodes = new Map(); // code -> { expiresAt, createdBy, used }
const PACKAGE_FILE = path.join(PUBLIC_DIR, 'downloads', 'dsh-bridge-portable.zip');
let packageHashCache = { mtimeMs: 0, hash: '' };

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    color: user.color,
    external: Boolean(user.external),
    pinnedProjects: Array.isArray(user.pinnedProjects) ? user.pinnedProjects : [],
    avatarUrl: user.avatarFile
      ? `/api/avatars/${encodeURIComponent(user.id)}?v=${encodeURIComponent(
          user.avatarUpdatedAt || ''
        )}`
      : '',
  };
}

function publicNode(node) {
  if (!node) return null;
  return {
    id: node.id,
    name: node.name,
    capabilities: node.capabilities || [],
    status: agents.has(node.id) ? 'online' : 'offline',
    load: node.load || 0,
    currentTaskId: node.currentTaskId || null,
    currentTaskTitle: node.currentTaskId
      ? (db.tasks.find((t) => t.id === node.currentTaskId) || {}).title || ''
      : '',
    lastSeen: node.lastSeen || null,
    maxConcurrent: node.maxConcurrent || 1,
    agentVersion: node.agentVersion || '',
    permissionMode: node.permissionMode || 'workspace-write',
    workspacesRoot: node.workspacesRoot || '',
    private: Boolean(node.private),
    ownerId: node.ownerId || '',
    ownerName: (db.users.find((entry) => entry.id === node.ownerId) || {}).name || '',
    bridge: Boolean(node.bridge),
    digitalHuman: node.digitalHuman || {
      name: `${node.name} 数字人`,
      avatar: (node.name || '工')[0],
      color: COLOR.sand,
      persona: '工作站数字人',
    },
  };
}

function publicAttachment(attachment) {
  if (!attachment) return null;
  return {
    id: attachment.id,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    kind: String(attachment.mime || '').startsWith('image/')
      ? 'image'
      : String(attachment.mime || '').startsWith('video/')
        ? 'video'
        : 'file',
    url: `/api/attachments/${attachment.id}`,
    downloadUrl: `/api/attachments/${attachment.id}?download=1`,
    previewReady: Boolean(attachment.previewFile),
    thumbUrl:
      /^(image|video)\//.test(String(attachment.mime || '')) &&
      !/svg/i.test(String(attachment.mime || ''))
        ? `/api/thumbs/${attachment.id}`
        : '',
    primary: Boolean(attachment.primary),
    storedPath: String(attachment.storedPath || ''),
    createdAt: attachment.createdAt,
  };
}

function publicDataItem(item) {
  if (!item) return null;
  return {
    id: item.id,
    title: item.title,
    type: item.type,
    client: item.client || '',
    year: item.year || '',
    tags: item.tags || [],
    location: item.location || '',
    notes: item.notes || '',
    createdBy: item.createdBy,
    createdByName: item.createdByName || '',
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function publicArtifact(artifact) {
  return {
    id: artifact.id,
    taskId: artifact.taskId,
    name: artifact.name,
    mime: artifact.mime,
    size: artifact.size,
    url: `/api/artifacts/${artifact.id}`,
    downloadUrl: `/api/artifacts/${artifact.id}?download=1`,
    thumbUrl:
      /^(image|video)\//.test(String(artifact.mime || '')) &&
      !/svg/i.test(String(artifact.mime || ''))
        ? `/api/thumbs/${artifact.id}`
        : '',
    createdAt: artifact.createdAt,
  };
}

function artifactRole(name) {
  const value = String(name || '').toLowerCase();
  if (/(^|\/)(frame_|thumb|preview_|probe|_probe)/.test(value)) return 'frame';
  if (/\.(log|err|tmp)$/.test(value) || /(^|\/)(build|make|test|debug|probe)[-_]/.test(value)) return 'intermediate';
  if (/\.(py|js|ts|sh|ps1|bat|json|ya?ml|ini)$/.test(value)) return 'intermediate';
  if (/\.(zip|7z|rar|pdf|docx?|xlsx?|pptx?|mp4|mov|webm|blend|toe|fbx|obj|glb|gltf)$/.test(value)) return 'deliverable';
  if (/\.(md|txt|csv)$/.test(value)) return 'document';
  if (/\.(png|jpe?g|webp|gif|svg)$/.test(value)) return 'image';
  return 'other';
}

function coreArtifactIds(task) {
  const artifacts = (task.artifacts || [])
    .map((artifactId) => db.artifacts.find((artifact) => artifact.id === artifactId))
    .filter(Boolean);
  const core = new Set();
  const declared = String(task.summary || '').match(/核心交付[：:]\s*([^\n]+)/);
  if (declared) {
    for (const artifact of artifacts) {
      if (declared[1].includes(artifact.name)) core.add(artifact.id);
    }
  }
  if (!core.size) {
    const rank = { deliverable: 0, document: 1, image: 2, other: 3, intermediate: 4, frame: 5 };
    artifacts
      .slice()
      .sort((a, b) => rank[artifactRole(a.name)] - rank[artifactRole(b.name)])
      .slice(0, 3)
      .forEach((artifact) => core.add(artifact.id));
  }
  return core;
}

function publicTask(task) {
  if (!task) return null;
  const core = coreArtifactIds(task);
  return {
    ...task,
    artifacts: (task.artifacts || [])
      .map((artifactId) => db.artifacts.find((a) => a.id === artifactId))
      .filter(Boolean)
      .map((artifact) => ({
        ...publicArtifact(artifact),
        role: artifactRole(artifact.name),
        core: core.has(artifact.id),
      })),
    inputAttachments: (task.inputAttachments || [])
      .map((attachmentId) => db.attachments.find((a) => a.id === attachmentId))
      .filter(Boolean)
      .map(publicAttachment),
    logs: (task.logs || []).slice(-80),
  };
}

function publicMessage(message) {
  return {
    ...message,
    attachments: (message.attachments || [])
      .map((attachmentId) => db.attachments.find((a) => a.id === attachmentId))
      .filter(Boolean)
      .map(publicAttachment),
    task: message.taskId ? publicTask(db.tasks.find((t) => t.id === message.taskId)) : undefined,
    artifacts: (message.artifactIds || [])
      .map((artifactId) => db.artifacts.find((a) => a.id === artifactId))
      .filter(Boolean)
      .map((artifact) => {
        const owner = getTask(artifact.taskId);
        const core = owner ? coreArtifactIds(owner) : new Set();
        return {
          ...publicArtifact(artifact),
          taskTitle: owner ? owner.title : '',
          role: artifactRole(artifact.name),
          core: core.has(artifact.id),
        };
      }),
  };
}

function roundText(task, artifactCount, summary) {
  const round = Number(task.round || 1);
  const head = `「第 ${round} 轮 · ${task.title.replace(/^第\s*\d+\s*轮\s*·\s*/, '')}」本轮完成${
    artifactCount ? `，产出 ${artifactCount} 个成果` : ''
  }。`;
  const body = summary ? `\n\n**本轮总结**\n${summary}` : '';
  return head + body;
}

async function generateRoundSummary(task, node) {
  if (!DASHSCOPE_KEY) return '';
  const artifactRecords = (task.artifacts || [])
    .map((artifactId) => db.artifacts.find((a) => a.id === artifactId))
    .filter(Boolean)
    .filter((artifact) => !isInternalArtifactName(artifact.name));
  const artifacts = artifactRecords
    .map((artifact) => `${artifact.name}（${formatBytes(artifact.size)}）`)
    .join('、');
  // 把产物正文喂进去，总结才有“收了什么”的实质内容
  const excerpts = [];
  for (const artifact of artifactRecords.slice(0, 3)) {
    if (!/\.(md|txt|json|csv|tsv)$/i.test(artifact.name)) continue;
    try {
      const full = path.join(DATA_DIR, artifact.file);
      if (!full.startsWith(UPLOAD_DIR) || !fs.existsSync(full)) continue;
      const raw = fs.readFileSync(full, 'utf8');
      excerpts.push(`【${artifact.name}】\n${raw.slice(0, 2600)}`);
    } catch (_) {}
  }
  const logs = (task.logs || [])
    .slice(-20)
    .map((log) => String(log.text || '').slice(0, 120))
    .join('\n');
  const prompt = [
    '你是项目助理，要给项目负责人写本轮总结。读者只关心「这一轮到底收集/产出了什么」，不关心流程。',
    '',
    '硬性要求：',
    '1. 主体是内容：列出本轮具体收集到的对象（人物 / 事件 / 地点 / 资料条目），每个对象后面跟一句话关键事实（年份、身份、代表作品、数据要点、来源）。',
    '2. 至少写 4 个具体对象；对象名要写出来，不要用“若干”“多项”概括。',
    '3. 禁止写过程性废话：不要写“完成了收集”“处理了异常”“生成了文件”“上传归档”这类句子。',
    '4. 如果某条只是文件/格式说明，直接省略。',
    '5. 如果是「批量整理/采集」类任务，必须额外给出：①任选一条已完成的条目，把它的全部字段完整写出来（用「- 样例：字段=值；字段=值」一行，长度可到 200 字），用来展示数据细度；②当前进度计数，写成「- 进度：已完成 N / 总数 M」（没有明确总数就写「已完成 N 条」）。',
    '6. 输出格式：每行以「- 」开头；最后单独一行「下一轮：xxx」（一句话，说下一轮该补什么内容缺口）。',
    '7. 中文，总长不超过 500 字，不要 JSON、不要代码块。',
    '',
    `任务：${task.title}`,
    task.description ? `任务描述：${String(task.description).slice(0, 800)}` : '',
    artifacts ? `本轮产物：${artifacts}` : '本轮没有产物',
    excerpts.length ? `产物正文节选：\n${excerpts.join('\n\n')}` : '',
    logs ? `执行日志（仅用于判断进度，不要写进总结）：\n${logs}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  try {
    const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${DASHSCOPE_KEY}` },
      body: JSON.stringify({
        model: process.env.CF_SUGGEST_MODEL || 'qwen-plus',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3,
      }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      console.log(`[summary] 生成失败 HTTP ${response.status} ${String(body).slice(0, 120)}`);
      return '';
    }
    const data = await response.json();
    const text = String(
      (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
    ).trim();
    if (!text) console.log('[summary] 模型返回空内容');
    return text.slice(0, 1200);
  } catch (error) {
    console.log('[summary] 异常：' + ((error && error.message) || error));
    return '';
  }
}

// 任务完成时在聊天流里发一份图文报告
function addReportMessage(task, node) {
  if (!task) return null;
  const artifacts = (task.artifacts || [])
    .map((artifactId) => db.artifacts.find((item) => item.id === artifactId))
    .filter(Boolean);
  const images = artifacts
    .filter((item) => String(item.mime || '').startsWith('image/'))
    .slice(0, 6)
    .map((item) => ({ url: `/api/artifacts/${item.id}`, name: item.name }));
  const files = artifacts.filter((item) => !String(item.mime || '').startsWith('image/'));
  const summary = String(task.summary || '').trim();
  const lines = [];
  lines.push(`**${task.title}** 这一轮做完了${task.round > 1 ? `（第 ${task.round} 轮）` : ''}。`);
  if (summary) lines.push('', summary);
  lines.push('', `成果：${artifacts.length} 个文件${images.length ? `，其中 ${images.length} 张图` : ''}。`);
  if (files.length) {
    lines.push('', files.slice(0, 6).map((file) => `- ${file.name}`).join('\n'));
  }
  const message = addMessage(
    task.roomId,
    'digital',
    node ? node.id : task.assigneeId || 'system',
    lines.join('\n').slice(0, 4000),
    task.id,
    node ? node.digitalHuman.name : '数字人'
  );
  if (message) {
    message.kind = 'report';
    message.reportImages = images;
    message.artifactIds = artifacts.slice(0, 12).map((item) => item.id);
    saveDb();
    broadcast({ type: 'message', message: publicMessage(message) });
  }
  return message;
}

// 统一的“必须有总结”入口：正常完成、salvage、手动验收都走这里
async function ensureTaskSummary(task) {
  if (!task) return '';
  const existing = String(task.summary || '').trim();
  if (existing) return existing;
  if (!DASHSCOPE_KEY) {
    console.log('[summary] 没有 DASHSCOPE_KEY，跳过');
    return '';
  }
  const text = await generateRoundSummary(task, task.assigneeId ? getNode(task.assigneeId) : null);
  if (text) {
    task.summary = text;
    task.summaryAt = now();
    saveDb();
    broadcastTask(task);
    console.log(`[summary] 已补写 ${task.id}`);
  }
  return text;
}

// 任务成果出来后，在聊天流里发一条带成果的消息
function addArtifactMessage(task, node) {
  if (!task) return null;
  const artifacts = (task.artifacts || [])
    .map((artifactId) => db.artifacts.find((a) => a.id === artifactId))
    .filter(Boolean)
    .filter((artifact) => !isInternalArtifactName(artifact.name));
  const existing = db.messages.find((message) => message.taskId === task.id && message.roundNote === true);
  const text = roundText(task, artifacts.length, '正在生成本轮总结…');
  if (existing) {
    existing.text = text;
    existing.roundNote = true;
    existing.artifactIds = artifacts.map((artifact) => artifact.id);
    existing.createdAt = now();
    saveDb();
    broadcast({ type: 'message', message: publicMessage(existing) });
    return existing;
  }
  const message = addMessage(
    task.roomId,
    'digital',
    node ? node.id : task.assigneeId || 'system',
    text,
    task.id
  );
  if (!message) return null;
  message.roundNote = true;
  message.artifactIds = artifacts.map((artifact) => artifact.id);
  saveDb();
  broadcast({ type: 'message', message: publicMessage(message) });
  return message;
}

function isInternalArtifactName(name) {
  const base = String(name || '').split(/[\\/]/).pop();
  return /^(\.?probe|_probe|probe\.|\.write_test)/i.test(base);
}

function getRoom(roomId) {
  return db.rooms.find((r) => r.id === roomId);
}

function getProject(projectId) {
  return db.projects.find((p) => p.id === projectId);
}

function getProjectByRoom(roomId) {
  return db.projects.find((p) => p.roomId === roomId);
}

function projectMemberIds(project) {
  if (!project) return [];
  const room = getRoom(project.roomId);
  return room && Array.isArray(room.members) ? room.members : [];
}

function canAccessProject(user, project) {
  if (!user || !project) return false;
  if (user.role === 'admin') return true;
  if (project.createdBy === user.id) return true;
  return projectMemberIds(project).includes(user.id);
}

function canAccessRoom(user, roomId) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const project = getProjectByRoom(roomId);
  if (project) return canAccessProject(user, project);
  const room = getRoom(roomId);
  return Boolean(room && (room.members || []).includes(user.id));
}

function canManageProject(user, project) {
  if (!user || !project) return false;
  return user.role === 'admin' || project.createdBy === user.id;
}

function visibleUsersFor(user) {
  if (!user || user.role === 'admin') return db.users;
  const ids = new Set([user.id]);
  if (!user.external) {
    for (const entry of db.users) {
      if (!entry.external) ids.add(entry.id);
    }
  }
  for (const project of db.projects) {
    if (!canAccessProject(user, project)) continue;
    for (const memberId of projectMemberIds(project)) ids.add(memberId);
  }
  return db.users.filter((entry) => ids.has(entry.id));
}

function visibleTasksFor(user) {
  return db.tasks.filter((task) => canAccessRoom(user, task.roomId));
}

function getTask(taskId) {
  return db.tasks.find((t) => t.id === taskId);
}

function getNode(nodeId) {
  return db.nodes.find((n) => n.id === nodeId);
}

function inviteByToken(tokenValue) {
  const invite = (db.invites || []).find((entry) => entry.token === String(tokenValue || ''));
  if (!invite) return { status: 404, error: '邀请链接不存在' };
  if (new Date(invite.expiresAt).getTime() < Date.now()) {
    return { status: 410, error: '邀请链接已过期' };
  }
  if ((invite.uses || 0) >= (invite.maxUses || 1)) {
    return { status: 410, error: '邀请链接已被使用' };
  }
  const project = getProject(invite.projectId);
  if (!project) return { status: 404, error: '项目不存在' };
  return { invite, project };
}

function addLog(task, text, level = 'info') {
  task.logs = task.logs || [];
  task.logs.push({ at: now(), level, text: safeText(text, 1000) });
  if (task.logs.length > 200) task.logs.shift();
}

// 过程性提示（收到/进度/断线/重连）只保留最新一条，出结果就清掉
function clearEphemeralMessages(roomId, key, keepId = '') {
  const doomed = db.messages.filter(
    (item) => item.roomId === roomId && item.ephemeralKey === key && item.id !== keepId
  );
  if (!doomed.length) return;
  const ids = doomed.map((item) => item.id);
  db.messages = db.messages.filter((item) => !ids.includes(item.id));
  saveDb();
  broadcast({ type: 'message.removed', roomId, ids });
}

function addEphemeralMessage(roomId, key, text) {
  clearEphemeralMessages(roomId, key);
  const message = addMessage(roomId, 'system', 'system', text);
  if (message) {
    message.ephemeralKey = key;
    saveDb();
  }
  return message;
}

// 同一会话内同类系统提示做节流，避免桥接抖动刷屏
const throttledMessages = new Map();
function addMessageThrottled(roomId, text, windowMs = 5 * 60 * 1000) {
  const key = `${roomId}|${text}`;
  const last = throttledMessages.get(key) || 0;
  if (Date.now() - last < windowMs) return null;
  throttledMessages.set(key, Date.now());
  if (throttledMessages.size > 500) throttledMessages.clear();
  return addMessage(roomId, 'system', 'system', text);
}

function addMessage(roomId, senderType, senderId, text, taskId = null, senderName = '', attachments = [], clientId = '', durationMs = 0, mentions = []) {
  const room = getRoom(roomId);
  if (!room) return null;
  let name = senderName;
  if (!name) {
    if (senderType === 'user') {
      const user = db.users.find((u) => u.id === senderId);
      name = user ? user.name : '成员';
    } else if (senderType === 'digital') {
      const node = getNode(senderId);
      name = node ? node.digitalHuman.name : '数字人';
    } else {
      name = '苦力狗工厂';
    }
  }
  const message = {
    id: id('msg'),
    clientId: safeText(clientId, 80),
    roomId,
    senderType,
    senderId,
    senderName: name,
    text: safeText(text, 8000),
    taskId,
    attachments: Array.isArray(attachments) ? attachments.filter(Boolean) : [],
    durationMs: Math.max(0, Number(durationMs) || 0),
    mentions: Array.isArray(mentions) ? mentions : [],
    createdAt: now(),
  };
  db.messages.push(message);
  if (db.messages.length > 5000) db.messages = db.messages.slice(-4000);
  room.updatedAt = message.createdAt;
  saveDb();
  broadcast({ type: 'message', message: publicMessage(message) });
  return message;
}

function addDigitalMessage(node, text, taskId = null) {
  const task = taskId ? getTask(taskId) : null;
  const roomId = task ? task.roomId : 'room_general';
  return addMessage(roomId, 'digital', node.id, text, taskId, node.digitalHuman.name);
}

function addTaskCard(task) {
  return addMessage(task.roomId, 'task', 'system', task.title, task.id, '任务');
}

function notifyUser(userId, { type, title, text, taskId = null, roomId = null }) {
  if (!userId) return null;
  const user = db.users.find((entry) => entry.id === userId);
  if (!user) return null;
  const notification = {
    id: id('ntf'),
    userId,
    type: type || 'task',
    title: safeText(title || '任务通知', 120),
    text: safeText(text || '', 500),
    taskId,
    roomId,
    read: false,
    createdAt: now(),
  };
  db.notifications.push(notification);
  if (db.notifications.length > 3000) db.notifications = db.notifications.slice(-2500);
  sendToUser(userId, { type: 'notification', notification });
  return notification;
}

function taskMentionIds(text) {
  const ids = new Set();
  for (const match of String(text || '').matchAll(/@([^\s@]+)/g)) {
    const name = match[1].replace(/[，。！？、,.!?]+$/, '');
    const user = db.users.find((entry) => entry.name === name || entry.username === name);
    if (user) ids.add(user.id);
  }
  return Array.from(ids);
}

function notifyTaskUsers(task, actorId, text, mentionedIds = []) {
  if (!task) return;
  const ids = new Set();
  if (task.createdBy && task.createdBy !== 'system') ids.add(task.createdBy);
  if (task.assigneeType === 'human' && task.assigneeId) ids.add(task.assigneeId);
  for (const watcherId of task.watchers || []) ids.add(watcherId);
  for (const mentionId of mentionedIds) ids.add(mentionId);
  ids.delete(actorId);
  for (const userId of ids) {
    const user = db.users.find((entry) => entry.id === userId);
    if (!user || !canAccessRoom(user, task.roomId)) continue;
    notifyUser(userId, {
      type: 'comment',
      title: task.title,
      text,
      taskId: task.id,
      roomId: task.roomId,
    });
  }
}

function addTaskComment(task, user, text) {
  const body = safeText(text, 2000).trim();
  if (!body) throw Object.assign(new Error('评论不能为空'), { status: 400 });
  const mentionedIds = taskMentionIds(body);
  const comment = {
    id: id('comment'),
    userId: user.id,
    userName: user.name,
    text: body,
    mentions: mentionedIds,
    createdAt: now(),
  };
  task.comments = task.comments || [];
  task.comments.push(comment);
  addLog(task, `${user.name} 评论：${body.slice(0, 80)}`);
  notifyTaskUsers(task, user.id, `任务「${task.title}」有新评论：${body.slice(0, 100)}`, mentionedIds);
  saveDb();
  broadcastTask(task);
  return comment;
}

function addTaskSubtask(task, user, title) {
  const text = safeText(title, 200).trim();
  if (!text) throw Object.assign(new Error('子任务不能为空'), { status: 400 });
  task.subtasks = task.subtasks || [];
  if (task.subtasks.length >= 50) throw Object.assign(new Error('子任务最多 50 个'), { status: 400 });
  const subtask = {
    id: id('sub'),
    title: text,
    done: false,
    createdBy: user.id,
    createdAt: now(),
  };
  task.subtasks.push(subtask);
  addLog(task, `${user.name} 添加子任务：${text}`);
  saveDb();
  broadcastTask(task);
  return subtask;
}

function updateTaskSubtask(task, user, subtaskId, patch) {
  const subtask = (task.subtasks || []).find((entry) => entry.id === subtaskId);
  if (!subtask) throw Object.assign(new Error('子任务不存在'), { status: 404 });
  if (patch && patch.title !== undefined) {
    const title = safeText(patch.title, 200).trim();
    if (!title) throw Object.assign(new Error('子任务不能为空'), { status: 400 });
    subtask.title = title;
  }
  if (patch && patch.done !== undefined) subtask.done = Boolean(patch.done);
  subtask.updatedAt = now();
  addLog(task, `${user.name} ${subtask.done ? '完成' : '更新'}子任务：${subtask.title}`);
  saveDb();
  broadcastTask(task);
  return subtask;
}

function removeTaskSubtask(task, user, subtaskId) {
  const before = (task.subtasks || []).length;
  task.subtasks = (task.subtasks || []).filter((entry) => entry.id !== subtaskId);
  if (task.subtasks.length === before) throw Object.assign(new Error('子任务不存在'), { status: 404 });
  addLog(task, `${user.name} 删除子任务`);
  saveDb();
  broadcastTask(task);
}

function addTaskTag(task, user, tag) {
  const clean = safeText(tag, 24).trim().replace(/^#/, '');
  if (!clean) throw Object.assign(new Error('标签不能为空'), { status: 400 });
  task.tags = task.tags || [];
  if (task.tags.length >= 8) throw Object.assign(new Error('标签最多 8 个'), { status: 400 });
  if (!task.tags.includes(clean)) {
    task.tags.push(clean);
    addLog(task, `${user.name} 添加标签：${clean}`);
    saveDb();
    broadcastTask(task);
  }
  return clean;
}

function removeTaskTag(task, user, tag) {
  const clean = String(tag || '').trim();
  const before = (task.tags || []).length;
  task.tags = (task.tags || []).filter((entry) => entry !== clean);
  if (task.tags.length === before) throw Object.assign(new Error('标签不存在'), { status: 404 });
  addLog(task, `${user.name} 移除标签：${clean}`);
  saveDb();
  broadcastTask(task);
}

function toggleTaskWatch(task, user) {
  task.watchers = task.watchers || [];
  const watching = task.watchers.includes(user.id);
  task.watchers = watching
    ? task.watchers.filter((idValue) => idValue !== user.id)
    : [...task.watchers, user.id];
  addLog(task, `${user.name} ${watching ? '取消关注' : '关注'}任务`);
  saveDb();
  broadcastTask(task);
  return !watching;
}

function dependencyWouldCycle(task, blockerId) {
  const seen = new Set();
  const stack = [blockerId];
  while (stack.length) {
    const currentId = stack.pop();
    if (!currentId || seen.has(currentId)) continue;
    if (currentId === task.id) return true;
    seen.add(currentId);
    const current = getTask(currentId);
    if (current) for (const nextId of current.blockedBy || []) stack.push(nextId);
  }
  return false;
}

function taskReminderRecipients(task) {
  const ids = new Set();
  if (task.createdBy && task.createdBy !== 'system') ids.add(task.createdBy);
  if (task.assigneeType === 'human' && task.assigneeId) ids.add(task.assigneeId);
  for (const watcherId of task.watchers || []) ids.add(watcherId);
  return Array.from(ids).filter((userId) => {
    const user = db.users.find((entry) => entry.id === userId);
    return Boolean(user && canAccessRoom(user, task.roomId));
  });
}

function checkDueReminders() {
  const nowMs = Date.now();
  let changed = false;
  for (const task of db.tasks) {
    if (!task.dueAt || ['done', 'cancelled'].includes(task.status)) continue;
    const dueMs = new Date(task.dueAt).getTime();
    if (Number.isNaN(dueMs)) continue;
    const recipients = taskReminderRecipients(task);
    if (!task.reminderSoonSent && dueMs > nowMs && dueMs - nowMs <= 24 * 3600 * 1000) {
      task.reminderSoonSent = now();
      changed = true;
      for (const userId of recipients) {
        notifyUser(userId, {
          type: 'due',
          title: task.title,
          text: `任务「${task.title}」将在 24 小时内到期（截止：${task.dueAt}）。`,
          taskId: task.id,
          roomId: task.roomId,
        });
      }
    }
    if (!task.reminderOverdueSent && dueMs <= nowMs) {
      task.reminderOverdueSent = now();
      changed = true;
      for (const userId of recipients) {
        notifyUser(userId, {
          type: 'due',
          title: task.title,
          text: `任务「${task.title}」已逾期（截止：${task.dueAt}）。`,
          taskId: task.id,
          roomId: task.roomId,
        });
      }
    }
  }
  // 机器上记录的“当前任务”如果已经不在执行，一律清掉，避免假占用挡住派发
  for (const node of db.nodes) {
    if (!node.currentTaskId) continue;
    const current = db.tasks.find((task) => task.id === node.currentTaskId);
    const stillRunning =
      current && ['assigned', 'running'].includes(current.status) && current.assigneeId === node.id;
    if (!stillRunning) {
      node.currentTaskId = null;
      node.load = 0;
      changed = true;
    }
  }
  if (changed) {
    saveDb();
    setTimeout(() => {
      try {
        dispatchQueued();
      } catch (_) {}
    }, 3000);
  }
}

function persistChatRequests() {
  try {
    const rows = [];
    for (const [requestId, request] of chatRequests) {
      rows.push({ requestId, ...request });
    }
    const tmp = `${PENDING_CHAT_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows), 'utf8');
    fs.renameSync(tmp, PENDING_CHAT_FILE);
  } catch (_) {}
}

function recoverInterruptedWork() {
  try {
    if (fs.existsSync(PENDING_CHAT_FILE)) {
      const pending = JSON.parse(fs.readFileSync(PENDING_CHAT_FILE, 'utf8'));
      const notifiedRooms = new Set();
      for (const item of Array.isArray(pending) ? pending : []) {
        if (!item || !item.roomId || !item.requestId) continue;
        if (item.createdAt && Date.now() - Date.parse(item.createdAt) > 3 * 3600 * 1000) continue;
        const room = getRoom(item.roomId);
        if (!room) continue;
        const original = db.messages.find((message) => message.id === item.messageId);
        // 注意：先给方案的消息也是 digital，不能当成“已回复”，否则重启后真回复会丢
        const replied =
          original &&
          db.messages.some(
            (message) =>
              message.roomId === item.roomId &&
              message.senderType === 'digital' &&
              message.kind !== 'plan' &&
              !message.ephemeralKey &&
              message.createdAt > original.createdAt
          );
        if (replied) continue;
        const node = getNode(item.nodeId);
        chatRequests.set(item.requestId, {
          ...item,
          resent: !item.payload,
          restored: true,
        });
        if (!notifiedRooms.has(item.roomId)) {
          notifiedRooms.add(item.roomId);
          addMessage(
            item.roomId,
            'system',
            'system',
            `平台重启，${
              item.payload ? '之前未完成的聊天会自动补发' : '上一条消息的回复被中断'
            }；如果 ${node ? node.digitalHuman.name : '机器'} 长时间没回复，请重发。`
          );
        }
      }
      fs.unlinkSync(PENDING_CHAT_FILE);
    }
  } catch (_) {
    try {
      fs.unlinkSync(PENDING_CHAT_FILE);
    } catch (_) {}
  }

  let changed = false;
  for (const task of db.tasks) {
    if (!['assigned', 'running'].includes(task.status)) continue;
    if (task.assigneeType !== 'node') continue;
    const previousNodeId = task.assigneeId;
    // 平台重启不再立刻把任务打回队列：先保持原状，等机器重连时同步真实状态
    task.bootPending = true;
    task.updatedAt = now();
    addLog(task, '平台重启，等待机器重连后核对是否仍在执行');
    const previousNode = previousNodeId ? getNode(previousNodeId) : null;
    if (previousNode && previousNode.currentTaskId === task.id) {
      previousNode.currentTaskId = null;
      previousNode.load = 0;
    }
    broadcastTask(task);
    changed = true;
  }
  // 机器上记录的“当前任务”如果已经不在执行，一律清掉，避免假占用挡住派发
  for (const node of db.nodes) {
    if (!node.currentTaskId) continue;
    const current = db.tasks.find((task) => task.id === node.currentTaskId);
    const stillRunning =
      current && ['assigned', 'running'].includes(current.status) && current.assigneeId === node.id;
    if (!stillRunning) {
      node.currentTaskId = null;
      node.load = 0;
      changed = true;
    }
  }
  if (changed) {
    saveDb();
    setTimeout(() => {
      try {
        dispatchQueued();
      } catch (_) {}
    }, 3000);
  }
}

/* ------------------------------------------------------------------ */
/* 鉴权                                                                */
/* ------------------------------------------------------------------ */

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const item of raw.split(';')) {
    const index = item.indexOf('=');
    if (index < 0) continue;
    out[item.slice(0, index).trim()] = decodeURIComponent(item.slice(index + 1).trim());
  }
  return out;
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies.cf_session;
  if (!token) return null;
  let session = sessions.get(token);
  if (!session) {
    // 服务重启后从 db 里恢复，避免所有客户端被登出
    const saved = (db.sessions || []).find((item) => item.token === token);
    if (saved && saved.exp > Date.now()) {
      session = { userId: saved.userId, exp: saved.exp };
      sessions.set(token, session);
    }
  }
  if (!session) return null;
  if (session.exp < Date.now()) {
    sessions.delete(token);
    db.sessions = (db.sessions || []).filter((item) => item.token !== token);
    return null;
  }
  return db.users.find((u) => u.id === session.userId) || null;
}

function isHttps(req) {
  if (req.socket && req.socket.encrypted) return true;
  return (
    String(process.env.CF_TRUST_PROXY || '') === '1' &&
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  );
}

function setSessionCookie(req, res, sessionToken) {
  res.setHeader(
    'Set-Cookie',
    `cf_session=${sessionToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${
      isHttps(req) ? '; Secure' : ''
    }`
  );
}

function clearSessionCookie(req, res) {
  res.setHeader(
    'Set-Cookie',
    `cf_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${isHttps(req) ? '; Secure' : ''}`
  );
}

function clientIp(req) {
  if (String(process.env.CF_TRUST_PROXY || '') === '1') {
    // Nginx 用 $remote_addr 覆盖 X-Real-IP，优先采信它；
    // X-Forwarded-For 的第一段可能来自客户端伪造。
    const real = String(req.headers['x-real-ip'] || '').trim();
    if (real) return real;
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === String(req.headers.host || '');
  } catch (_) {
    return false;
  }
}

function loginAllowed(ip) {
  const record = loginAttempts.get(ip);
  if (!record) return true;
  if (record.resetAt < Date.now()) {
    loginAttempts.delete(ip);
    return true;
  }
  return record.count < 15;
}

function loginFailed(ip) {
  const record = loginAttempts.get(ip);
  if (!record || record.resetAt < Date.now()) {
    loginAttempts.set(ip, { count: 1, resetAt: Date.now() + 10 * 60 * 1000 });
  } else {
    record.count += 1;
  }
}

function nodeFromRequest(req) {
  const nodeId = req.headers['x-node-id'] || '';
  const nodeToken = req.headers['x-node-token'] || '';
  if (!nodeId || !nodeToken) return null;
  const node = getNode(nodeId);
  if (!node || !node.tokenHash) return null;
  if (sha256(nodeToken) !== node.tokenHash) return null;
  return node;
}

/* ------------------------------------------------------------------ */
/* HTTP 基础                                                           */
/* ------------------------------------------------------------------ */

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    // microphone 必须放行给本页：否则 getUserMedia 一定 NotAllowedError
    'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; " +
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'; connect-src 'self' ws: wss:; media-src 'self' blob:; frame-src 'self' blob:; " +
      "font-src 'self' data:; base-uri 'self'; form-action 'self'",
  };
}

function requestBase(req) {
  const forwarded = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  const proto = forwarded || (req.socket && req.socket.encrypted ? 'https' : 'http');
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  return `${proto}://${host}`;
}

function packageSha256() {
  try {
    const stat = fs.statSync(PACKAGE_FILE);
    if (packageHashCache.mtimeMs === stat.mtimeMs && packageHashCache.hash) return packageHashCache.hash;
    const hash = crypto.createHash('sha256').update(fs.readFileSync(PACKAGE_FILE)).digest('hex');
    packageHashCache = { mtimeMs: stat.mtimeMs, hash };
    return hash;
  } catch (_) {
    return '';
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...securityHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendBinary(res, file, mime, cache = false) {
  fs.readFile(file, (error, buffer) => {
    if (error) return sendJson(res, 404, { error: '文件不存在' });
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': buffer.length,
      'Cache-Control': cache ? 'public, max-age=86400' : 'no-store',
    });
    res.end(buffer);
  });
}

function ensureThumb(source, id, mime = '') {
  const file = path.join(THUMB_DIR, `${id}.jpg`);
  return new Promise((resolve) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 0) return resolve(file);
    } catch (_) {}
    if (!fs.existsSync(source)) return resolve('');
    const isVideo = String(mime).startsWith('video/');
    const command = isVideo ? '/usr/bin/ffmpeg' : '/usr/bin/convert';
    const args = isVideo
      ? ['-y', '-ss', '0.5', '-i', source, '-frames:v', '1', '-vf', 'scale=480:-1', '-q:v', '3', file]
      : [`${source}[0]`, '-auto-orient', '-thumbnail', '480x480>', '-quality', '82', file];
    execFile(command, args, { timeout: 30000 }, (error) => {
      try {
        if (!error && fs.existsSync(file) && fs.statSync(file).size > 0) return resolve(file);
      } catch (_) {}
      resolve('');
    });
  });
}

const previewJobs = new Map();

function ensureVideoPreview(attachment) {
  if (!attachment || !String(attachment.mime || '').startsWith('video/')) {
    return Promise.resolve('');
  }
  if (Number(attachment.size) < 4 * 1024 * 1024) return Promise.resolve('');
  if (previewJobs.has(attachment.id)) return previewJobs.get(attachment.id);
  const source = path.join(DATA_DIR, attachment.file);
  const previewRel = path.posix.join(
    path.posix.dirname(String(attachment.file || '').replace(/\\/g, '/')),
    `${attachment.id}-preview.mp4`
  );
  const previewFull = path.join(DATA_DIR, previewRel);
  const promise = new Promise((resolve) => {
    try {
      if (fs.existsSync(previewFull) && fs.statSync(previewFull).size > 0) {
        attachment.previewFile = previewRel;
        saveDb();
        return resolve(previewRel);
      }
    } catch (_) {}
    if (!fs.existsSync(source)) return resolve('');
    fs.mkdirSync(path.dirname(previewFull), { recursive: true });
    execFile(
      '/usr/bin/ffmpeg',
      [
        '-y',
        '-i',
        source,
        '-vf',
        'scale=-2:720',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '27',
        '-maxrate',
        '1000k',
        '-bufsize',
        '2000k',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-movflags',
        '+faststart',
        previewFull,
      ],
      { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 },
      (error) => {
        try {
          if (!error && fs.existsSync(previewFull) && fs.statSync(previewFull).size > 0) {
            attachment.previewFile = previewRel;
            attachment.previewAt = now();
            saveDb();
            return resolve(previewRel);
          }
        } catch (_) {}
        resolve('');
      }
    );
  });
  previewJobs.set(attachment.id, promise);
  promise.finally(() => previewJobs.delete(attachment.id));
  return promise;
}

function sendFileRange(req, res, full, { mime, name, download, stat }) {
  const total = stat.size;
  const etag = `"${total.toString(16)}-${Math.floor(stat.mtimeMs || 0).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ...securityHeaders(), ETag: etag });
    res.end();
    return;
  }
  const base = () => ({
    ...securityHeaders(),
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Type': mime || 'application/octet-stream',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(
      name
    )}`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=86400',
    ETag: etag,
    'Last-Modified': stat.mtime ? stat.mtime.toUTCString() : new Date().toUTCString(),
    'X-Accel-Buffering': 'no',
  });
  if (req.method === 'HEAD') {
    res.writeHead(200, { ...base(), 'Content-Length': total });
    res.end();
    return;
  }
  const range = String(req.headers.range || '').trim();
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      let start;
      let end;
      if (match[1] === '') {
        start = Math.max(0, total - Number(match[2] || 0));
        end = total - 1;
      } else {
        start = Number(match[1]);
        end = match[2] ? Number(match[2]) : total - 1;
      }
      if (
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        start <= end &&
        start < total
      ) {
        end = Math.min(end, total - 1);
        res.writeHead(206, {
          ...base(),
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': end - start + 1,
        });
        fs.createReadStream(full, { start, end }).pipe(res);
        return;
      }
      res.writeHead(416, { ...base(), 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
  }
  res.writeHead(200, { ...base(), 'Content-Length': total });
  fs.createReadStream(full).pipe(res);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    ...securityHeaders(),
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit) {
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch (_) {
    throw Object.assign(new Error('JSON 格式错误'), { status: 400 });
  }
}

function requireUser(req, res) {
  const user = getSessionUser(req);
  if (!user) {
    sendJson(res, 401, { error: '请先登录', code: 'unauthorized' });
    return null;
  }
  return user;
}

/* ------------------------------------------------------------------ */
/* 个人资料 / 头像                                                     */
/* ------------------------------------------------------------------ */

function imageInfo(raw) {
  if (!raw || !raw.length) return null;
  if (raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47) {
    return { ext: '.png', mime: 'image/png' };
  }
  if (raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  const head6 = raw.slice(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { ext: '.gif', mime: 'image/gif' };
  }
  if (raw.slice(0, 4).toString('ascii') === 'RIFF' && raw.slice(8, 12).toString('ascii') === 'WEBP') {
    return { ext: '.webp', mime: 'image/webp' };
  }
  return null;
}

function avatarMime(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  return 'application/octet-stream';
}

function avatarPath(user) {
  if (!user || !user.avatarFile) return '';
  return path.join(AVATAR_DIR, path.basename(user.avatarFile));
}

function removeAvatarFile(user) {
  const file = avatarPath(user);
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch (_) {}
}

function broadcastUser(user) {
  broadcast({ type: 'user', user: publicUser(user) });
}

/* ------------------------------------------------------------------ */
/* LLM 网关：真 Key 只在服务器，节点用注册令牌访问                      */
/* ------------------------------------------------------------------ */

function llmNodeFromRequest(req) {
  const headerKey = String(req.headers['x-api-key'] || '').trim();
  const bearer = String(req.headers.authorization || '')
    .replace(/^Bearer\s+/i, '')
    .trim();
  const presented = headerKey || bearer;
  if (!presented) return null;
  const hash = sha256(presented);
  const node = db.nodes.find((item) => item.tokenHash && item.tokenHash === hash);
  if (!node || !node.bridge) return null;
  // 机器刚断线重连的瞬间也放行，避免正在跑的 DSH 被 401 打断
  return node;
}

// 把附件推到主理人工作区；成功后可删云端副本，改为从工作区取文件
async function pushAttachmentToWorkspace(attachment, req) {
  if (!attachment) return { ok: false, error: '附件不存在' };
  const room = getRoom(attachment.roomId);
  const project = room ? getProjectByRoom(room.id) : null;
  if (!room || !project) return { ok: false, error: '只有项目文件可以存入工作区' };
  const owner = room.chatNodeId ? getNode(room.chatNodeId) : null;
  if (!owner || !owner.bridge) return { ok: false, error: '项目还没有主理人' };
  if (!agents.has(owner.id)) return { ok: false, error: '主理人离线，无法写入工作区' };
  const versionMatch = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec(owner.agentVersion || '');
  const supported =
    versionMatch &&
    (Number(versionMatch[1]) > 0 ||
      Number(versionMatch[2]) > 8 ||
      (Number(versionMatch[2]) === 8 && Number(versionMatch[3]) >= 0));
  if (!supported) return { ok: false, error: '主理人的桥接版本过低，无法写入工作区' };
  const workspace = String(project.workspace || `${owner.workspacesRoot || ''}\\${room.id}`).replace(
    /[\\/]+$/,
    ''
  );
  if (!workspace) return { ok: false, error: '项目没有工作区' };
  const separator = workspace.includes('\\') ? '\\' : '/';
  const target = `${workspace}${separator}${safeFileName(attachment.name)}`;
  const requestId = id('fs');
  const result = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      fsRequests.delete(requestId);
      resolve({ error: '主理人没有及时回应' });
    }, 30000);
    fsRequests.set(requestId, {
      resolve: (payload) => {
        clearTimeout(timer);
        fsRequests.delete(requestId);
        resolve(payload);
      },
    });
    const sent = sendToAgent(owner, {
      type: 'file.store',
      requestId,
      url: `${requestBase(req)}/api/attachments/${attachment.id}`,
      path: target,
    });
    if (!sent) {
      clearTimeout(timer);
      fsRequests.delete(requestId);
      resolve({ error: '主理人的连接已断开' });
    }
  });
  if (result.error) return { ok: false, error: result.error };
  // 只有桥接支持 file.read（>=0.8.2）才敢删云端副本，否则文件会读不回来
  const canReadBack =
    versionMatch &&
    (Number(versionMatch[1]) > 0 ||
      Number(versionMatch[2]) > 8 ||
      (Number(versionMatch[2]) === 8 && Number(versionMatch[3]) >= 2));
  return { ok: true, path: result.path || target, owner, canReadBack: Boolean(canReadBack) };
}

// 从主理人工作区把文件读回流给浏览器
async function streamAttachmentFromWorkspace(res, attachment, room) {
  const owner = room && room.chatNodeId ? getNode(room.chatNodeId) : null;
  if (!owner || !agents.has(owner.id)) {
    return sendJson(res, 410, { error: '文件已移到工作区，但主理人当前离线，暂时无法读取' });
  }
  const requestId = id('fs');
  // 边收边写，避免把整个文件读进内存把服务器拖死
  let received = 0;
  let failed = '';
  res.writeHead(200, {
    ...securityHeaders(),
    'Content-Type': attachment.mime || guessMime(attachment.name),
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
    'Cache-Control': 'private, max-age=60',
  });
  const done = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      fsRequests.delete(requestId);
      resolve('主理人没有及时回应');
    }, 30000);
    fsRequests.set(requestId, {
      resolve: (payload) => {
        if (payload && payload.chunk) {
          received += payload.chunk.length;
          if (received > 60 * 1024 * 1024) {
            clearTimeout(timer);
            fsRequests.delete(requestId);
            resolve('文件过大');
            return;
          }
          try {
            res.write(payload.chunk);
          } catch (_) {}
          return;
        }
        clearTimeout(timer);
        fsRequests.delete(requestId);
        resolve(payload && payload.error ? payload.error : '');
      },
    });
    const sent = sendToAgent(owner, {
      type: 'file.read',
      requestId,
      path: attachment.storedPath,
    });
    if (!sent) {
      clearTimeout(timer);
      fsRequests.delete(requestId);
      resolve('主理人的连接已断开');
    }
  });
  try {
    if (done && !received) {
      res.writeHead(502, { ...securityHeaders(), 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(done).slice(0, 200) }));
      return;
    }
    if (done && received) {
      res.end();
      return;
    }
    res.end();
  } catch (_) {}
}

async function handleLlmProxy(req, res, pathname, search) {
  if (!LLM_KEY) {
    return sendJson(res, 503, {
      error: 'LLM 网关未配置 DEEPSEEK_API_KEY（在服务器 /etc/creeper-factory.env 设置后重启）',
    });
  }
  const node = llmNodeFromRequest(req);
  if (!node) return sendJson(res, 401, { error: 'LLM 网关未授权' });

  const nowTs = Date.now();
  const rate = llmRate.get(node.id) || { windowStart: nowTs, count: 0 };
  if (nowTs - rate.windowStart > 60 * 1000) {
    rate.windowStart = nowTs;
    rate.count = 0;
  }
  rate.count += 1;
  llmRate.set(node.id, rate);
  if (rate.count > 180) return sendJson(res, 429, { error: 'LLM 网关请求过于频繁' });

  let body = Buffer.alloc(0);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    body = await readBody(req, 20 * 1024 * 1024);
  }

  const suffix = pathname.replace(/^\/llm/, '') || '/';
  const target = new URL(LLM_UPSTREAM + suffix);
  target.search = search || '';

  const headers = { ...req.headers };
  for (const name of [
    'host',
    'connection',
    'content-length',
    'x-api-key',
    'authorization',
    'cookie',
  ]) {
    delete headers[name];
  }
  headers['content-length'] = String(body.length);

  const transport = target.protocol === 'https:' ? https : http;
  const started = Date.now();
  const applyKey = (requestHeaders, key) => {
    if (suffix.startsWith('/anthropic')) {
      requestHeaders['x-api-key'] = key;
      delete requestHeaders.authorization;
    } else {
      requestHeaders.authorization = `Bearer ${key}`;
      requestHeaders['x-api-key'] = key;
    }
  };

  const send = (attemptIndex) => {
    const key = LLM_KEYS[attemptIndex] || LLM_KEYS[0];
    const attemptHeaders = { ...headers };
    applyKey(attemptHeaders, key);
    const request = transport.request(target, { method: req.method, headers: attemptHeaders }, (upRes) => {
      const retriable = [401, 402, 403].includes(upRes.statusCode || 0);
      if (retriable && attemptIndex + 1 < LLM_KEYS.length) {
        console.log(
          `[llm] key#${attemptIndex + 1} rejected ${upRes.statusCode}, retry with key#${attemptIndex + 2}`
        );
        upRes.resume();
        send(attemptIndex + 1);
        return;
      }
      handleResponse(upRes);
    });
    request.on('error', (err) => {
      console.error('[llm] upstream error', err.message);
      if (!res.headersSent) sendJson(res, 502, { error: 'LLM 上游不可用' });
      else res.destroy();
    });
    req.on('aborted', () => request.destroy());
    if (body.length) request.write(body);
    request.end();
  };

  const handleResponse = (upRes) => {
    const out = {};
    for (const [key, value] of Object.entries(upRes.headers)) {
      if (
        [
          'connection',
          'keep-alive',
          'proxy-authenticate',
          'proxy-authorization',
          'te',
          'trailer',
          'transfer-encoding',
          'upgrade',
        ].includes(key)
      ) {
        continue;
      }
      out[key] = value;
    }
    res.writeHead(upRes.statusCode || 502, out);
    upRes.pipe(res);
    upRes.on('end', () => {
      console.log(
        `[llm] node=${node.id} ${req.method} ${suffix} -> ${upRes.statusCode} ${Date.now() - started}ms`
      );
    });
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      try {
        res.destroy();
      } catch (_) {}
    }
  });

  // 平台所在服务器 IP 被上游拒绝时，改走在线工作站的网络（隧道）
  const tunnelNode = db.nodes.find((item) => item.bridge && agents.has(item.id));
  if (tunnelNode) {
    const attempt = (keyIndex) => {
      const requestId = id('llm');
      const tunnelHeaders = { ...headers };
      applyKey(tunnelHeaders, LLM_KEYS[keyIndex] || LLM_KEYS[0] || '');
      const timer = setTimeout(() => {
        const pending = llmTunnels.get(requestId);
        if (!pending) return;
        llmTunnels.delete(requestId);
        try {
          if (!pending.res.headersSent) sendJson(pending.res, 504, { error: '模型隧道超时' });
          else pending.res.end();
        } catch (_) {}
      }, 180000);
      llmTunnels.set(requestId, {
        res,
        timer,
        keyIndex,
        advance: () => {
          if (keyIndex + 1 >= LLM_KEYS.length) return false;
          return attempt(keyIndex + 1);
        },
      });
      const ok = sendToAgent(tunnelNode, {
        type: 'http.proxy',
        requestId,
        url: target.href,
        method: req.method,
        headers: tunnelHeaders,
        body: body.toString('base64'),
      });
      if (!ok) {
        clearTimeout(timer);
        llmTunnels.delete(requestId);
        return false;
      }
      return true;
    };
    if (attempt(0)) {
      res.on('close', () => {
        for (const [key, pending] of llmTunnels) {
          if (pending.res === res) {
            clearTimeout(pending.timer);
            llmTunnels.delete(key);
          }
        }
      });
      return;
    }
  }

}

function eventRoomId(event) {
  if (!event) return '';
  if (event.type === 'message') return event.message ? event.message.roomId : '';
  if (event.type === 'task') return event.task ? event.task.roomId : '';
  if (event.type === 'project') return event.project ? event.project.roomId : '';
  if (event.type === 'chat.typing') return event.roomId || '';
  return '';
}

function broadcast(event) {
  const data = JSON.stringify(event);
  const roomId = eventRoomId(event);
  for (const ws of appSockets) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (roomId) {
      const user = db.users.find((entry) => entry.id === ws.userId);
      if (!user || !canAccessRoom(user, roomId)) continue;
    }
    try {
      ws.send(data);
    } catch (_) {}
  }
}

function sendToUser(userId, event) {
  const data = JSON.stringify(event);
  for (const ws of appSockets) {
    if (ws.userId !== userId || ws.readyState !== WebSocket.OPEN) continue;
    try {
      ws.send(data);
    } catch (_) {}
  }
}

function broadcastTask(task) {
  broadcast({ type: 'task', task: publicTask(task) });
}

function broadcastNode(node) {
  broadcast({ type: 'node', node: publicNode(node) });
}

/* ------------------------------------------------------------------ */
/* 调度器                                                              */
/* ------------------------------------------------------------------ */

const NODE_MAX_PARALLEL = Math.max(1, Number(process.env.CF_NODE_PARALLEL || 1));

function activeTasksForNode(nodeId) {
  // 只算“机器真的在线”的名额，避免孤儿任务把并行数占死
  if (!agents.has(nodeId)) return [];
  return db.tasks.filter((item) => {
    if (item.assigneeId !== nodeId) return false;
    if (!['assigned', 'running'].includes(item.status)) return false;
    return true;
  });
}

function canNodeRun(node, task) {
  if (!node || !agents.has(node.id)) return false;
  const maxParallel = Number(node.maxParallel || NODE_MAX_PARALLEL) || 1;
  if (activeTasksForNode(node.id).length >= maxParallel) return false;
  // 同一个项目里不并行，避免多个 DSH 改同一份工作区
  // 同一项目不并行；但只算“机器真的还在跑”的任务，避免被孤儿任务永久堵住
  // 排队太久的任务：允许突破“同项目串行”，避免一条卡住把队列堵死
  const queuedLong =
    task.status === 'queued' &&
    Date.now() - Date.parse(task.createdAt || task.updatedAt || '') > 10 * 60 * 1000;
  const sameRoomActive = !queuedLong && db.tasks.some((item) => {
    if (item.roomId !== task.roomId || item.id === task.id) return false;
    if (item.status === 'running') return true;
    if (item.status !== 'assigned') return false;
    return Boolean(item.assigneeId && agents.has(item.assigneeId));
  });
  if (sameRoomActive) return false;
  const required = task.requiredCapabilities || [];
  return required.every((cap) => (node.capabilities || []).includes(cap));
}

function pickNode(task) {
  if (task.targetNodeId) {
    const node = getNode(task.targetNodeId);
    return canNodeRun(node, task) ? node : null;
  }
  const candidates = db.nodes
    .filter((node) => canNodeRun(node, task))
    .sort((a, b) => (a.load || 0) - (b.load || 0));
  return candidates[0] || null;
}

function sendToAgent(node, payload) {
  const ws = agents.get(node.id);
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch (_) {
    return false;
  }
}

// 任务版“先给方案”：派活后立刻回一段计划与预期，不让用户干等
async function quickPlanForTask(task, node) {
  try {
    if (!task || !node) return;
    if (task.planSent) return;
    task.planSent = true;
    saveDb();

    const project = getProjectByRoom(task.roomId);
    const recent = db.messages
      .filter((item) => item.roomId === task.roomId)
      .slice(-6)
      .map((item) => `${item.senderName || ''}：${String(item.text || '').slice(0, 140)}`)
      .join('\n');
    const prompt = [
      '你刚接到一个任务，先用一小段话说清楚你打算怎么做，让用户第一时间知道你要干什么。',
      '要求：中文；4-6 行；第一句给结论或判断；用「- 」列 2-3 步计划；最后一行写「预计产出：xxx」「大概需要：N 分钟」。',
      '不要执行，不要写代码，不要客套，不要复述任务标题，总长度不超过 200 字。',
      `项目：${project ? project.name : ''}`,
      `任务：${task.title}`,
      task.description ? `任务描述：${String(task.description).slice(0, 400)}` : '',
      recent ? `最近对话：\n${recent}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    let plan = '';
    try {
      plan = await fastReply(prompt);
    } catch (_) {}
    if (!plan) plan = fallbackPlan('task', task.title, task.description || task.title);
    if (!plan) return;

    const planText = plan.slice(0, 900);
    const reply = addMessage(task.roomId, 'digital', node.id, planText, task.id, node.digitalHuman.name);
    if (reply) {
      reply.kind = 'plan';
      saveDb();
      broadcast({ type: 'message', message: publicMessage(reply) });
    }
  } catch (error) {
    console.log('[plan-task] error', String((error && error.message) || error));
  }
}
// 去掉历史上注入过的 [平台] 规则行
function stripPlatformNotes(text) {
  return String(text || '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('[平台]'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 任务名要短：去掉 @、取第一句、限制 18 个字
function shortTaskTitle(text) {
  let value = String(text || '').replace(/^@[^\s@]+\s+/, '').trim();
  value = value.split(/[\n。！？!?；;]/)[0].trim();
  value = value.replace(/^(请|帮我|帮忙|麻烦|你|先)+/, '').trim();
  if (value.length > 18) value = value.slice(0, 18);
  return value || '未命名任务';
}

// 按任务情况生成 [平台] 规则（只在派发给 DSH 时用）
function buildPlatformRules(task) {
  const descText = String(task.description || '');
  const hasAttachments = (task.inputAttachments || []).length > 0;
  const explicitlyNeedsMaterial =
    hasAttachments ||
    /(我(会|来|先)?(提供|发|传|给)|按(这个|以下|附件|素材)|参考(素材|图|视频|模型|文件)|素材在|附件在|详见附件)/.test(
      descText
    );
  const lines = [];
  if (explicitlyNeedsMaterial) {
    lines.push(
      '[平台] 第一步先检查参考素材：如果 inputAttachments / INPUT_DIR 为空，回复「没有收到参考，请补上」并停止。'
    );
    lines.push('[平台] 参考素材只使用 inputAttachments / INPUT_DIR 里的文件，不要拿工作区旧文件或网上示例替代。');
  } else {
    lines.push('[平台] 这个任务不需要用户提供素材，直接开始执行，不要因为缺少附件就停下来。');
  }
  if (task.autoMode === 'unbounded') {
    lines.push('[平台] 自动推进：干完为止。全部完成时在总结里写「全部完成，无后续」。');
  }
  lines.push('[平台] 完成后在总结里用「核心交付：文件名1、文件名2」列出 1–3 个核心交付物。');
  lines.push('[平台] 一开工先把「进度.md」写进 OUT_DIR 并持续更新，让任务卡能看到进展。');
  return lines.join('\n');
}

function assignTask(task, node) {
  task.status = 'assigned';
  task.assigneeType = 'node';
  task.assigneeId = node.id;
  task.assigneeName = node.name;
  task.targetNodeId = task.targetNodeId || node.id;
  task.attempts = (task.attempts || 0) + 1;
  task.lastDispatchAt = now();
  task.updatedAt = now();
  task.assignedAt = now();
  node.currentTaskId = task.id;
  node.load = Math.max(node.load || 0, 0.2);
  addLog(task, `已分配给 ${node.name}`);
  saveDb();
  const assignProject = getProjectByRoom(task.roomId);
  const promptTask = publicTask(task);
  promptTask.workspace = (assignProject && assignProject.workspace) || '';
  // 派发前把旧的 [平台] 规则剥掉，避免历史任务的旧规则（比如“没参考就停”）继续生效
  const roundNote =
    Number(task.round || 1) > 1
      ? `这是同一个任务的第 ${task.round} 轮：接着上一轮继续，不要从头重来；上一轮产物已保留。\n`
      : '';
  promptTask.description = `${roundNote}${buildPlatformRules(task)}\n\n${stripPlatformNotes(
    promptTask.description || ''
  )}\n\n${buildProjectContext(task.roomId)}`;
  promptTask.history = chatHistory(task.roomId);
  if (
    !sendToAgent(node, {
      type: 'task.assign',
      task: promptTask,
    })
  ) {
    addLog(task, '派发失败：Agent 连接不可用', 'warn');
    addMessage(
      task.roomId,
      'system',
      'system',
      `${node.name} 当前连接不可用，「${task.title}」已加入队列，等它上线后自动执行。`
    );
    task.status = 'queued';
    task.assigneeType = null;
    task.assigneeId = null;
    task.assigneeName = '';
    node.currentTaskId = null;
    node.load = 0;
    saveDb();
    broadcastTask(task);
    broadcastNode(node);
    return false;
  }
  quickPlanForTask(task, node).catch(() => {});
  // 只在第一次派发时说“收到”，重连/重试不再刷屏
  if (task.attempts <= 1) {
    addDigitalMessage(node, `收到，开始处理「${task.title}」`, task.id);
  }
  broadcastTask(task);
  broadcastNode(node);
  return true;
}

function isTaskBlocked(task) {
  return (task.blockedBy || []).some((blockerId) => {
    const blocker = getTask(blockerId);
    return blocker && !['done', 'cancelled'].includes(blocker.status);
  });
}

function tryDispatch(task) {
  if (!task || task.status !== 'queued' || task.inputWaiting) return false;
  // 冷却：同一条任务 10 秒内不重复派发，避免断线重连时刷屏
  if (task.lastDispatchAt && Date.now() - Date.parse(task.lastDispatchAt) < 10000) return false;
  const dispatchProject = getProjectByRoom(task.roomId);
  if (dispatchProject && dispatchProject.frozen) return false;
  if (isTaskBlocked(task)) return false;
  const node = pickNode(task);
  if (!node) {
    const why = task.targetNodeId
      ? `target=${task.targetNodeId} online=${agents.has(task.targetNodeId)} active=${activeTasksForNode(
          task.targetNodeId
        ).length}/${NODE_MAX_PARALLEL}`
      : 'no target';
    const nowDisp = Date.now();
    if (nowDisp - (lastDispatchLogAt.get(task.id) || 0) > 30000) {
      lastDispatchLogAt.set(task.id, nowDisp);
      console.log(`[dispatch] ${task.id} 没有可用机器：${why}`);
    }
    return false;
  }
  return assignTask(task, node);
}

// 每 3 分钟和每台在线机器做一次双向对账（心跳 + 真实任务列表）
setInterval(() => {
  const nonce = `${Date.now()}`;
  for (const [nodeId, socket] of agents) {
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ type: 'sync.request', nonce }));
      } catch (_) {}
    }
  }
}, 3 * 60 * 1000).unref();

// 每 5 分钟向在线机器核对一次：平台以为在跑、机器其实没跑的任务要放回队列
setInterval(() => {
  for (const [nodeId, ws] of agents) {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'task.state.request' }));
      } catch (_) {}
    }
  }
}, 5 * 60 * 1000).unref();

// 任务体检：派下去 3 分钟还没有任何执行日志，就在聊天里报一声
const taskProbes = new Map();
setInterval(() => {
  const nowTs = Date.now();
  for (const task of db.tasks) {
    if (task.status !== 'running' && task.status !== 'assigned') continue;
    const startedAt = Date.parse(task.assignedAt || task.startedAt || task.createdAt || '');
    if (!startedAt) continue;
    const age = nowTs - startedAt;
    if (age < 3 * 60 * 1000) continue;
    const toolLogs = (task.logs || []).filter((log) =>
      /正在|执行|读取|写入|进度 \d/.test(String(log.text || ''))
    ).length;
    if (toolLogs > 1) continue;
    const key = `${task.id}:${task.attempts || 0}`;
    if (taskProbes.has(key)) continue;
    taskProbes.set(key, nowTs);
    addEphemeralMessage(
      task.roomId,
      'progress',
      `「${task.title}」派下去 3 分钟还没有执行记录，可能在启动阶段卡住；我会继续盯着，超过 15 分钟没动静会自动中止。`
    );
  }
  if (taskProbes.size > 400) taskProbes.clear();
}, 60 * 1000).unref();

// 僵尸任务看门狗：声称在跑但机器已掉线/长时间没动静，自动放回队列
setInterval(() => {
  let changed = false;
  for (const task of db.tasks) {
    if (task.status !== 'running' && task.status !== 'assigned') continue;
    const node = task.assigneeId ? getNode(task.assigneeId) : null;
    const nodeAlive = node && agents.has(node.id);
    const idleMs = Date.now() - Date.parse(task.updatedAt || task.assignedAt || task.createdAt);
    // 有心跳就以心跳为准：机器侧进程还活着就不算卡住
    const beatMs = Date.parse(task.lastHeartbeatAt || '') || 0;
    const aliveByHeartbeat = beatMs && Date.now() - beatMs < 90 * 1000;
    const stuck = !nodeAlive || (!aliveByHeartbeat && idleMs > 15 * 60 * 1000);
    if (!stuck) continue;
    // 超过 15 分钟没有任何进展：先把机器上的执行中止，再放回队列
    if (nodeAlive && node) {
      try {
        sendToAgent(node, { type: 'task.cancel', taskId: task.id });
      } catch (_) {}
    }
    if ((task.stuckCount || 0) >= 1) {
      // 已经有产物的话，别判失败——转待验收，让人看到成果
      if ((task.artifacts || []).length > 0) {
        task.status = 'review';
        task.progress = Math.max(Number(task.progress) || 0, 60);
        task.updatedAt = now();
        addLog(task, `长时间没有新进展，但已产出 ${task.artifacts.length} 个文件，转为待验收`, 'warn');
        addEphemeralMessage(
          task.roomId,
          'progress',
          `「${task.title}」停住了，但已经有 ${task.artifacts.length} 个产物，先转待验收，你可以看看成果或再点重试。`
        );
        changed = true;
        broadcastTask(task);
        ensureTaskSummary(task).catch(() => {});
        // 链条任务：转待验收后自动接着开下一轮
        setTimeout(() => maybeAutoContinue(task), 800);
        continue;
      }
      // 第二次还卡，就别再自动跑了
      task.status = 'failed';
      task.assigneeType = null;
      task.assigneeId = null;
      task.assigneeName = '';
      task.updatedAt = now();
      addLog(task, '连续两次长时间没有进展，已中止，等人工处理', 'error');
      addDigitalMessage(
        node || { digitalHuman: { name: '机器' } },
        `「${task.title}」两次都长时间没有进展，我先停了。可以把任务拆小一点再发。`,
        task.id
      );
      task.stuckCount = (task.stuckCount || 0) + 1;
      changed = true;
      broadcastTask(task);
      continue;
    }
    task.status = 'queued';
    task.assigneeType = null;
    task.assigneeId = null;
    task.assigneeName = '';
    task.updatedAt = now();
    task.stuckCount = (task.stuckCount || 0) + 1;
    addLog(task, nodeAlive ? '超过 20 分钟没有进展，已放回队列' : '执行机器已离线，任务放回队列');
    if (task.stuckCount >= 3) {
      task.status = 'failed';
      addLog(task, '反复中断 3 次，先停下等人工处理', 'error');
    }
    changed = true;
    broadcastTask(task);
  }
  if (changed) {
    saveDb();
    dispatchQueued();
  }
}, 3 * 60 * 1000).unref();

// 进度条要一直动：跑着的任务每 40 秒 +1，最多到 92，剩下留给完成
setInterval(() => {
  let changed = false;
  for (const task of db.tasks) {
    if (task.status !== 'running') continue;
    // 只有最近 5 分钟真有动静才涨，避免“假进度”
    const lastActivity = Date.parse(task.updatedAt || task.assignedAt || task.createdAt || '');
    if (!lastActivity || Date.now() - lastActivity > 5 * 60 * 1000) continue;
    const current = Number(task.progress) || 0;
    if (current >= 92) continue;
    task.progress = Math.min(92, current + 1);
    task.progressPeak = Math.max(Number(task.progressPeak) || 0, task.progress);
    task.progressUpdatedAt = now();
    changed = true;
  }
  if (changed) {
    saveDb();
    for (const task of db.tasks.filter((item) => item.status === 'running')) broadcastTask(task);
  }
}, 40000);

// 事件循环体检：卡顿超过 3 秒就记一条，附上当时的连接/内存情况
let lastLoopTick = Date.now();
setInterval(() => {
  const nowTick = Date.now();
  const lag = nowTick - lastLoopTick - 1000;
  lastLoopTick = nowTick;
  if (lag > 3000) {
    const mem = process.memoryUsage();
    console.log(
      `[perf] 事件循环卡顿 ${lag}ms | 前端连接 ${appSockets.size} | 机器连接 ${agents.size} | rss ${Math.round(
        mem.rss / 1048576
      )}MB heap ${Math.round(mem.heapUsed / 1048576)}MB`
    );
  }
}, 1000).unref();

const lastRegisterAt = new Map();
const stateAskedAt = new Map();
const lastDispatchLogAt = new Map();

// 验收通过 = 解锁下游：依赖它的任务去掉这个阻塞，能跑就立刻派出去
function unlockDependents(task, user) {
  const unlocked = [];
  for (const item of db.tasks) {
    if (!Array.isArray(item.blockedBy) || !item.blockedBy.includes(task.id)) continue;
    item.blockedBy = item.blockedBy.filter((blockerId) => blockerId !== task.id);
    if (!item.blockedBy.length && ['draft', 'queued'].includes(item.status)) {
      item.status = 'queued';
      item.updatedAt = now();
      addLog(item, `依赖「${task.title}」已验收，开始执行`);
      unlocked.push(item);
      broadcastTask(item);
    } else {
      item.updatedAt = now();
      broadcastTask(item);
    }
  }
  if (unlocked.length) {
    saveDb();
    addMessage(
      task.roomId,
      'system',
      'system',
      `「${task.title}」验收通过，已解锁下游任务：${unlocked.map((x) => `「${x.title}」`).join('、')}`,
      task.id
    );
    setTimeout(dispatchQueued, 300);
  }
  // 项目目标进度：全部完成时提示一句
  try {
    const project = getProjectByRoom(task.roomId);
    const tasks = db.tasks.filter((item) => item.roomId === task.roomId && !item.draft);
    const total = tasks.length;
    const done = tasks.filter((item) => ['done', 'cancelled'].includes(item.status)).length;
    if (project && total > 0) {
      project.progress = Math.round((done / total) * 100);
      project.progressAt = now();
      saveDb();
      broadcast({ type: 'project', project: serializeProject(project) });
      if (done === total) {
        addMessage(
          task.roomId,
          'system',
          'system',
          `项目「${project.name}」的全部任务都已完成，目标达成。`
        );
      }
    }
  } catch (_) {}
  return unlocked;
}

function dispatchQueued() {
  for (const task of db.tasks.filter((t) => t.status === 'queued')) {
    tryDispatch(task);
  }
}

function freeNode(node) {
  if (!node) return;
  const still = activeTasksForNode(node.id);
  node.currentTaskId = still.length ? still[still.length - 1].id : null;
  node.load = still.length;
  saveDb();
  broadcastNode(node);
}

function addAutomationLog(project, task, type) {
  if (!project || !task) return;
  project.automationLogs = Array.isArray(project.automationLogs) ? project.automationLogs : [];
  project.automationLogs.push({
    id: id('auto'),
    at: now(),
    type,
    taskId: task.id,
    taskTitle: task.title,
    userName: task.createdByName || '创建者',
  });
  project.automationLogs = project.automationLogs.slice(-50);
  broadcast({ type: 'project', project: serializeProject(project) });
}

function notifyTaskReview(task) {
  if (!task || task.reviewNotifiedAt) return;
  const project = getProjectByRoom(task.roomId);
  if (project && project.automation && project.automation.reviewNotifyCreator === false) return;
  const creator = db.users.find((user) => user.id === task.createdBy);
  if (!creator || !canAccessRoom(creator, task.roomId)) return;
  task.reviewNotifiedAt = now();
  addAutomationLog(project, task, 'review');
  notifyUser(creator.id, {
    type: 'review',
    title: task.title,
    text: `任务「${task.title}」已进入待验收，等待你验收。`,
    taskId: task.id,
    roomId: task.roomId,
  });
}

function notifyTaskFailure(task) {
  if (!task || task.failureNotifiedAt) return;
  const project = getProjectByRoom(task.roomId);
  if (project && project.automation && project.automation.failureNotifyCreator === false) return;
  const creator = db.users.find((user) => user.id === task.createdBy);
  if (!creator || !canAccessRoom(creator, task.roomId)) return;
  task.failureNotifiedAt = now();
  addAutomationLog(project, task, 'failure');
  notifyUser(creator.id, {
    type: 'failure',
    title: task.title,
    text: `任务「${task.title}」执行失败，请查看任务详情。`,
    taskId: task.id,
    roomId: task.roomId,
  });
}

function validateTaskGrounding(task) {
  if (!task) return false;
  const summary = String(task.summary || '');
  if (!summary) return false;
  const claimsInput = /(inputAttachments|INPUT_DIR)/i.test(summary);
  const saysEmpty = /(为空|没有收到|未提供|空目录|没有参考|缺少参考|缺素材)/.test(summary);
  if ((task.inputAttachments || []).length === 0 && claimsInput && !saysEmpty) {
    task.groundingWarning = true;
    const project = getProjectByRoom(task.roomId);
    if (project) project.autoPaused = true;
    saveDb();
    addMessage(
      task.roomId,
      'system',
      'system',
      'Agent 的总结声称用了 inputAttachments/INPUT_DIR，但这个任务没有附件；已标记“无依据”并暂停自动推进，等核实。'
    );
    broadcastTask(task);
    return true;
  }
  return false;
}

function finishTask(task, status, text, level = 'info') {
  const oldNode = task.assigneeType === 'node' ? getNode(task.assigneeId) : null;
  task.status = status;
  task.updatedAt = now();
  if (status === 'review' || status === 'done') {
    task.progress = 100;
    task.completedAt = now();
    task.failStreak = 0;
  }
  if (status === 'review') notifyTaskReview(task);
  // 报告兜底：完成任务必须有文字总结，没有就补一份
  if (status === 'review' || status === 'done') {
    ensureTaskSummary(task)
      .then(() => {
        if (task.reportPostedAt) return;
        task.reportPostedAt = now();
        saveDb();
        addReportMessage(task, oldNode);
      })
      .catch(() => {});
  }
  if (status === 'failed') notifyTaskFailure(task);
  addLog(task, text, level);
  saveDb();
  if (status === 'review' || status === 'done') {
    const roundMessage = addArtifactMessage(task, oldNode);
    if (roundMessage) {
      generateRoundSummary(task, oldNode)
        .then((summary) => {
          if (!summary) return;
          task.roundSummary = summary;
          roundMessage.text = roundText(task, (roundMessage.artifactIds || []).length, summary);
          saveDb();
          broadcast({ type: 'message', message: publicMessage(roundMessage) });
          broadcastTask(task);
        })
        .catch(() => {});
    }
  }
  if (oldNode) {
    freeNode(oldNode);
    const artifactsCount = (task.artifacts || []).length;
    addDigitalMessage(
      oldNode,
      status === 'review'
        ? artifactsCount
          ? `「${task.title}」已完成，${artifactsCount} 个成果已发到上面，等待验收。`
          : `「${task.title}」已完成，但这次没有产出成果，等待验收。`
        : `「${task.title}」执行失败：${text}`,
      task.id
    );
  }
  if (status === 'failed') scheduleFailRetry(task);
  broadcastTask(task);
  dispatchQueued();
  if (status === 'review' && !validateTaskGrounding(task)) maybeAutoContinue(task);
}

// 真失败（不是平台重启）时：先换个在线机器重试，连续 3 次才停下来
function scheduleFailRetry(task) {
  // 硬上限：同一条任务反复失败就别再自动重试了，等人处理
  if ((task.attempts || 0) >= 8) {
    task.status = 'failed';
    task.autoRetryCount = 99;
    addLog(task, '已自动重试 8 次仍未成功，停止自动重试', 'error');
    saveDb();
    broadcastTask(task);
    addDigitalMessage(
      assigneeNode(task) || { digitalHuman: { name: '机器' } },
      `这条任务已经自动重试 8 次都没成，先停在这里；检查原因后手动重试。`,
      task.id
    );
    return;
  }
  if (!task || task.autoContinue === false) return;
  const project = getProjectByRoom(task.roomId);
  if (project && project.autoPaused) return;
  task.failStreak = Number(task.failStreak || 0) + 1;
  if (task.failStreak > 2) {
    if (project) project.autoPaused = true;
    saveDb();
    addMessage(
      task.roomId,
      'system',
      'system',
      `「${task.title}」已连续失败 ${task.failStreak} 次，自动推进暂停。检查后说「继续」恢复。`
    );
    return;
  }
  const previousNodeId = task.assigneeId;
  const onlineNodes = db.nodes.filter((node) => node.status === 'online');
  const preferOther = onlineNodes.find((node) => node.id !== previousNodeId) || onlineNodes[0] || null;
  const delayMs = task.failStreak === 1 ? 15000 : 30000;
  saveDb();
  addMessage(
    task.roomId,
    'system',
    'system',
    `${task.failStreak === 1 ? '执行失败' : '再次失败'}，${Math.round(delayMs / 1000)} 秒后自动${preferOther ? `换到「${preferOther.name}」` : '重试'}（第 ${task.failStreak + 1} 次尝试）。`
  );
  setTimeout(() => {
    const current = getTask(task.id);
    if (!current || current.status !== 'failed') return;
    const latestProject = getProjectByRoom(current.roomId);
    if (latestProject && latestProject.autoPaused) return;
    const node = preferOther && getNode(preferOther.id);
    if (current.assigneeType === 'node') freeNode(getNode(current.assigneeId));
    current.status = 'queued';
    current.assigneeType = null;
    current.assigneeId = null;
    current.assigneeName = '';
    current.progress = 0;
    current.targetNodeId = node && node.status === 'online' ? node.id : null;
    current.updatedAt = now();
    addLog(current, `自动重试（第 ${current.failStreak + 1} 次）`);
    saveDb();
    broadcastTask(current);
    tryDispatch(current);
    dispatchQueued();
  }, delayMs);
}

const MAX_AUTO_ROUNDS = Number(process.env.CF_MAX_ROUNDS || 20);
const MAX_UNBOUNDED_ROUNDS = Number(process.env.CF_MAX_UNBOUNDED_ROUNDS || 30);
const MAX_MILESTONE_ROUNDS = Number(process.env.CF_MAX_MILESTONE_ROUNDS || 20);

// 简单执行类任务（收集/整理/按大纲补齐等）默认干完为止；其余先定里程碑
function inferAutoMode(text) {
  const value = String(text || '');
  const simple =
    /(收集|整理|汇总|按大纲|大纲|补齐|补全|导入|导出|批量|逐条|录入|翻译|清洗|归类|扫描|下载|归档|核对|清点)/;
  return simple.test(value) ? 'unbounded' : 'milestone';
}

// 一轮完成 → 立刻开下一轮（比 DSH 更激进，不等验收）
function maybeAutoContinue(task) {
  if (!task || task.autoContinue === false) return null;
  if (task.status !== 'review') return null;
  const project = getProjectByRoom(task.roomId);
  if (project && project.autoPaused) {
    addMessage(task.roomId, 'system', 'system', `第 ${task.round || 1} 轮已完成；自动推进处于暂停状态，说「继续」可恢复。`);
    return null;
  }
  const round = Number(task.round || 1);
  const mode = ['unbounded', 'milestone'].includes(task.autoMode) ? task.autoMode : 'capped';
  const summary = String(task.summary || '');
  const missingInput =
    /(没有收到附件|没有收到参考|看不到附件|看不到参考|未提供参考|缺少参考|缺少素材|没有参考|请上传|请补|缺.*素材|没看到)/.test(
      summary
    );
  if (missingInput) {
    if (project) project.autoPaused = true;
    saveDb();
    addMessage(
      task.roomId,
      'system',
      'system',
      'Agent 说缺少参考素材，自动推进已暂停。补上素材后说「继续」。'
    );
    return null;
  }
  if (Number(task.failStreak || 0) >= 2) {
    addMessage(task.roomId, 'system', 'system', '连续两轮失败，自动推进已停止，等你看过再决定。');
    return null;
  }
  if (mode === 'milestone' && !(task.artifacts || []).length) {
    if (!task.milestone) {
      addMessage(
        task.roomId,
        'system',
        'system',
        `这个任务的验收标准还没定：先和 ${(task.assigneeId && getNode(task.assigneeId) ? getNode(task.assigneeId).digitalHuman.name : '数字人')} 讨论一个里程碑（交付物 + 验收口径 + 停止条件），谈好后发「里程碑：…」；要改成干完为止就发「按简单任务跑」。`
      );
      return null;
    }
    if (!task.milestoneConfirmed) {
      addMessage(
        task.roomId,
        'system',
        'system',
        `里程碑已记录，等你确认：${task.milestone}。确认后说「确认里程碑」或「继续」。`
      );
      return null;
    }
    if (/里程碑(已)?(达成|完成)/.test(summary)) {
      addMessage(
        task.roomId,
        'system',
        'system',
        `到达里程碑：${task.milestone}。请确认后说「继续」进入下一段。`
      );
      return null;
    }
    if (round >= MAX_MILESTONE_ROUNDS) {
      addMessage(task.roomId, 'system', 'system', `里程碑模式已自动跑 ${MAX_MILESTONE_ROUNDS} 轮，先停下等你看。`);
      return null;
    }
  } else if (mode === 'unbounded') {
    const progressMatch = /已完成\s*(\d+)\s*\/\s*(\d+)/.exec(summary);
    const hasRemaining = progressMatch && Number(progressMatch[1]) < Number(progressMatch[2]);
    const finished = /(全部完成|完成收尾|无后续|没有更多|交付完毕|收尾完成)/.test(summary) && !hasRemaining;
    if (finished) {
      addMessage(task.roomId, 'system', 'system', '看起来这一轮已经收尾，自动推进停止，等验收。');
      return null;
    }
    if (hasRemaining) {
      // 还有剩余就继续推进，不管总结里有没有“已完成”字样
      task.pendingRemainder = `${progressMatch[1]}/${progressMatch[2]}`;
    }
    if (round >= MAX_UNBOUNDED_ROUNDS) {
      addMessage(task.roomId, 'system', 'system', `干完为止模式已自动跑 ${MAX_UNBOUNDED_ROUNDS} 轮，先停下等你看。`);
      return null;
    }
  } else if (round >= MAX_AUTO_ROUNDS) {
    addMessage(task.roomId, 'system', 'system', `已连续跑满 ${MAX_AUTO_ROUNDS} 轮，自动推进停止。`);
    return null;
  }
  // 关键：多轮推进在“同一个任务”里继续，不新建任务卡
  const previousSummary = String(task.summary || '').trim();
  task.rounds = Array.isArray(task.rounds) ? task.rounds : [];
  if (previousSummary) {
    task.rounds.push({ round, summary: previousSummary.slice(0, 800), at: now() });
  }
  task.round = round + 1;
  task.summary = '';
  task.status = 'queued';
  task.progress = Math.max(Number(task.progress) || 0, 0);
  task.assigneeType = null;
  task.assigneeId = null;
  task.assigneeName = '';
  task.updatedAt = now();
  task.planSent = false;
  addLog(task, `第 ${round} 轮完成，接着开第 ${round + 1} 轮（同一任务）`);
  saveDb();
  broadcastTask(task);
  const started = tryDispatch(task);
  addMessage(
    task.roomId,
    'system',
    'system',
    `第 ${round} 轮完成，已自动开始第 ${round + 1} 轮${started ? '' : '（排队等机器空闲）'}。`
  );
  return task;
}

/* ------------------------------------------------------------------ */
/* 账号与 API                                                          */
/* ------------------------------------------------------------------ */

function createUser({ username, password, name, role, external = false }) {
  const clean = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,32}$/.test(clean)) throw Object.assign(new Error('用户名需为 3-32 位字母数字'), { status: 400 });
  if (db.users.some((u) => u.username === clean)) throw Object.assign(new Error('用户名已存在'), { status: 409 });
  if (String(password || '').length < 6) throw Object.assign(new Error('密码至少 6 位'), { status: 400 });
  const user = {
    id: id('user'),
    username: clean,
    passwordHash: hashPassword(password),
    name: safeText(name || clean, 40) || clean,
    role: role === 'admin' ? 'admin' : 'member',
    color: COLOR.blue,
    external: Boolean(external),
    avatarFile: '',
    avatarUpdatedAt: null,
    createdAt: now(),
  };
  db.users.push(user);
  saveDb();
  return user;
}

function serializeRoom(room) {
  const messages = db.messages.filter((m) => m.roomId === room.id);
  // 过程性提示不算“新消息”，侧栏预览跳过它们
  const previewable = messages.filter((m) => !m.ephemeralKey);
  const last = (previewable.length ? previewable : messages)[previewable.length ? previewable.length - 1 : messages.length - 1];
  return {
    ...room,
    aiReplyMode: room.aiReplyMode || 'mention',
    lastMessage: last
      ? {
          text: last.text,
          senderName: last.senderName,
          senderType: last.senderType,
          attachmentCount: (last.attachments || []).length,
          createdAt: last.createdAt,
        }
      : null,
    unread: 0,
  };
}

function completeOwnerTransfer(project, transfer, targetNode, workspace) {
  const room = getRoom(project.roomId);
  if (!project || !room || !transfer || !targetNode) return false;
  room.chatNodeId = targetNode.id;
  project.workspace = String(workspace || transfer.targetWorkspace || '').trim();
  project.frozen = false;
  transfer.status = 'done';
  transfer.completedAt = now();
  transfer.error = '';
  for (const task of db.tasks) {
    if (
      task.roomId === project.roomId &&
      ['draft', 'queued'].includes(task.status) &&
      task.targetNodeId === transfer.sourceNodeId
    ) {
      task.targetNodeId = targetNode.id;
    }
  }
  saveDb();
  broadcast({ type: 'project', project: serializeProject(project) });
  broadcast({ type: 'room', room: serializeRoom(room) });
  addMessage(
    room.id,
    'system',
    'system',
    `交接完成：「${targetNode.digitalHuman.name}」已接手这个项目，工作区：${project.workspace}。项目恢复可用。`
  );
  sendToAgent(getNode(transfer.sourceNodeId), {
    type: 'transfer.close',
    transferId: transfer.id,
  });
  return true;
}

function serializeProject(project) {
  const room = getRoom(project.roomId);
  const roomData = room ? serializeRoom(room) : null;
  const owner = room && room.chatNodeId ? getNode(room.chatNodeId) : null;
  const tasks = db.tasks.filter((task) => task.roomId === project.roomId);
  const memberIds = projectMemberIds(project);
  const members = memberIds
    .map((memberId) => db.users.find((entry) => entry.id === memberId))
    .filter(Boolean)
    .map(publicUser);
  return {
    ...project,
    room: roomData,
    ownerNodeId: owner ? owner.id : '',
    owner: owner ? publicNode(owner) : null,
    requiredCapabilities: Array.isArray(project.requiredCapabilities)
      ? project.requiredCapabilities
      : [],
    lastMessage: roomData ? roomData.lastMessage : null,
    taskCount: tasks.length,
    openTasks: tasks.filter((task) => !['done', 'cancelled', 'failed'].includes(task.status)).length,
    memberIds,
    members,
    memberCount: memberIds.length,
  };
}

function createProject(input, user) {
  const name = safeText(input.name || '', 40).trim();
  if (name.length < 2) throw Object.assign(new Error('项目名至少 2 个字'), { status: 400 });
  const roomId = id('room');
  const projectId = id('proj');
  const createdAt = now();
  const room = {
    id: roomId,
    name,
    type: 'project',
    members: [user.id],
    aiReplyMode: 'mention',
    createdAt,
  };
  const color = /^#[0-9a-fA-F]{6}$/.test(input.color || '') ? input.color : COLOR.ink;
  const project = {
    id: projectId,
    name,
    description: safeText(input.description || '', 240),
    workspace: safeText(input.workspace || '', 300).trim(),
    roomId,
    color,
    archived: false,
    requiredCapabilities: Array.isArray(input.requiredCapabilities)
      ? input.requiredCapabilities.map((c) => safeText(c, 40)).filter(Boolean).slice(0, 20)
      : [],
    customFields: defaultProjectFields(),
    milestones: [],
    automation: { reviewNotifyCreator: true, failureNotifyCreator: true },
    automationLogs: [],
    createdBy: user.id,
    createdAt,
  };
  const ownerId = String(input.chatNodeId || input.ownerNodeId || '').trim();
  if (ownerId) {
    const owner = getNode(ownerId);
    if (!owner || !owner.bridge) {
      throw Object.assign(new Error('负责人必须是一台接入平台的 DSH 工作站'), { status: 400 });
    }
    if (owner.private && owner.ownerId && owner.ownerId !== user.id) {
      throw Object.assign(
        new Error('这台工作站已私有化，只有创建人能新建项目和工作区'),
        { status: 403 }
      );
    }
    room.chatNodeId = owner.id;
  }
  db.rooms.push(room);
  db.projects.push(project);
  saveDb();
  broadcast({ type: 'project', project: serializeProject(project) });
  addMessage(roomId, 'system', 'system', `项目「${name}」已创建。这是一个独立的群聊线，可以在这里 @数字人 下发任务、传参考图/视频。`);
  return project;
}

function taskSummary(tasks = db.tasks) {
  return {
    queued: tasks.filter((t) => t.status === 'queued').length,
    assigned: tasks.filter((t) => t.status === 'assigned' || t.status === 'running').length,
    review: tasks.filter((t) => t.status === 'review').length,
    done: tasks.filter((t) => t.status === 'done').length,
    failed: tasks.filter((t) => t.status === 'failed' || t.status === 'cancelled').length,
  };
}

function nodesByName(name) {
  return db.nodes.filter(
    (node) => node.digitalHuman && (node.digitalHuman.name === name || node.name === name)
  );
}

function findNodeForTask(name) {
  const candidates = nodesByName(name);
  return candidates.find((node) => agents.has(node.id)) || candidates[0] || null;
}

// 不带 @ 的“派活”识别：命中长期/多轮/交付意图就建任务
function looksLikeTask(text) {
  const t = String(text || '').trim();
  if (t.length < 6) return false;
  if (/^(好的|收到|继续|暂停|停|谢谢|ok|嗯|行|可以)[。！!，,]*$/i.test(t)) return false;
  if (/^(什么|为什么|怎么|行不行|是不是|有没有|能不能)/.test(t)) return false;
  const strong = /(长期任务|做个任务|建个任务|派个任务|开个任务|任务[:：])/;
  const multi = /(长期|持续|一直|每轮|逐条|批量|分批|直到|全部|所有|反复)/;
  const deliver = /(做完|整理|收集|汇总|导出|生成|渲染|部署|写一份|出一份|处理完|过一遍|核对|检查|清点|补全|补齐|审阅|出结论)/;
  return strong.test(t) || (multi.test(t) && deliver.test(t)) || /把.{1,40}(做完|整理|收集|处理完)/.test(t);
}

// 规则先放行明显的大活，其余交给模型判断（模型不可用时回退规则）
async function shouldCreateTask(text, room) {
  if (looksLikeBigTask(text) || looksLikeTask(text)) return true;
  const body = String(text || '').replace(/^@[^\s@]+\s+/, '').trim();
  if (body.length < 12) return false;
  const verdict = await judgeMultiRoundTask(text, room);
  return Boolean(verdict.multi);
}

// 让模型自己判断：这条消息一轮做不完、需要多轮推进吗？
async function judgeMultiRoundTask(text, room) {
  const clean = String(text || '')
    .replace(/^@[^\s@]+\s+/, '')
    .trim();
  if (clean.length < 12) return { multi: false, title: '', reason: '太短' };
  const project = room ? getProjectByRoom(room.id) : null;
  const prompt = [
    '判断下面这条消息：AI 助手一轮对话能不能做完并交付？',
    '算「一轮能做完」：回答问题、解释概念、写一段文案、查一个信息、给建议、闲聊。',
    '算「一轮做不完」：要长时间执行、要产出文件/素材/代码/数据、要分步骤迭代、要查大量资料、要跑程序或渲染、要持续采集或整理。',
    '只输出一行 JSON，不要解释，不要代码块：',
    '{"multi":true或false,"title":"如果是任务，给它起一个20字以内的名字"}',
    `项目：${project ? project.name : '未命名'}`,
    `消息：${clean.slice(0, 1200)}`,
  ].join('\n');
  let raw = '';
  try {
    raw = await fastReply(prompt, 120);
  } catch (_) {}
  const match = String(raw || '').match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      if (typeof parsed.multi === 'boolean') {
        return {
          multi: parsed.multi,
          title: safeText(parsed.title || '', 60).trim(),
          reason: 'model',
        };
      }
    } catch (_) {}
  }
  // 模型没给出结论时退回规则判断
  const guess = looksLikeBigTask(text) || looksLikeTask(text);
  return { multi: guess, title: clean.replace(/\s+/g, ' ').slice(0, 30), reason: 'fallback' };
}

// 更像“一份持续做的大活”：长文本 + 交付物/持续信号
// 让模型判断这句话的意图：新任务 / 补充上一个任务 / 只是聊天
async function judgeMessageIntent(text, room) {
  const clean = String(text || '').replace(/^@[^\s@]+\s+/, '').trim();
  if (clean.length < 4) return { intent: 'chat', reason: '太短' };
  const recent = latestActiveTaskInRoom(room.id);
  const prompt = [
    '判断用户这句话的意图，只输出一行 JSON，不要解释：',
    '{"intent":"new_task|clarify|chat"}',
    'new_task = 要开一个新的活/新目标（要产出新东西、要去做事）；',
    'clarify = 在补充、修正、细化上一条任务的要求（例如“沿用刚才的…”“改成…”“再补一列”）；',
    'chat = 只是提问、讨论、确认信息、要你汇报已有内容，不需要新建或修改任务。',
    '特别注意：像「告诉我你都收集了哪些/列一下/说说进展/汇总一下已有资料/有哪些NPC」这种，是在要答案，属于 chat。',
    `项目：${(getProjectByRoom(room.id) || {}).name || ''}`,
    recent ? `最近任务：${recent.title}` : '最近任务：无',
    `用户这句话：${clean.slice(0, 500)}`,
  ].join('\n');
  let raw = '';
  try {
    raw = await fastReply(prompt, 60);
  } catch (_) {}
  const match = String(raw || '').match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      const intent = ['new_task', 'clarify', 'chat'].includes(parsed.intent) ? parsed.intent : '';
      if (intent) return { intent, reason: 'model' };
    } catch (_) {}
  }
  return { intent: '', reason: 'fallback' };
}

// 这条消息是不是在补充/修正上一个任务（而不是新任务）
function isTaskClarification(text, room, message) {
  const value = String(text || '').trim();
  if (!value) return false;
  const target = latestActiveTaskInRoom(room.id, message);
  if (!target) return false;
  const ageMin = (Date.now() - Date.parse(target.createdAt || '')) / 60000;
  // 只有“刚刚创建的任务”才允许被补充，避免把话并到几小时前的老任务里
  if (!(ageMin >= 0) || ageMin > 10) return false;
  const startsWithContinuation = /^(沿用|继续|对[，,]?|是的|没错|补充|还有|另外|并且|同时|注意|按|不要|要|需要|改成|改为|这样|那就)/.test(
    value
  );
  const shortFollowUp = value.length <= 40 && ageMin <= 10;
  const explicit = /(上一个任务|上面那个|刚才那个|这个任务|补充一下|再补|说明一下)/.test(value);
  return startsWithContinuation || shortFollowUp || explicit;
}

// 这个项目里最近还在推进的任务（用于把补充说明并进去）
function latestActiveTaskInRoom(roomId, message) {
  const cutoff = Date.now() - 30 * 60 * 1000;
  return (
    db.tasks
      .filter((task) => {
        if (task.roomId !== roomId) return false;
        if (message && task.id === message.id) return false;
        if (!['queued', 'assigned', 'running', 'review'].includes(task.status)) return false;
        const at = Date.parse(task.updatedAt || task.createdAt || '');
        return at && at >= cutoff;
      })
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null
  );
}

function looksLikeBigTask(text) {
  const raw = String(text || '').trim();
  const body = raw.replace(/^@[^\s@]+\s+/, '');
  if (body.length < 60) return false;
  if (/^(什么|为什么|怎么|行不行|是不是|有没有|能不能)/.test(body)) return false;
  if (/[？?]\s*$/.test(body) && body.length < 200) return false;
  const deliver = /(任务书|采集|调研|整理|汇总|导出|生成|渲染|清单|资料库|结构化|报告|文档|方案|脚本|录屏|剪辑|批量|全部|所有|逐条|分批|持续|每轮|长期)/;
  return deliver.test(body);
}

// 没写 @ 时挑执行者：优先这个会话上次用过的数字人，其次唯一在线的
function pickAutoTaskNode(room) {
  const online = db.nodes.filter((node) => agents.has(node.id));
  if (room && room.chatNodeId) {
    const preferred = online.find((node) => node.id === room.chatNodeId);
    if (preferred) return preferred;
  }
  if (online.length === 1) return online[0];
  return null;
}
function parseMentionTask(user, roomId, text, attachments = []) {
  const match = String(text).match(/^@([^\s@]+)\s+([\s\S]+)$/);
  if (!match) return null;
  const name = match[1];
  const body = safeText(match[2], 4000).trim();
  if (!body) return null;
  const node = findNodeForTask(name);
  if (!node) return null;
  return createTask({
    title: body.slice(0, 100),
    description: text,
    roomId,
    createdBy: user.id,
    targetNodeId: node.id,
    dueAt: null,
    priority: 'normal',
    createdByName: user.name,
    inputAttachments: attachments,
  });
}

// @ 后面这句话到底是「任命负责人」「任务交接」还是「具体任务」
function parseTaskDraft(text) {
  const raw = String(text || '');
  const marker = raw.match(/(?:【任务草稿】|\[任务草稿\]|任务草稿[:：])/);
  if (!marker) return null;
  const section = raw.slice((marker.index || 0) + marker[0].length);
  const field = (labels) => {
    for (const label of labels) {
      const match = section.match(
        new RegExp(`(?:^|\\n)\\s*[*\\-]*\\s*${label}\\s*[:：]\\s*(.+)`, 'i')
      );
      if (match) return match[1].trim().replace(/^\*+|\*+$/g, '').trim();
    }
    return '';
  };
  const title = field(['标题', '任务名', '名称']).replace(/[`*#]/g, '').trim();
  if (!title) return null;
  const description = field(['描述', '目标', '说明', '内容']);
  const deliverables = field(['交付物', '产物', '输出']);
  const acceptance = field(['验收标准', '验收']);
  const detail = [
    description,
    deliverables ? `交付物：${deliverables}` : '',
    acceptance ? `验收标准：${acceptance}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return {
    title: safeText(title, 100),
    description: safeText(detail || title, 2000),
  };
}

function findHandoffContext(roomId, handoffMessage) {
  const nowMs = Date.now();
  const candidates = db.messages
    .filter(
      (item) =>
        item.roomId === roomId &&
        item.senderType === 'user' &&
        item.id !== handoffMessage.id &&
        item.text
    )
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .filter((item) => nowMs - Date.parse(item.createdAt || '') < 30 * 60 * 1000)
    .filter((item) => String(item.text).trim().length >= 8)
    .filter(
      (item) =>
        !/^(这活|这个活|这活儿|任务|这个任务).{0,8}(给你|交给你|由你)/.test(
          String(item.text).trim()
        )
    )
    .filter(
      (item) =>
        !/^(继续|停|暂停|确认|好的|收到|谢谢|嗯|可以|行)[。！!，,\s]*$/.test(
          String(item.text).trim()
        )
    )
    .slice(0, 10);
  const taskLike = candidates.find((item) =>
    /(做|制作|生成|渲染|整理|收集|写|导出|搭建|建模|设计|跑|处理|复刻|画)/.test(item.text)
  );
  return taskLike || candidates[0] || null;
}

function classifyMentionIntent(body) {
  const text = String(body || '').trim();
  if (!text) return 'task';
  if (
    /^(这个)?任务(就)?(交给|给)你|^这个任务由你来|^任务给你了|^你来[。！!，,\s]*$|^交给你了[。！!，,\s]*$|^做吧[。！!，,\s]*$/i.test(
      text
    )
  ) {
    return 'handoff';
  }
  if (
    /^(这|这个|这一?)?(活|活儿|事情|事)(就)?(交给|给|归)你/.test(text) ||
    /^这活(儿)?(你来做|你搞|你弄)/.test(text)
  ) {
    return 'handoff';
  }
  const ownerPattern = /(由你负责|你负责|交给你|你来负责|归你管|你主管)/;
  const taskVerb = /(做一个|做一版|导出|渲染|整理|收集|写一份|出一份|生成|搭建|部署|安装)/;
  if (ownerPattern.test(text) && !taskVerb.test(text)) return 'owner';
  return 'task';
}

/* ------------------------------------------------------------------ */
/* DSH 聊天路由                                                        */
/* ------------------------------------------------------------------ */

function mentionName(text) {
  const match = String(text || '').trim().match(/^@([^\s@]+)/);
  return match ? match[1] : '';
}

function parseMentions(room, text) {
  const value = String(text || '');
  const mentions = [];
  const seen = new Set();
  const project = getProjectByRoom(room.id);
  const memberIds = project ? projectMemberIds(project) : room.members || [];
  const users = db.users.filter((user) => memberIds.includes(user.id));
  const owner = room.chatNodeId ? getNode(room.chatNodeId) : null;
  for (const match of value.matchAll(/@([^\s@]+)/g)) {
    const name = match[1].replace(/[，。！？、,.!?]+$/g, '');
    if (!name) continue;
    const user = users.find((entry) => entry.username === name || entry.name === name);
    if (user) {
      const key = `user:${user.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        mentions.push({ type: 'user', id: user.id, name: user.name });
      }
      continue;
    }
    if (owner) {
      const names = [owner.digitalHuman && owner.digitalHuman.name, owner.name].filter(Boolean);
      if (names.includes(name)) {
        const key = `node:${owner.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          mentions.push({
            type: 'node',
            id: owner.id,
            name: (owner.digitalHuman && owner.digitalHuman.name) || owner.name,
          });
        }
      }
    }
  }
  return mentions;
}

const AI_FOCUS_MS = 5 * 60 * 1000;

function activeAiFocus(roomId, userId) {
  if (!roomId || !userId) return null;
  if (!Array.isArray(db.aiFocus)) db.aiFocus = [];
  const entry = db.aiFocus.find((item) => item.roomId === roomId && item.userId === userId);
  if (!entry) return null;
  if (Date.parse(entry.expiresAt || '') <= Date.now()) {
    db.aiFocus = db.aiFocus.filter((item) => item !== entry);
    saveDb();
    return null;
  }
  return entry;
}

function touchAiFocus(roomId, userId, nodeId) {
  if (!roomId || !userId) return null;
  if (!Array.isArray(db.aiFocus)) db.aiFocus = [];
  const nowTs = Date.now();
  const expiresAt = new Date(nowTs + AI_FOCUS_MS).toISOString();
  let entry = db.aiFocus.find((item) => item.roomId === roomId && item.userId === userId);
  if (!entry) {
    entry = {
      roomId,
      userId,
      nodeId: nodeId || '',
      startedAt: new Date(nowTs).toISOString(),
      lastAt: new Date(nowTs).toISOString(),
      expiresAt,
    };
    db.aiFocus.push(entry);
  } else {
    entry.nodeId = nodeId || entry.nodeId;
    entry.lastAt = new Date(nowTs).toISOString();
    entry.expiresAt = expiresAt;
  }
  if (db.aiFocus.length > 500) db.aiFocus = db.aiFocus.slice(-500);
  saveDb();
  return entry;
}

function clearAiFocus(roomId, userId) {
  if (!Array.isArray(db.aiFocus)) return false;
  const before = db.aiFocus.length;
  db.aiFocus = db.aiFocus.filter(
    (item) => !(item.roomId === roomId && (!userId || item.userId === userId))
  );
  if (db.aiFocus.length !== before) {
    saveDb();
    return true;
  }
  return false;
}

function onlineBridgeNodes() {
  return db.nodes.filter((node) => node.bridge && agents.has(node.id));
}

function resolveChatTarget(room, text) {
  const name = mentionName(text);
  if (name) {
    const candidates = nodesByName(name);
    if (!candidates.length) return { error: `没有找到数字人 @${name}` };
    const bridges = candidates.filter((node) => node.bridge);
    if (!bridges.length) return { error: `@${name} 没有启用 DSH 对话` };
    const online = bridges.find((node) => agents.has(node.id));
    if (!online) return { error: `@${name} 当前离线` };
    return { node: online };
  }
  if (room.chatNodeId) {
    const owner = getNode(room.chatNodeId);
    if (!owner) {
      return { error: '这个项目的负责人已经不在了，请在「项目设置 → 负责人」里重新选择。' };
    }
    if (!owner.bridge) {
      return { error: `项目负责人「${owner.name}」不是 DSH 工作站，不能接聊天。` };
    }
    if (!agents.has(owner.id)) {
      return {
        offlineNodeId: owner.id,
        ownerName: owner.digitalHuman.name,
        error: `项目负责人「${owner.digitalHuman.name}」当前离线。这条没有转给其他机器；可以等它上线，或在「项目设置」里换负责人。`,
      };
    }
    return { node: owner };
  }
  const online = onlineBridgeNodes();
  if (online.length === 1) return { node: online[0], autoPicked: true };
  if (online.length > 1) {
    return {
      error:
        '这个项目还没指定负责人。请先在「项目设置 → 负责人」里选一台电脑，或发消息时用 @数字人 指定；平台不会自动换机器。',
    };
  }
  return { error: '当前没有在线的 DSH 数字人，请先启动 dsh-bridge' };
}

// 项目记忆：最近消息、附件、链接、历史任务，随聊天/任务一起给 Agent
function buildProjectContext(roomId, extra = '') {
  const project = getProjectByRoom(roomId);
  const lines = ['[平台上下文]'];
  if (project) {
    lines.push(`项目：${project.name}${project.description ? ' · ' + project.description : ''}`);
  }
  const messages = db.messages.filter((message) => message.roomId === roomId && message.text).slice(-12);
  if (messages.length) {
    lines.push('最近消息：');
    for (const message of messages) {
      const time = String(message.createdAt || '').slice(11, 16);
      const attachments = (message.attachments || [])
        .map((attachmentId) => (db.attachments.find((item) => item.id === attachmentId) || {}).name)
        .filter(Boolean);
      lines.push(
        `- ${time} ${message.senderName || message.senderType}：${String(message.text)
          .replace(/\s+/g, ' ')
          .slice(0, 140)}${attachments.length ? `（附件：${attachments.join('、')}）` : ''}`
      );
    }
  }
  const links = [];
  for (const message of db.messages
    .filter((item) => item.roomId === roomId && /https?:\/\//.test(item.text || ''))
    .slice(-20)) {
    for (const url of String(message.text).match(/https?:\/\/[^\s）)]+/g) || []) {
      if (!links.includes(url)) links.push(url);
    }
  }
  if (links.length) lines.push(`相关链接：${links.slice(-8).join(' ')}`);
  const tasks = db.tasks
    .filter((task) => task.roomId === roomId)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 5);
  if (tasks.length) {
    lines.push('最近任务：');
    for (const task of tasks) {
      lines.push(
        `- ${task.title}（${task.status}，第 ${task.round || 1} 轮）${
          task.summary ? `：${String(task.summary).replace(/\s+/g, ' ').slice(0, 120)}` : ''
        }`
      );
    }
  }
  if (extra) lines.push(extra);
  return lines.join('\n').slice(0, 1800);
}

function chatHistory(roomId) {
  return db.messages
    .filter(
      (message) =>
        message.roomId === roomId &&
        message.senderType !== 'task' &&
        message.senderType !== 'system' &&
        message.text
    )
    .slice(-20)
    .map((message) => ({
      senderType: message.senderType,
      senderName: message.senderName,
      text: message.text,
      createdAt: message.createdAt,
    }));
}

// 快速出字：优先 DeepSeek（快且不占 DashScope 配额），失败再退回 DashScope
const DEEPSEEK_KEY = String(process.env.DEEPSEEK_API_KEY || '').trim();

async function fastReply(prompt, maxTokens = 400) {
  const tryCall = async (url, key, model, extra = {}) => {
    if (!key) return '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.4,
          max_tokens: maxTokens,
          ...extra,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        console.log('[fast]', model, 'http', response.status);
        return '';
      }
      const data = await response.json();
      return String(
        (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
      ).trim();
    } catch (error) {
      console.log('[fast]', model, 'error', String((error && error.message) || error));
      return '';
    } finally {
      clearTimeout(timer);
    }
  };

  const deepseek = await tryCall(
    'https://api.deepseek.com/chat/completions',
    DEEPSEEK_KEY,
    process.env.CF_DEEPSEEK_MODEL || 'deepseek-chat'
  );
  if (deepseek) return deepseek;
  return tryCall(
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    DASHSCOPE_KEY,
    process.env.CF_PLAN_MODEL || 'qwen-plus',
    {}
  );
}

// 模型不可用时的兜底方案：模板化，但立刻能发出去
function fallbackPlan(kind, title, text) {
  const topic = String(text || title || '').replace(/\s+/g, ' ').slice(0, 60);
  if (kind === 'chat') {
    return [
      `先给个初步思路（模型生成暂时不可用，这是通用方案）：`,
      `- 先定位与「${topic}」相关的文件/目录，确认结构`,
      `- 再逐项核对关键信息，标出能确认和不能确认的部分`,
      `- 最后给结论清单，附证据来源`,
      `预计产出：一份结论清单`,
      `大概需要：3-8 分钟`,
    ].join('\n');
  }
  return [
    `任务已接到，我的打算：`,
    `- 先摸清「${topic}」相关的目录与已有产物`,
    `- 再按任务要求逐项处理，边做边记日志`,
    `- 最后产出结果文件并回报结论`,
    `预计产出：任务要求的交付物`,
    `大概需要：5-15 分钟（视资料量）`,
  ].join('\n');
}
// 先给方案再干活：用快速模型在 1-2 秒内回一段“打算怎么做 + 预期产出”
async function quickPlanReply(room, message, node) {
  try {
    // 同步占位，避免“先给方案”被并发调用两次
    if (!message || message.planSent) return;
    message.planSent = true;
    const text = String(message.text || '').trim();
    if (text.length < 2) return;
    if (/^@[^\s@]+$/.test(text)) return;
    if (/^(继续|暂停|停|好的|收到|谢谢|ok)[。！!，,]*$/i.test(text)) return;
    if (!db.messages.some((item) => item.id === message.id)) return;

    const history = db.messages
      .filter((item) => item.roomId === room.id && item.id !== message.id)
      .slice(-8)
      .map((item) => `${item.senderName || ''}：${String(item.text || '').slice(0, 160)}`)
      .join('\n');
    const prompt = [
      '你要先给用户一个“准备怎么做”的快速回复，然后再去实际执行。',
      '要求：中文；3-5 行；第一句说结论（能做/不能做/需要确认什么）；然后用「- 」列出你打算做的 2-3 步；最后一行写「预计产出：xxx」「大概需要：N 分钟」。',
      '不要执行任何操作，不要输出代码，不要客套，不要重复用户原话，总长度不超过 180 字。',
      `项目：${(getProjectByRoom(room.id) || {}).name || room.name}`,
      history ? `最近对话：\n${history}` : '',
      `用户这条消息：${text.slice(0, 600)}`,
    ]
      .filter(Boolean)
      .join('\n');

    let plan = '';
    try {
      plan = await fastReply(prompt);
    } catch (_) {}
    if (!plan) plan = fallbackPlan('chat', room.name, text);
    if (!plan) return;

    const planText = plan.slice(0, 900);
    const reply = addMessage(room.id, 'digital', node.id, planText, null, node.digitalHuman.name);
    if (reply) {
      reply.kind = 'plan';
      saveDb();
      broadcast({ type: 'message', message: publicMessage(reply) });
    }
  } catch (error) {
    console.log('[plan-chat] error', String((error && error.message) || error));
  }
}
function routeChat(room, message, user, options = {}) {
  const transferProject = getProjectByRoom(room.id);
  if (transferProject && transferProject.frozen) {
    addMessage(
      room.id,
      'system',
      'system',
      '项目正在交接，暂停执行；交接完成后自动恢复。'
    );
    return null;
  }
  const proposeTask = Boolean(options.proposeTask);
  const contextAttachments = Array.isArray(options.contextAttachments)
    ? options.contextAttachments.slice()
    : [];
  const target = resolveChatTarget(room, message.text);
  if (!target.node) {
    if (target.offlineNodeId) {
      db.pendingChats = Array.isArray(db.pendingChats) ? db.pendingChats : [];
      db.pendingChats.push({
        id: id('pending'),
        roomId: room.id,
        nodeId: target.offlineNodeId,
        messageId: message.id,
        userId: user.id,
        createdAt: now(),
      });
      if (db.pendingChats.length > 200) db.pendingChats = db.pendingChats.slice(-200);
      saveDb();
      addMessage(
        room.id,
        'system',
        'system',
        `负责人「${target.ownerName || target.offlineNodeId}」当前离线，这条已排队；它上线后自动补投，不会转给其他机器。`
      );
      return null;
    }
    addMessage(room.id, 'system', 'system', target.error || '没有可用的 DSH 数字人');
    return null;
  }
  const node = target.node;
  const hadOwner = Boolean(room.chatNodeId);
  if (!room.chatNodeId) room.chatNodeId = node.id;
  if (target.autoPicked) {
    addMessage(
      room.id,
      'system',
      'system',
      `这个项目还没指定负责人，先由唯一在线的「${node.digitalHuman.name}」接手，并已设为负责人；可在「项目设置」里更换。`
    );
  } else if (!hadOwner) {
    addMessage(
      room.id,
      'system',
      'system',
      `已把「${node.digitalHuman.name}」设为这个项目的负责人；后续聊天和新建任务默认交给它，可在「项目设置」里更换。`
    );
  }
  const requestId = id('chat');
  room.updatedAt = now();
  const busyTask = node.currentTaskId ? getTask(node.currentTaskId) : null;
  chatRequests.set(requestId, {
    nodeId: node.id,
    roomId: room.id,
    messageId: message.id,
    userId: user.id,
    createdAt: now(),
    queuedBehind: busyTask ? busyTask.id : '',
    proposeTask,
    contextAttachments,
  });
  persistChatRequests();
  if (busyTask) {
    addMessage(
      room.id,
      'system',
      'system',
      `${node.digitalHuman.name} 正在执行任务「${busyTask.title}」，你这条已经排队，等它这一轮结束就会处理（可能要几分钟）。`
    );
  }
  // 长任务可能跑几十分钟：不按 2 分钟判死；请求保留，连接断了等重连，晚到的回复仍然接收
  const isLatestForRoom = () => {
    const roomReqs = Array.from(chatRequests.entries()).filter(([, item]) => item.roomId === room.id);
    return !roomReqs.length || roomReqs[roomReqs.length - 1][0] === requestId;
  };
  setTimeout(() => {
    if (!chatRequests.get(requestId)) return;
    if (!isLatestForRoom()) return;
    addEphemeralMessage(
      room.id,
      'progress',
      busyTask
        ? `${node.digitalHuman.name} 还在跑任务，你的消息排在后面（15 秒）`
        : `${node.digitalHuman.name} 已收到，正在处理（15 秒）`
    );
  }, 15000);
  setTimeout(() => {
    if (!chatRequests.get(requestId)) return;
    if (!isLatestForRoom()) return;
    addEphemeralMessage(
      room.id,
      'progress',
      busyTask
        ? `${node.digitalHuman.name} 仍在执行任务，你的消息还在排队（45 秒）`
        : `${node.digitalHuman.name} 还在处理（45 秒），复杂任务会久一些`
    );
  }, 45000);
  for (const minutes of [2, 10, 30, 60, 120]) {
    setTimeout(() => {
      const pending = chatRequests.get(requestId);
      if (!pending) return;
      if (!agents.has(node.id)) {
        addEphemeralMessage(
          room.id,
          'connection',
          `${node.digitalHuman.name} 的连接断了，这条消息还留着；它重连后会自动补发。`
        );
        broadcast({
          type: 'chat.typing',
          roomId: room.id,
          nodeId: node.id,
          name: node.digitalHuman.name,
          active: false,
        });
        return;
      }
      addEphemeralMessage(
        room.id,
        'progress',
        busyTask
          ? `${node.digitalHuman.name} 还在跑任务，你的消息仍排在后面（${minutes} 分钟）；任务结束后会处理。`
          : `${node.digitalHuman.name} 还在处理（${minutes} 分钟）。长任务会跑几十分钟，这条不会丢，不用重发。`
      );
    }, minutes * 60000);
  }
  setTimeout(() => {
    const pending = chatRequests.get(requestId);
    if (!pending) return;
    if (!agents.has(node.id)) {
      addEphemeralMessage(
        room.id,
        'connection',
        `${node.digitalHuman.name} 的连接断了，这条消息还留着；它重连后会自动补发。`
      );
    } else {
      addMessage(
        room.id,
        'system',
        'system',
        `${node.digitalHuman.name} 已经 3 小时没有回应；请求还保留着，如果它稍后回复会继续显示。可以重发或说「停」。`
      );
    }
    broadcast({
      type: 'chat.typing',
      roomId: room.id,
      nodeId: node.id,
      name: node.digitalHuman.name,
      active: false,
    });
  }, 180 * 60000);
  const project = getProjectByRoom(room.id);
  const context = buildProjectContext(
    room.id,
    `当前用户消息：${message.text || '（只发了附件）'}`
  );
  const payloadMessage = publicMessage(message);
  payloadMessage.text = `${message.text || ''}\n\n${context}`;
  if (proposeTask) {
    payloadMessage.text += `\n\n[平台] 请先判断这条消息属于哪一种：
- 讨论/答疑/让你给意见：直接回答，不要输出任务草稿。
- 明确要你做一件事，或多个步骤、需要交付物：用一句话复述你理解的任务，然后在回复末尾严格输出：
【任务草稿】
标题：...
描述：...
交付物：...
验收：...
先不要开工，等用户确认。
- 上下文不足：只问清楚，不要输出草稿。`;
  }
  const payload = {
    type: 'chat.request',
    requestId,
    workspace: (getProjectByRoom(room.id) || {}).workspace || '',
    proposeTask,
    room: {
      id: room.id,
      name: room.name,
      description: project ? project.description || '' : '',
    },
    project: project
      ? { id: project.id, name: project.name, description: project.description || '' }
      : null,
    message: payloadMessage,
    user: publicUser(user),
    history: chatHistory(room.id),
  };
  saveDb();
  const requestEntry = chatRequests.get(requestId);
  if (requestEntry) requestEntry.payload = payload;
  persistChatRequests();
  if (!sendToAgent(node, payload)) {
    chatRequests.delete(requestId);
    persistChatRequests();
    addMessage(room.id, 'system', 'system', `${node.digitalHuman.name} 连接不可用，消息没有送达`);
    return null;
  }
  broadcast({
    type: 'chat.typing',
    roomId: room.id,
    nodeId: node.id,
    name: node.digitalHuman.name,
    active: true,
    status: 'thinking',
  });
  // 立刻给一版“方案 + 预期”，不用等 DSH 跑完
  quickPlanReply(room, message, node).catch(() => {});
  return { requestId, nodeId: node.id, name: node.digitalHuman.name };
}

function reassignPendingChats(roomId, nodeId) {
  if (!Array.isArray(db.pendingChats)) return 0;
  let count = 0;
  for (const item of db.pendingChats) {
    if (item.roomId === roomId) {
      item.nodeId = nodeId;
      count += 1;
    }
  }
  if (count) saveDb();
  return count;
}

function flushPendingChats(node) {
  if (!node || !Array.isArray(db.pendingChats) || !db.pendingChats.length) return 0;
  const pending = db.pendingChats.filter((item) => item.nodeId === node.id);
  if (!pending.length) return 0;
  db.pendingChats = db.pendingChats.filter((item) => item.nodeId !== node.id);
  saveDb();
  let sent = 0;
  for (const item of pending) {
    if (Date.now() - Date.parse(item.createdAt || '') > 24 * 3600 * 1000) continue;
    const room = getRoom(item.roomId);
    const message = db.messages.find((entry) => entry.id === item.messageId);
    const user = db.users.find((entry) => entry.id === item.userId);
    if (!room || !message || !user) continue;
    try {
      if (routeChat(room, message, user)) sent += 1;
    } catch (_) {}
  }
  if (sent) {
    for (const roomId of new Set(pending.map((item) => item.roomId))) {
      addMessage(
        roomId,
        'system',
        'system',
        `「${node.digitalHuman.name}」补投了 ${sent} 条排队消息。`
      );
    }
  }
  return sent;
}

function taskNeedsReference(text) {
  const value = String(text || '');
  // 明确说了“不需要素材/无需参考”就别进了
  if (/(不需要|无需|不用|不必)[^。\n]{0,8}(素材|参考|附件|图片|视频)/.test(value)) return false;
  if (/本任务不需要素材/.test(value)) return false;
  return /(复刻|照着|参考视频|参考图|参考素材|这个视频|这段视频|这张图|这个模型|跟.{0,8}视频(类似|一样)|按.{0,8}(视频|图|模型))/i.test(
    value
  );
}

function createTask(input) {
  const roomId = getRoom(input.roomId) ? input.roomId : 'room_general';
  const room = getRoom(roomId);
  const project = getProjectByRoom(roomId);
  if (project && project.frozen) {
    throw Object.assign(new Error('项目正在交接，暂时不能新建任务'), { status: 409 });
  }
  const rawTitle = safeText(input.title || input.description || '未命名任务', 200).trim();
  const title = shortTaskTitle(rawTitle);
  if (!title) throw Object.assign(new Error('任务标题不能为空'), { status: 400 });
  const autoMode = ['unbounded', 'milestone', 'capped'].includes(input.autoMode)
    ? input.autoMode
    : inferAutoMode(`${input.title || ''} ${input.description || ''}`);
  const modeNote =
    autoMode === 'unbounded'
      ? '[平台] 自动推进：干完为止。一直做到完成；全部完成时在总结里写「全部完成，无后续」。\n\n'
      : autoMode === 'milestone'
        ? '[平台] 自动推进：里程碑。第一轮先提出可验收的里程碑（交付物 + 验收口径 + 停止条件）并等用户确认；到里程碑时在总结里写「里程碑达成」并停。\n\n'
        : '';
  const descText = String(input.description || '');
  const hasAttachments = Array.isArray(input.inputAttachments) && input.inputAttachments.length > 0;
  // 只有当用户确实提供了素材、或明确要求“按我给的素材做”时，才要求先检查素材
  const explicitlyNeedsMaterial =
    hasAttachments ||
    /(我(会|来|先)?(提供|发|传|给)|按(这个|以下|附件|素材)|参考(素材|图|视频|模型|文件)|素材在|附件在|详见附件)/.test(
      descText
    );
  const referenceCheckNote = explicitlyNeedsMaterial
    ? '[平台] 第一步先检查参考素材：如果 inputAttachments / INPUT_DIR 为空，直接回复「没有收到参考，请补上」并停止；不要用其他素材替代，也不要开始制作。\n\n'
    : '';
  const materialNote =
    (hasAttachments
      ? '[平台] 参考素材只使用 inputAttachments / INPUT_DIR 里的文件，不要拿工作区旧文件或网上的示例替代。\n\n'
      : '[平台] 这个任务不需要用户提供素材，直接开始执行，不要因为没有附件就停下来。\n\n') +
    '[平台] 完成后在总结里用「核心交付：文件名1、文件名2」列出 1–3 个核心交付物；其他文件算中间产物，聊天里只展示核心。\n\n[平台] 用户说「这活给你」「这个任务交给你」这类话时，先结合最近对话确认「这活」具体是什么，不要把这句话本身当任务名。\n\n';
  // 用户写的描述原样保存；[平台] 规则只在派发时注入，避免污染任务详情和后续轮次
  void referenceCheckNote;
  void materialNote;
  void modeNote;
  const description = safeText(input.description || '', 20000);
  const inputAttachments = Array.isArray(input.inputAttachments)
    ? input.inputAttachments.filter((attachmentId) => db.attachments.some((a) => a.id === attachmentId))
    : [];
  const inputWaiting =
    Boolean(input.inputWaiting) ||
    (inputAttachments.length === 0 && taskNeedsReference(`${title} ${input.description || ''}`));
  const isDraft = input.draft === true;
  const task = {
    id: id('task'),
    title,
    description,
    roomId,
    createdBy: input.createdBy || 'system',
    createdByName: input.createdByName || '系统',
    status: isDraft ? 'draft' : 'queued',
    draft: isDraft,
    priority: ['low', 'normal', 'high'].includes(input.priority) ? input.priority : 'normal',
    targetNodeId: input.targetNodeId || (room && room.chatNodeId ? room.chatNodeId : '') || null,
    requiredCapabilities: Array.isArray(input.requiredCapabilities)
      ? input.requiredCapabilities.map((c) => safeText(c, 40)).filter(Boolean)
      : [],
    assigneeType: null,
    assigneeId: null,
    assigneeName: '',
    dueAt: input.dueAt || null,
    progress: 0,
    attempts: 0,
    createdAt: now(),
    updatedAt: now(),
    startedAt: null,
    completedAt: null,
    logs: [],
    artifacts: [],
    comments: [],
    subtasks: [],
    tags: [],
    watchers: [],
    blockedBy: [],
    reminderSoonSent: null,
    reminderOverdueSent: null,
    reviewNotifiedAt: null,
    failureNotifiedAt: null,
    customFields: {},
    milestoneId: null,
    inputAttachments,
    inputWaiting,
    planSent: Boolean(input.planSent),
    summary: '',
    round: Number(input.round) > 0 ? Number(input.round) : 1,
    chainId: input.chainId || '',
    parentTaskId: input.parentTaskId || null,
    autoContinue: input.autoContinue !== false,
    autoMode,
    milestone: safeText(input.milestone || '', 500),
    milestoneConfirmed: input.milestoneConfirmed === true,
    failStreak: Number(input.failStreak) || 0,
  };
  if (!task.chainId) task.chainId = task.id;

  if (input.assigneeType === 'human' && input.assigneeId) {
    const human = db.users.find((u) => u.id === input.assigneeId);
    if (!human) throw Object.assign(new Error('指定成员不存在'), { status: 400 });
    task.assigneeType = 'human';
    task.assigneeId = human.id;
    task.assigneeName = human.name;
    task.status = 'assigned';
    addLog(task, `人工任务：已分配给 ${human.name}`);
  } else if (task.targetNodeId) {
    const node = getNode(task.targetNodeId);
    if (!node) throw Object.assign(new Error('指定工作站不存在'), { status: 400 });
    const projectCaps = project && Array.isArray(project.requiredCapabilities)
      ? project.requiredCapabilities
      : [];
    task.requiredCapabilities = task.requiredCapabilities.length
      ? task.requiredCapabilities
      : projectCaps.length
        ? projectCaps
        : node.capabilities.slice(0, 20);
  }

  if (task.inputAttachments.length) {
    addLog(task, `参考素材 ${task.inputAttachments.length} 个`);
  }
  if (task.assigneeType === 'human' && task.assigneeId && task.assigneeId !== task.createdBy) {
    notifyUser(task.assigneeId, {
      type: 'assigned',
      title: task.title,
      text: `任务「${task.title}」已分配给你。`,
      taskId: task.id,
      roomId: task.roomId,
    });
  }
  db.tasks.unshift(task);
  addTaskCard(task);
  saveDb();
  broadcastTask(task);
  // 任务一建就先把“打算怎么做”发出来，不用户干等
  {
    const planNode =
      (task.targetNodeId && getNode(task.targetNodeId)) ||
      onlineBridgeNodes()[0] ||
      db.nodes.find((item) => item.bridge) ||
      null;
    if (planNode) quickPlanForTask(task, planNode).catch(() => {});
  }

  if (task.assigneeType === 'human') {
    addMessage(
      roomId,
      'system',
      'system',
      `任务「${task.title}」已分配给 ${task.assigneeName}。`,
      task.id
    );
  } else if (task.inputWaiting) {
    addMessage(
      roomId,
      'system',
      'system',
      `任务「${task.title}」需要参考素材，但没收到附件；已进入“待补参考”，补上后说「继续」。`,
      task.id
    );
  } else if (task.draft) {
    addMessage(
      roomId,
      'system',
      'system',
      `任务草稿「${task.title}」已生成，确认后开工。`,
      task.id
    );
  } else {
    const assigned = tryDispatch(task);
    if (!assigned) {
      const target = task.targetNodeId ? getNode(task.targetNodeId) : null;
      addMessage(
        roomId,
        'system',
        'system',
        target
          ? `任务「${task.title}」已排队：${target.name} 当前离线或忙碌。`
          : `任务「${task.title}」已进入队列，等待匹配空闲工作站。`,
        task.id
      );
    }
  }
  return task;
}

function updateTask(task, patch, actor) {
  const beforeStatus = task.status;
  const wantsStart =
    patch.status === 'assigned' ||
    patch.status === 'running' ||
    (patch.assigneeType === 'human' && patch.assigneeId);
  if (wantsStart && isTaskBlocked(task)) {
    throw Object.assign(new Error('前置任务未完成，不能开始'), { status: 409 });
  }
  if (patch.title !== undefined) task.title = safeText(patch.title, 100) || task.title;
  if (patch.description !== undefined) task.description = safeText(patch.description, 4000);
  if (patch.summary !== undefined) task.summary = safeText(patch.summary, 2000);
  if (Array.isArray(patch.inputAttachments)) {
    task.inputAttachments = patch.inputAttachments.filter((attachmentId) =>
      db.attachments.some((attachment) => attachment.id === attachmentId && attachment.roomId === task.roomId)
    );
    if (task.inputWaiting && task.inputAttachments.length) {
      task.inputWaiting = false;
      addLog(task, `补充参考素材 ${task.inputAttachments.length} 个`);
      if (task.status === 'queued') setTimeout(() => tryDispatch(task), 0);
    }
  }
  if (patch.autoMode !== undefined && ['unbounded', 'milestone', 'capped'].includes(patch.autoMode)) {
    task.autoMode = patch.autoMode;
  }
  if (patch.milestone !== undefined) task.milestone = safeText(patch.milestone, 500);
  if (patch.milestoneConfirmed !== undefined) task.milestoneConfirmed = Boolean(patch.milestoneConfirmed);
  if (patch.priority !== undefined && ['low', 'normal', 'high'].includes(patch.priority)) {
    task.priority = patch.priority;
  }
  if (patch.dueAt !== undefined) {
    task.dueAt = patch.dueAt || null;
    task.reminderSoonSent = null;
    task.reminderOverdueSent = null;
  }
  if (patch.status !== undefined && patch.status !== task.status) {
    const allowed = ['draft', 'queued', 'assigned', 'running', 'review', 'done', 'failed', 'cancelled'];
    if (!allowed.includes(patch.status)) throw Object.assign(new Error('状态无效'), { status: 400 });
    if (patch.status !== 'review') task.reviewNotifiedAt = null;
    if (patch.status !== 'failed') task.failureNotifiedAt = null;
    const node = task.assigneeType === 'node' ? getNode(task.assigneeId) : null;
    if (patch.status === 'done') {
      task.status = 'done';
      task.progress = 100;
      task.completedAt = now();
      addLog(task, `${actor.name} 标记任务完成`);
      if (node) {
        sendToAgent(node, { type: 'task.cancel', taskId: task.id });
        freeNode(node);
      }
      addMessage(task.roomId, 'system', 'system', `任务「${task.title}」已验收完成。`, task.id);
    } else if (patch.status === 'cancelled') {
      task.status = 'cancelled';
      addLog(task, `${actor.name} 取消任务`);
      if (node) {
        sendToAgent(node, { type: 'task.cancel', taskId: task.id });
        freeNode(node);
      }
      addMessage(task.roomId, 'system', 'system', `任务「${task.title}」已取消。`, task.id);
    } else if (patch.status === 'queued') {
      task.status = 'queued';
      task.draft = false;
      task.assigneeType = null;
      task.assigneeId = null;
      task.assigneeName = '';
      task.progress = Math.max(Number(task.progress) || 0, 0);
      addLog(task, `${actor.name} 将任务重新入队`);
      if (node) freeNode(node);
      tryDispatch(task);
    } else {
      task.status = patch.status;
      if (patch.status === 'running' && !task.startedAt) task.startedAt = now();
      addLog(task, `${actor.name} 将状态改为 ${patch.status}`);
    }
    task.updatedAt = now();
    if (task.status === 'review') {
      notifyTaskReview(task);
      if (!validateTaskGrounding(task)) maybeAutoContinue(task);
    }
    if (task.status === 'failed') notifyTaskFailure(task);
    if (beforeStatus !== task.status) {
      addMessage(task.roomId, 'system', 'system', `任务「${task.title}」状态：${task.status}。`, task.id);
    }
  }
  if (patch.assigneeType === 'human' && patch.assigneeId) {
    const human = db.users.find((u) => u.id === patch.assigneeId);
    if (!human) throw Object.assign(new Error('指定成员不存在'), { status: 400 });
    if (task.assigneeType === 'node') freeNode(getNode(task.assigneeId));
    task.assigneeType = 'human';
    task.assigneeId = human.id;
    task.assigneeName = human.name;
    task.status = 'assigned';
    task.targetNodeId = null;
    addLog(task, `改派给 ${human.name}`);
    if (human.id !== actor.id) {
      notifyUser(human.id, {
        type: 'assigned',
        title: task.title,
        text: `任务「${task.title}」已分配给你。`,
        taskId: task.id,
        roomId: task.roomId,
      });
    }
  }
  if (patch.targetNodeId !== undefined) {
    if (patch.targetNodeId) {
      const node = getNode(patch.targetNodeId);
      if (!node) throw Object.assign(new Error('指定工作站不存在'), { status: 400 });
      if (task.assigneeType === 'node') freeNode(getNode(task.assigneeId));
      task.targetNodeId = node.id;
      task.requiredCapabilities = Array.isArray(patch.requiredCapabilities)
        ? patch.requiredCapabilities
        : node.capabilities.slice(0, 1);
      task.assigneeType = null;
      task.assigneeId = null;
      task.assigneeName = '';
      task.status = 'queued';
      addLog(task, `指定工作站：${node.name}`);
      tryDispatch(task);
    } else {
      task.targetNodeId = null;
    }
  }
  if (Array.isArray(patch.requiredCapabilities)) {
    task.requiredCapabilities = patch.requiredCapabilities.map((c) => safeText(c, 40)).filter(Boolean);
  }
  saveDb();
  broadcastTask(task);
  dispatchQueued();
  return task;
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ps1': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return sendText(res, 403, 'Forbidden');
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendText(res, 404, 'Not Found');
    res.writeHead(200, {
      ...securityHeaders(),
      'X-Frame-Options': pathname.startsWith('/pdfjs/') ? 'SAMEORIGIN' : 'DENY',
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': pathname === '/' ? 'no-store' : 'public, max-age=300',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ------------------------------------------------------------------ */
/* 语音合成（DashScope Qwen-Audio-TTS，WebSocket 协议）               */
/* ------------------------------------------------------------------ */

// 把 markdown / 表格 / 符号清干净，再按句子切成适合 TTS 的小段
function stripForSpeech(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    // 整行删掉 markdown 表格：含竖线的行 + 分隔线
    .replace(/^[ \t]*\|.*\|[ \t]*$/gm, '')
    .replace(/^[ \t]*[-:| ]{3,}[ \t]*$/gm, '')
    .replace(/^[ \t]*\|[ \t]*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[#*_>`~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function splitForSpeech(text, maxLen = 90) {
  const clean = stripForSpeech(text);
  if (!clean) return [];
  const pieces = clean
    .split(/(?<=[。！？!?；;\n])/)
    .map((item) => item.trim())
    .filter(Boolean);
  const chunks = [];
  let buffer = '';
  for (const piece of pieces) {
    if (!buffer) {
      buffer = piece;
      continue;
    }
    if ((buffer + piece).length <= maxLen) {
      buffer += piece;
    } else {
      chunks.push(buffer);
      buffer = piece;
    }
  }
  if (buffer) chunks.push(buffer);
  // 单段仍然过长时硬切
  const finalChunks = [];
  for (const chunk of chunks) {
    if (chunk.length <= maxLen * 2) {
      finalChunks.push(chunk);
      continue;
    }
    for (let i = 0; i < chunk.length; i += maxLen) finalChunks.push(chunk.slice(i, i + maxLen));
  }
  return finalChunks;
}

async function synthesizeLong(text, onChunk) {
  const chunks = splitForSpeech(text);
  if (!chunks.length) return Buffer.alloc(0);
  const buffers = [];
  for (const chunk of chunks) {
    const audio = await synthesizeSpeech(chunk, onChunk);
    if (audio && audio.length) buffers.push(audio);
  }
  return Buffer.concat(buffers);
}

function synthesizeSpeech(text, onChunk) {
  return new Promise((resolve, reject) => {
    if (!DASHSCOPE_KEY) {
      reject(new Error('语音合成未配置（缺 DASHSCOPE_API_KEY）'));
      return;
    }
    const taskId = require('crypto').randomUUID();
    const chunks = [];
    let settled = false;
    const ws = new WebSocket(TTS_WS_URL, {
      headers: { Authorization: `Bearer ${DASHSCOPE_KEY}` },
    });
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.terminate();
      } catch (_) {}
      if (error) reject(error);
      else resolve(Buffer.concat(chunks));
    };
    const timer = setTimeout(() => finish(new Error('语音合成超时')), 30000);
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
          payload: {
            task_group: 'audio',
            task: 'tts',
            function: 'SpeechSynthesizer',
            model: TTS_MODEL,
            parameters: {
              text_type: 'PlainText',
              voice: TTS_VOICE,
              format: 'mp3',
              sample_rate: 22050,
              volume: 60,
              rate: 1,
              pitch: 1,
              enable_ssml: false,
            },
            input: {},
          },
        })
      );
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const chunk = Buffer.from(data);
        chunks.push(chunk);
        if (typeof onChunk === 'function') {
          try {
            onChunk(chunk);
          } catch (_) {}
        }
        return;
      }
      let message = {};
      try {
        message = JSON.parse(data.toString('utf8'));
      } catch (_) {
        return;
      }
      const event = message.header && message.header.event;
      if (event === 'task-started') {
        ws.send(
          JSON.stringify({
            header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: { text } },
          })
        );
        ws.send(
          JSON.stringify({
            header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: {} },
          })
        );
      } else if (event === 'task-finished') {
        finish(null);
      } else if (event === 'task-failed' || event === 'error') {
        const reason =
          (message.header && message.header.error_message) ||
          (message.payload && message.payload.message) ||
          '语音合成失败';
        finish(new Error(String(reason).slice(0, 300)));
      }
    });
    ws.on('error', (error) => finish(new Error(String((error && error.message) || error))));
    ws.on('close', () => {
      if (settled) return;
      if (chunks.length) finish(null);
      else finish(new Error('语音合成连接意外关闭'));
    });
  });
}

async function handleApi(req, res, pathname, query) {
  if (pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      version: VERSION,
      online: db.nodes.filter((n) => agents.has(n.id)).length,
      tasks: db.tasks.length,
      time: now(),
    });
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (!loginAllowed(ip)) return sendJson(res, 429, { error: '尝试次数过多，请稍后再试' });
    const body = await readJson(req, 16 * 1024);
    const username = String(body.username || '').trim().toLowerCase();
    const user = db.users.find((u) => u.username === username);
    if (!user || !verifyPassword(body.password, user.passwordHash)) {
      loginFailed(ip);
      return sendJson(res, 401, { error: '用户名或密码不正确' });
    }
    const sessionToken = token(32);
    const sessionExp = Date.now() + 30 * 24 * 3600 * 1000;
    sessions.set(sessionToken, { userId: user.id, exp: sessionExp });
    db.sessions = (db.sessions || []).filter((item) => item.exp > Date.now());
    db.sessions.push({ token: sessionToken, userId: user.id, exp: sessionExp });
    saveDb();
    setSessionCookie(req, res, sessionToken);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    const cookies = parseCookies(req);
    sessions.delete(cookies.cf_session);
    db.sessions = (db.sessions || []).filter((item) => item.token !== cookies.cf_session);
    saveDb();
    clearSessionCookie(req, res);
    return sendJson(res, 200, { ok: true });
  }

  const enrollMatch = pathname.match(/^\/api\/enroll\/([a-zA-Z0-9]+)$/);
  if (enrollMatch && req.method === 'GET') {
    const code = enrollMatch[1];
    const item = enrollmentCodes.get(code);
    if (!item || item.used) {
      return sendJson(res, 404, { error: '接入码不存在或已使用，请让管理员重新生成' });
    }
    if (item.expiresAt < Date.now()) {
      enrollmentCodes.delete(code);
      return sendJson(res, 410, { error: '接入码已过期，请让管理员重新生成' });
    }
    item.used = true;
    item.usedAt = now();
    const base = requestBase(req);
    return sendJson(res, 200, {
      server: base,
      joinKey: JOIN_KEY,
      packageUrl: `${base}/downloads/dsh-bridge-portable.zip`,
      packageSha256: packageSha256(),
      expiresAt: new Date(item.expiresAt).toISOString(),
    });
  }

  const inviteMatch = pathname.match(/^\/api\/invites\/([A-Za-z0-9_-]+)$/);
  const inviteJoinMatch = pathname.match(/^\/api\/invites\/([A-Za-z0-9_-]+)\/join$/);
  if (inviteMatch && req.method === 'GET') {
    const found = inviteByToken(inviteMatch[1]);
    if (found.error) return sendJson(res, found.status, { error: found.error });
    const { invite, project } = found;
    const sessionUser = getSessionUser(req);
    const inviter = db.users.find((entry) => entry.id === invite.createdBy);
    return sendJson(res, 200, {
      project: {
        id: project.id,
        name: project.name,
        description: project.description || '',
      },
      inviter: inviter ? publicUser(inviter) : null,
      expiresAt: invite.expiresAt,
      user: sessionUser ? publicUser(sessionUser) : null,
      alreadyMember: sessionUser ? canAccessProject(sessionUser, project) : false,
    });
  }

  if (inviteJoinMatch && req.method === 'POST') {
    const found = inviteByToken(inviteJoinMatch[1]);
    if (found.error) return sendJson(res, found.status, { error: found.error });
    const { invite, project } = found;
    const room = getRoom(project.roomId);
    if (!room) return sendJson(res, 404, { error: '项目会话不存在' });
    const ip = clientIp(req);
    let target = getSessionUser(req);
    let created = false;
    if (!target) {
      if (!loginAllowed(ip)) return sendJson(res, 429, { error: '尝试次数过多，请稍后再试' });
      const body = await readJson(req, 16 * 1024);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      const existing = db.users.find((entry) => entry.username === username);
      if (existing) {
        if (!verifyPassword(password, existing.passwordHash)) {
          loginFailed(ip);
          return sendJson(res, 401, { error: '用户名或密码不正确；新用户请换一个用户名' });
        }
        target = existing;
      } else {
        try {
          target = createUser({
            username,
            password,
            name: body.name,
            external: true,
          });
          created = true;
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message });
        }
      }
    }
    if (!target) return sendJson(res, 401, { error: '无法识别用户' });
    const memberIds = projectMemberIds(project);
    let joined = false;
    if (!memberIds.includes(target.id)) {
      room.members = Array.from(new Set([...memberIds, target.id]));
      invite.uses = (invite.uses || 0) + 1;
      invite.usedAt = now();
      invite.usedBy = Array.isArray(invite.usedBy) ? invite.usedBy : [];
      invite.usedBy.push(target.id);
      saveDb();
      broadcast({ type: 'project', project: serializeProject(project) });
      joined = true;
    }
    if (!getSessionUser(req)) {
      const sessionToken = token(32);
      sessions.set(sessionToken, { userId: target.id, exp: Date.now() + 7 * 24 * 3600 * 1000 });
      setSessionCookie(req, res, sessionToken);
    }
    return sendJson(res, 200, {
      user: publicUser(target),
      project: serializeProject(project),
      joined,
      created,
    });
  }

  const artifactPost = /^\/api\/tasks\/[^/]+\/artifacts$/.test(pathname) && req.method === 'POST';
  const attachmentGetRequest = /^\/api\/attachments\/[^/]+$/.test(pathname) && req.method === 'GET';
  const chatAttachmentPost =
    /^\/api\/rooms\/[^/]+\/attachments$/.test(pathname) && req.method === 'POST';
  const nodeAuth =
    artifactPost || attachmentGetRequest || chatAttachmentPost ? nodeFromRequest(req) : null;
  const user = getSessionUser(req);
  // App 壳上传录音时没有 Cookie，用一次性票据放行 /api/asr
  const ticketParam = String((query && (query.get ? query.get('ticket') : query.ticket)) || '');
  const ticketForUpload =
    pathname === '/api/asr' && req.method === 'POST' && ticketParam ? getAsrTicket(ticketParam) : null;
  const ticketForResult =
    pathname === '/api/asr/result' && req.method === 'GET' && ticketParam ? getAsrTicket(ticketParam) : null;
  if (!user && !nodeAuth && !ticketForUpload && !ticketForResult) {
    return sendJson(res, 401, { error: '请先登录', code: 'unauthorized' });
  }

  const thumbMatch = pathname.match(/^\/api\/thumbs\/([^/]+)$/);
  if (thumbMatch && req.method === 'GET') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const fileId = decodeURIComponent(thumbMatch[1]);
    const artifact = db.artifacts.find((item) => item.id === fileId);
    const attachment = artifact ? null : db.attachments.find((item) => item.id === fileId);
    const record = artifact || attachment;
    if (!record) return sendJson(res, 404, { error: '文件不存在' });
    const task = artifact ? getTask(artifact.taskId) : null;
    const roomId = artifact ? (task ? task.roomId : '') : attachment.roomId;
    if (roomId && !canAccessRoom(user, roomId)) return sendJson(res, 403, { error: '无权访问' });
    const original = `/api/${artifact ? 'artifacts' : 'attachments'}/${fileId}`;
    const mime = String(record.mime || '');
    const isMedia = mime.startsWith('image/') || mime.startsWith('video/');
    if (!isMedia || /svg/i.test(mime)) {
      res.writeHead(302, { Location: original });
      return res.end();
    }
    const source = path.join(DATA_DIR, record.file);
    const thumb = await ensureThumb(source, fileId, mime);
    if (!thumb) {
      res.writeHead(302, { Location: original });
      return res.end();
    }
    return sendBinary(res, thumb, 'image/jpeg', true);
  }

  if (pathname === '/api/me' && req.method === 'GET') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (pathname === '/api/me' && req.method === 'PATCH') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const body = await readJson(req, 16 * 1024);
    const name = safeText(body.name || '', 24).trim();
    if (!name) return sendJson(res, 400, { error: '显示名不能为空' });
    user.name = name;
    saveDb();
    broadcastUser(user);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (pathname === '/api/me/avatar' && req.method === 'POST') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const raw = await readBody(req, 2 * 1024 * 1024);
    const info = imageInfo(raw);
    if (!info) return sendJson(res, 400, { error: '头像需为 PNG / JPEG / GIF / WebP，且不超过 2MB' });
    removeAvatarFile(user);
    const file = `${user.id}-${Date.now()}${info.ext}`;
    fs.writeFileSync(path.join(AVATAR_DIR, file), raw);
    user.avatarFile = file;
    user.avatarUpdatedAt = now();
    saveDb();
    broadcastUser(user);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (pathname === '/api/me/avatar' && req.method === 'DELETE') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    removeAvatarFile(user);
    user.avatarFile = '';
    user.avatarUpdatedAt = null;
    saveDb();
    broadcastUser(user);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  const avatarMatch = pathname.match(/^\/api\/avatars\/([^/]+)$/);
  if (avatarMatch && req.method === 'GET') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const target = db.users.find((item) => item.id === decodeURIComponent(avatarMatch[1]));
    const file = avatarPath(target);
    if (!target || !file || !fs.existsSync(file)) {
      return sendText(res, 404, 'Not Found');
    }
    const raw = fs.readFileSync(file);
    res.writeHead(200, {
      ...securityHeaders(),
      'Content-Type': avatarMime(file),
      'Content-Length': raw.length,
      'Cache-Control': 'private, max-age=300',
    });
    res.end(raw);
    return;
  }

  if (pathname === '/api/me/password' && req.method === 'POST') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const body = await readJson(req, 16 * 1024);
    if (!verifyPassword(body.currentPassword, user.passwordHash)) {
      return sendJson(res, 401, { error: '当前密码不正确' });
    }
    const next = String(body.newPassword || '');
    if (next.length < 8) return sendJson(res, 400, { error: '新密码至少 8 位' });
    user.passwordHash = hashPassword(next);
    const current = parseCookies(req).cf_session;
    for (const [key, session] of sessions) {
      if (session.userId === user.id && key !== current) sessions.delete(key);
    }
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/enrollment' && req.method === 'POST') {
    if (user.role !== 'admin') return sendJson(res, 403, { error: '需要管理员权限' });
    for (const [key, item] of enrollmentCodes) {
      if (item.expiresAt < Date.now()) enrollmentCodes.delete(key);
    }
    const code = crypto.randomBytes(8).toString('hex');
    const expiresAt = Date.now() + 15 * 60 * 1000;
    enrollmentCodes.set(code, {
      expiresAt,
      createdAt: now(),
      createdBy: user.id,
      used: false,
    });
    const base = requestBase(req);
    return sendJson(res, 200, {
      code,
      expiresAt: new Date(expiresAt).toISOString(),
      joinUrl: `${base}/join?code=${code}`,
      expiresInMinutes: 15,
    });
  }

  if (pathname === '/api/admin/join-key' && req.method === 'GET') {
    if (user.role !== 'admin') return sendJson(res, 403, { error: '需要管理员权限' });
    return sendJson(res, 200, { joinKey: JOIN_KEY });
  }

  if (pathname === '/api/tts/plan' && req.method === 'POST') {
    const body = await readJson(req, 64 * 1024);
    const text = String(body.text || '').trim();
    if (!text) return sendJson(res, 400, { error: '文本为空' });
    const chunks = splitForSpeech(text.slice(0, 6000));
    return sendJson(res, 200, { chunks: chunks.length ? chunks : [text.slice(0, 200)] });
  }
  if (pathname === '/api/tts' && req.method === 'POST') {
    if (!DASHSCOPE_KEY) return sendJson(res, 503, { error: '语音合成未配置（缺 DASHSCOPE_API_KEY）' });
    const body = await readJson(req, 32 * 1024);
    const text = String(body.text || '').trim();
    if (!text) return sendJson(res, 400, { error: '文本为空' });
    const stream = body.stream === true || String(body.stream) === '1';
    if (stream) {
      let started = false;
      const headers = {
        ...securityHeaders(),
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      };
      try {
        await synthesizeLong(text.slice(0, 6000), (chunk) => {
          if (!started) {
            started = true;
            res.writeHead(200, headers);
          }
          if (!res.writableEnded) res.write(chunk);
        });
        if (!started) return sendJson(res, 502, { error: '没有合成出音频' });
        if (!res.writableEnded) res.end();
      } catch (error) {
        if (!started) {
          return sendJson(res, 502, {
            error: String((error && error.message) || error).slice(0, 300),
          });
        }
        if (!res.writableEnded) res.end();
      }
      return;
    }
    try {
      const audio = await synthesizeLong(text.slice(0, 6000));
      if (!audio.length) return sendJson(res, 502, { error: '没有合成出音频' });
      res.writeHead(200, {
        ...securityHeaders(),
        'Content-Type': 'audio/mpeg',
        'Content-Length': audio.length,
        'Cache-Control': 'public, max-age=3600',
      });
      return res.end(audio);
    } catch (error) {
      return sendJson(res, 502, { error: String((error && error.message) || error).slice(0, 300) });
    }
  }

  if (pathname === '/api/asr/ticket' && req.method === 'POST') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    return sendJson(res, 200, createAsrTicket(user.id));
  }

  if (pathname === '/api/asr/result' && req.method === 'GET') {
    const ticket = getAsrTicket(String((query && (query.get ? query.get('ticket') : query.ticket)) || ''));
    if (!ticket) return sendJson(res, 404, { status: 'missing', error: '票据无效或已过期' });
    return sendJson(res, 200, { status: ticket.status, text: ticket.text, error: ticket.error });
  }

  if (pathname === '/api/asr' && req.method === 'POST') {
    if (!DASHSCOPE_KEY) return sendJson(res, 503, { error: '语音识别未配置（缺 DASHSCOPE_API_KEY）' });
    const ticket = ticketForUpload;
    let raw;
    let audioFormat = 'wav';
    if (ticket) {
      // App 壳：JSON { audio: base64, format }
      const body = await readJson(req, 12 * 1024 * 1024);
      const base64 = String(body.audio || body.data || '');
      if (!base64) {
        ticket.status = 'error';
        ticket.error = '没有收到音频数据';
        return sendJson(res, 400, { error: ticket.error });
      }
      raw = Buffer.from(base64.replace(/^data:[^,]*,/, ''), 'base64');
      audioFormat = String(body.format || 'mp3').toLowerCase() === 'mp3' ? 'mp3' : 'wav';
    } else {
      raw = await readBody(req, 8 * 1024 * 1024);
      audioFormat = String(req.headers['x-audio-format'] || 'wav').toLowerCase() === 'mp3' ? 'mp3' : 'wav';
    }
    if (raw.length < 2000) {
      if (ticket) {
        ticket.status = 'error';
        ticket.error = '录音太短，再按住说一会儿';
      }
      return sendJson(res, 400, { error: '录音太短，再按住说一会儿' });
    }
    const audioUrl = `data:audio/${audioFormat === 'mp3' ? 'mpeg' : 'wav'};base64,${raw.toString('base64')}`;
    try {
      const upstream = await fetch(ASR_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${DASHSCOPE_KEY}`,
          'Content-Type': 'application/json',
          'X-DashScope-SSE': 'disable',
        },
        body: JSON.stringify({
          model: ASR_MODEL,
          input: {
            messages: [
              {
                role: 'user',
                content: [{ type: 'input_audio', input_audio: { data: audioUrl } }],
              },
            ],
          },
          parameters: { format: audioFormat, sample_rate: '16000' },
        }),
      });
      const payload = await upstream.json().catch(() => ({}));
      const noWords =
        !upstream.ok &&
        (String(payload.code || '') === 'ASR_RESPONSE_HAVE_NO_WORDS' ||
          String(payload.message || '') === 'ASR_RESPONSE_HAVE_NO_WORDS');
      if (!upstream.ok && !noWords) {
        const message =
          (payload && payload.message) ||
          (payload && payload.error && payload.error.message) ||
          `语音识别失败（${upstream.status}）`;
        const reason = String(message).slice(0, 300);
        if (ticket) {
          ticket.status = 'error';
          ticket.error = reason;
        }
        return sendJson(res, 502, { error: reason });
      }
      const output = payload.output || {};
      const text = noWords ? '' : String(output.text || (output.sentence && output.sentence.text) || '').trim();
      if (ticket) {
        ticket.status = 'done';
        ticket.text = text;
        return sendJson(res, 200, { ok: true });
      }
      if (!text) return sendJson(res, 200, { text: '', warning: '没有识别到内容' });
      return sendJson(res, 200, { text });
    } catch (error) {
      const reason = '语音识别请求失败：' + String(error.message || error);
      if (ticket) {
        ticket.status = 'error';
        ticket.error = reason;
      }
      return sendJson(res, 502, { error: reason });
    }
  }

  if (pathname === '/api/bootstrap' && req.method === 'GET') {
    const projects = db.projects.filter((project) => canAccessProject(user, project));
    const rooms = projects.map((project) => getRoom(project.roomId)).filter(Boolean);
    const tasks = visibleTasksFor(user);
    return sendJson(res, 200, {
      user: publicUser(user),
      users: visibleUsersFor(user).map(publicUser),
      rooms: rooms.map(serializeRoom),
      projects: projects.map(serializeProject),
      nodes: db.nodes.map(publicNode),
      tasks: tasks.map(publicTask),
      summary: taskSummary(tasks),
      joinKeyHint: '由管理员在部署环境变量 CF_JOIN_KEY 配置',
      version: VERSION,
    });
  }

  if (pathname === '/api/data-items' && req.method === 'GET') {
    if (user.external) return sendJson(res, 403, { error: '外部成员不能查看公司资料库' });
    return sendJson(res, 200, {
      items: db.dataItems
        .slice()
        .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
        .map(publicDataItem),
    });
  }

  if (pathname === '/api/data-items' && req.method === 'POST') {
    if (user.external) return sendJson(res, 403, { error: '外部成员不能添加公司资料' });
    const body = await readJson(req);
    const title = safeText(body.title || '', 80).trim();
    if (!title) return sendJson(res, 400, { error: '资料名称不能为空' });
    const types = ['ppt', 'ue', 'unity', 'other'];
    const item = {
      id: id('data'),
      title,
      type: types.includes(body.type) ? body.type : 'other',
      client: safeText(body.client || '', 60),
      year: safeText(body.year || '', 10),
      tags: Array.isArray(body.tags)
        ? body.tags.map((tag) => safeText(tag, 24)).filter(Boolean).slice(0, 10)
        : [],
      location: safeText(body.location || '', 500),
      notes: safeText(body.notes || '', 2000),
      createdBy: user.id,
      createdByName: user.name,
      createdAt: now(),
      updatedAt: now(),
    };
    db.dataItems.push(item);
    saveDb();
    return sendJson(res, 200, { item: publicDataItem(item) });
  }

  const dataItemMatch = pathname.match(/^\/api\/data-items\/([^/]+)$/);
  if (dataItemMatch) {
    const item = db.dataItems.find((entry) => entry.id === decodeURIComponent(dataItemMatch[1]));
    if (!item) return sendJson(res, 404, { error: '资料不存在' });
    if (!(user.role === 'admin' || item.createdBy === user.id)) {
      return sendJson(res, 403, { error: '只有资料创建者或管理员可以修改' });
    }
    if (req.method === 'PATCH') {
      const body = await readJson(req);
      if (body.title !== undefined) {
        const title = safeText(body.title, 80).trim();
        if (!title) return sendJson(res, 400, { error: '资料名称不能为空' });
        item.title = title;
      }
      if (body.type !== undefined && ['ppt', 'ue', 'unity', 'other'].includes(body.type)) {
        item.type = body.type;
      }
      if (body.client !== undefined) item.client = safeText(body.client, 60);
      if (body.year !== undefined) item.year = safeText(body.year, 10);
      if (Array.isArray(body.tags)) {
        item.tags = body.tags.map((tag) => safeText(tag, 24)).filter(Boolean).slice(0, 10);
      }
      if (body.location !== undefined) item.location = safeText(body.location, 500);
      if (body.notes !== undefined) item.notes = safeText(body.notes, 2000);
      item.updatedAt = now();
      saveDb();
      return sendJson(res, 200, { item: publicDataItem(item) });
    }
    if (req.method === 'DELETE') {
      db.dataItems = db.dataItems.filter((entry) => entry.id !== item.id);
      saveDb();
      return sendJson(res, 200, { ok: true });
    }
  }

  if (pathname === '/api/projects') {
    if (req.method === 'GET') {
      return sendJson(res, 200, {
        projects: db.projects.filter((project) => canAccessProject(user, project)).map(serializeProject),
      });
    }
    if (req.method === 'POST') {
      if (user.external) return sendJson(res, 403, { error: '外部成员不能新建项目' });
      const body = await readJson(req);
      try {
        const project = createProject(body, user);
        return sendJson(res, 200, { project: serializeProject(project) });
      } catch (error) {
        return sendJson(res, error.status || 400, { error: error.message });
      }
    }
  }

function startOwnerTransferCheck(project) {
  const transfer = project && project.ownerTransfer;
  if (!transfer) return { error: '这个项目没有进行中的交接' };
  if (transfer.status !== 'awaiting_manual') {
    return { error: '当前不是等待手工检查的状态' };
  }
  const target = getNode(transfer.targetNodeId);
  if (!target || !agents.has(target.id)) {
    return { error: '目标机器离线，先让它上线再检查' };
  }
  transfer.status = 'checking';
  saveDb();
  broadcast({ type: 'project', project: serializeProject(project) });
  addMessage(
    project.roomId,
    'system',
    'system',
    `正在检查「${target.digitalHuman.name}」上的文件版本…`
  );
  sendToAgent(target, {
    type: 'transfer.manifest',
    transferId: transfer.id,
    workspace: transfer.targetWorkspace,
  });
  return { ok: true };
}

function startOwnerTransferAlign(project) {
  const transfer = project && project.ownerTransfer;
  if (!transfer) return { error: '这个项目没有进行中的交接' };
  if (transfer.status !== 'awaiting_align') {
    return { error: '当前没有待补齐的差异' };
  }
  const paths = [
    ...new Set([
      ...((transfer.diff && transfer.diff.missing) || []),
      ...((transfer.diff && transfer.diff.mismatch) || []),
    ]),
  ];
  if (!paths.length) return { error: '没有需要补齐的文件' };
  const source = getNode(transfer.sourceNodeId);
  const target = getNode(transfer.targetNodeId);
  if (!source || !agents.has(source.id)) return { error: '旧主理人离线，无法补齐' };
  if (!target || !agents.has(target.id)) return { error: '新主理人离线，无法接收补齐' };
  transfer.status = 'aligning';
  saveDb();
  broadcast({ type: 'project', project: serializeProject(project) });
  addMessage(
    project.roomId,
    'system',
    'system',
    `开始补齐 ${paths.length} 个差异文件…`
  );
  sendToAgent(source, {
    type: 'transfer.package',
    transferId: transfer.id,
    workspace: transfer.sourceWorkspace,
    mode: 'p2p',
    includePaths: paths,
  });
  return { ok: true };
}

  const projectTransferMatch = pathname.match(/^\/api\/projects\/([^/]+)\/owner-transfer$/);
  if (projectTransferMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectTransferMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (user.role !== 'admin' && project.createdBy !== user.id) {
      return sendJson(res, 403, { error: '只有管理员或项目创建者能更换主理人' });
    }
    const room = getRoom(project.roomId);
    if (!room) return sendJson(res, 404, { error: '项目房间不存在' });
    const body = await readJson(req, 16 * 1024);
    const source = room.chatNodeId ? getNode(room.chatNodeId) : null;
    const target = getNode(String(body.targetNodeId || ''));
    if (!source || !source.bridge) {
      return sendJson(res, 400, { error: '项目还没有主理人，先在项目设置里指定一台工作站' });
    }
    if (!agents.has(source.id)) {
      return sendJson(res, 400, { error: '当前主理人离线，无法做数据交接；先让它上线' });
    }
    if (source.private && source.ownerId && source.ownerId !== user.id) {
      return sendJson(res, 403, {
        error: '当前工作站已私有化，只有创建人能发起交接',
      });
    }
    if (!target || !target.bridge) {
      return sendJson(res, 400, { error: '目标机器不是接入平台的 DSH 工作站' });
    }
    if (target.id === source.id) {
      return sendJson(res, 400, { error: '目标主理人不能是当前主理人' });
    }
    if (!agents.has(target.id)) {
      return sendJson(res, 400, { error: '目标机器离线，无法接收交接' });
    }
    if (target.private && target.ownerId && target.ownerId !== user.id) {
      return sendJson(res, 400, {
        error: '目标工作站已私有化，只有创建人能接收交接',
      });
    }
    const supportsTransfer = (candidate) => {
      const match = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec(candidate.agentVersion || '');
      return Boolean(
        match &&
          (Number(match[1]) > 0 ||
            Number(match[2]) > 5 ||
            (Number(match[2]) === 5 && Number(match[3]) >= 0))
      );
    };
    if (!supportsTransfer(source)) {
      return sendJson(res, 400, {
        error: '当前主理人的桥接低于 0.5.0，先更新 dsh-bridge.js 再做交接',
      });
    }
    if (!supportsTransfer(target)) {
      return sendJson(res, 400, {
        error: '目标机器的桥接低于 0.5.0，先更新 dsh-bridge.js 再接收交接',
      });
    }
    const existing = project.ownerTransfer;
    if (
      existing &&
      ['packaging', 'transferring', 'awaiting_manual', 'checking', 'awaiting_align', 'aligning'].includes(
        existing.status
      )
    ) {
      return sendJson(res, 409, { error: '这个项目已有交接在进行中' });
    }
    const activeTasks = db.tasks.filter(
      (task) =>
        task.roomId === project.roomId &&
        ['queued', 'assigned', 'running'].includes(task.status)
    );
    if (activeTasks.length) {
      return sendJson(res, 409, {
        error: `项目还有 ${activeTasks.length} 个任务在排队或执行，先等完成或取消再交接`,
      });
    }
    const transferId = id('transfer');
    const mode = body.mode === 'manual' ? 'manual' : 'p2p';
    if (body.mode === 'skip') {
      const targetVersion = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec(target.agentVersion || '');
      const targetSupportsMkdir =
        targetVersion &&
        (Number(targetVersion[1]) > 0 ||
          Number(targetVersion[2]) > 6 ||
          (Number(targetVersion[2]) === 6 && Number(targetVersion[3]) >= 0));
      if (!targetSupportsMkdir) {
        return sendJson(res, 400, {
          error: '目标机器的桥接低于 0.6.0，先更新 dsh-bridge.js 再新建工作区',
        });
      }
      const targetRoot = String(target.workspacesRoot || '').replace(/[\\/]+$/, '');
      if (!targetRoot) {
        return sendJson(res, 400, { error: '目标机器还没有上报工作区根目录，先让它上线' });
      }
      const workspaceName =
        safeText(body.targetWorkspace || room.id, 80).trim() || room.id;
      if (
        !workspaceName ||
        workspaceName === '.' ||
        workspaceName === '..' ||
        /[\\/:*?"<>|]/.test(workspaceName)
      ) {
        return sendJson(res, 400, { error: '工作区文件夹名不能包含 \\ / : * ? " < > |' });
      }
      const separator = targetRoot.includes('\\') ? '\\' : '/';
      const targetPath = `${targetRoot}${separator}${workspaceName}`;
      const mkdirRequestId = id('fs');
      const mkdirResult = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          fsRequests.delete(mkdirRequestId);
          resolve({ error: '新主理人没有及时回应' });
        }, 8000);
        fsRequests.set(mkdirRequestId, {
          resolve: (payload) => {
            clearTimeout(timer);
            fsRequests.delete(mkdirRequestId);
            resolve(payload);
          },
        });
        const sent = sendToAgent(target, {
          type: 'fs.mkdir',
          requestId: mkdirRequestId,
          path: targetRoot,
          name: workspaceName,
        });
        if (!sent) {
          clearTimeout(timer);
          fsRequests.delete(mkdirRequestId);
          resolve({ error: '新主理人的连接已断开' });
        }
      });
      if (mkdirResult.error) {
        return sendJson(res, 409, {
          error: `新建工作区失败：${mkdirResult.error}`,
        });
      }
      const sourceWorkspace = project.workspace || room.id;
      room.chatNodeId = target.id;
      project.workspace = targetPath;
      project.frozen = false;
      project.ownerTransfer = {
        id: transferId,
        status: 'done',
        mode: 'skip',
        sourceNodeId: source.id,
        targetNodeId: target.id,
        sourceWorkspace,
        targetWorkspace: workspaceName,
        targetRoot,
        package: null,
        error: '',
        createdAt: now(),
        completedAt: now(),
      };
      for (const [requestId, request] of chatRequests) {
        if (request.roomId === project.roomId) chatRequests.delete(requestId);
      }
      persistChatRequests();
      reassignPendingChats(project.roomId, target.id);
      for (const task of db.tasks) {
        if (
          task.roomId === project.roomId &&
          ['draft', 'queued'].includes(task.status) &&
          task.targetNodeId === source.id
        ) {
          task.targetNodeId = target.id;
        }
      }
      saveDb();
      broadcast({ type: 'project', project: serializeProject(project) });
      broadcast({ type: 'room', room: serializeRoom(room) });
      addMessage(
        room.id,
        'system',
        'system',
        `已放弃数据同步，项目主理人切换为「${target.digitalHuman.name}」；新工作区：${targetPath}（空文件夹）。旧工作区留在「${source.digitalHuman.name}」，未同步。`
      );
      return sendJson(res, 200, { ok: true, transfer: project.ownerTransfer });
    }
    const sourceWorkspace = project.workspace || room.id;
    const targetWorkspace = String(body.targetWorkspace || room.id).trim() || room.id;
    const targetRoot = target.workspacesRoot || '';
    project.frozen = true;
    project.ownerTransfer = {
      id: transferId,
      status: 'packaging',
      mode,
      sourceNodeId: source.id,
      targetNodeId: target.id,
      sourceWorkspace,
      targetWorkspace,
      targetRoot,
      createdAt: now(),
    };
    for (const [requestId, request] of chatRequests) {
      if (request.roomId === project.roomId) chatRequests.delete(requestId);
    }
    persistChatRequests();
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    addMessage(
      room.id,
      'system',
      'system',
      `开始交接项目：${source.digitalHuman.name} → ${target.digitalHuman.name}（${
        mode === 'manual' ? '手工拷贝' : 'P2P 直传'
      }），项目暂时冻结；正在整理交接包。`
    );
    sendToAgent(source, {
      type: 'transfer.package',
      transferId,
      workspace: sourceWorkspace,
      mode,
    });
    setTimeout(() => {
      const current = db.projects.find((item) => item.id === project.id);
      const transferNow = current && current.ownerTransfer;
      if (
        !transferNow ||
        transferNow.id !== transferId ||
        !['packaging', 'transferring'].includes(transferNow.status)
      ) {
        return;
      }
      transferNow.status = 'failed';
      transferNow.error = '交接超时';
      current.frozen = false;
      saveDb();
      broadcast({ type: 'project', project: serializeProject(current) });
      addMessage(
        current.roomId,
        'system',
        'system',
        '交接超时，项目保持原主理人；检查两台机器是否都在线、防火墙是否放行后重试。'
      );
      sendToAgent(getNode(source.id), { type: 'transfer.close', transferId });
    }, 15 * 60 * 1000);
    return sendJson(res, 200, { ok: true, transfer: project.ownerTransfer });
  }

  const projectTransferCheckMatch = pathname.match(
    /^\/api\/projects\/([^/]+)\/owner-transfer\/check$/
  );
  if (projectTransferCheckMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectTransferCheckMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (user.role !== 'admin' && project.createdBy !== user.id) {
      return sendJson(res, 403, { error: '只有管理员或项目创建者能检查交接' });
    }
    const result = startOwnerTransferCheck(project);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, { ok: true });
  }

  const projectTransferAlignMatch = pathname.match(
    /^\/api\/projects\/([^/]+)\/owner-transfer\/align$/
  );
  if (projectTransferAlignMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectTransferAlignMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (user.role !== 'admin' && project.createdBy !== user.id) {
      return sendJson(res, 403, { error: '只有管理员或项目创建者能补齐交接' });
    }
    const result = startOwnerTransferAlign(project);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, { ok: true });
  }

  const projectPinMatch = pathname.match(/^\/api\/projects\/([^/]+)\/pin$/);
  if (projectPinMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectPinMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canAccessRoom(user, project.roomId)) {
      return sendJson(res, 403, { error: '无权访问这个项目' });
    }
    const body = await readJson(req, 8 * 1024);
    const pinned = Boolean(body.pinned);
    user.pinnedProjects = Array.isArray(user.pinnedProjects) ? user.pinnedProjects : [];
    user.pinnedProjects = user.pinnedProjects.filter((projectId) => projectId !== project.id);
    if (pinned) user.pinnedProjects.unshift(project.id);
    user.pinnedProjects = user.pinnedProjects.slice(0, 100);
    saveDb();
    broadcastUser(user);
    return sendJson(res, 200, { ok: true, pinnedProjects: user.pinnedProjects });
  }

  const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (projectMatch && req.method === 'GET') {
    const project = getProject(decodeURIComponent(projectMatch[1]));
    if (!project || !canAccessProject(user, project)) {
      return sendJson(res, 404, { error: '项目不存在' });
    }
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  if (projectMatch && req.method === 'DELETE') {
    const project = getProject(decodeURIComponent(projectMatch[1]));
    if (!project || !canAccessProject(user, project)) {
      return sendJson(res, 404, { error: '项目不存在' });
    }
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以删除项目' });
    }
    const roomTasks = db.tasks.filter((task) => task.roomId === project.roomId);
    if (
      roomTasks.some(
        (task) =>
          task.status === 'running' || (task.status === 'assigned' && task.assigneeType === 'node')
      )
    ) {
      return sendJson(res, 409, { error: '项目里还有进行中的任务，完成或取消后再删除' });
    }
    const taskIds = new Set(roomTasks.map((task) => task.id));
    for (const taskId of taskIds) {
      try {
        fs.rmSync(path.join(UPLOAD_DIR, taskId), { recursive: true, force: true });
      } catch (_) {}
    }
    try {
      fs.rmSync(path.join(UPLOAD_DIR, 'chat', project.roomId), { recursive: true, force: true });
    } catch (_) {}
    db.artifacts = (db.artifacts || []).filter((artifact) => !taskIds.has(artifact.taskId));
    db.attachments = (db.attachments || []).filter((attachment) => attachment.roomId !== project.roomId);
    db.messages = db.messages.filter((message) => message.roomId !== project.roomId);
    db.tasks = db.tasks.filter((task) => task.roomId !== project.roomId);
    db.invites = (db.invites || []).filter((invite) => invite.projectId !== project.id);
    db.notifications = (db.notifications || []).filter(
      (notification) => notification.roomId !== project.roomId && !taskIds.has(notification.taskId)
    );
    for (const [requestId, request] of chatRequests) {
      if (request.roomId === project.roomId) chatRequests.delete(requestId);
    }
    persistChatRequests();
    db.projects = db.projects.filter((item) => item.id !== project.id);
    db.rooms = db.rooms.filter((room) => room.id !== project.roomId);
    saveDb();
    broadcast({ type: 'project.removed', projectId: project.id, deleted: true });
    return sendJson(res, 200, { ok: true });
  }

  if (projectMatch && req.method === 'PATCH') {
    const project = getProject(decodeURIComponent(projectMatch[1]));
    if (!project || !canAccessProject(user, project)) {
      return sendJson(res, 404, { error: '项目不存在' });
    }
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以修改项目' });
    }
    const body = await readJson(req);
    const room = db.rooms.find((item) => item.id === project.roomId);
    if (body.name !== undefined) {
      const name = safeText(body.name, 40).trim();
      if (name.length < 2) return sendJson(res, 400, { error: '项目名至少 2 个字' });
      project.name = name;
      if (room) room.name = name;
    }
    if (body.description !== undefined) project.description = safeText(body.description, 240);
    if (body.aiReplyMode !== undefined) {
      if (room) {
        room.aiReplyMode = body.aiReplyMode === 'all' ? 'all' : 'mention';
      }
    }
    const currentOwnerNode = room && room.chatNodeId ? getNode(room.chatNodeId) : null;
    const targetOwnerNode = body.chatNodeId ? getNode(String(body.chatNodeId)) : null;
    const privateLocked = (node) =>
      node && node.private && node.ownerId && node.ownerId !== user.id;
    const workspaceChanged =
      body.workspace !== undefined &&
      String(body.workspace || '').trim() !== String(project.workspace || '').trim();
    const ownerChanged =
      body.chatNodeId !== undefined &&
      String(body.chatNodeId || '') !== String((room && room.chatNodeId) || '');
    if (
      (privateLocked(currentOwnerNode) || privateLocked(targetOwnerNode)) &&
      (workspaceChanged || ownerChanged)
    ) {
      return sendJson(res, 403, {
        error: '这台工作站已私有化，只有创建人能修改工作区和主理人',
      });
    }
    if (body.workspace !== undefined) project.workspace = safeText(body.workspace || '', 300).trim();
    if (body.chatNodeId !== undefined) {
      const ownerRoom = db.rooms.find((item) => item.id === project.roomId);
      if (ownerRoom) {
        ownerRoom.chatNodeId = body.chatNodeId ? String(body.chatNodeId) : '';
        ownerRoom.updatedAt = now();
      }
    }
    if (body.chatNodeId !== undefined) {
      const currentOwnerId = room ? room.chatNodeId || '' : '';
      if (body.chatNodeId) {
        const owner = getNode(String(body.chatNodeId));
        if (!owner || !owner.bridge) {
          return sendJson(res, 400, { error: '负责人必须是一台接入平台的 DSH 工作站' });
        }
        if (currentOwnerId && currentOwnerId !== owner.id) {
          return sendJson(res, 409, {
            error: '更换主理人需要先做数据交接；请在项目设置里使用「更换主理人」',
          });
        }
        if (room) room.chatNodeId = owner.id;
        reassignPendingChats(project.roomId, owner.id);
        if (agents.has(owner.id)) flushPendingChats(owner);
      } else if (room) {
        if (currentOwnerId) {
          return sendJson(res, 409, {
            error: '不能直接清空主理人；请先通过数据交接更换主理人',
          });
        }
        room.chatNodeId = '';
      }
    }
    if (body.requiredCapabilities !== undefined) {
      project.requiredCapabilities = Array.isArray(body.requiredCapabilities)
        ? body.requiredCapabilities.map((c) => safeText(c, 40)).filter(Boolean).slice(0, 20)
        : [];
    }
    if (body.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(body.color)) project.color = body.color;
    if (body.archived !== undefined) project.archived = Boolean(body.archived);
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectFilesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/files$/);
  if (projectFilesMatch && req.method === 'GET') {
    const project = getProject(decodeURIComponent(projectFilesMatch[1]));
    if (!project || !canAccessProject(user, project)) {
      return sendJson(res, 404, { error: '项目不存在' });
    }
    const tasks = db.tasks.filter((task) => task.roomId === project.roomId);
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const taskForAttachment = new Map();
    for (const task of tasks) {
      for (const attachmentId of task.inputAttachments || []) taskForAttachment.set(attachmentId, task);
    }
    const attachments = db.attachments
      .filter((attachment) => attachment.roomId === project.roomId)
      .map((attachment) => {
        const task = taskForAttachment.get(attachment.id);
        return {
          ...publicAttachment(attachment),
          source: task ? 'task' : 'chat',
          taskId: task ? task.id : null,
          taskTitle: task ? task.title : '',
        };
      });
    const coreByTask = new Map();
    const artifacts = db.artifacts
      .filter((artifact) => taskById.has(artifact.taskId))
      .map((artifact) => {
        const task = taskById.get(artifact.taskId);
        const mime = String(artifact.mime || '');
        if (task && !coreByTask.has(task.id)) coreByTask.set(task.id, coreArtifactIds(task));
        return {
          ...publicArtifact(artifact),
          kind: mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file',
          source: 'artifact',
          primary: (task && coreByTask.get(task.id).has(artifact.id)) || artifact.primary === true,
          taskTitle: task ? task.title : '',
        };
      });
    const files = [...attachments, ...artifacts].sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt))
    );
    return sendJson(res, 200, { files });
  }

  if (pathname === '/api/files/primary' && req.method === 'POST') {
    const body = await readJson(req, 8 * 1024);
    const fileId = String(body.id || '');
    const primary = Boolean(body.primary);
    if (!fileId) return sendJson(res, 400, { error: '缺少文件 id' });
    const artifact = db.artifacts.find((item) => item.id === fileId);
    const attachment = db.attachments.find((item) => item.id === fileId);
    const target = artifact || attachment;
    if (!target) return sendJson(res, 404, { error: '文件不存在' });
    const task = artifact ? getTask(artifact.taskId) : null;
    const roomId = attachment ? attachment.roomId : task && task.roomId;
    const room = roomId ? getRoom(roomId) : null;
    if (!room || !canAccessRoom(user, roomId)) return sendJson(res, 403, { error: '无权修改' });
    target.primary = primary;
    saveDb();
    return sendJson(res, 200, { ok: true, id: fileId, primary });
  }
  const projectMilestonesMatch = pathname.match(/^\/api\/projects\/([^/]+)\/milestones$/);
  if (projectMilestonesMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectMilestonesMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以添加里程碑' });
    }
    const body = await readJson(req);
    const name = safeText(body.name || '', 60).trim();
    if (!name) return sendJson(res, 400, { error: '里程碑名称不能为空' });
    project.milestones = Array.isArray(project.milestones) ? project.milestones : [];
    if (project.milestones.length >= 20) return sendJson(res, 400, { error: '最多 20 个里程碑' });
    project.milestones.push({
      id: id('ms'),
      name,
      dueAt: safeText(body.dueAt || '', 40),
      createdAt: now(),
    });
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectMilestoneUpdateMatch = pathname.match(/^\/api\/projects\/([^/]+)\/milestones\/([^/]+)$/);
  if (projectMilestoneUpdateMatch && req.method === 'PATCH') {
    const project = getProject(decodeURIComponent(projectMilestoneUpdateMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以编辑里程碑' });
    }
    const body = await readJson(req);
    const milestoneId = decodeURIComponent(projectMilestoneUpdateMatch[2]);
    const milestone = (project.milestones || []).find((item) => item.id === milestoneId);
    if (!milestone) return sendJson(res, 404, { error: '里程碑不存在' });
    if (body.name !== undefined) {
      const name = safeText(body.name, 60).trim();
      if (!name) return sendJson(res, 400, { error: '里程碑名称不能为空' });
      milestone.name = name;
    }
    if (body.dueAt !== undefined) milestone.dueAt = safeText(body.dueAt || '', 40);
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectMilestoneDeleteMatch = pathname.match(/^\/api\/projects\/([^/]+)\/milestones\/([^/]+)$/);
  if (projectMilestoneDeleteMatch && req.method === 'DELETE') {
    const project = getProject(decodeURIComponent(projectMilestoneDeleteMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以删除里程碑' });
    }
    const milestoneId = decodeURIComponent(projectMilestoneDeleteMatch[2]);
    const before = (project.milestones || []).length;
    project.milestones = (project.milestones || []).filter((milestone) => milestone.id !== milestoneId);
    if (project.milestones.length === before) return sendJson(res, 404, { error: '里程碑不存在' });
    for (const task of db.tasks.filter((item) => item.roomId === project.roomId && item.milestoneId === milestoneId)) {
      task.milestoneId = null;
      addLog(task, `${user.name} 删除里程碑，已取消关联`);
      saveDb();
      broadcastTask(task);
    }
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectAutomationMatch = pathname.match(/^\/api\/projects\/([^/]+)\/automation$/);
  if (projectAutomationMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectAutomationMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以修改自动化' });
    }
    const body = await readJson(req);
    project.automation =
      project.automation && typeof project.automation === 'object' ? project.automation : {};
    const beforeReview = project.automation.reviewNotifyCreator !== false;
    const beforeFailure = project.automation.failureNotifyCreator !== false;
    project.automation.reviewNotifyCreator = body.reviewNotifyCreator !== false;
    project.automation.failureNotifyCreator = body.failureNotifyCreator !== false;
    if (
      beforeReview !== project.automation.reviewNotifyCreator ||
      beforeFailure !== project.automation.failureNotifyCreator
    ) {
      project.automationLogs = Array.isArray(project.automationLogs) ? project.automationLogs : [];
      project.automationLogs.push({
        id: id('auto'),
        at: now(),
        type: 'config',
        taskId: null,
        taskTitle: `验收通知：${project.automation.reviewNotifyCreator ? '开' : '关'}；失败通知：${
          project.automation.failureNotifyCreator ? '开' : '关'
        }`,
        userName: user.name,
      });
      project.automationLogs = project.automationLogs.slice(-50);
    }
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectFieldsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/fields$/);
  if (projectFieldsMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectFieldsMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以添加字段' });
    }
    const body = await readJson(req);
    const name = safeText(body.name || '', 30).trim();
    if (!name) return sendJson(res, 400, { error: '字段名不能为空' });
    project.customFields = Array.isArray(project.customFields) ? project.customFields : [];
    if (project.customFields.length >= 12) return sendJson(res, 400, { error: '最多 12 个自定义字段' });
    if (project.customFields.some((field) => field.name === name)) {
      return sendJson(res, 400, { error: '字段已经存在' });
    }
    project.customFields.push({ id: id('cf'), name });
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectFieldUpdateMatch = pathname.match(/^\/api\/projects\/([^/]+)\/fields\/([^/]+)$/);
  if (projectFieldUpdateMatch && req.method === 'PATCH') {
    const project = getProject(decodeURIComponent(projectFieldUpdateMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以编辑字段' });
    }
    const body = await readJson(req);
    const name = safeText(body.name || '', 30).trim();
    if (!name) return sendJson(res, 400, { error: '字段名不能为空' });
    const fieldId = decodeURIComponent(projectFieldUpdateMatch[2]);
    const field = (project.customFields || []).find((item) => item.id === fieldId);
    if (!field) return sendJson(res, 404, { error: '字段不存在' });
    if ((project.customFields || []).some((item) => item.id !== fieldId && item.name === name)) {
      return sendJson(res, 400, { error: '字段已经存在' });
    }
    field.name = name;
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectFieldDeleteMatch = pathname.match(/^\/api\/projects\/([^/]+)\/fields\/([^/]+)$/);
  if (projectFieldDeleteMatch && req.method === 'DELETE') {
    const project = getProject(decodeURIComponent(projectFieldDeleteMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) {
      return sendJson(res, 403, { error: '只有项目创建者或管理员可以删除字段' });
    }
    const fieldId = decodeURIComponent(projectFieldDeleteMatch[2]);
    const before = (project.customFields || []).length;
    project.customFields = (project.customFields || []).filter((field) => field.id !== fieldId);
    if (project.customFields.length === before) return sendJson(res, 404, { error: '字段不存在' });
    for (const task of db.tasks.filter((item) => item.roomId === project.roomId)) {
      if (task.customFields && Object.prototype.hasOwnProperty.call(task.customFields, fieldId)) {
        delete task.customFields[fieldId];
        addLog(task, `${user.name} 删除项目字段，已清除任务值`);
        broadcastTask(task);
      }
    }
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectMembersMatch = pathname.match(/^\/api\/projects\/([^/]+)\/members$/);
  if (projectMembersMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectMembersMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) return sendJson(res, 403, { error: '只有项目创建者或管理员可以邀请成员' });
    const body = await readJson(req);
    const target = db.users.find((entry) => entry.id === String(body.userId || ''));
    if (!target) return sendJson(res, 404, { error: '成员不存在' });
    const room = getRoom(project.roomId);
    if (!room) return sendJson(res, 404, { error: '项目会话不存在' });
    room.members = Array.from(new Set([...(room.members || []), target.id]));
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectMemberMatch = pathname.match(/^\/api\/projects\/([^/]+)\/members\/([^/]+)$/);
  if (projectMemberMatch && req.method === 'DELETE') {
    const project = getProject(decodeURIComponent(projectMemberMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) return sendJson(res, 403, { error: '只有项目创建者或管理员可以移除成员' });
    const targetId = decodeURIComponent(projectMemberMatch[2]);
    if (targetId === project.createdBy) return sendJson(res, 400, { error: '不能移除项目创建者' });
    const room = getRoom(project.roomId);
    if (!room) return sendJson(res, 404, { error: '项目会话不存在' });
    room.members = (room.members || []).filter((memberId) => memberId !== targetId);
    saveDb();
    broadcast({ type: 'project', project: serializeProject(project) });
    sendToUser(targetId, { type: 'project.removed', projectId: project.id });
    return sendJson(res, 200, { project: serializeProject(project) });
  }

  const projectInviteMatch = pathname.match(/^\/api\/projects\/([^/]+)\/invites$/);
  if (projectInviteMatch && req.method === 'POST') {
    const project = getProject(decodeURIComponent(projectInviteMatch[1]));
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    if (!canManageProject(user, project)) return sendJson(res, 403, { error: '只有项目创建者或管理员可以生成邀请链接' });
    db.invites = (db.invites || []).filter(
      (invite) => invite.projectId !== project.id || new Date(invite.expiresAt).getTime() > Date.now()
    );
    const inviteToken = token(18);
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    db.invites.push({
      id: id('invite'),
      token: inviteToken,
      projectId: project.id,
      createdBy: user.id,
      createdAt: now(),
      expiresAt,
      maxUses: 1,
      uses: 0,
      usedBy: [],
    });
    saveDb();
    return sendJson(res, 200, {
      inviteUrl: `${requestBase(req)}/invite/${inviteToken}`,
      expiresAt,
      maxUses: 1,
    });
  }

  const roomAttachments = pathname.match(/^\/api\/rooms\/([^/]+)\/attachments$/);
  if (roomAttachments && req.method === 'POST') {
    const roomId = decodeURIComponent(roomAttachments[1]);
    if (!getRoom(roomId)) return sendJson(res, 404, { error: '会话不存在' });
    if (user && !canAccessRoom(user, roomId)) {
      return sendJson(res, 403, { error: '无权访问此项目' });
    }
    let uploaderId = user ? user.id : '';
    if (!uploaderId) {
      const requestId = String(query.get('requestId') || '');
      const request = chatRequests.get(requestId);
      if (!nodeAuth || !request || request.nodeId !== nodeAuth.id || request.roomId !== roomId) {
        return sendJson(res, 403, { error: '节点无权上传到这个会话' });
      }
      uploaderId = nodeAuth.id;
    }
    const fileName = safeFileName(query.get('name') || 'attachment.bin');
    if (user && !isSupportedAttachment(fileName)) {
      return sendJson(res, 415, {
        error: '不支持这种文件类型；支持图片、视频、文本、压缩包、PDF、Office 和常用 3D 文件',
      });
    }
    const raw = await readBody(req, 200 * 1024 * 1024);
    if (!raw.length) return sendJson(res, 400, { error: '空文件' });
    const attachmentId = id('att');
    const dir = path.join(UPLOAD_DIR, 'chat', roomId);
    fs.mkdirSync(dir, { recursive: true });
    const stored = path.join(dir, `${attachmentId}-${fileName}`);
    fs.writeFileSync(stored, raw);
    const attachment = {
      id: attachmentId,
      roomId,
      name: fileName,
      mime: guessMime(fileName),
      size: raw.length,
      file: path.relative(DATA_DIR, stored).replace(/\\/g, '/'),
      uploaderId,
      createdAt: now(),
    };
    db.attachments.push(attachment);
    saveDb();
    // 自动存入主理人工作区；成功就删掉云端副本
    try {
      const pushed = await pushAttachmentToWorkspace(attachment, req);
      if (pushed.ok) {
        attachment.storedPath = pushed.path;
        attachment.storedAt = now();
        if (pushed.canReadBack) {
          try {
            fs.unlinkSync(stored);
          } catch (_) {}
          attachment.file = '';
          attachment.cloudCleared = true;
        } else {
          attachment.cloudKept = true;
        }
        saveDb();
      }
    } catch (_) {}
    if (String(attachment.mime || '').startsWith('video/')) {
      ensureVideoPreview(attachment).catch(() => {});
    }
    return sendJson(res, 200, { attachment: publicAttachment(attachment) });
  }

  const roomFocus = pathname.match(/^\/api\/rooms\/([^/]+)\/ai-focus$/);
  if (roomFocus) {
    const roomId = decodeURIComponent(roomFocus[1]);
    if (!canAccessRoom(user, roomId)) return sendJson(res, 403, { error: '无权访问这个项目' });
    if (req.method === 'GET') {
      const entry = activeAiFocus(roomId, user.id);
      return sendJson(res, 200, {
        focus: entry ? { nodeId: entry.nodeId, expiresAt: entry.expiresAt } : null,
      });
    }
    if (req.method === 'POST') {
      clearAiFocus(roomId, user.id);
      return sendJson(res, 200, { focus: null });
    }
  }

  const messageRecall = pathname.match(/^\/api\/messages\/([^/]+)$/);
  if (messageRecall && req.method === 'DELETE') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const target = db.messages.find((item) => item.id === decodeURIComponent(messageRecall[1]));
    if (!target) return sendJson(res, 404, { error: '消息不存在' });
    if (!canAccessRoom(user, target.roomId)) return sendJson(res, 403, { error: '无权访问此项目' });
    const isOwner = target.senderType === 'user' && target.senderId === user.id;
    if (!isOwner && user.role !== 'admin') {
      return sendJson(res, 403, { error: '只能撤回自己的消息' });
    }
    if (isOwner && user.role !== 'admin') {
      const age = Date.now() - Date.parse(target.createdAt);
      if (age > 2 * 60 * 1000) return sendJson(res, 400, { error: '超过 2 分钟，不能撤回了' });
    }
    target.recalled = true;
    target.recalledAt = now();
    target.recalledBy = user.name;
    target.text = '';
    target.attachments = [];
    saveDb();
    broadcast({ type: 'message', message: publicMessage(target) });
    return sendJson(res, 200, { ok: true, message: publicMessage(target) });
  }
  const messageRetry = pathname.match(/^\/api\/messages\/([^/]+)\/retry$/);
  if (messageRetry && req.method === 'POST') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const message = db.messages.find((item) => item.id === decodeURIComponent(messageRetry[1]));
    if (!message) return sendJson(res, 404, { error: '消息不存在' });
    const retryRoom = getRoom(message.roomId);
    if (!retryRoom) return sendJson(res, 404, { error: '会话不存在' });
    if (!canAccessRoom(user, message.roomId)) return sendJson(res, 403, { error: '无权访问此项目' });
    const request = routeChat(retryRoom, message, user);
    if (!request) return sendJson(res, 200, { ok: false });
    return sendJson(res, 200, { ok: true, requestId: request.requestId || '' });
  }
  const roomMessages = pathname.match(/^\/api\/rooms\/([^/]+)\/messages$/);
  if (roomMessages) {
    const roomId = decodeURIComponent(roomMessages[1]);
    const room = getRoom(roomId);
    if (!room) return sendJson(res, 404, { error: '会话不存在' });
    if (!canAccessRoom(user, roomId)) return sendJson(res, 403, { error: '无权访问此项目' });
    if (req.method === 'GET') {
      const all = db.messages.filter((m) => m.roomId === roomId);
      const limitParam = Number(query.get('limit') || 0);
      const before = String(query.get('before') || '');
      if (!limitParam && !before) {
        return sendJson(res, 200, { messages: all.slice(-100).map(publicMessage) });
      }
      const limit = Math.min(200, Math.max(1, limitParam || 30));
      let end = all.length;
      if (before) {
        const index = all.findIndex((message) => message.id === before);
        end = index >= 0 ? index : 0;
      }
      const start = Math.max(0, end - limit);
      const page = all.slice(start, end);
      return sendJson(res, 200, {
        messages: page.map(publicMessage),
        hasMore: start > 0,
        oldestId: page[0] ? page[0].id : '',
      });
    }
    if (req.method === 'POST') {
      const body = await readJson(req);
      const text = safeText(body.text, 4000).trim();
      const attachmentIds = Array.isArray(body.attachments)
        ? body.attachments.filter(
            (attachmentId) =>
              typeof attachmentId === 'string' &&
              db.attachments.some((attachment) => attachment.id === attachmentId && attachment.roomId === roomId)
          )
        : [];
      if (!text && !attachmentIds.length) return sendJson(res, 400, { error: '消息为空' });
      const mode = body.mode === 'chat' || body.mode === 'task' ? body.mode : 'legacy';
      const clientId = safeText(body.clientId, 80);
      const mentions = parseMentions(room, text);
      const message = addMessage(roomId, 'user', user.id, text, null, '', attachmentIds, clientId, 0, mentions);
      const mentionsOwner = mentions.some(
        (mention) => mention.type === 'node' && mention.id === room.chatNodeId
      );
      const mentionsHuman = mentions.some((mention) => mention.type === 'user');
      if (mentionsHuman) clearAiFocus(roomId, user.id);
      for (const mention of mentions) {
        if (mention.type === 'user' && mention.id !== user.id) {
          notifyUser(mention.id, {
            type: 'mention',
            title: `${user.name} 在「${room.name}」@ 了你`,
            text: text.slice(0, 200),
            roomId,
          });
        }
      }

      // 「停 / 暂停」「继续」控制自动推进
      let task = null;
      let chat = null;
      const project = getProjectByRoom(roomId);
      const transferCheckIntent = /^(检查交接|检查新机器|核对交接|核对文件)[。！!，,\s]*$/.test(
        String(text || '').trim()
      );
      const transferAlignIntent = /^(补齐交接|补齐差异|对齐交接)[。！!，,\s]*$/.test(
        String(text || '').trim()
      );
      if ((transferCheckIntent || transferAlignIntent) && project && project.ownerTransfer) {
        const result = transferCheckIntent
          ? startOwnerTransferCheck(project)
          : startOwnerTransferAlign(project);
        if (result.error) addMessage(roomId, 'system', 'system', result.error);
        return sendJson(res, 200, { message: publicMessage(message), task: null, chat: null });
      }
      // 「里程碑：…」「确认里程碑」「按简单任务跑 / 按里程碑跑」控制自动推进策略
      const milestoneMatch = String(text || '').match(/^里程碑[：:]\s*([\s\S]+)$/);
      const confirmMilestone = /^(确认里程碑|里程碑确认)[。！!，,\s]*$/.test(String(text || '').trim());
      const modeIntent = /^(按简单任务跑|干完为止|按里程碑跑|按里程碑来)[。！!，,\s]*$/.test(
        String(text || '').trim()
      );
      if (milestoneMatch || confirmMilestone || modeIntent) {
        const latestTask = db.tasks
          .filter((item) => item.roomId === roomId)
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
        if (!latestTask) {
          addMessage(roomId, 'system', 'system', '这个项目还没有任务，先建一个任务再定里程碑。');
          return sendJson(res, 200, { message: publicMessage(message), task: null, chat: null });
        }
        if (milestoneMatch) {
          latestTask.milestone = safeText(milestoneMatch[1], 500).trim();
          latestTask.milestoneConfirmed = true;
          latestTask.autoMode = 'milestone';
          latestTask.updatedAt = now();
          saveDb();
          broadcastTask(latestTask);
          addMessage(roomId, 'system', 'system', `已记录里程碑：${latestTask.milestone}。继续推进。`);
          if (latestTask.status === 'review') setTimeout(() => maybeAutoContinue(latestTask), 300);
          return sendJson(res, 200, { message: publicMessage(message), task: publicTask(latestTask), chat: null });
        }
        if (confirmMilestone) {
          latestTask.milestoneConfirmed = true;
          latestTask.autoMode = 'milestone';
          saveDb();
          broadcastTask(latestTask);
          addMessage(roomId, 'system', 'system', `里程碑已确认：${latestTask.milestone || '（还没填写）'}。继续推进。`);
          if (latestTask.status === 'review') setTimeout(() => maybeAutoContinue(latestTask), 300);
          return sendJson(res, 200, { message: publicMessage(message), task: publicTask(latestTask), chat: null });
        }
        latestTask.autoMode = /简单|干完为止/.test(text) ? 'unbounded' : 'milestone';
        if (latestTask.autoMode === 'unbounded' && latestTask.inputWaiting) {
          latestTask.inputWaiting = false;
          latestTask.updatedAt = now();
          addLog(latestTask, '用户选择不等参考，直接执行');
          tryDispatch(latestTask);
        }
        saveDb();
        broadcastTask(latestTask);
        addMessage(
          roomId,
          'system',
          'system',
          latestTask.autoMode === 'unbounded'
            ? '已切换为「干完为止」：不再等参考素材，自动推进也不受 12 轮限制，直到收尾或你说停。'
            : '已切换为「里程碑」：到里程碑会停下等你确认。'
        );
        if (latestTask.status === 'review') setTimeout(() => maybeAutoContinue(latestTask), 300);
        return sendJson(res, 200, { message: publicMessage(message), task: publicTask(latestTask), chat: null });
      }
      const stopIntent = /^(停|暂停|先停|先停一下|停下来|够了|别做了|stop|pause)[。！!，,\s]*$/i.test(text);
      const resumeIntent = /^(继续|继续吧|接着来|接着做|go\s*on|continue)[。！!，,\s]*$/i.test(text);
      if (project && (stopIntent || resumeIntent)) {
        project.autoPaused = stopIntent;
        saveDb();
        if (stopIntent) {
          // 真正停下来：取消这个项目里正在排队/执行的任务
          const running = db.tasks.filter(
            (item) =>
              item.roomId === roomId && ['queued', 'assigned', 'running'].includes(item.status)
          );
          for (const item of running) {
            item.status = 'cancelled';
            item.updatedAt = now();
            addLog(item, '用户说「暂停」，任务取消');
            const workingNode = item.assigneeType === 'node' ? getNode(item.assigneeId) : null;
            if (workingNode) {
              sendToAgent(workingNode, { type: 'task.cancel', taskId: item.id });
              freeNode(workingNode);
            }
            broadcastTask(item);
          }
          addMessage(
            roomId,
            'system',
            'system',
            running.length
              ? `已暂停：取消了 ${running.length} 个进行中的任务，自动推进也停止。说「继续」可恢复。`
              : '已暂停自动推进：这一轮做完不会再自动开新轮，说「继续」恢复。'
          );
        } else {
          addMessage(roomId, 'system', 'system', '已恢复自动推进：每轮完成会立刻开始下一轮。');
        }
        broadcast({ type: 'project', project: serializeProject(project) });
        if (resumeIntent) {
          const waiting = db.tasks
            .filter((item) => item.roomId === roomId && item.inputWaiting)
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
          if (waiting) {
            const recent = db.messages
              .filter(
                (item) =>
                  item.roomId === roomId &&
                  item.senderType === 'user' &&
                  (item.attachments || []).length
              )
              .slice(-1)[0];
            if (recent && Date.now() - Date.parse(recent.createdAt || '') < 30 * 60 * 1000) {
              waiting.inputAttachments = recent.attachments.slice();
              waiting.inputWaiting = false;
              waiting.updatedAt = now();
              addLog(waiting, `用户补充参考素材 ${waiting.inputAttachments.length} 个`);
              saveDb();
              broadcastTask(waiting);
              addMessage(
                roomId,
                'system',
                'system',
                `已把上一条消息的参考素材挂到任务「${waiting.title}」，开始执行。`,
                waiting.id
              );
              tryDispatch(waiting);
              return sendJson(res, 200, {
                message: publicMessage(message),
                task: publicTask(waiting),
                chat: null,
              });
            }
            addMessage(roomId, 'system', 'system', '任务还在等参考素材：请先上传视频/图/模型，再发「继续」。');
            return sendJson(res, 200, {
              message: publicMessage(message),
              task: publicTask(waiting),
              chat: null,
            });
          }
          const last = db.tasks
            .filter((item) => item.roomId === roomId)
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
          const busy = db.tasks.some(
            (item) => item.roomId === roomId && ['queued', 'assigned', 'running'].includes(item.status)
          );
          if (last && last.status === 'review' && last.autoContinue !== false) {
            setTimeout(() => maybeAutoContinue(last), 400);
          } else if (busy) {
            addMessage(roomId, 'system', 'system', '还有任务在执行中，等它这一轮结束会自动接下一轮。');
          } else {
            // 没有待接的任务：把「继续」当普通消息转给机器，让它自己回应
            chat = routeChat(room, message, user);
          }
        }
        if (!chat) {
          return sendJson(res, 200, { message: publicMessage(message), task: null, chat: null });
        }
      }

      const onlyMention = String(text || '').trim().match(/^@([^\s@]+)$/);
      if (onlyMention) {
        if (mentionsHuman) {
          return sendJson(res, 200, { message: publicMessage(message), task: null, chat: null });
        }
        const candidates = nodesByName(onlyMention[1]);
        const picked = candidates.find((node) => node.id === room.chatNodeId) || candidates[0];
        if (!picked) {
          addMessage(roomId, 'system', 'system', `没有找到叫「${onlyMention[1]}」的数字人，可用 @ 从列表里选。`);
        } else if (room.chatNodeId && picked.id !== room.chatNodeId) {
          addMessage(
            roomId,
            'system',
            'system',
            'AI 只能 @ 当前主理人；要换主理人请先在项目设置里做数据交接。'
          );
        } else {
          room.chatNodeId = picked.id;
          touchAiFocus(roomId, user.id, picked.id);
          saveDb();
          broadcast({ type: 'room', room: serializeRoom(room) });
          const previous = db.messages
            .filter(
              (item) =>
                item.roomId === roomId &&
                item.id !== message.id &&
                item.senderType === 'user' &&
                String(item.text || '').trim()
            )
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
          if (previous && Date.now() - Date.parse(previous.createdAt) < 10 * 60 * 1000) {
            touchAiFocus(roomId, user.id, picked.id);
            const chat = routeChat(room, previous, user, { proposeTask: true });
            return sendJson(res, 200, { message: publicMessage(message), task: null, chat });
          }
          addMessage(
            roomId,
            'system',
            'system',
            `已把「${picked.digitalHuman.name}」设为这个项目的对话数字人，后面的消息默认由它处理；要换人再用 @ 指定。`
          );
        }
        return sendJson(res, 200, { message: publicMessage(message), task: null, chat: null });
      }

      const mentionParts = text.match(/^@([^\s@]+)\s+([\s\S]+)$/);
      if (mentionParts) {
        const mentionIntent = classifyMentionIntent(mentionParts[2]);
        if (mentionIntent === 'owner' || mentionIntent === 'handoff') {
          const picked = findNodeForTask(mentionParts[1]);
          if (picked && picked.bridge) {
            if (room.chatNodeId && picked.id !== room.chatNodeId) {
              addMessage(
                roomId,
                'system',
                'system',
                'AI 只能 @ 当前主理人；要换主理人请先在项目设置里做数据交接。'
              );
              return sendJson(res, 200, { message: publicMessage(message), task: null, chat: null });
            }
            room.chatNodeId = picked.id;
            touchAiFocus(roomId, user.id, picked.id);
            reassignPendingChats(room.id, picked.id);
            if (agents.has(picked.id)) flushPendingChats(picked);
            let handoffAttachments = [];
            if (mentionIntent === 'handoff') {
              const contextMessage = findHandoffContext(roomId, message);
              handoffAttachments =
                contextMessage && Array.isArray(contextMessage.attachments)
                  ? contextMessage.attachments.slice()
                  : [];
            }            room.updatedAt = now();
            saveDb();
            addMessage(
              roomId,
              'system',
              'system',
              mentionIntent === 'owner'
                ? `已把「${picked.digitalHuman.name}」设为这个项目的负责人。`
                : `任务交接给「${picked.digitalHuman.name}」：它会先结合上下文给你一个任务草稿，确认后才开工。`
            );
            if (project) broadcast({ type: 'project', project: serializeProject(project) });
            chat = routeChat(room, message, user, {
              proposeTask: mentionIntent === 'handoff',
              contextAttachments: handoffAttachments,
            });
            return sendJson(res, 200, { message: publicMessage(message), task: null, chat });
          }
        }
      }

      if (mentionsHuman && !mentionsOwner) {
        return sendJson(res, 200, { message: publicMessage(message), task: null, chat: null });
      }

      // 显式任务入口：/任务、任务：、task: 前缀都强制建任务；极短消息也能派活
      const forcedTask = /^(\/task|\/任务|任务[:：]|task[:：])\s+/i.test(text);
      const cleanText = forcedTask ? text.replace(/^(\/task|\/任务|任务[:：]|task[:：])\s+/i, '') : text;
      const taskMode = mode === 'task' || forcedTask;
      // 先给方案，再判断要不要建任务：不让用户等 1-3 秒的判定期
      let autoTaskVerdict = null;
      let messageIntent = '';
      const mentionsSomeHuman = mentions.some((mention) => mention.type === 'user');
      if (!taskMode && !mentionsSomeHuman && text.length >= 12 && room.chatNodeId) {
        const planNode = getNode(room.chatNodeId);
        if (planNode) quickPlanReply(room, message, planNode).catch(() => {});
        const judged = await Promise.race([
          Promise.all([
            shouldCreateTask(text, room).catch(() => null),
            judgeMessageIntent(text, room).catch(() => ({ intent: '', reason: 'error' })),
          ]),
          new Promise((resolve) => setTimeout(() => resolve(null), 3500)),
        ]);
        if (judged) {
          autoTaskVerdict = judged[0];
          messageIntent = judged[1] ? judged[1].intent : '';
          if (messageIntent) {
            message.intent = messageIntent;
            saveDb();
            broadcast({ type: 'message', message: publicMessage(message) });
          }
        }
      }
      if (taskMode) {
        if (!text.startsWith('@')) {
          addMessage(roomId, 'system', 'system', '任务模式需要 @数字人 指定执行者，例如：@小模 导出 FBX');
        } else if (!mentionsOwner && mentions.length === 0) {
          addMessage(
            roomId,
            'system',
            'system',
            'AI 只能 @ 当前主理人；要换主理人请先在项目设置里做数据交接。'
          );
        } else {
          try {
            let taskAttachments = attachmentIds;
            if (!taskAttachments.length) {
              const recent = db.messages
                .filter(
                  (item) =>
                    item.roomId === roomId &&
                    item.id !== message.id &&
                    item.senderType === 'user' &&
                    (item.attachments || []).length
                )
                .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
              if (recent && Date.now() - Date.parse(recent.createdAt) < 15 * 60 * 1000) {
                taskAttachments = recent.attachments.slice();
                addMessage(
                  roomId,
                  'system',
                  'system',
                  `已把上一条消息的 ${taskAttachments.length} 个参考素材一起交给任务。`
                );
              }
            }
            task = parseMentionTask(user, roomId, cleanText, taskAttachments);
            if (!task) addMessage(roomId, 'system', 'system', '没有找到对应的数字人，任务没有创建');
          } catch (err) {
            addMessage(roomId, 'system', 'system', `任务创建失败：${err.message}`);
          }
        }
      } else if (mode !== 'chat' && looksLikeTask(text)) {
        const node = pickAutoTaskNode(room);
        if (!node) {
          addMessage(
            roomId,
            'system',
            'system',
            '这条像是要派活，但在线的工作站不止一台，无法确定执行者；已按聊天处理。要建任务请用「@数字人 做什么」。'
          );
          chat = routeChat(room, message, user);
        } else {
          try {
            task = createTask({
              title: cleanText.slice(0, 100),
              description: cleanText,
              roomId,
              createdBy: user.id,
              createdByName: user.name,
              targetNodeId: node.id,
              priority: 'normal',
              inputAttachments: attachmentIds,
            });
            addMessage(
              roomId,
              'system',
              'system',
              `已按「任务」处理：派给 ${node.digitalHuman.name}（${node.name}），会自动多轮推进；说「暂停」可停。`,
              task.id
            );
          } catch (err) {
            addMessage(roomId, 'system', 'system', `任务创建失败：${err.message}`);
            chat = routeChat(room, message, user);
          }
        }
      } else if (messageIntent === 'clarify' || (!messageIntent && isTaskClarification(text, room, message))) {
        // 这是在补充/修正上一个任务，不新建，直接并进去
        const target = latestActiveTaskInRoom(room.id);
        if (!target) {
          chat = routeChat(room, message, user, { proposeTask: true });
        } else {
          target.description = `${target.description || ''}\n\n补充（${user.name}）：${text}`.slice(0, 20000);
          target.updatedAt = now();
          addLog(target, `收到补充说明，已并入任务：${text.slice(0, 60)}`);
          saveDb();
          broadcastTask(target);
          if (target.status === 'queued') dispatchQueued();
          addMessage(
            roomId,
            'system',
            'system',
            `这条是对「${target.title}」的补充，已并入原任务，没有新建任务。`,
            target.id
          );
        }
      } else if (messageIntent === 'chat') {
        // 模型判定“只是要答案”，一律走聊天，不再因为字数/关键词被误建成任务
        chat = routeChat(room, message, user, { proposeTask: true });
      } else if (messageIntent === 'new_task' || autoTaskVerdict === true || looksLikeBigTask(text) || looksLikeTask(text)) {
        // 由模型判断“一轮做不完”，够格就建任务，避免挂在聊天里跑丢
        const bigNode = pickAutoTaskNode(room);
        if (bigNode) {
          try {
            const flat = cleanText.replace(/^@[^\s@]+\s+/, '').replace(/\s+/g, ' ').trim();
            const verdict = await judgeMultiRoundTask(cleanText, room).catch(() => null);
            const finalTitle = (verdict && verdict.title) || flat.slice(0, 60);
            task = createTask({
              title: finalTitle.slice(0, 60),
              description: cleanText,
              roomId,
              createdBy: user.id,
              createdByName: user.name,
              targetNodeId: bigNode.id,
              priority: 'normal',
              inputAttachments: attachmentIds,
              planSent: Boolean(message.planSent),
            });
            addMessage(
              roomId,
              'system',
              'system',
              `这条内容像长期任务，已建任务并派给 ${bigNode.digitalHuman.name}（会多轮推进，可暂停/继续）。`,
              task.id
            );
          } catch (err) {
            addMessage(roomId, 'system', 'system', `任务创建失败：${err.message}`);
            chat = routeChat(room, message, user, { proposeTask: true });
          }
        } else {
          chat = routeChat(room, message, user, { proposeTask: true });
        }
      } else {
        const focus = activeAiFocus(roomId, user.id);
        if (mentionsOwner) {
          touchAiFocus(roomId, user.id, room.chatNodeId);
          chat = routeChat(room, message, user, { proposeTask: true });
        } else if (focus && (room.aiReplyMode || 'mention') !== 'all') {
          touchAiFocus(roomId, user.id, room.chatNodeId);
          chat = routeChat(room, message, user, { proposeTask: true });
        } else if ((room.aiReplyMode || 'mention') === 'all' || room.chatNodeId) {
          // 项目已经指定过对话数字人（或用 @名字 设定过），普通消息也交给它
          chat = routeChat(room, message, user);
        } else {
          chat = null;
        }
      }
      return sendJson(res, 200, {
        message: publicMessage(message),
        task: task ? publicTask(task) : null,
        chat,
      });
    }
  }

  if (pathname === '/api/notifications' && req.method === 'GET') {
    const all = db.notifications.filter((notification) => notification.userId === user.id);
    return sendJson(res, 200, {
      notifications: all.slice(-50).reverse(),
      unread: all.filter((notification) => !notification.read).length,
    });
  }

  if (pathname === '/api/notifications/read' && req.method === 'POST') {
    const body = await readJson(req).catch(() => ({}));
    const ids = Array.isArray(body.ids) ? new Set(body.ids.map(String)) : null;
    let changed = 0;
    for (const notification of db.notifications) {
      if (notification.userId !== user.id || notification.read) continue;
      if (ids && !ids.has(notification.id)) continue;
      notification.read = true;
      changed += 1;
    }
    if (changed) saveDb();
    const unread = db.notifications.filter(
      (notification) => notification.userId === user.id && !notification.read
    ).length;
    return sendJson(res, 200, { read: changed, unread });
  }

  if (pathname === '/api/tasks') {
    if (req.method === 'GET') {
      const tasks = visibleTasksFor(user);
      return sendJson(res, 200, { tasks: tasks.map(publicTask), summary: taskSummary(tasks) });
    }
    if (req.method === 'POST') {
      const body = await readJson(req);
      if (!canAccessRoom(user, body.roomId)) return sendJson(res, 403, { error: '无权在此项目创建任务' });
      const task = createTask({
        title: body.title,
        description: body.description,
        roomId: body.roomId,
        createdBy: user.id,
        createdByName: user.name,
        targetNodeId: body.targetNodeId || null,
        requiredCapabilities: body.requiredCapabilities || [],
        assigneeType: body.assigneeType,
        assigneeId: body.assigneeId,
        dueAt: body.dueAt || null,
        priority: body.priority,
        inputAttachments: body.inputAttachments || [],
        autoContinue: body.autoContinue,
        autoMode: body.autoMode,
        milestone: body.milestone,
        milestoneConfirmed: body.milestoneConfirmed,
        round: body.round,
        draft: body.draft === true,
      });
      return sendJson(res, 200, { task: publicTask(task) });
    }
  }

  if (pathname === '/api/nodes/cleanup' && req.method === 'POST') {
    if (user.role !== 'admin') return sendJson(res, 403, { error: '只有管理员可以清理工作站' });
    const keep = new Set();
    const removed = [];
    // 同名节点只保留一台在线的（优先在线、其次最近更新）
    const byName = new Map();
    for (const node of db.nodes) {
      const list = byName.get(node.name) || [];
      list.push(node);
      byName.set(node.name, list);
    }
    for (const [name, list] of byName) {
      const sorted = list.slice().sort((a, b) => {
        if ((a.status === 'online') !== (b.status === 'online')) return a.status === 'online' ? -1 : 1;
        return String(b.lastSeen || b.createdAt || '').localeCompare(String(a.lastSeen || a.createdAt || ''));
      });
      keep.add(sorted[0].id);
      for (const extra of sorted.slice(1)) {
        if (extra.status === 'online' || extra.currentTaskId) {
          keep.add(extra.id);
          continue;
        }
        // 被清理节点上未完成的任务回到队列，避免卡在死节点上
        for (const task of db.tasks) {
          if (['done', 'cancelled', 'failed'].includes(task.status)) continue;
          if (task.assigneeId !== extra.id && task.targetNodeId !== extra.id) continue;
          task.assigneeType = null;
          task.assigneeId = null;
          task.assigneeName = '';
          task.targetNodeId = null;
          task.status = 'queued';
          task.updatedAt = now();
          addLog(task, `工作站 ${extra.name} 已被清理，任务回到队列`);
          broadcastTask(task);
        }
        removed.push({ id: extra.id, name: extra.name });
      }
    }
    if (removed.length) {
      const removedIds = new Set(removed.map((item) => item.id));
      db.nodes = db.nodes.filter((node) => !removedIds.has(node.id));
      saveDb();
      broadcast({ type: 'nodes', nodes: db.nodes.map(publicNode) });
    }
    return sendJson(res, 200, { removed, nodes: db.nodes.map(publicNode) });
  }
  const nodePrivacyMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/privacy$/);
  if (nodePrivacyMatch && req.method === 'POST') {
    const node = getNode(decodeURIComponent(nodePrivacyMatch[1]));
    if (!node) return sendJson(res, 404, { error: '工作站不存在' });
    if (user.role !== 'admin' && node.ownerId !== user.id) {
      return sendJson(res, 403, { error: '只有工作站创建人或管理员能修改私有化设置' });
    }
    const body = await readJson(req, 8 * 1024);
    if (body.private === false) {
      node.private = false;
    } else {
      const ownerId = String(body.ownerId || node.ownerId || user.id).trim();
      const owner = db.users.find((entry) => entry.id === ownerId);
      if (!owner) return sendJson(res, 400, { error: '创建人账号不存在' });
      if (user.role !== 'admin' && ownerId !== user.id) {
        return sendJson(res, 403, { error: '只有管理员能指定其他创建人' });
      }
      node.private = true;
      node.ownerId = ownerId;
    }
    saveDb();
    broadcast({ type: 'nodes', nodes: db.nodes.map(publicNode) });
    return sendJson(res, 200, { node: publicNode(node) });
  }

  const nodeFsMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/fs$/);
  if (nodeFsMatch && req.method === 'POST') {
    const node = getNode(decodeURIComponent(nodeFsMatch[1]));
    if (!node) return sendJson(res, 404, { error: '工作站不存在' });
    if (node.private && node.ownerId && node.ownerId !== user.id) {
      return sendJson(res, 403, {
        error: '这台工作站已私有化，只有创建人能浏览它的文件夹',
      });
    }
    if (!agents.has(node.id)) return sendJson(res, 409, { error: '这台机器不在线，无法浏览它的文件夹' });
    const body = await readJson(req, 8 * 1024);
    const requestId = id('fs');
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        fsRequests.delete(requestId);
        resolve({ error: '机器没有及时回应，请稍后再试' });
      }, 6000);
      fsRequests.set(requestId, {
        resolve: (payload) => {
          clearTimeout(timer);
          fsRequests.delete(requestId);
          resolve(payload);
        },
      });
      const sent = sendToAgent(node, {
        type: 'fs.list',
        requestId,
        path: safeText(body.path || '', 300),
      });
      console.log('[fs] ->', node.id, requestId, 'sent=' + sent);
      if (!sent) {
        clearTimeout(timer);
        fsRequests.delete(requestId);
        resolve({ error: '这台机器的连接已断开' });
      }
    });
    if (result.error) return sendJson(res, 200, { ok: false, error: result.error });
    return sendJson(res, 200, { ok: true, ...result });
  }
  const nodeMkdirMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/mkdir$/);
  if (nodeMkdirMatch && req.method === 'POST') {
    const node = getNode(decodeURIComponent(nodeMkdirMatch[1]));
    if (!node) return sendJson(res, 404, { error: '工作站不存在' });
    if (node.private && node.ownerId && node.ownerId !== user.id) {
      return sendJson(res, 403, {
        error: '这台工作站已私有化，只有创建人能新建文件夹',
      });
    }
    if (!agents.has(node.id)) return sendJson(res, 409, { error: '这台机器不在线，无法新建文件夹' });
    const versionMatch = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec(node.agentVersion || '');
    const supportsMkdir =
      versionMatch &&
      (Number(versionMatch[1]) > 0 ||
        Number(versionMatch[2]) > 6 ||
        (Number(versionMatch[2]) === 6 && Number(versionMatch[3]) >= 0));
    if (!supportsMkdir) {
      return sendJson(res, 400, {
        error: '这台工作站的桥接低于 0.6.0，先更新 dsh-bridge.js 再新建文件夹',
      });
    }
    const body = await readJson(req, 8 * 1024);
    const requestId = id('fs');
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        fsRequests.delete(requestId);
        resolve({ error: '机器没有及时回应，请稍后再试' });
      }, 8000);
      fsRequests.set(requestId, {
        resolve: (payload) => {
          clearTimeout(timer);
          fsRequests.delete(requestId);
          resolve(payload);
        },
      });
      const sent = sendToAgent(node, {
        type: 'fs.mkdir',
        requestId,
        path: safeText(body.path || '', 300),
        name: safeText(body.name || '', 100),
      });
      if (!sent) {
        clearTimeout(timer);
        fsRequests.delete(requestId);
        resolve({ error: '这台机器的连接已断开' });
      }
    });
    if (result.error) return sendJson(res, 200, { ok: false, error: result.error });
    return sendJson(res, 200, { ok: true, path: result.path || '' });
  }

  const nodeReconnectMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/reconnect$/);
  if (nodeReconnectMatch && req.method === 'POST') {
    const node = getNode(decodeURIComponent(nodeReconnectMatch[1]));
    if (!node) return sendJson(res, 404, { error: '工作站不存在' });
    if (!agents.has(node.id)) {
      return sendJson(res, 200, {
        ok: false,
        online: false,
        hint: '这台机器的桥接进程已经退出了，平台连不到它。需要在机器上重新启动桥接（或装一次自愈脚本，之后掉线会自动重连）。',
      });
    }
    sendToAgent(node, { type: 'agent.reconnect' });
    return sendJson(res, 200, { ok: true, online: true });
  }
  const taskResummaryMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/resummary$/);
  if (taskResummaryMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskResummaryMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    if (user.role !== 'admin' && task.createdBy !== user.id) {
      return sendJson(res, 403, { error: '只有创建者或管理员可以重新生成总结' });
    }
    const node = task.assigneeType === 'node' ? getNode(task.assigneeId) : null;
    const summary = await generateRoundSummary(task, node);
    if (!summary) return sendJson(res, 502, { error: '总结生成失败' });
    task.roundSummary = summary;
    const message = addArtifactMessage(task, node);
    if (message) {
      message.text = roundText(task, (message.artifactIds || []).length, summary);
      saveDb();
      broadcast({ type: 'message', message: publicMessage(message) });
    } else {
      saveDb();
    }
    broadcastTask(task);
    return sendJson(res, 200, { summary });
  }
  const taskDraftMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/draft-description$/);
  if (taskDraftMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskDraftMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    if (!DASHSCOPE_KEY) return sendJson(res, 503, { error: '服务端没有配置 AI 密钥' });
    const project = getProjectByRoom(task.roomId);
    const recent = db.messages
      .filter((message) => message.roomId === task.roomId)
      .slice(-16)
      .map((message) => `${message.senderName || ''}: ${String(message.text || '').slice(0, 200)}`)
      .join('\n');
    const prompt = [
      '你是项目助理。请为下面这个任务起草一段可执行的任务描述。',
      '要求：中文，分点写清楚要做什么、交付什么、什么算完成；只输出描述正文，不要标题、不要客套、不要代码块；300 字以内。',
      `项目：${project ? project.name : ''}`,
      `任务标题：${task.title}`,
      task.description ? `已有描述（可在其基础上补全）：${String(task.description).slice(0, 500)}` : '',
      recent ? `最近的对话：\n${recent}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${DASHSCOPE_KEY}`,
        },
        body: JSON.stringify({
          model: process.env.CF_SUGGEST_MODEL || 'qwen-plus',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.4,
        }),
      });
      if (!response.ok) {
        const text = await response.text();
        return sendJson(res, 502, { error: `AI 服务返回 ${response.status}：${text.slice(0, 120)}` });
      }
      const data = await response.json();
      const content = String(
        (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
      ).trim();
      if (!content) return sendJson(res, 502, { error: 'AI 没有返回内容' });
      return sendJson(res, 200, { description: content.slice(0, 4000) });
    } catch (error) {
      return sendJson(res, 502, { error: `AI 请求失败：${error.message}` });
    }
  }
  const taskSuggestMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/suggest-fields$/);
  if (taskSuggestMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskSuggestMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const project = getProjectByRoom(task.roomId);
    const fields = project && Array.isArray(project.customFields) ? project.customFields : [];
    if (!fields.length) return sendJson(res, 400, { error: '这个项目还没有定义字段' });
    if (!DASHSCOPE_KEY) return sendJson(res, 503, { error: '服务端没有配置 AI 密钥' });
    const recent = db.messages
      .filter((message) => message.roomId === task.roomId)
      .slice(-20)
      .map((message) => `${message.senderName || ''}: ${String(message.text || '').slice(0, 200)}`)
      .join('\n');
    const prompt = [
      '你是项目助理。请根据任务信息，为每个字段给出简洁、具体、可直接使用的值（每个不超过 40 字，中文）。',
      '只输出一个 JSON 对象，键是字段名，值是字符串，不要输出解释或代码块。',
      `字段：${fields.map((field) => field.name).join('、')}`,
      `任务标题：${task.title}`,
      `任务描述：${String(task.description || '').slice(0, 500)}`,
      recent ? `最近的对话：\n${recent}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${DASHSCOPE_KEY}`,
        },
        body: JSON.stringify({
          model: process.env.CF_SUGGEST_MODEL || 'qwen-plus',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.3,
        }),
      });
      if (!response.ok) {
        const text = await response.text();
        return sendJson(res, 502, { error: `AI 服务返回 ${response.status}：${text.slice(0, 120)}` });
      }
      const data = await response.json();
      const content = String(
        (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
      );
      const start = content.indexOf('{');
      const end = content.lastIndexOf('}');
      if (start < 0 || end <= start) return sendJson(res, 502, { error: 'AI 返回格式无法解析' });
      let parsed;
      try {
        parsed = JSON.parse(content.slice(start, end + 1));
      } catch (_) {
        return sendJson(res, 502, { error: 'AI 返回不是合法 JSON' });
      }
      const values = {};
      for (const field of fields) {
        const value = parsed[field.name];
        if (typeof value === 'string' && value.trim()) values[field.id] = value.trim().slice(0, 200);
      }
      if (!Object.keys(values).length) return sendJson(res, 502, { error: 'AI 没有给出可用内容' });
      return sendJson(res, 200, { fields: values });
    } catch (error) {
      return sendJson(res, 502, { error: `AI 请求失败：${error.message}` });
    }
  }
  const taskReassignMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/reassign$/);
  if (taskReassignMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskReassignMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    if (user.role !== 'admin' && task.createdBy !== user.id) {
      return sendJson(res, 403, { error: '只有创建者或管理员可以转分配' });
    }
    if (!['queued', 'assigned', 'running'].includes(task.status)) {
      return sendJson(res, 400, { error: '只有排队中、已分配或执行中的任务可以转分配' });
    }
    const body = await readJson(req, 64 * 1024);
    const kind = body.assigneeType === 'human' ? 'human' : 'node';
    const project = getProjectByRoom(task.roomId);

    if (kind === 'human') {
      const human = db.users.find((item) => item.id === String(body.assigneeId || ''));
      if (!human) return sendJson(res, 400, { error: '指定成员不存在' });
      const inProject =
        project && (project.members || []).some((member) => member.id === human.id);
      if (!inProject && user.role !== 'admin') {
        return sendJson(res, 400, { error: '这个人不在项目里' });
      }
      if (task.assigneeType === 'node') freeNode(getNode(task.assigneeId));
      task.assigneeType = 'human';
      task.assigneeId = human.id;
      task.assigneeName = human.name;
      task.targetNodeId = null;
      task.status = 'assigned';
      task.updatedAt = now();
      addLog(task, `转分配给 ${human.name}`);
      addMessage(task.roomId, 'system', 'system', `任务「${task.title}」已转分配给 ${human.name}。`, task.id);
      if (human.id !== user.id) {
        notifyUser(human.id, {
          type: 'assigned',
          title: task.title,
          text: `任务「${task.title}」已转分配给你。`,
          taskId: task.id,
          roomId: task.roomId,
        });
      }
      saveDb();
      broadcastTask(task);
      return sendJson(res, 200, { task: publicTask(task) });
    }

    const node = getNode(String(body.assigneeId || ''));
    if (!node) return sendJson(res, 400, { error: '指定工作站不存在' });
    if (node.status !== 'online') return sendJson(res, 400, { error: '这个工作站当前离线，不能接任务' });
    if (task.assigneeType === 'node' && task.assigneeId && task.assigneeId !== node.id) {
      const oldNode = getNode(task.assigneeId);
      if (oldNode) {
        sendToAgent(oldNode, { type: 'task.cancel', taskId: task.id });
        freeNode(oldNode);
      }
    }
    task.assigneeType = null;
    task.assigneeId = null;
    task.assigneeName = '';
    task.targetNodeId = node.id;
    task.status = 'queued';
    task.updatedAt = now();
    addLog(task, `转分配给工作站 ${node.name}`);
    addMessage(task.roomId, 'system', 'system', `任务「${task.title}」已转分配给工作站「${node.name}」。`, task.id);
    saveDb();
    broadcastTask(task);
    tryDispatch(task);
    return sendJson(res, 200, { task: publicTask(task) });
  }
  const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskMatch) {
    const task = getTask(decodeURIComponent(taskMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    if (req.method === 'GET') return sendJson(res, 200, { task: publicTask(task) });
    if (req.method === 'PATCH') {
      if (user.role !== 'admin' && task.createdBy !== user.id && task.assigneeId !== user.id) {
        return sendJson(res, 403, { error: '无权修改此任务' });
      }
      const body = await readJson(req);
      updateTask(task, body, user);
      return sendJson(res, 200, { task: publicTask(task) });
    }
  }

  const taskCommentsMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/comments$/);
  if (taskCommentsMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskCommentsMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const body = await readJson(req);
    const comment = addTaskComment(task, user, body.text);
    return sendJson(res, 200, { task: publicTask(task), comment });
  }

  const taskSubtasksMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/subtasks$/);
  if (taskSubtasksMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskSubtasksMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const body = await readJson(req);
    const subtask = addTaskSubtask(task, user, body.title);
    return sendJson(res, 200, { task: publicTask(task), subtask });
  }

  const taskSubtaskMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/subtasks\/([^/]+)$/);
  if (taskSubtaskMatch) {
    const task = getTask(decodeURIComponent(taskSubtaskMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const subtaskId = decodeURIComponent(taskSubtaskMatch[2]);
    if (req.method === 'PATCH') {
      const body = await readJson(req);
      updateTaskSubtask(task, user, subtaskId, body);
      return sendJson(res, 200, { task: publicTask(task) });
    }
    if (req.method === 'DELETE') {
      removeTaskSubtask(task, user, subtaskId);
      return sendJson(res, 200, { task: publicTask(task) });
    }
  }

  const taskTagsMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/tags$/);
  if (taskTagsMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskTagsMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const body = await readJson(req);
    const tag = addTaskTag(task, user, body.tag);
    return sendJson(res, 200, { task: publicTask(task), tag });
  }

  const taskTagMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/tags\/([^/]+)$/);
  if (taskTagMatch && req.method === 'DELETE') {
    const task = getTask(decodeURIComponent(taskTagMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    removeTaskTag(task, user, decodeURIComponent(taskTagMatch[2]));
    return sendJson(res, 200, { task: publicTask(task) });
  }

  const taskWatchMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/watch$/);
  if (taskWatchMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskWatchMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const watching = toggleTaskWatch(task, user);
    return sendJson(res, 200, { task: publicTask(task), watching });
  }

  const taskMilestoneMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/milestone$/);
  if (taskMilestoneMatch && req.method === 'PATCH') {
    const task = getTask(decodeURIComponent(taskMilestoneMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const project = getProjectByRoom(task.roomId);
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    const body = await readJson(req);
    const milestoneId = String(body.milestoneId || '');
    if (milestoneId) {
      const milestone = (project.milestones || []).find((entry) => entry.id === milestoneId);
      if (!milestone) return sendJson(res, 404, { error: '里程碑不存在' });
      task.milestoneId = milestone.id;
      addLog(task, `${user.name} 关联里程碑：${milestone.name}`);
    } else {
      task.milestoneId = null;
      addLog(task, `${user.name} 取消里程碑关联`);
    }
    saveDb();
    broadcastTask(task);
    return sendJson(res, 200, { task: publicTask(task) });
  }

  const taskCustomFieldsMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/custom-fields$/);
  if (taskCustomFieldsMatch && req.method === 'PATCH') {
    const task = getTask(decodeURIComponent(taskCustomFieldsMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const project = getProjectByRoom(task.roomId);
    if (!project) return sendJson(res, 404, { error: '项目不存在' });
    const body = await readJson(req);
    if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) {
      return sendJson(res, 400, { error: '字段值格式不正确' });
    }
    const fields = Array.isArray(project.customFields) ? project.customFields : [];
    task.customFields = task.customFields && typeof task.customFields === 'object' ? task.customFields : {};
    for (const field of fields) {
      if (!Object.prototype.hasOwnProperty.call(body.values, field.id)) continue;
      const value = safeText(body.values[field.id], 200).trim();
      if (value) task.customFields[field.id] = value;
      else delete task.customFields[field.id];
    }
    addLog(task, `${user.name} 更新项目字段`);
    saveDb();
    broadcastTask(task);
    return sendJson(res, 200, { task: publicTask(task) });
  }

  const taskDependenciesMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/dependencies$/);
  if (taskDependenciesMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskDependenciesMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const body = await readJson(req);
    const blocker = getTask(String(body.blockerId || ''));
    if (!blocker) return sendJson(res, 404, { error: '前置任务不存在' });
    if (blocker.id === task.id) return sendJson(res, 400, { error: '任务不能依赖自己' });
    if (blocker.roomId !== task.roomId) return sendJson(res, 400, { error: '只能依赖同一个项目里的任务' });
    task.blockedBy = task.blockedBy || [];
    if (task.blockedBy.includes(blocker.id)) return sendJson(res, 400, { error: '这个依赖已经存在' });
    if (dependencyWouldCycle(task, blocker.id)) return sendJson(res, 400, { error: '会形成循环依赖' });
    task.blockedBy.push(blocker.id);
    addLog(task, `${user.name} 添加前置任务：${blocker.title}`);
    saveDb();
    broadcastTask(task);
    dispatchQueued();
    return sendJson(res, 200, { task: publicTask(task) });
  }

  const taskDependencyMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/dependencies\/([^/]+)$/);
  if (taskDependencyMatch && req.method === 'DELETE') {
    const task = getTask(decodeURIComponent(taskDependencyMatch[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const blockerId = decodeURIComponent(taskDependencyMatch[2]);
    const before = (task.blockedBy || []).length;
    task.blockedBy = (task.blockedBy || []).filter((idValue) => idValue !== blockerId);
    if (task.blockedBy.length === before) return sendJson(res, 404, { error: '依赖不存在' });
    addLog(task, `${user.name} 移除前置任务`);
    saveDb();
    broadcastTask(task);
    dispatchQueued();
    return sendJson(res, 200, { task: publicTask(task) });
  }

  const taskDelete = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskDelete && req.method === 'DELETE') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const doomed = getTask(decodeURIComponent(taskDelete[1]));
    if (!doomed) return sendJson(res, 404, { error: '任务不存在' });
    const doomedProject = getProjectByRoom(doomed.roomId);
    if (!canAccessRoom(user, doomed.roomId)) return sendJson(res, 403, { error: '无权访问此项目' });
    const allowed =
      user.role === 'admin' ||
      doomed.createdBy === user.id ||
      (doomedProject && doomedProject.createdBy === user.id);
    if (!allowed) {
      return sendJson(res, 403, { error: '只有任务创建者或项目创建者可以删除任务' });
    }
    if (['assigned', 'running'].includes(doomed.status)) {
      const runningNode = doomed.assigneeType === 'node' ? getNode(doomed.assigneeId) : null;
      if (runningNode) {
        sendToAgent(runningNode, { type: 'task.cancel', taskId: doomed.id });
        doomed.status = 'cancelled';
        freeNode(runningNode);
      }
    }
    const artifactIds = (db.artifacts || []).filter((item) => item.taskId === doomed.id);
    for (const artifact of artifactIds) {
      try {
        const full = path.join(DATA_DIR, artifact.file);
        if (full.startsWith(UPLOAD_DIR) && fs.existsSync(full)) fs.unlinkSync(full);
      } catch (_) {}
    }
    db.artifacts = (db.artifacts || []).filter((item) => item.taskId !== doomed.id);
    db.tasks = db.tasks.filter((item) => item.id !== doomed.id);
    for (const item of db.messages) {
      if (item.taskId === doomed.id) item.taskId = null;
    }
    saveDb();
    broadcast({ type: 'task.deleted', taskId: doomed.id });
    return sendJson(res, 200, { ok: true });
  }
  const taskContinue = pathname.match(/^\/api\/tasks\/([^/]+)\/continue$/);
  if (taskContinue && req.method === 'POST') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const source = getTask(decodeURIComponent(taskContinue[1]));
    if (!source) return sendJson(res, 404, { error: '任务不存在' });
    if (!canAccessRoom(user, source.roomId)) return sendJson(res, 403, { error: '无权访问此项目' });
    const next = maybeAutoContinue(source);
    if (!next) {
      return sendJson(res, 200, { ok: false, error: '这条任务没法自动续跑（可能不在待验收状态，或自动推进已暂停）' });
    }
    return sendJson(res, 200, { ok: true, task: publicTask(next) });
  }
  // 打回重做：验收不通过，带着意见回到队列
  const taskReject = pathname.match(/^\/api\/tasks\/([^/]+)\/reject$/);
  if (taskReject && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskReject[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const body = await readJson(req, 16 * 1024).catch(() => ({}));
    const reason = safeText(body.reason || '', 500);
    task.rejectCount = (task.rejectCount || 0) + 1;
    task.description = `${task.description || ''}\n\n打回意见（${user.name}）：${reason || '不通过，请重做'}`.slice(
      0,
      20000
    );
    task.status = 'queued';
    task.progress = 0;
    task.assigneeType = null;
    task.assigneeId = null;
    task.assigneeName = '';
    task.summary = '';
    task.updatedAt = now();
    addLog(task, `${user.name} 打回重做：${reason || '不通过'}`);
    saveDb();
    broadcastTask(task);
    tryDispatch(task);
    return sendJson(res, 200, { task: publicTask(task) });
  }

  const taskAction = pathname.match(/^\/api\/tasks\/([^/]+)\/(cancel|retry|complete)$/);
  if (taskAction && req.method === 'POST') {
    const task = getTask(decodeURIComponent(taskAction[1]));
    if (!task || !canAccessRoom(user, task.roomId)) return sendJson(res, 404, { error: '任务不存在' });
    const action = taskAction[2];
    if (action === 'complete') {
      updateTask(task, { status: 'done' }, user);
      unlockDependents(task, user);
    } else if (action === 'cancel') {
      updateTask(task, { status: 'cancelled' }, user);
    } else if (action === 'retry') {
      if (task.assigneeType === 'node') freeNode(getNode(task.assigneeId));
      task.status = 'queued';
      task.assigneeType = null;
      task.assigneeId = null;
      task.assigneeName = '';
      task.progress = 0;
      task.attempts = 0;
      addLog(task, `${user.name} 重试任务`);
      saveDb();
      broadcastTask(task);
      tryDispatch(task);
    }
    return sendJson(res, 200, { task: publicTask(task) });
  }

  // 通用成果预览：把任务产物整理成“人类能看”的结构（摘要 + 图片 + 表格 + 文件）
  const previewMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/preview$/);
  if (previewMatch && req.method === 'GET') {
    const task = getTask(decodeURIComponent(previewMatch[1]));
    if (!task) return sendJson(res, 404, { error: '任务不存在' });
    if (!canAccessRoom(user, task.roomId)) return sendJson(res, 403, { error: '无权查看' });
    const records = (task.artifacts || [])
      .map((artifactId) => db.artifacts.find((item) => item.id === artifactId))
      .filter(Boolean);
    const images = records
      .filter((item) => String(item.mime || '').startsWith('image/'))
      .map((item) => ({ name: item.name, url: `/api/artifacts/${item.id}` }));
    const tables = [];
    const files = [];
    for (const item of records) {
      const full = path.join(DATA_DIR, item.file);
      if (!full.startsWith(UPLOAD_DIR) || !fs.existsSync(full)) continue;
      if (/\.csv$/i.test(item.name) && tables.length < 4) {
        try {
          const stat = fs.statSync(full);
          if (stat.size <= 8 * 1024 * 1024) {
            const raw = fs.readFileSync(full, 'utf8');
            const lines = raw.split(/\r?\n/).filter((line) => line.trim());
            const parseLine = (line) => {
              const out = [];
              let cur = '';
              let quoted = false;
              for (let i = 0; i < line.length; i += 1) {
                const ch = line[i];
                if (ch === '"') {
                  if (quoted && line[i + 1] === '"') {
                    cur += '"';
                    i += 1;
                  } else quoted = !quoted;
                } else if (ch === ',' && !quoted) {
                  out.push(cur);
                  cur = '';
                } else cur += ch;
              }
              out.push(cur);
              return out.map((cell) => cell.trim());
            };
            const header = parseLine(lines[0] || '');
            const rows = lines.slice(1, 201).map(parseLine);
            tables.push({
              name: item.name,
              url: `/api/artifacts/${item.id}`,
              total: Math.max(0, lines.length - 1),
              header,
              rows,
            });
            continue;
          }
        } catch (_) {}
      }
      files.push({
        name: item.name,
        size: item.size,
        mime: item.mime,
        url: `/api/artifacts/${item.id}?download=1`,
      });
    }
    return sendJson(res, 200, {
      task: publicTask(task),
      summary: String(task.summary || ''),
      images,
      tables,
      files,
    });
  }

  const artifactMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/artifacts$/);
  if (artifactMatch && req.method === 'POST') {
    const task = getTask(decodeURIComponent(artifactMatch[1]));
    if (!task) return sendJson(res, 404, { error: '任务不存在' });
    const node = nodeFromRequest(req);
    if (!node && !user) return sendJson(res, 401, { error: '需要登录或节点令牌' });
    if (!node && user && !canAccessRoom(user, task.roomId)) {
      return sendJson(res, 403, { error: '无权访问此项目' });
    }
    if (node && task.assigneeType === 'node' && task.assigneeId !== node.id) {
      return sendJson(res, 403, { error: '该任务不属于此节点' });
    }
    if (!node && user && user.role !== 'admin' && task.createdBy !== user.id && task.assigneeId !== user.id) {
      return sendJson(res, 403, { error: '无权向此任务上传成果' });
    }
    const fileName = safeFileName(query.get('name') || 'artifact.bin');
    const raw = await readBody(req, 100 * 1024 * 1024);
    if (!raw.length) return sendJson(res, 400, { error: '空文件' });
    // 同名成果就地更新，避免阶段上传把同一个文件重复记成一堆
    const existingId = (task.artifacts || []).find((artifactId) => {
      const item = db.artifacts.find((entry) => entry.id === artifactId);
      return item && item.name === fileName;
    });
    if (existingId) {
      const existing = db.artifacts.find((entry) => entry.id === existingId);
      const oldFull = existing ? path.join(DATA_DIR, existing.file) : '';
      if (oldFull && oldFull.startsWith(UPLOAD_DIR) && fs.existsSync(oldFull)) {
        try {
          fs.unlinkSync(oldFull);
        } catch (_) {}
      }
      const dirEx = path.join(UPLOAD_DIR, task.id);
      fs.mkdirSync(dirEx, { recursive: true });
      const storedEx = path.join(dirEx, `${existingId}-${fileName}`);
      fs.writeFileSync(storedEx, raw);
      if (existing) {
        existing.size = raw.length;
        existing.file = path.relative(DATA_DIR, storedEx).replace(/\\/g, '/');
        existing.updatedAt = now();
      }
      addLog(task, `更新成果：${fileName} (${formatBytes(raw.length)})`);
      saveDb();
      broadcastTask(task);
      return sendJson(res, 200, { artifact: existing ? publicArtifact(existing) : null });
    }
    const artifactId = id('art');
    const dir = path.join(UPLOAD_DIR, task.id);
    fs.mkdirSync(dir, { recursive: true });
    const stored = path.join(dir, `${artifactId}-${fileName}`);
    fs.writeFileSync(stored, raw);
    const artifact = {
      id: artifactId,
      taskId: task.id,
      name: fileName,
      mime: guessMime(fileName),
      size: raw.length,
      file: path.relative(DATA_DIR, stored).replace(/\\/g, '/'),
      createdAt: now(),
    };
    db.artifacts.push(artifact);
    task.artifacts = task.artifacts || [];
    task.artifacts.push(artifact.id);
    addLog(task, `上传成果：${fileName} (${formatBytes(raw.length)})`);
    saveDb();
    broadcastTask(task);
    return sendJson(res, 200, { artifact: publicArtifact(artifact) });
  }

  const attachmentPreviewPost = pathname.match(/^\/api\/attachments\/([^/]+)\/preview$/);
  if (attachmentPreviewPost && req.method === 'POST') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const attachment = db.attachments.find(
      (entry) => entry.id === decodeURIComponent(attachmentPreviewPost[1])
    );
    if (!attachment) return sendJson(res, 404, { error: '附件不存在' });
    if (!canAccessRoom(user, attachment.roomId)) {
      return sendJson(res, 403, { error: '无权访问此项目' });
    }
    if (!String(attachment.mime || '').startsWith('video/')) {
      return sendJson(res, 400, { error: '只有视频需要生成播放版' });
    }
    const preview = await ensureVideoPreview(attachment);
    return sendJson(res, 200, {
      preview: Boolean(preview),
      previewFile: attachment.previewFile || '',
    });
  }

  const attachmentGet = pathname.match(/^\/api\/attachments\/([^/]+)$/);
  if (attachmentGet && (req.method === 'GET' || req.method === 'HEAD')) {
    const attachment = db.attachments.find(
      (entry) => entry.id === decodeURIComponent(attachmentGet[1])
    );
    if (!attachment) return sendJson(res, 404, { error: '附件不存在' });
    const node = user ? null : nodeFromRequest(req);
    if (!user && !node) return sendJson(res, 401, { error: '请先登录' });
    if (user && !canAccessRoom(user, attachment.roomId)) {
      return sendJson(res, 403, { error: '无权访问此项目' });
    }
    if (node) {
      const nodeRoom = getRoom(attachment.roomId);
      const nodeProject = getProjectByRoom(attachment.roomId);
      const allowed =
        (nodeRoom && nodeRoom.chatNodeId === node.id) ||
        (nodeProject && nodeProject.ownerNodeId === node.id) ||
        [...chatRequests.values()].some(
          (request) => request.nodeId === node.id && request.roomId === attachment.roomId
        ) ||
        db.tasks.some(
          (task) =>
            task.assigneeId === node.id &&
            (task.inputAttachments || []).includes(attachment.id)
        );
      if (!allowed) return sendJson(res, 403, { error: '该附件不属于此节点或此节点不是项目主理人' });
    }
    const download = query.get('download') === '1';
    const previewRel = !download && attachment.previewFile ? attachment.previewFile : '';
    // 云端副本已删除、改由工作区取文件的附件
    if (!previewRel && !attachment.file && attachment.storedPath) {
      return streamAttachmentFromWorkspace(res, attachment, getRoom(attachment.roomId));
    }
    const full = path.join(DATA_DIR, previewRel || attachment.file || '');
    if (!full.startsWith(UPLOAD_DIR)) return sendJson(res, 403, { error: '非法路径' });
    if (!fs.existsSync(full) && attachment.storedPath) {
      return streamAttachmentFromWorkspace(res, attachment, getRoom(attachment.roomId));
    }
    if (!fs.existsSync(full)) return sendJson(res, 404, { error: '文件已丢失' });
    const stat = fs.statSync(full);
    return sendFileRange(req, res, full, {
      mime: previewRel ? 'video/mp4' : attachment.mime || guessMime(attachment.name),
      name: attachment.name,
      download,
      stat,
    });
  }

  const attachmentStoreMatch = pathname.match(/^\/api\/attachments\/([^/]+)\/store$/);
  if (attachmentStoreMatch && req.method === 'POST') {
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const attachment = db.attachments.find(
      (entry) => entry.id === decodeURIComponent(attachmentStoreMatch[1])
    );
    if (!attachment) return sendJson(res, 404, { error: '附件不存在' });
    if (!canAccessRoom(user, attachment.roomId)) {
      return sendJson(res, 403, { error: '无权访问此项目' });
    }
    const project = getProjectByRoom(attachment.roomId);
    const room = getRoom(attachment.roomId);
    if (!project || !room) return sendJson(res, 400, { error: '只有项目文件可以存入工作区' });
    const owner = room.chatNodeId ? getNode(room.chatNodeId) : null;
    if (!owner || !owner.bridge) return sendJson(res, 400, { error: '项目还没有主理人' });
    if (!agents.has(owner.id)) return sendJson(res, 409, { error: '主理人离线，无法写入工作区' });
    const versionMatch = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec(owner.agentVersion || '');
    const supported =
      versionMatch &&
      (Number(versionMatch[1]) > 0 ||
        Number(versionMatch[2]) > 7 ||
        (Number(versionMatch[2]) === 7 && Number(versionMatch[3]) >= 0));
    if (!supported) {
      return sendJson(res, 400, {
        error: '主理人的桥接低于 0.7.0，先更新 dsh-bridge.js 才能存入工作区',
      });
    }
    const workspace = String(
      project.workspace || `${owner.workspacesRoot || ''}\\${room.id}`
    ).replace(/[\\/]+$/, '');
    if (!workspace) return sendJson(res, 400, { error: '项目没有工作区' });
    const separator = workspace.includes('\\') ? '\\' : '/';
    const target = `${workspace}${separator}${safeFileName(attachment.name)}`;
    const requestId = id('fs');
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        fsRequests.delete(requestId);
        resolve({ error: '主理人没有及时回应' });
      }, 30000);
      fsRequests.set(requestId, {
        resolve: (payload) => {
          clearTimeout(timer);
          fsRequests.delete(requestId);
          resolve(payload);
        },
      });
      const sent = sendToAgent(owner, {
        type: 'file.store',
        requestId,
        url: `${requestBase(req)}/api/attachments/${attachment.id}`,
        path: target,
      });
      if (!sent) {
        clearTimeout(timer);
        fsRequests.delete(requestId);
        resolve({ error: '主理人的连接已断开' });
      }
    });
    if (result.error) return sendJson(res, 200, { ok: false, error: result.error });
    return sendJson(res, 200, { ok: true, path: result.path || target });
  }

  const artifactGet = pathname.match(/^\/api\/artifacts\/([^/]+)$/);
  if (artifactGet && (req.method === 'GET' || req.method === 'HEAD')) {
    const artifact = db.artifacts.find((a) => a.id === decodeURIComponent(artifactGet[1]));
    if (!artifact) return sendJson(res, 404, { error: '成果不存在' });
    const artifactTask = getTask(artifact.taskId);
    if (!artifactTask || !canAccessRoom(user, artifactTask.roomId)) {
      return sendJson(res, 404, { error: '成果不存在' });
    }
    const full = path.join(DATA_DIR, artifact.file);
    if (!full.startsWith(UPLOAD_DIR)) return sendJson(res, 403, { error: '非法路径' });
    if (!fs.existsSync(full)) return sendJson(res, 404, { error: '文件已丢失' });
    const stat = fs.statSync(full);
    const download = query.get('download') === '1';
    return sendFileRange(req, res, full, {
      mime: artifact.mime || guessMime(artifact.name),
      name: artifact.name,
      download,
      stat,
    });
  }

  if (pathname === '/api/nodes' && req.method === 'GET') {
    return sendJson(res, 200, { nodes: db.nodes.map(publicNode) });
  }

  const nodeMatch = pathname.match(/^\/api\/nodes\/([^/]+)$/);
  if (nodeMatch) {
    const node = getNode(decodeURIComponent(nodeMatch[1]));
    if (!node) return sendJson(res, 404, { error: '节点不存在' });
    if (req.method === 'GET') return sendJson(res, 200, { node: publicNode(node) });
    if (req.method === 'PATCH') {
      if (user.role !== 'admin') return sendJson(res, 403, { error: '仅管理员可修改节点' });
      const body = await readJson(req);
      if (body.name) {
        node.name = safeText(body.name, 60);
        node.nameCustomized = true;
      }
      if (Array.isArray(body.capabilities)) {
        node.capabilities = body.capabilities.map((c) => safeText(c, 40)).filter(Boolean).slice(0, 20);
        node.capabilitiesCustomized = true;
      }
      if (body.permissionMode && ['workspace-write', 'danger-full-access'].includes(body.permissionMode)) {
        const versionMatch = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec(node.agentVersion || '');
        const supported =
          versionMatch &&
          (Number(versionMatch[1]) > 0 ||
            Number(versionMatch[2]) > 3 ||
            (Number(versionMatch[2]) === 3 && Number(versionMatch[3]) >= 3));
        if (!supported) {
          return sendJson(res, 400, {
            error: '这台机器的桥接版本低于 0.3.3，先更新 dsh-bridge.js 再切换权限',
          });
        }
        if (!agents.has(node.id)) {
          return sendJson(res, 400, { error: '工作站离线，先上线再切换权限' });
        }
        node.permissionMode = body.permissionMode;
        sendToAgent(node, { type: 'node.config', permissionMode: node.permissionMode });
      }
      if (body.digitalHuman && typeof body.digitalHuman === 'object') {
        node.digitalHuman = {
          name: safeText(body.digitalHuman.name || node.digitalHuman.name, 24),
          avatar: safeText(body.digitalHuman.avatar || node.digitalHuman.avatar, 4),
          color: body.digitalHuman.color || node.digitalHuman.color,
          persona: safeText(body.digitalHuman.persona || node.digitalHuman.persona, 120),
        };
        node.digitalHumanCustomized = true;
      }
      saveDb();
      broadcastNode(node);
      return sendJson(res, 200, { node: publicNode(node) });
    }
  }

  if (pathname === '/api/users') {
    if (req.method === 'GET') {
      if (user.role !== 'admin') return sendJson(res, 403, { error: '仅管理员可查看' });
      return sendJson(res, 200, { users: db.users.map(publicUser) });
    }
    if (req.method === 'POST') {
      if (user.role !== 'admin') return sendJson(res, 403, { error: '仅管理员可创建成员' });
      const body = await readJson(req);
      const created = createUser(body);
      return sendJson(res, 200, { user: publicUser(created) });
    }
  }

  return sendJson(res, 404, { error: '接口不存在' });
}

/* ------------------------------------------------------------------ */
/* WebSocket                                                           */
/* ------------------------------------------------------------------ */

const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024, perMessageDeflate: false });

wss.on('connection', (ws, req, role) => {
  ws.role = role;
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
    ws.lastPongAt = Date.now();
  });

  if (role === 'app') {
    const user = getSessionUser(req);
    if (!user) {
      ws.close(4001, 'unauthorized');
      return;
    }
    ws.userId = user.id;
    appSockets.add(ws);
    ws.send(JSON.stringify({ type: 'hello', user: publicUser(user) }));
    ws.on('close', () => appSockets.delete(ws));
    ws.on('error', () => appSockets.delete(ws));
    ws.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString());
        if (message.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: message.t }));
      } catch (_) {}
    });
    return;
  }

  // Agent
  const helloTimer = setTimeout(() => {
    if (!ws.nodeId) ws.close(4008, 'register-timeout');
  }, 15000);

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;
    handleAgentMessage(ws, msg);
  });

  ws.on('close', (code, reason) => {
    clearTimeout(helloTimer);
    if (ws.nodeId && agents.get(ws.nodeId) === ws) {
      console.log(
        `[agent] 断开 node=${ws.nodeId} code=${code} reason=${String(reason || '')} silent=${
          Date.now() - (ws.lastPongAt || Date.now())
        }ms`
      );
      agents.delete(ws.nodeId);
      const node = getNode(ws.nodeId);
      if (node) {
        node.status = 'offline';
        node.lastSeen = now();
        const task = node.currentTaskId ? getTask(node.currentTaskId) : null;
        node.currentTaskId = null;
        node.load = 0;
        if (task && ['assigned', 'running'].includes(task.status)) {
          // 断线不等于失败：放回队列，等机器上线自动继续
          task.status = 'queued';
          task.assigneeType = null;
          task.assigneeId = null;
          task.assigneeName = '';
          task.updatedAt = now();
          addLog(task, '工作站离线，任务已放回队列，等它上线自动继续', 'warn');
          task.quickDropCount = (task.quickDropCount || 0) + 1;
          if (task.quickDropCount >= 5) {
            task.status = 'failed';
            task.failStreak = 3;
            addLog(task, '连续多次刚派下去就断线，已停下等人工处理', 'error');
            addDigitalMessage(
              node,
              `这台机器连着掉线 5 次，「${task.title}」先停住；检查网络或桥接后手动重试。`,
              task.id
            );
            broadcastTask(task);
            return;
          }
          addEphemeralMessage(
            task.roomId,
            'connection',
            `${node.digitalHuman.name} 断线了，「${task.title}」先放回队列，上线后自动继续。`
          );
          broadcastTask(task);
          setTimeout(() => dispatchQueued(), 20000);
        }
        const notifiedRooms = new Set();
        for (const [, request] of chatRequests) {
          if (request.nodeId !== ws.nodeId) continue;
          request.resent = false;
          if (!notifiedRooms.has(request.roomId)) {
            notifiedRooms.add(request.roomId);
            addEphemeralMessage(
              request.roomId,
              'connection',
              `${node.digitalHuman.name} 连接断了，这条消息还留着；它重连后会自动补发。`
            );
          }
          broadcast({
            type: 'chat.typing',
            roomId: request.roomId,
            nodeId: ws.nodeId,
            name: node.digitalHuman.name,
            active: false,
          });
        }
        persistChatRequests();
        saveDb();
        broadcastNode(node);
        dispatchQueued();
      }
    }
  });

  ws.on('error', () => {});
});

function handleAgentMessage(ws, msg) {
  if (msg.type === 'register') {
    if (String(msg.joinKey || '') !== JOIN_KEY) {
      ws.close(4003, 'bad-join-key');
      return;
    }
    // 版本闸门：0.9.6 及更早的桥接有重连风暴缺陷，直接拒绝并提示升级
    const agentVer = String(msg.agentVersion || '');
    const verMatch = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec(agentVer);
    if (verMatch) {
      const [major, minor] = [Number(verMatch[1]), Number(verMatch[2])];
      const tooOld = major === 0 && minor < 9;
      const oldish = major === 0 && minor === 9 && Number(verMatch[3]) < 7;
      if (tooOld || oldish) {
        console.log(`[agent] 拒绝过旧桥接 ${agentVer}（node=${msg.nodeId}），需要 0.9.7+`);
        try {
          ws.close(4030, 'bridge-too-old');
        } catch (_) {}
        return;
      }
    }
    // 同一节点已经有一条在线连接时，拒绝新连接（保留稳定的那条）
    const registerNodeId = String(msg.nodeId || '').trim();
    const existingSocket = agents.get(registerNodeId);
    if (existingSocket && existingSocket.readyState === WebSocket.OPEN && existingSocket !== ws) {
      try {
        ws.close(4029, 'duplicate-connection');
      } catch (_) {}
      return;
    }
    const lastRegister = lastRegisterAt.get(registerNodeId) || 0;
    if (Date.now() - lastRegister < 8000) {
      try {
        ws.close(4029, 'register-too-soon');
      } catch (_) {}
      return;
    }
    lastRegisterAt.set(registerNodeId, Date.now());
    // 旧连接不主动踢：如果同一台机器同时跑了两个桥接进程，
    // 互相踢会造成“每 5 秒断一次”的重连风暴。交给心跳超时自然回收。
    const requestedId = String(msg.nodeId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .slice(0, 60);
    let node = requestedId ? getNode(requestedId) : null;
    if (!node) {
      // 同名且离线的老记录直接复用，避免每次重连都新增一台“小模-2”
      const reusable = db.nodes
        .filter(
          (item) =>
            item.name === (safeText(msg.name || '', 60) || item.name) &&
            item.status !== 'online' &&
            !item.currentTaskId
        )
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))[0];
      if (reusable) node = reusable;
    }
    if (!node) {
      const baseId = requestedId || ('node_' + (safeText(msg.name || 'workstation', 40).replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase() || 'ws'));
      let nodeId = baseId;
      let suffix = 1;
      while (getNode(nodeId)) {
        nodeId = `${baseId}-${suffix}`;
        suffix += 1;
      }
      node = {
        id: nodeId,
        name: safeText(msg.name || '工作站', 60) || '工作站',
        capabilities: (msg.capabilities || []).map((c) => safeText(c, 40)).filter(Boolean).slice(0, 20),
        status: 'offline',
        load: 0,
        currentTaskId: null,
        lastSeen: null,
        maxConcurrent: 1,
        agentVersion: safeText(msg.agentVersion || '', 40),
        bridge: msg.bridge === true || (msg.capabilities || []).includes('dsh'),
        tokenHash: '',
        nameCustomized: false,
        digitalHumanCustomized: false,
        capabilitiesCustomized: false,
        digitalHuman: msg.digitalHuman || {
          name: `${safeText(msg.name || '工作', 12)}数字人`,
          avatar: (safeText(msg.name || '工', 1) || '工')[0],
          color: COLOR.sand,
          persona: '工作站数字人',
        },
      };
      db.nodes.push(node);
    }
    if (!node.nameCustomized) node.name = safeText(msg.name || node.name, 60) || node.name;
    if (!node.capabilitiesCustomized) {
      node.capabilities = (msg.capabilities || node.capabilities || [])
        .map((c) => safeText(c, 40))
        .filter(Boolean)
        .slice(0, 20);
    }
    node.maxConcurrent = Math.max(1, Math.min(4, Number(msg.maxConcurrent) || 1));
    node.agentVersion = safeText(msg.agentVersion || node.agentVersion || '', 40);
    node.workspacesRoot = safeText(msg.workspaces || node.workspacesRoot || '', 300);
    node.permissionMode = ['workspace-write', 'danger-full-access'].includes(msg.permissionMode)
      ? msg.permissionMode
      : node.permissionMode || 'workspace-write';
    node.bridge = msg.bridge === true || node.capabilities.includes('dsh');
    if (msg.digitalHuman && typeof msg.digitalHuman === 'object' && !node.digitalHumanCustomized) {
      node.digitalHuman = {
        name: safeText(msg.digitalHuman.name || node.digitalHuman.name, 24) || node.digitalHuman.name,
        avatar: safeText(msg.digitalHuman.avatar || node.digitalHuman.avatar, 4) || node.digitalHuman.avatar,
        color: msg.digitalHuman.color || node.digitalHuman.color || COLOR.sand,
        persona: safeText(msg.digitalHuman.persona || node.digitalHuman.persona, 120),
      };
    }
    // 节点令牌必须长期稳定：每次注册都换新会让正在跑的 DSH 立刻 401
    if (!node.bridgeToken) {
      node.bridgeToken = token(24);
      node.tokenHash = sha256(node.bridgeToken);
    }
    const nodeToken = node.bridgeToken;
    node.status = 'online';
    node.lastSeen = now();
    const wasOnline = agents.has(node.id);
    ws.nodeId = node.id;
    const old = agents.get(node.id);
    if (old && old !== ws) {
      try {
        old.close(4001, 'replaced');
      } catch (_) {}
    }
    agents.set(node.id, ws);
    saveDb();
    ws.send(JSON.stringify({ type: 'registered', nodeId: node.id, token: nodeToken, node: publicNode(node) }));
    broadcastNode(node);
    // 负责人离线期间排队的消息，上线后补投
    flushPendingChats(node);
    // 让机器报一下它现在真正在跑哪个任务，用来纠正平台侧的状态
    // 同一台机器 30 秒内只问一次真实状态，避免重连风暴时被打爆
    const nowTs = Date.now();
    const lastAsked = stateAskedAt.get(node.id) || 0;
    if (nowTs - lastAsked > 30000) {
      stateAskedAt.set(node.id, nowTs);
      sendToAgent(node, { type: 'task.state.request' });
    }

    // 重连后补发未处理的聊天请求，避免桥接重启把排队消息弄丢
    const resentRooms = new Set();
    for (const [, pendingReq] of chatRequests) {
      if (pendingReq.nodeId !== node.id || !pendingReq.payload || pendingReq.resent) continue;
      if (pendingReq.createdAt && Date.now() - Date.parse(pendingReq.createdAt) > 180 * 60 * 1000) continue;
      pendingReq.resent = true;
      sendToAgent(node, pendingReq.payload);
      if (!resentRooms.has(pendingReq.roomId)) {
        resentRooms.add(pendingReq.roomId);
        addEphemeralMessage(
          pendingReq.roomId,
          'connection',
          `${node.digitalHuman.name} 重新连上了，之前排队的消息已补发。`
        );
      }
    }
    if (!wasOnline) {
      addMessage(
        'room_general',
        'system',
        'system',
        `${node.digitalHuman.name} 已上线：${node.name}（${node.capabilities.join(' / ') || '未打标签'}）。`
      );
    }
    dispatchQueued();
    return;
  }

  if (!ws.nodeId) return;
  const node = getNode(ws.nodeId);
  if (!node) return;
  node.lastSeen = now();
  const task = msg.taskId ? getTask(msg.taskId) : null;
  // LLM 隧道回包
  if (msg.type && msg.type.startsWith('http.proxy.')) {
    const tunnel = llmTunnels.get(msg.requestId);
    if (tunnel) {
      if (msg.type === 'http.proxy.head') {
        const retriable = [401, 402, 403].includes(msg.status);
        if (retriable && tunnel.advance && tunnel.advance()) {
          clearTimeout(tunnel.timer);
          llmTunnels.delete(msg.requestId);
          console.log(`[llm] tunnel key#${(tunnel.keyIndex || 0) + 1} rejected ${msg.status}, retrying next key`);
          return;
        }
        const out = {};
        for (const [key, value] of Object.entries(msg.headers || {})) {
          if (['connection', 'keep-alive', 'transfer-encoding', 'content-length'].includes(key)) continue;
          out[key] = value;
        }
        try {
          tunnel.res.writeHead(msg.status || 502, out);
        } catch (_) {}
      } else if (msg.type === 'http.proxy.data') {
        try {
          tunnel.res.write(Buffer.from(msg.data || '', 'base64'));
        } catch (_) {}
      } else if (msg.type === 'http.proxy.end') {
        clearTimeout(tunnel.timer);
        llmTunnels.delete(msg.requestId);
        try {
          tunnel.res.end();
        } catch (_) {}
      } else if (msg.type === 'http.proxy.error') {
        clearTimeout(tunnel.timer);
        llmTunnels.delete(msg.requestId);
        try {
          if (!tunnel.res.headersSent) sendJson(tunnel.res, 502, { error: '隧道上游错误' });
          else tunnel.res.end();
        } catch (_) {}
      }
    }
    return;
  }

  // 目录浏览回包不依赖任务，必须放在任务守卫之前
  if (msg.type === 'file.store.result' || msg.type === 'file.store.error') {
    const pending = fsRequests.get(msg.requestId);
    if (pending) {
      pending.resolve(
        msg.type === 'file.store.error'
          ? { error: safeText(msg.error || '存入工作区失败', 300) }
          : { path: String(msg.path || '') }
      );
    }
    return;
  }

  if (
    msg.type === 'file.read.chunk' ||
    msg.type === 'file.read.result' ||
    msg.type === 'file.read.error'
  ) {
    const pending = fsRequests.get(msg.requestId);
    if (pending) {
      if (msg.type === 'file.read.chunk') {
        pending.resolve({ chunk: Buffer.from(msg.data || '', 'base64') });
      } else if (msg.type === 'file.read.error') {
        pending.resolve({ error: safeText(msg.error || '读取工作区文件失败', 200) });
      } else {
        pending.resolve({});
      }
    }
    return;
  }

  if (msg.type === 'fs.mkdir.result' || msg.type === 'fs.mkdir.error') {
    const pending = fsRequests.get(msg.requestId);
    if (pending) {
      pending.resolve(
        msg.type === 'fs.mkdir.error'
          ? { error: safeText(msg.error || '新建文件夹失败', 200) }
          : { path: String(msg.path || '') }
      );
    }
    return;
  }

  if (msg.type === 'fs.list.result' || msg.type === 'fs.list.error') {
    console.log('[fs] <-', msg.type, msg.requestId, Array.isArray(msg.dirs) ? msg.dirs.length : msg.error);
    const pending = fsRequests.get(msg.requestId);
    if (pending) {
      pending.resolve(
        msg.type === 'fs.list.error'
          ? { error: safeText(msg.error || '读取目录失败', 200) }
          : { path: String(msg.path || ''), parent: msg.parent || '', dirs: Array.isArray(msg.dirs) ? msg.dirs.slice(0, 400) : [] }
      );
    }
    return;
  }

  if (msg.type === 'node.config.ack') {
    const mode = ['workspace-write', 'danger-full-access'].includes(msg.permissionMode)
      ? msg.permissionMode
      : '';
    if (mode) {
      node.permissionMode = mode;
      saveDb();
      broadcastNode(node);
    }
    return;
  }

  if (
    msg.type === 'transfer.offered' ||
    msg.type === 'transfer.done' ||
    msg.type === 'transfer.failed' ||
    msg.type === 'transfer.manifest.result'
  ) {
    const transferId = String(msg.transferId || '');
    const project = db.projects.find(
      (item) => item.ownerTransfer && item.ownerTransfer.id === transferId
    );
    if (!project) return;
    const transfer = project.ownerTransfer;
    const room = getRoom(project.roomId);
    if (!room) return;
    if (msg.type === 'transfer.offered') {
      if (node.id !== transfer.sourceNodeId) return;
      if (!['packaging', 'aligning'].includes(transfer.status)) return;
      const isDelta = transfer.status === 'aligning';
      const packageMode = String(msg.mode || transfer.mode || 'p2p');
      transfer.status =
        packageMode === 'manual' && !isDelta ? 'awaiting_manual' : 'transferring';
      transfer.package = {
        size: Number(msg.size) || 0,
        sha256: String(msg.sha256 || ''),
        files: Number(msg.files) || 0,
        bytes: Number(msg.bytes) || 0,
        excludedFiles: Number(msg.excludedFiles) || 0,
        excludedBytes: Number(msg.excludedBytes) || 0,
        sourceWorkspace: String(msg.workspace || transfer.sourceWorkspace || ''),
        archivePath: String(msg.archivePath || ''),
        manifest: Array.isArray(msg.manifest) ? msg.manifest : [],
        includePaths: Array.isArray(msg.includePaths) ? msg.includePaths : [],
        mode: packageMode,
      };
      saveDb();
      broadcast({ type: 'project', project: serializeProject(project) });
      if (transfer.status === 'awaiting_manual') {
        const root = String(transfer.targetRoot || '').replace(/[\\/]+$/, '');
        const separator = root.includes('\\') ? '\\' : '/';
        const targetPath = root
          ? `${root}${separator}${transfer.targetWorkspace}`
          : transfer.targetWorkspace;
        addMessage(
          room.id,
          'system',
          'system',
          `交接包已就绪：${transfer.package.files} 个文件 / ${formatBytes(
            transfer.package.bytes
          )}，跳过 ${transfer.package.excludedFiles} 个过程文件 / ${formatBytes(
            transfer.package.excludedBytes
          )}。\n\n手工拷贝：把旧主理人上的\n${transfer.package.archivePath}\n拷到新机器，解压到：\n${targetPath}\n然后发「检查交接」；有缺失/旧版本再发「补齐交接」。`
        );
        return;
      }
      addMessage(
        room.id,
        'system',
        'system',
        isDelta
          ? `差异包已就绪：${transfer.package.files} 个文件 / ${formatBytes(
              transfer.package.bytes
            )}，开始补齐。`
          : `交接包已就绪：${transfer.package.files} 个文件 / ${formatBytes(
              transfer.package.bytes
            )}，跳过 ${transfer.package.excludedFiles} 个过程文件 / ${formatBytes(
              transfer.package.excludedBytes
            )}；开始传输。`
      );
      const target = getNode(transfer.targetNodeId);
      if (!target || !agents.has(target.id)) {
        transfer.status = 'failed';
        transfer.error = '目标机器离线';
        project.frozen = false;
        saveDb();
        broadcast({ type: 'project', project: serializeProject(project) });
        addMessage(room.id, 'system', 'system', '交接失败：目标机器离线，项目保持原主理人。');
        sendToAgent(getNode(transfer.sourceNodeId), {
          type: 'transfer.close',
          transferId: transferId,
        });
        return;
      }
      sendToAgent(target, {
        type: 'transfer.receive',
        transferId,
        urls: Array.isArray(msg.urls) ? msg.urls : [],
        sha256: transfer.package.sha256,
        size: transfer.package.size,
        workspace: transfer.targetWorkspace,
      });
      return;
    }
    if (msg.type === 'transfer.manifest.result') {
      if (node.id !== transfer.targetNodeId) return;
      if (transfer.status !== 'checking') return;
      if (msg.error) {
        transfer.status = 'failed';
        transfer.error = safeText(msg.error, 300);
        project.frozen = false;
        saveDb();
        broadcast({ type: 'project', project: serializeProject(project) });
        addMessage(
          room.id,
          'system',
          'system',
          `检查新机器失败：${transfer.error}；项目保持原主理人。`
        );
        sendToAgent(getNode(transfer.sourceNodeId), {
          type: 'transfer.close',
          transferId: transferId,
        });
        return;
      }
      const sourceManifest =
        transfer.package && Array.isArray(transfer.package.manifest)
          ? transfer.package.manifest
          : null;
      if (!sourceManifest) {
        transfer.status = 'failed';
        transfer.error = '交接包没有 manifest';
        project.frozen = false;
        saveDb();
        broadcast({ type: 'project', project: serializeProject(project) });
        addMessage(room.id, 'system', 'system', '检查失败：交接包没有文件清单，请重新发起交接。');
        return;
      }
      const targetFiles = Array.isArray(msg.files) ? msg.files : [];
      const targetMap = new Map(targetFiles.map((item) => [item.path, item]));
      const missing = [];
      const mismatch = [];
      for (const file of sourceManifest) {
        const found = targetMap.get(file.path);
        if (!found) missing.push(file.path);
        else if (Number(found.size) !== Number(file.size) || found.sha256 !== file.sha256) {
          mismatch.push(file.path);
        }
      }
      const sourcePaths = new Set(sourceManifest.map((file) => file.path));
      const extra = targetFiles
        .filter((file) => !sourcePaths.has(file.path))
        .map((file) => file.path);
      transfer.targetWorkspaceAbsolute = String(msg.workspace || '');
      if (!missing.length && !mismatch.length) {
        completeOwnerTransfer(project, transfer, node, msg.workspace);
        return;
      }
      transfer.diff = {
        missing,
        mismatch,
        extra: extra.slice(0, 200),
        missingCount: missing.length,
        mismatchCount: mismatch.length,
        extraCount: extra.length,
      };
      transfer.status = 'awaiting_align';
      saveDb();
      broadcast({ type: 'project', project: serializeProject(project) });
      addMessage(
        room.id,
        'system',
        'system',
        `检查完成：缺失 ${missing.length} 个，版本不同 ${mismatch.length} 个，多出 ${extra.length} 个（多出的不参与切换）。发「补齐交接」只传缺失和旧版本文件。`
      );
      return;
    }
    if (msg.type === 'transfer.done') {
      if (node.id !== transfer.targetNodeId) return;
      if (transfer.status !== 'transferring') return;
      if (!transfer.package || msg.sha256 !== transfer.package.sha256) {
        transfer.status = 'failed';
        transfer.error = '校验不一致';
        project.frozen = false;
        saveDb();
        broadcast({ type: 'project', project: serializeProject(project) });
        addMessage(room.id, 'system', 'system', '交接失败：新主理人校验不一致，项目保持原主理人。');
        sendToAgent(getNode(transfer.sourceNodeId), {
          type: 'transfer.close',
          transferId: transferId,
        });
        return;
      }
      completeOwnerTransfer(project, transfer, node, msg.workspace);
      return;
    }
    if (msg.type === 'transfer.failed') {
      if (node.id !== transfer.sourceNodeId && node.id !== transfer.targetNodeId) return;
      transfer.status = 'failed';
      transfer.error = safeText(msg.error || '交接失败', 300);
      project.frozen = false;
      saveDb();
      broadcast({ type: 'project', project: serializeProject(project) });
      addMessage(
        room.id,
        'system',
        'system',
        `交接失败：${transfer.error}；项目保持原主理人，可重试。`
      );
      sendToAgent(getNode(transfer.sourceNodeId), {
        type: 'transfer.close',
        transferId: transferId,
      });
      return;
    }
  }

  if (msg.type === 'heartbeat') {
    node.load = Math.max(0, Math.min(1, Number(msg.load) || 0));
    node.lastSeen = now();
    broadcastNode(node);
    return;
  }

  if (msg.type === 'chat.status') {
    const request = chatRequests.get(String(msg.requestId || ''));
    if (!request || request.nodeId !== node.id) return;
    broadcast({
      type: 'chat.typing',
      roomId: request.roomId,
      nodeId: node.id,
      name: node.digitalHuman.name,
      active: true,
      status: safeText(msg.status || 'running', 40),
      detail: safeText(msg.detail || '', 200),
      startedAt: request.createdAt || '',
    });
    return;
  }

  if (msg.type === 'chat.reply') {
    const request = chatRequests.get(String(msg.requestId || ''));
    if (!request || request.nodeId !== node.id) return;
    // 有结果了，过程性提示（收到/进度/断线）全部清掉
    clearEphemeralMessages(request.roomId, 'progress');
    clearEphemeralMessages(request.roomId, 'connection');
    // 告诉桥接这条回复已收妥，可以清掉它的重发队列
    sendToAgent(node, { type: 'chat.reply.ack', requestId: String(msg.requestId || '') });
    const text = safeText(msg.text || '', 8000).trim();
    const attachments = Array.isArray(msg.attachments)
      ? msg.attachments.filter(
          (attachmentId) =>
            typeof attachmentId === 'string' &&
            db.attachments.some(
              (attachment) => attachment.id === attachmentId && attachment.roomId === request.roomId
            )
        )
      : [];
    if (text || attachments.length) {
      const durationMs = Math.max(
        0,
        Date.now() - (Date.parse(request.createdAt) || Date.now())
      );
      addMessage(
        request.roomId,
        'digital',
        node.id,
        text,
        null,
        node.digitalHuman.name,
        attachments,
        '',
        durationMs
      );
    }
    touchAiFocus(request.roomId, request.userId, node.id);
    if (request.proposeTask && msg.done !== false && text) {
      const draft = parseTaskDraft(text);
      if (draft) {
        const creator = db.users.find((item) => item.id === request.userId);
        try {
          createTask({
            title: draft.title,
            description: draft.description,
            roomId: request.roomId,
            createdBy: request.userId,
            createdByName: creator ? creator.name : '成员',
            targetNodeId: node.id,
            priority: 'normal',
            inputAttachments: Array.isArray(request.contextAttachments)
              ? request.contextAttachments
              : [],
            draft: true,
          });
        } catch (err) {
          addMessage(
            request.roomId,
            'system',
            'system',
            `任务草稿创建失败：${err.message}`
          );
        }
      }
    }
    if (msg.done === false) {
      broadcast({
        type: 'chat.typing',
        roomId: request.roomId,
        nodeId: node.id,
        name: node.digitalHuman.name,
        active: true,
        status: 'running',
      });
    } else {
      chatRequests.delete(String(msg.requestId));
      persistChatRequests();
      broadcast({
        type: 'chat.typing',
        roomId: request.roomId,
        nodeId: node.id,
        name: node.digitalHuman.name,
        active: false,
      });
    }
    return;
  }

  if (msg.type === 'chat.failed') {
    const requestId = String(msg.requestId || '');
    const request = chatRequests.get(requestId);
    if (!request || request.nodeId !== node.id) return;
    clearEphemeralMessages(request.roomId, 'progress');
    clearEphemeralMessages(request.roomId, 'connection');
    addMessage(
      request.roomId,
      'digital',
      node.id,
      `处理失败：${safeText(msg.error || 'DSH 没有返回结果', 800)}`,
      null,
      node.digitalHuman.name
    );
    chatRequests.delete(requestId);
    persistChatRequests();
    broadcast({
      type: 'chat.typing',
      roomId: request.roomId,
      nodeId: node.id,
      name: node.digitalHuman.name,
      active: false,
    });
    return;
  }

  if (msg.type === 'task.heartbeat') {
    const beat = msg.taskId ? getTask(String(msg.taskId)) : null;
    if (!globalThis.__hbSeen) globalThis.__hbSeen = 0;
    if (globalThis.__hbSeen < 5) {
      globalThis.__hbSeen += 1;
      console.log(`[hb] node=${node.id} task=${msg.taskId} found=${Boolean(beat)} assignee=${beat ? beat.assigneeId : '-'}`);
    }
    if (beat && beat.assigneeId === node.id && ['assigned', 'running'].includes(beat.status)) {
      beat.lastHeartbeatAt = now();
      beat.heartbeatElapsedMs = Number(msg.elapsedMs) || 0;
      if (beat.bootPending) beat.bootPending = false;
      // 心跳不刷 updatedAt，避免“一直在动”的假象；但记录续命时间给看门狗用
      saveDb();
    }
    return;
  }

  if (msg.type === 'sync.state') {
    // 机器回报“我真正在跑什么”，平台据此纠正自己的账本
    const live = Array.isArray(msg.live) ? msg.live : [];
    const liveIds = new Set(live.map((item) => String(item.id || '')));
    const fixes = { requeued: 0, failed: 0, dropped: 0 };
    for (const item of db.tasks) {
      if (item.assigneeId !== node.id) continue;
      if (!['assigned', 'running'].includes(item.status)) continue;
      if (liveIds.has(item.id)) continue;
      // 刚派发 60 秒内不判定，给机器留出启动时间
      if (Date.now() - Date.parse(item.updatedAt || '') < 60000) continue;
      // 平台以为在跑，机器其实没有：放回队列（有产物就先转待验收）
      item.assigneeId = null;
      item.assigneeName = '';
      item.updatedAt = now();
      if ((item.artifacts || []).length && item.status === 'running') {
        item.status = 'review';
        addLog(item, '对账：机器已不再执行，但有产物，转待验收');
        fixes.dropped += 1;
      } else {
        item.status = 'queued';
        addLog(item, '对账：机器已不再执行，放回队列');
        fixes.requeued += 1;
      }
      broadcastTask(item);
    }
    const drop = [];
    for (const item of live) {
      const task = getTask(String(item.id || ''));
      if (!task || !['assigned', 'running'].includes(task.status) || task.assigneeId !== node.id) {
        drop.push(String(item.id || ''));
      }
    }
    if (fixes.requeued || fixes.failed || fixes.dropped) {
      saveDb();
      console.log(
        `[sync] node=${node.id} 修正：回队列 ${fixes.requeued}，转验收 ${fixes.dropped}，机器侧多余 ${drop.length}`
      );
      setTimeout(dispatchQueued, 500);
    }
    sendToAgent(node, { type: 'sync.ack', nonce: msg.nonce, drop });
    return;
  }

  if (msg.type === 'task.state') {
    const activeId = String(msg.activeTaskId || '');
    console.log(`[task.state] node=${node.id} active=${activeId || '(空)'}`);
    for (const orphan of db.tasks) {
      if (orphan.assigneeId !== node.id) continue;
      if (!['assigned', 'running'].includes(orphan.status)) continue;
      // 刚派下去 60 秒内的任务不判孤儿，避免“刚分配就被收回”的抖动
      if (Date.now() - Date.parse(orphan.updatedAt || '') < 60000) continue;
      if (orphan.id === activeId) {
        orphan.bootPending = false;
        saveDb();
        continue;
      }
      // 机器反复回报“没在执行”时不能无限重派：达到上限就停下，交给人处理
      if ((orphan.attempts || 0) >= 8) {
        orphan.status = 'failed';
        orphan.autoContinue = false;
        orphan.bootPending = false;
        orphan.updatedAt = now();
        addLog(
          orphan,
          `机器连续 ${orphan.attempts} 次未实际执行，已停止自动重派；请检查桥或手动重试`,
          'error'
        );
        addMessage(
          orphan.roomId,
          'system',
          'system',
          `「${orphan.title}」已连续 ${orphan.attempts} 次未真正执行，平台已停止自动重派。检查桥后手动重试。`
        );
        freeNode(node);
        broadcastTask(orphan);
        continue;
      }
      // 机器其实没在跑这条：如实放回队列
      orphan.status = 'queued';
      orphan.assigneeType = null;
      orphan.assigneeId = null;
      orphan.assigneeName = '';
      orphan.bootPending = false;
      orphan.updatedAt = now();
      addLog(orphan, '机器回报该任务已不在执行，放回队列');
      broadcastTask(orphan);
    }
    saveDb();
    setTimeout(() => dispatchQueued(), 1000);
    return;
  }

  if (!task || (task.assigneeId !== node.id && task.assigneeType !== 'node')) return;
  if (['task.accept', 'task.progress', 'task.complete', 'task.failed'].includes(msg.type) &&
      !['assigned', 'running'].includes(task.status)) {
    return;
  }

  if (msg.type === 'task.accept') {
    task.status = 'running';
    task.startedAt = task.startedAt || now();
    task.updatedAt = now();
    addLog(task, `${node.name} 已接受任务`);
    saveDb();
    broadcastTask(task);
    return;
  }

  if (msg.type === 'task.progress') {
    task.status = 'running';
    // 进度条只进不退：新值比当前小就不动
    const incoming = Math.max(0, Math.min(99, Number(msg.progress) || 0));
    task.progress = Math.max(Number(task.progress) || 0, incoming);
    task.progressPeak = Math.max(Number(task.progressPeak) || 0, task.progress);
    task.updatedAt = now();
    addLog(task, `进度 ${task.progress}%${msg.message ? '：' + safeText(msg.message, 300) : ''}`);
    saveDb();
    broadcastTask(task);
    return;
  }


  if (msg.type === 'task.log') {
    addLog(task, safeText(msg.text || '', 1000), msg.level === 'error' ? 'error' : 'info');
    saveDb();
    broadcastTask(task);
    return;
  }

  if (msg.type === 'task.complete') {
    task.summary = safeText(msg.summary || '', 2000);
    if (Array.isArray(msg.artifacts) && msg.artifacts.length) {
      addLog(task, `Agent 上报 ${msg.artifacts.length} 个成果`);
    }
    if (
      /PERMISSION_REQUIRED|PermissionDenied|UnauthorizedAccessException|访问被拒绝|拒绝访问|权限不足|完全权限|没有有效.*交付|没有.*有效.*交付|未产生.*交付|未完成/i.test(
        task.summary
      )
    ) {
      addLog(task, '权限不足或未产生有效交付物，任务未完成');
      finishTask(task, 'failed', `${node.name} 未产生有效交付物`);
      return;
    }
    finishTask(task, 'review', `${node.name} 执行完成`);
    return;
  }

  if (msg.type === 'task.failed') {
    finishTask(task, 'failed', safeText(msg.error || 'Agent 执行失败', 1000), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* HTTP 服务器                                                         */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (_) {
    return sendText(res, 400, 'Bad Request');
  }

  if (pathname.startsWith('/llm/')) {
    try {
      await handleLlmProxy(req, res, pathname, url.search);
    } catch (err) {
      if (!res.headersSent) sendJson(res, err.status || 502, { error: err.message || 'LLM 网关错误' });
      else res.destroy();
    }
    return;
  }

  if (pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, pathname, url.searchParams);
    } catch (err) {
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message || '服务器错误' });
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method Not Allowed');
  if (pathname === '/join' || pathname === '/join/') return serveStatic(req, res, '/join.html');
  if (pathname === '/invite' || /^\/invite\/[A-Za-z0-9_-]+$/.test(pathname)) {
    return serveStatic(req, res, '/invite.html');
  }
  if (pathname === '/login') return serveStatic(req, res, '/');
  return serveStatic(req, res, pathname);
});

server.on('upgrade', (req, socket, head) => {
  let pathname;
  try {
    pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  } catch (_) {
    socket.destroy();
    return;
  }
  if (pathname !== '/ws/app' && pathname !== '/ws/agent') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  // 浏览器同源校验，避免任意站点借用登录 Cookie 建立 WebSocket。
  if (!sameOrigin(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  const role = pathname === '/ws/agent' ? 'agent' : 'app';
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, role));
});

setInterval(() => {
  for (const ws of wss.clients) {
    // 10 秒一个心跳，连续 25 秒没有任何 pong 就判死（原来要 90 秒，太慢）
    const silentFor = Date.now() - (ws.lastPongAt || Date.now());
    if (silentFor > 45000) {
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
}, 15000).unref();

setInterval(() => {
  const nowTs = Date.now();
  for (const [key, session] of sessions) {
    if (session.exp < nowTs) sessions.delete(key);
  }
}, 60 * 1000).unref();

setInterval(checkDueReminders, 10 * 60 * 1000).unref();

process.on('SIGINT', () => {
  for (const ws of wss.clients) ws.close(1001, 'shutdown');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
});

recoverInterruptedWork();
checkDueReminders();

server.listen(PORT, HOST, () => {
  console.log(`\n苦力狗工厂 · 工作站任务调度平台 v${VERSION}`);
  console.log(`HTTP: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  console.log(`Agent WS: ws://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}/ws/agent`);
  console.log('Join key: 已配置（环境变量 CF_JOIN_KEY）');
  console.log('管理员账号: admin（密码由 CF_ADMIN_PASSWORD 设置）');
  if (String(process.env.CF_ADMIN_PASSWORD || 'admin123').length < 8) {
    console.warn('⚠ 管理员密码少于 8 位；公网部署请尽快在「个人设置 → 修改密码」中修改。');
  }
  console.log('');
});

setTimeout(async () => {
  for (const attachment of db.attachments || []) {
    if (String(attachment.mime || '').startsWith('video/') && !attachment.previewFile) {
      try {
        await ensureVideoPreview(attachment);
      } catch (_) {}
    }
  }
}, 5000).unref();
