'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));

  const ATTACHMENT_EXTENSIONS = new Set([
    'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp',
    'mp4', 'webm', 'mov', 'm4v', 'ogv',
    'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml', 'ini', 'conf',
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
    'zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz',
    'blend', 'fbx', 'obj', 'glb', 'gltf', 'usd', 'usda', 'usdc', 'usdz', 'abc', 'stl',
  ]);
  const MAX_ATTACHMENT_SIZE = 200 * 1024 * 1024;

  const state = {
    user: null,
    rooms: [],
    projects: [],
    nodes: [],
    tasks: [],
    dataItems: [],
    libraryQuery: '',
    libraryType: 'all',
    libraryLoaded: false,
    editingDataItemId: '',
    users: [],
    currentProjectId: '',
    currentRoomId: '',
    messages: [],
    messagesHasMore: false,
    messagesLoadingOlder: false,
    chatUserScrolled: false,
    mentionIndex: 0,
    mentionItems: [],
    aiFocus: null,
    view: 'chat',
    selectedTaskId: '',
    projectQuery: '',
    projectShowArchived: false,
    projectMembersProjectId: '',
    editingMilestoneId: '',
    editingFieldId: '',
    pendingFiles: [],
    taskPendingFiles: [],
    notifications: [],
    notificationUnread: 0,
    seenResults: (() => {
      try {
        return JSON.parse(localStorage.getItem('cf_seen_results_v1') || '{}') || {};
      } catch (_) {
        return {};
      }
    })(),
    unreadRooms: (() => {
      try {
        return JSON.parse(localStorage.getItem('cf_unread_rooms_v1') || '{}') || {};
      } catch (_) {
        return {};
      }
    })(),
    projectFiles: [],
    fileFilter: { q: '', type: 'all', primary: 'primary' },
    reportRange: 'all',
    trendRange: 'auto',
    trendAssignee: 'all',
    calendarMonth: '',
    calendarMode: 'month',
    calendarWeekStart: '',
    taskFilter: { q: '', status: 'all', priority: 'all', due: 'all', assignee: 'all', tag: 'all', mine: false },
    taskFiltersByRoom: {},
    taskScope: 'all',
    taskSort: 'updated',
    taskSortDir: 'desc',
    chatTyping: {},
    ws: null,
    wsTimer: null,
    reconnectTimer: null,
    booted: false,
  };

  function setSidebarOpen(open) {
    const sidebar = $('#sidebar');
    const backdrop = $('#sidebarBackdrop');
    const menu = $('#menuBtn');
    if (!sidebar) return;
    const next = Boolean(open);
    sidebar.classList.toggle('open', next);
    if (next) sidebar.scrollTop = 0;
    if (backdrop) backdrop.hidden = !next;
    document.body.classList.toggle('menu-open', next);
    if (menu) menu.setAttribute('aria-expanded', String(next));
    if (next) {
      const close = $('#sidebarClose');
      if (close) close.focus({ preventScroll: true });
    }
  }

  function taskFilterDefaults() {
    return { q: '', status: 'all', priority: 'all', due: 'all', assignee: 'all', tag: 'all', mine: false };
  }

  function rememberTaskFilter(roomId = state.currentRoomId) {
    if (!roomId) return;
    state.taskFiltersByRoom[roomId] = {
      filter: { ...state.taskFilter },
      scope: state.taskScope,
      sort: state.taskSort,
      dir: state.taskSortDir,
    };
  }

  function applyTaskFilter(roomId) {
    const saved = state.taskFiltersByRoom[roomId];
    const filter = saved && saved.filter ? saved.filter : saved;
    const scope = saved && saved.scope === 'current' ? 'current' : 'all';
    state.taskFilter = filter ? { ...taskFilterDefaults(), ...filter, q: '' } : taskFilterDefaults();
    state.taskScope = scope;
    if (saved && ['updated', 'priority', 'due'].includes(saved.sort)) {
      state.taskSort = saved.sort;
    } else {
      state.taskSort = 'updated';
      state.taskSortDir = 'desc';
    }
    if (saved && ['asc', 'desc'].includes(saved.dir)) state.taskSortDir = saved.dir;
    saveTaskPrefs();
  }

  function saveTaskPrefs() {
    rememberTaskFilter();
    try {
      localStorage.setItem(
        'cf_task_prefs_v1',
        JSON.stringify({
          sort: state.taskSort,
          dir: state.taskSortDir,
          scope: state.taskScope,
          filters: state.taskFiltersByRoom,
        })
      );
    } catch (_) {}
  }

  try {
    const saved = JSON.parse(localStorage.getItem('cf_task_prefs_v1') || 'null');
    if (saved && ['updated', 'priority', 'due'].includes(saved.sort)) state.taskSort = saved.sort;
    if (saved && ['asc', 'desc'].includes(saved.dir)) state.taskSortDir = saved.dir;
    if (saved && ['all', 'current'].includes(saved.scope)) state.taskScope = saved.scope;
    if (saved && saved.filters && typeof saved.filters === 'object') {
      state.taskFiltersByRoom = saved.filters;
    }
  } catch (_) {}

  const STATUS = {
    draft: { label: '草稿', className: 'draft' },
    queued: { label: '待分配', className: 'queued' },
    assigned: { label: '已分配', className: 'assigned' },
    running: { label: '执行中', className: 'running' },
    review: { label: '待验收', className: 'review' },
    done: { label: '已完成', className: 'done' },
    failed: { label: '失败', className: 'failed' },
    cancelled: { label: '已取消', className: 'cancelled' },
  };

  const BOARD_COLUMNS = [
    { key: 'queued', title: '草稿 / 待分配', statuses: ['draft', 'queued'] },
    { key: 'active', title: '进行中', statuses: ['assigned', 'running'] },
    { key: 'review', title: '待验收', statuses: ['review'] },
    { key: 'done', title: '已完成', statuses: ['done'] },
    { key: 'failed', title: '失败 / 取消', statuses: ['failed', 'cancelled'] },
  ];

  // 每个工作站由 node id 稳定生成一只不同配色/配饰的像素苦力狗。
  const DOG_BACKGROUNDS = ['#2b2721', '#332b24', '#2e3336', '#2b2f2a', '#30272a', '#272a33'];
  const DOG_COATS = [
    { fur: '#d8d0c1', muzzle: '#c9c0b0' },
    { fur: '#c9a46a', muzzle: '#e0c9a5' },
    { fur: '#b7b2a7', muzzle: '#d8d3c8' },
    { fur: '#9b7556', muzzle: '#c9a98c' },
    { fur: '#e4ded2', muzzle: '#f0ebe1' },
    { fur: '#7a6a5c', muzzle: '#b9a48e' },
    { fur: '#a9b2b6', muzzle: '#d4dadd' },
    { fur: '#b47a58', muzzle: '#d9a98e' },
  ];
  const DOG_ACCENTS = ['#a8644a', '#b8863f', '#52718d', '#7b6687', '#8c7a60', '#c2a878', '#6f7f8a', '#b05f52'];
  const DOG_ACCESSORIES = ['none', 'cap', 'glasses', 'headphones', 'scarf', 'spot', 'ear-patch', 'tongue', 'collar'];

  // 每个工作站稳定生成一只不同的机器人头像（金属、面罩、天线、侧舱随机组合）。
  const ROBOT_BACKGROUNDS = ['#211f1c', '#242529', '#2a2420', '#1f2426', '#29231f', '#222128'];
  const ROBOT_METALS = [
    { metal: '#c9c3b8', dark: '#8f8a80' },
    { metal: '#aeb6bb', dark: '#727b82' },
    { metal: '#b8865b', dark: '#7e5b3e' },
    { metal: '#d6d1c7', dark: '#9b958a' },
    { metal: '#8d979e', dark: '#5e686f' },
    { metal: '#b06e4c', dark: '#74452f' },
    { metal: '#d2b48c', dark: '#8f7458' },
  ];
  const ROBOT_ACCENTS = ['#e0a44c', '#5fb7c9', '#b85c4e', '#8f7bb0', '#5b7fa8', '#d07a45', '#c9a86a', '#b05f52'];

  function nodeHash(node) {
    let hash = 2166136261;
    const value = String((node && (node.id || node.name)) || 'node');
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function nodeDogAvatar(node) {
    const seed = nodeHash(node);
    const background = DOG_BACKGROUNDS[seed % DOG_BACKGROUNDS.length];
    const coat = DOG_COATS[(seed >>> 3) % DOG_COATS.length];
    const accent = DOG_ACCENTS[(seed >>> 6) % DOG_ACCENTS.length];
    const accessory = DOG_ACCESSORIES[(seed >>> 9) % DOG_ACCESSORIES.length];
    const earStyle = (seed >>> 13) % 3;
    const eyeStyle = (seed >>> 16) % 3;
    const earColor = accessory === 'ear-patch' ? accent : coat.fur;
    const ears =
      earStyle === 0
        ? `<rect x="6" y="16" width="10" height="23" fill="${earColor}"/>
           <rect x="48" y="16" width="10" height="23" fill="${earColor}"/>`
        : earStyle === 1
          ? `<path d="M10 22 L14 7 L25 17 Z" fill="${earColor}"/>
             <path d="M54 22 L50 7 L39 17 Z" fill="${earColor}"/>`
          : `<rect x="8" y="12" width="9" height="19" fill="${earColor}"/>
             <rect x="6" y="27" width="13" height="7" fill="${earColor}"/>
             <rect x="47" y="12" width="9" height="19" fill="${earColor}"/>
             <rect x="45" y="27" width="13" height="7" fill="${earColor}"/>`;
    const eyes =
      eyeStyle === 2
        ? `<rect x="20" y="26" width="7" height="7" fill="#2b2721"/>
           <rect x="37" y="29" width="7" height="2" fill="#2b2721"/>`
        : eyeStyle === 1
          ? `<rect x="21" y="27" width="6" height="6" fill="#2b2721"/>
             <rect x="38" y="27" width="6" height="6" fill="#2b2721"/>
             <rect x="22" y="27" width="2" height="2" fill="#f2f0ea"/>
             <rect x="39" y="27" width="2" height="2" fill="#f2f0ea"/>`
          : `<rect x="20" y="26" width="7" height="7" fill="#2b2721"/>
             <rect x="37" y="26" width="7" height="7" fill="#2b2721"/>`;
    const accessories = {
      none: '',
      cap: `<rect x="13" y="8" width="38" height="7" fill="${accent}"/>
            <rect x="9" y="14" width="46" height="3" fill="${accent}"/>`,
      glasses: `<rect x="17" y="23" width="14" height="13" fill="none" stroke="${accent}" stroke-width="2"/>
                <rect x="33" y="23" width="14" height="13" fill="none" stroke="${accent}" stroke-width="2"/>
                <rect x="30" y="28" width="4" height="2" fill="${accent}"/>`,
      headphones: `<path d="M10 22 Q32 5 54 22" fill="none" stroke="${accent}" stroke-width="4"/>
                   <rect x="4" y="21" width="7" height="17" rx="3" fill="${accent}"/>
                   <rect x="53" y="21" width="7" height="17" rx="3" fill="${accent}"/>`,
      scarf: `<rect x="16" y="46" width="32" height="6" fill="${accent}"/>
              <rect x="40" y="50" width="7" height="10" fill="${accent}"/>`,
      spot: `<rect x="37" y="18" width="9" height="7" fill="${accent}" opacity="0.75"/>`,
      'ear-patch': '',
      tongue: `<rect x="29" y="50" width="6" height="5" fill="#b57f6a"/>`,
      collar: `<rect x="18" y="50" width="28" height="4" fill="${accent}"/>
               <rect x="30" y="54" width="4" height="4" fill="#d8d0c1"/>`,
    };
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" shape-rendering="crispEdges">
      <rect width="64" height="64" rx="14" fill="${background}"/>
      ${ears}
      <rect x="12" y="16" width="40" height="34" fill="${coat.fur}"/>
      <rect x="20" y="38" width="24" height="12" fill="${coat.muzzle}"/>
      ${eyes}
      <rect x="29" y="37" width="6" height="5" fill="#2b2721"/>
      <rect x="31" y="42" width="2" height="6" fill="#2b2721"/>
      ${accessories[accessory] || ''}
    </svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function nodeRobotAvatar(node) {
    const seed = nodeHash(node);
    const background = ROBOT_BACKGROUNDS[seed % ROBOT_BACKGROUNDS.length];
    const metal = ROBOT_METALS[(seed >>> 3) % ROBOT_METALS.length];
    const accent = ROBOT_ACCENTS[(seed >>> 6) % ROBOT_ACCENTS.length];
    const headStyle = (seed >>> 9) % 3;
    const visorStyle = (seed >>> 12) % 3;
    const mouthStyle = (seed >>> 15) % 3;
    const antenna = (seed >>> 18) % 2 === 0;
    const headphones = (seed >>> 20) % 3 === 0;
    const head =
      headStyle === 0
        ? `<rect x="10" y="14" width="44" height="38" rx="11" fill="${metal.metal}" stroke="#17191b" stroke-width="1.5"/>`
        : headStyle === 1
          ? `<rect x="10" y="14" width="44" height="38" rx="5" fill="${metal.metal}" stroke="#17191b" stroke-width="1.5"/>`
          : `<path d="M14 14 H50 L54 20 V46 L50 52 H14 L10 46 V20 Z" fill="${metal.metal}" stroke="#17191b" stroke-width="1.5"/>`;
    const visor =
      visorStyle === 0
        ? `<rect x="17" y="27" width="30" height="9" rx="4" fill="${accent}"/>
           <rect x="19" y="30" width="26" height="3" rx="1.5" fill="#1b2024" opacity="0.55"/>
           <rect x="20" y="29" width="4" height="2" fill="#fff" opacity="0.75"/>`
        : visorStyle === 1
          ? `<rect x="19" y="26" width="9" height="9" rx="2" fill="${accent}"/>
             <rect x="36" y="26" width="9" height="9" rx="2" fill="${accent}"/>
             <rect x="21" y="27" width="3" height="2" fill="#fff" opacity="0.8"/>
             <rect x="38" y="27" width="3" height="2" fill="#fff" opacity="0.8"/>`
          : `<path d="M18 31 L25 27 H46 L38 31 Z" fill="${accent}"/>
             <rect x="20" y="33" width="24" height="2" fill="${accent}" opacity="0.55"/>
             <rect x="22" y="28" width="3" height="2" fill="#fff" opacity="0.8"/>`;
    const mouth =
      mouthStyle === 0
        ? `<rect x="22" y="43" width="20" height="4" rx="2" fill="${metal.dark}"/>
           <rect x="25" y="44" width="2" height="2" fill="#17191b"/>
           <rect x="30" y="44" width="2" height="2" fill="#17191b"/>
           <rect x="35" y="44" width="2" height="2" fill="#17191b"/>`
        : mouthStyle === 1
          ? `<rect x="26" y="43" width="12" height="5" rx="1" fill="${metal.dark}"/>
             <rect x="28" y="44" width="8" height="1" fill="#17191b"/>
             <rect x="28" y="46" width="8" height="1" fill="#17191b"/>`
          : `<path d="M24 45 Q32 40 40 45" fill="none" stroke="${metal.dark}" stroke-width="2" stroke-linecap="round"/>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" shape-rendering="geometricPrecision">
      <rect width="64" height="64" rx="14" fill="${background}"/>
      <rect x="3" y="3" width="58" height="58" rx="12" fill="none" stroke="${accent}" stroke-width="1" opacity="0.25"/>
      ${antenna ? `<rect x="30" y="5" width="4" height="10" fill="${metal.dark}"/><circle cx="32" cy="5" r="3" fill="${accent}"/>` : ''}
      ${headphones ? `<rect x="3" y="24" width="7" height="17" rx="3" fill="${metal.dark}"/><rect x="54" y="24" width="7" height="17" rx="3" fill="${metal.dark}"/><rect x="4" y="29" width="5" height="6" fill="${accent}"/><rect x="55" y="29" width="5" height="6" fill="${accent}"/>` : ''}
      ${head}
      <rect x="16" y="16" width="32" height="5" rx="2" fill="${metal.dark}" opacity="0.65"/>
      <rect x="14" y="24" width="36" height="22" rx="6" fill="#1b2024"/>
      ${visor}
      ${mouth}
      <circle cx="17" cy="19" r="1.2" fill="${metal.dark}"/>
      <circle cx="47" cy="19" r="1.2" fill="${metal.dark}"/>
    </svg>`)}`;
  }

  function nodeAvatarMarkup(node, className = 'user-avatar') {
    if (!node) return `<span class="${className}">?</span>`;
    return `<span class="${className} node-dog-avatar"><img src="${nodeRobotAvatar(node)}" alt="" /></span>`;
  }

  // 针对 DCC / 展厅行业的预置下发模板。
  const TASK_TEMPLATES = [
    {
      id: 'general',
      name: '通用任务',
      note: '选择模板可自动带入交付物、能力标签和验收口径。',
      caps: '',
      priority: 'normal',
    },
    {
      id: 'dcc-model',
      name: 'DCC · 建模 / 材质',
      note: '交付：模型包 + 材质贴图 + 正/侧/背三视图截图；验收看拓扑、命名、比例、材质命名。',
      title: '角色/场景建模与材质交付',
      description:
        '软件/版本：\n资产范围：\n面数/拓扑要求：\n命名规范：\n交付：模型包（FBX/Blend）+ 贴图 + 正侧背三视图截图\n验收标准：',
      caps: 'blender,3d-modeling',
      priority: 'normal',
    },
    {
      id: 'dcc-render',
      name: 'DCC · 渲染 / 动画',
      note: '交付：序列帧/视频 + 关键帧截图 + 渲染参数；验收看分辨率、帧率、色彩、时长、镜头完整性。',
      title: '镜头渲染与预览视频',
      description:
        '镜头/帧段：\n分辨率/帧率：\n渲染器/采样：\n输出格式：\n交付：序列帧 + MP4 预览 + 关键帧截图\n验收标准：',
      caps: 'render,blender',
      priority: 'high',
    },
    {
      id: 'dcc-ue',
      name: 'UE / Unity · 打包',
      note: '交付：可运行构建包 + 启动说明 + 运行录屏 + 性能截图；验收看包体、帧率、分辨率、外设。',
      title: 'UE 场景打包与运行验收',
      description:
        '引擎版本：\n目标设备/分辨率：\n目标帧率：\n打包平台：\n交付：构建包 + 启动说明 + 运行录屏 + 性能截图\n验收标准：',
      caps: 'unreal,packaging',
      priority: 'high',
    },
    {
      id: 'exhibition-integrate',
      name: '展厅 · 多屏联调',
      note: '交付：联调录屏 + 点位/分辨率表 + 播控配置；验收看多屏同步、融合带、中控触发、断电恢复。',
      title: '展厅多屏内容集成与联调',
      description:
        '屏幕/投影数量与分辨率：\n融合带/同步方式：\n播控/中控：\n现场联调时间：\n交付：联调录屏 + 点位表 + 播控配置 + 问题清单\n验收标准：',
      caps: 'unreal,projection,showcontrol',
      priority: 'high',
    },
    {
      id: 'exhibition-accept',
      name: '展厅 · 现场验收',
      note: '交付：验收照片 + 现场录屏 + 签字清单；验收看画面完整、互动触发、声音、灯控、连续运行。',
      title: '展厅现场验收拍摄与记录',
      description:
        '验收点位：\n拍摄角度/路线：\n连续运行时长：\n客户确认人：\n交付：现场照片 + 验收录屏 + 问题清单 + 签字页\n验收标准：',
      caps: 'projection,showcontrol,onsite',
      priority: 'normal',
    },
    {
      id: 'dcc-post',
      name: 'DCC · 合成 / 剪辑',
      note: '交付：成片 + 工程文件 + 字幕/音轨；验收看时长、分辨率、字幕、音画同步、版本号。',
      title: '合成/剪辑与成片交付',
      description:
        '素材版本：\n时长/分辨率：\n字幕/音轨：\n交付：成片 MP4 + 工程文件 + 封面截图\n验收标准：',
      caps: 'aftereffects,premiere',
      priority: 'normal',
    },
  ];

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  // 旧版绿色系数据会继续留在 db.json 里，这里统一映射到暖灰石色，
  // 保证历史项目 / 数字人 / 成员的配色不残留绿色。
  const LEGACY_COLORS = {
    '#7ee787': '#6f5f49',
    '#40c463': '#6f5f49',
    '#96f2a0': '#6f5f49',
    '#52d06a': '#6f5f49',
    '#36b65a': '#6f5f49',
    '#79c0ff': '#52718d',
    '#f0b429': '#93682a',
    '#d2a8ff': '#7b6687',
  };

  function safeColor(value, fallback = '#6f5f49') {
    const raw = String(value || '').toLowerCase();
    const mapped = LEGACY_COLORS[raw] || raw;
    return /^#[0-9a-fA-F]{6}$/.test(mapped) ? mapped : fallback;
  }

  function isImageAttachment(attachment) {
    return String((attachment && attachment.mime) || '').startsWith('image/');
  }

  function isVideoAttachment(attachment) {
    return String((attachment && attachment.mime) || '').startsWith('video/');
  }

  function mediaButton(attachment, className = '') {
    if (!attachment) return '';
    const type = isImageAttachment(attachment)
      ? 'image'
      : isVideoAttachment(attachment)
        ? 'video'
        : 'file';
    if (type === 'image') {
      return `<button type="button" class="media-thumb ${className}" data-media-url="${attachment.url}" data-media-type="image" data-media-name="${escapeHtml(attachment.name)}"><img src="${attachment.thumbUrl || attachment.url}" alt="${escapeHtml(attachment.name)}" loading="lazy" decoding="async"></button>`;
    }
    if (type === 'video') {
      const inner = attachment.thumbUrl
        ? `<img src="${attachment.thumbUrl}" alt="${escapeHtml(attachment.name)}" loading="lazy" decoding="async">`
        : `<video src="${attachment.url}" preload="metadata" muted></video>`;
      return `<button type="button" class="media-thumb video-thumb ${className}" data-media-url="${attachment.url}" data-media-type="video" data-media-name="${escapeHtml(attachment.name)}">${inner}<span class="play-badge">▶</span></button>`;
    }
    return `<a class="media-file ${className}" href="${attachment.url}" download="${escapeHtml(attachment.name)}"><span class="file-ico">FILE</span><span>${escapeHtml(attachment.name)}</span><small>${formatBytes(attachment.size)}</small></a>`;
  }

  function attachmentGrid(attachments, className = '') {
    if (!attachments || !attachments.length) return '';
    return `<div class="message-attachments ${className}">${attachments
      .map((attachment) => mediaButton(attachment))
      .join('')}</div>`;
  }

  function renderInlineMarkdown(value) {
    let text = escapeHtml(String(value || ''));
    const codes = [];
    text = text.replace(/`([^`\n]+)`/g, (_, code) => {
      codes.push(`<code>${code}</code>`);
      return `\u0000${codes.length - 1}\u0000`;
    });
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    text = text.replace(
      /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noreferrer">$1</a>'
    );
    return text.replace(/\u0000(\d+)\u0000/g, (_, index) => codes[Number(index)] || '');
  }

  function markdownCells(line) {
    return String(line || '')
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  }

  function isMarkdownTableSeparator(line) {
    const cells = markdownCells(line);
    return cells.length > 1 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
  }

  function renderMarkdown(value) {
    const lines = String(value || '').replace(/\r\n?/g, '\n').split('\n');
    const html = [];
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) {
        index += 1;
        continue;
      }
      if (/^\s*```/.test(line)) {
        index += 1;
        const code = [];
        while (index < lines.length && !/^\s*```/.test(lines[index])) {
          code.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        const level = Math.min(4, heading[1].length);
        html.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
        index += 1;
        continue;
      }
      if (line.includes('|') && index + 1 < lines.length && isMarkdownTableSeparator(lines[index + 1])) {
        const headers = markdownCells(line);
        index += 2;
        const rows = [];
        while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
          rows.push(markdownCells(lines[index]));
          index += 1;
        }
        html.push(`<div class="md-table-wrap"><table><thead><tr>${headers
          .map((cell) => `<th>${renderInlineMarkdown(cell)}</th>`)
          .join('')}</tr></thead><tbody>${rows
          .map(
            (row) =>
              `<tr>${headers
                .map((_, cellIndex) => `<td>${renderInlineMarkdown(row[cellIndex] || '')}</td>`)
                .join('')}</tr>`
          )
          .join('')}</tbody></table></div>`);
        continue;
      }
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        html.push('<hr>');
        index += 1;
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const quote = [];
        while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
          quote.push(lines[index].replace(/^\s*>\s?/, ''));
          index += 1;
        }
        html.push(`<blockquote>${quote.map((item) => renderInlineMarkdown(item)).join('<br>')}</blockquote>`);
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
          items.push(lines[index].replace(/^\s*[-*+]\s+/, ''));
          index += 1;
        }
        html.push(`<ul>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</ul>`);
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
          items.push(lines[index].replace(/^\s*\d+\.\s+/, ''));
          index += 1;
        }
        html.push(`<ol>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</ol>`);
        continue;
      }
      const paragraph = [];
      while (index < lines.length && lines[index].trim()) {
        const next = lines[index];
        if (
          /^\s*```/.test(next) ||
          /^(#{1,4})\s+/.test(next) ||
          /^\s*[-*+]\s+/.test(next) ||
          /^\s*\d+\.\s+/.test(next) ||
          /^\s*>\s?/.test(next) ||
          /^\s*([-*_])\1{2,}\s*$/.test(next) ||
          (next.includes('|') &&
            index + 1 < lines.length &&
            isMarkdownTableSeparator(lines[index + 1]))
        ) {
          break;
        }
        paragraph.push(next);
        index += 1;
      }
      html.push(`<p>${renderInlineMarkdown(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`);
    }
    return html.join('');
  }

  // 存入成功后：按钮消失，文件下方显示目标路径
  function markStoredToWorkspace(attachmentId, path) {
    const buttons = document.querySelectorAll(`[data-store-attachment="${attachmentId}"]`);
    buttons.forEach((btn) => {
      const host =
        btn.closest('figcaption') || btn.closest('.chat-file-wrap') || btn.parentElement;
      btn.remove();
      if (host && path && !host.querySelector('.chat-store-note')) {
        const note = document.createElement('span');
        note.className = 'chat-store-note';
        note.textContent = `已存入工作区：${path}`;
        host.appendChild(note);
      }
    });
    document.querySelectorAll('[data-store-attachments]').forEach((btn) => {
      const rest = String(btn.dataset.storeAttachments || '')
        .split(',')
        .filter(Boolean)
        .filter((item) => item !== attachmentId);
      if (!rest.length) btn.remove();
      else btn.dataset.storeAttachments = rest.join(',');
    });
  }

  function chatAttachmentBlock(attachments) {
    if (!attachments || !attachments.length) return '';
    const images = attachments.filter(isImageAttachment);
    const videos = attachments.filter(isVideoAttachment);
    const files = attachments.filter((attachment) => !isImageAttachment(attachment) && !isVideoAttachment(attachment));
    const visual = (attachment, type) => {
      const isVideo = type === 'video';
      return `<figure class="chat-image ${isVideo ? 'chat-video' : ''}">
        <button type="button" title="点击查看大图" data-media-url="${escapeHtml(attachment.url)}" data-media-type="${type}" data-media-name="${escapeHtml(
          attachment.name
        )}">
          <span class="chat-image-loading">加载中…</span>
          ${
            isVideo
              ? `<video src="${escapeHtml(attachment.url)}" preload="metadata" muted></video>`
              : `<img src="${escapeHtml(attachment.thumbUrl || attachment.url)}" data-full-src="${escapeHtml(
                  attachment.url
                )}" onerror="this.onerror=null;this.src=this.dataset.fullSrc" alt="${escapeHtml(
                  attachment.name
                )}" loading="lazy" />`
          }
          ${isVideo ? '<span class="play-badge">▶</span>' : ''}
        </button>
        <figcaption><span>${escapeHtml(attachment.name)}</span><a href="${escapeHtml(
          attachment.downloadUrl || attachment.url
        )}" download="${escapeHtml(attachment.name)}">下载</a>${
          attachment.storedPath
            ? `<span class="chat-store-note">已存入工作区：${escapeHtml(attachment.storedPath)}</span>`
            : `<button type="button" class="chat-store-btn" data-store-attachment="${escapeHtml(
                attachment.id
              )}">存入工作区</button>`
        }</figcaption>
      </figure>`;
    };
    return `<div class="chat-attachments">
      ${
        attachments.filter((attachment) => attachment.id && !attachment.storedPath).length > 1
          ? `<div class="chat-store-row"><button type="button" class="chat-store-btn" data-store-attachments="${attachments
              .filter((attachment) => attachment.id && !attachment.storedPath)
              .map((attachment) => attachment.id)
              .join(',')}">全部存入工作区</button></div>`
          : ''
      }
      ${
        images.length || videos.length
          ? `<div class="chat-gallery ${images.length + videos.length === 1 ? 'single' : ''}">${images
              .map((item) => visual(item, 'image'))
              .join('')}${videos.map((item) => visual(item, 'video')).join('')}</div>`
          : ''
      }
      ${
        files.length
          ? `<div class="chat-file-list">${files
              .map((file) => {
                const ext = fileExtension(file.name).toUpperCase() || 'FILE';
                const kind = fileViewerKind(file);
                const inner = `<span class="chat-file-ico">${escapeHtml(ext.slice(0, 4))}</span>
                  <span class="chat-file-copy"><strong>${escapeHtml(file.name)}</strong><small>${escapeHtml(
                    formatBytes(file.size)
                  )}</small></span>
                  <span class="chat-file-dl">${kind === 'other' ? '下载' : '查看'}</span>`;
                const element =
                  kind === 'other'
                    ? `<a class="chat-file" href="${escapeHtml(file.downloadUrl || file.url)}" download="${escapeHtml(
                        file.name
                      )}">${inner}</a>`
                    : `<button type="button" class="chat-file" data-media-url="${escapeHtml(
                        file.url
                      )}" data-media-type="${kind}" data-media-name="${escapeHtml(file.name)}">${inner}</button>`;
                return `<div class="chat-file-wrap">
                  <div class="chat-file-row">${element}${
                    file.storedPath
                      ? ''
                      : `<button type="button" class="chat-store-btn" data-store-attachment="${escapeHtml(
                          file.id
                        )}">存入</button>`
                  }</div>
                  ${
                    file.storedPath
                      ? `<div class="chat-store-note">已存入工作区：${escapeHtml(file.storedPath)}</div>`
                      : ''
                  }
                </div>`;
              })
              .join('')}</div>`
          : ''
      }
    </div>`;
  }

  function ensureXlsx() {
    if (window.XLSX) return Promise.resolve();
    if (window.__xlsxLoading) return window.__xlsxLoading;
    window.__xlsxLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/xlsx.full.min.js';
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('表格组件加载失败（/vendor/xlsx.full.min.js）'));
      document.head.appendChild(script);
    });
    return window.__xlsxLoading;
  }

  function fileViewerKind(file) {
    const name = String((file && file.name) || '');
    const mime = String((file && file.mime) || '');
    const ext = fileExtension(name);
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (['xlsx', 'xls', 'xlsm'].includes(ext)) return 'sheet';
    if (ext === 'md' || ext === 'markdown') return 'markdown';
    if (['txt', 'log', 'csv', 'tsv', 'json', 'yaml', 'yml', 'ini', 'conf', 'xml'].includes(ext)) return 'text';
    return 'other';
  }

  async function openMedia(url, type, name) {
    if (!url) return;
    const viewer = $('#mediaViewer');
    const stage = $('#mediaStage');
    if (!viewer || !stage) return;
    const caption = $('#mediaCaption');
    const docTypes = ['markdown', 'text', 'pdf', 'sheet'];
    viewer.classList.toggle('doc-mode', docTypes.includes(type));
    viewer.hidden = false;
    document.body.style.overflow = 'hidden';
    if (type === 'video') {
      if (caption) caption.textContent = name || '';
      stage.innerHTML = `<video src="${url}" controls autoplay playsinline></video>`;
      return;
    }
    if (type === 'image') {
      if (caption) caption.textContent = name || '';
      stage.innerHTML = `<img src="${url}" alt="${escapeHtml(name || '')}">`;
      return;
    }
    if (type === 'sheet') {
      if (caption) caption.textContent = name || '';
      stage.innerHTML = '<div class="doc-loading">正在解析表格…</div>';
      try {
        await ensureXlsx();
        const response = await fetch(url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const buffer = await response.arrayBuffer();
        const workbook = window.XLSX.read(buffer, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        const tableHtml = window.XLSX.utils.sheet_to_html(workbook.Sheets[sheetName], { editable: false });
        stage.innerHTML = `<article class="doc-view sheet-view">
          <div class="doc-bar"><span>${escapeHtml(name || '表格')} · 共 ${
            workbook.SheetNames.length
          } 个工作表 · 显示「${escapeHtml(sheetName)}」</span><a href="${escapeHtml(url)}?download=1" download>下载</a></div>
          <div class="sheet-scroll">${tableHtml}</div>
        </article>`;
      } catch (error) {
        stage.innerHTML = `<div class="doc-error">打不开表格：${escapeHtml(String((error && error.message) || error))}</div>`;
      }
      return;
    }
    if (type === 'pdf') {
      if (caption) caption.textContent = name || '';
      const absolute = new URL(url, location.href).href;
      stage.innerHTML = `<iframe class="doc-frame" src="/pdfjs/viewer.html?file=${encodeURIComponent(
        absolute
      )}" title="PDF"></iframe>`;
      return;
    }
    if (type === 'text' || type === 'markdown') {
      if (caption) caption.textContent = name || '';
      stage.innerHTML = '<div class="doc-loading">正在打开…</div>';
      try {
        const response = await fetch(url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const raw = await response.text();
        const body =
          type === 'markdown' ? renderMarkdown(raw) : `<pre class="doc-text">${escapeHtml(raw)}</pre>`;
        stage.innerHTML = `<article class="doc-view">
          <div class="doc-bar"><span>${escapeHtml(name || '文档')}</span><a href="${escapeHtml(url)}?download=1" download>下载</a></div>
          ${body}
        </article>`;
      } catch (error) {
        stage.innerHTML = `<div class="doc-error">打不开：${escapeHtml(String((error && error.message) || error))}</div>`;
      }
      return;
    }
    if (caption) caption.textContent = name || '';
    stage.innerHTML = `<a class="btn btn-primary" href="${url}" target="_blank" rel="noreferrer">下载文件</a>`;
  }

  function closeMedia() {
    const viewer = $('#mediaViewer');
    if (!viewer || viewer.hidden) return;
    viewer.hidden = true;
    viewer.classList.remove('doc-mode');
    $('#mediaStage').innerHTML = '';
    $('#mediaCaption').textContent = '';
    document.body.style.overflow = '';
  }

  function formatTime(iso) {
    if (!iso) return '--:--';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '--:--';
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  function formatDuration(ms) {
    const totalSeconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (totalSeconds < 60) return `${totalSeconds} 秒`;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes < 60) return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    const restMinutes = minutes % 60;
    return restMinutes ? `${hours} 小时 ${restMinutes} 分` : `${hours} 小时`;
  }

  // 微信风格的会话时间：当天只显示时分，昨天 / 更早显示日期
  function formatChatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    const hm = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    if (date.toDateString() === now.toDateString()) return hm;
    const yesterday = new Date(now.getTime() - 86400000);
    if (date.toDateString() === yesterday.toDateString()) return '昨天 ' + hm;
    const sameYear = date.getFullYear() === now.getFullYear();
    const day = date.toLocaleDateString('zh-CN', sameYear
      ? { month: 'numeric', day: 'numeric' }
      : { year: 'numeric', month: 'numeric', day: 'numeric' });
    return day + ' ' + hm;
  }

  function isNearBottom(el, threshold = 90) {
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
  }

  function parseDateValue(value) {
    const text = String(value || '');
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return new Date(value);
  }

  function formatDateTime(iso) {
    if (!iso) return '未设置';
    const date = parseDateValue(iso);
    if (Number.isNaN(date.getTime())) return '未设置';
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) {
      return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
    }
    return date.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function formatBytes(bytes) {
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = Number(bytes) || 0;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }
    return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
  }

  function statusInfo(status) {
    return STATUS[status] || { label: status || '未知', className: 'queued' };
  }

  // 任务进度条：让人一眼看到“它在动”
  function taskProgressBar(task, compact = false) {
    // 当前进度为主；历史最高只作为旁注，避免“看起来卡在 92%”
    const current = Math.max(0, Math.min(100, Number(task && task.progress) || 0));
    const peak = Math.max(0, Math.min(100, Number(task && task.progressPeak) || 0));
    const running = ['assigned', 'running'].includes(task.status);
    const className = compact ? 'task-progress compact' : 'task-progress';
    const peakNote = peak > current + 3 ? `<span class="task-progress-peak">最高 ${peak}%</span>` : '';
    const lastAt = task && task.updatedAt ? Date.parse(task.updatedAt) : 0;
    const idleMin = lastAt ? Math.floor((Date.now() - lastAt) / 60000) : 0;
    const idleText =
      idleMin >= 120
        ? `${Math.round(idleMin / 60)} 小时`
        : idleMin >= 60
          ? '1 小时+'
          : `${idleMin} 分钟`;
    const idleNote =
      running && idleMin >= 3 && idleMin < 240
        ? `<span class="task-progress-idle${idleMin >= 10 ? ' stale' : ''}">${idleMin >= 10 ? '停滞' : '活跃'} ${idleText}</span>`
        : '';
    return `<div class="${className}${running ? ' active' : ''}">
      <div class="task-progress-track"><div class="task-progress-fill" style="width:${current}%"></div></div>
      <span class="task-progress-text">${current}%</span>
      ${compact ? '' : peakNote}${compact ? '' : idleNote}
      ${compact && idleNote ? `<span class="task-progress-idle${idleMin >= 10 ? ' stale' : ''}">${idleMin >= 10 ? '停滞' : '活跃'} ${idleText}</span>` : ''}
    </div>`;
  }

  function statusPill(status) {
    const info = statusInfo(status);
    return `<span class="status-pill status-${info.className}">${escapeHtml(info.label)}</span>`;
  }

  function taskById(taskId) {
    return state.tasks.find((task) => task.id === taskId);
  }

  function nodeById(nodeId) {
    return state.nodes.find((node) => node.id === nodeId);
  }

  function taskAssignee(task) {
    if (!task) return '未分配';
    if (task.assigneeType === 'human') return task.assigneeName || '人工';
    if (task.assigneeType === 'node') {
      const node = nodeById(task.assigneeId);
      return node ? `${node.digitalHuman.name} · ${node.name}` : task.assigneeName || '工作站';
    }
    return '等待匹配';
  }

  function taskAutoModeLabel(task) {
    if (!task) return '12 轮上限';
    if (task.inputWaiting) return '待补参考';
    if (task.autoMode === 'unbounded') return '干完为止';
    if (task.autoMode === 'milestone') {
      if (!task.milestone) return '里程碑待定';
      return task.milestoneConfirmed ? '按里程碑' : '里程碑待确认';
    }
    return '12 轮上限';
  }

  function isInternalArtifact(artifact) {
    const name = String((artifact && artifact.name) || '').split(/[\\/]/).pop();
    return /^(\.?probe|_probe|probe\.|\.write_test)/i.test(name);
  }

  function artifactChipMarkup(artifact) {
    if (!artifact) return '';
    const kind = fileViewerKind({ name: artifact.name, mime: artifact.mime });
    const ext = (fileExtension(artifact.name) || 'FILE').toUpperCase().slice(0, 4);
    return `<button type="button" class="artifact-chip" data-media-url="${escapeHtml(
      artifact.url
    )}" data-media-type="${kind}" data-media-name="${escapeHtml(
      artifact.name
    )}"><span class="artifact-ext">${escapeHtml(ext)}</span><span class="artifact-name">${escapeHtml(
      artifact.name
    )}</span></button>`;
  }
  function taskCard(task) {
    if (!task) return '';
    const progress = Math.max(0, Math.min(100, Number(task.progress) || 0));
    const visibleArtifacts = (task.artifacts || []).filter((artifact) => !isInternalArtifact(artifact));
    const rankedArtifacts = visibleArtifacts
      .slice()
      .sort((a, b) => (b.core === true ? 1 : 0) - (a.core === true ? 1 : 0));
    const artifacts = rankedArtifacts
      .slice(0, 4)
      .map((artifact) => {
        const kind = fileViewerKind({ name: artifact.name, mime: artifact.mime });
        const ext = (fileExtension(artifact.name) || 'FILE').toUpperCase().slice(0, 4);
        return `<button type="button" class="artifact-chip" data-media-url="${escapeHtml(
          artifact.url
        )}" data-media-type="${kind}" data-media-name="${escapeHtml(
          artifact.name
        )}"><span class="artifact-ext">${escapeHtml(ext)}</span><span class="artifact-name">${escapeHtml(
          artifact.name
        )}</span></button>`;
      })
      .join('');
    const moreArtifacts =
      visibleArtifacts.length > 4
        ? `<span class="artifact-more">+${visibleArtifacts.length - 4}</span>`
        : '';
    const preview =
      rankedArtifacts.find((artifact) => artifact.core === true && artifact.thumbUrl) ||
      rankedArtifacts.find((artifact) => artifact.thumbUrl);
    return `<div class="task-card" data-task-id="${escapeHtml(task.id)}">
      <div class="task-card-head">
        <div class="task-card-title">${escapeHtml(task.title)}</div>
        ${statusPill(task.status)}
      </div>
      <div class="task-card-meta">
        <span>${escapeHtml(taskAssignee(task))}</span>
        ${Number(task.round) > 1 ? `<span>第 ${Number(task.round)} 轮</span>` : ''}
        ${task.autoContinue === false ? '' : `<span>${escapeHtml(taskAutoModeLabel(task))}</span>`}
        <span>进度 ${progress}%</span>
        ${task.dueAt ? `<span>截止 ${escapeHtml(formatDateTime(task.dueAt))}</span>` : ''}
        ${(task.requiredCapabilities || []).length ? `<span>${escapeHtml((task.requiredCapabilities || []).join(' / '))}</span>` : ''}
      </div>
      <div class="progress"><i style="width:${progress}%"></i></div>
      ${
        (task.tags || []).length
          ? `<div class="task-tags">${(task.tags || [])
              .map((tag) => `<span class="task-tag">#${escapeHtml(tag)}</span>`)
              .join('')}</div>`
          : ''
      }
      ${
        (task.subtasks || []).length || (task.comments || []).length || (task.blockedBy || []).length
          ? `<div class="task-card-stats">
              <span>${(task.subtasks || []).filter((item) => item.done).length}/${
                (task.subtasks || []).length
              } 子任务</span>
              <span>${(task.comments || []).length} 评论</span>
              ${(task.blockedBy || []).length ? `<span>阻塞 ${(task.blockedBy || []).length}</span>` : ''}
            </div>`
          : ''
      }      ${preview ? `<button type="button" class="task-card-preview-btn" data-media-url="${preview.url}" data-media-type="${String(preview.mime || '').startsWith('video/') ? 'video' : 'image'}" data-media-name="${escapeHtml(preview.name)}"><img class="task-card-preview" src="${preview.thumbUrl || preview.url}" alt="${escapeHtml(preview.name)}" loading="lazy" decoding="async"></button>` : ''}
      ${task.status === 'failed' && task.summary ? `<div class="task-card-error">${escapeHtml(String(task.summary).slice(0, 240))}</div>` : ''}
      ${(task.inputAttachments || []).length ? `<div class="task-refs"><span class="task-refs-label">参考素材</span>${attachmentGrid(task.inputAttachments)}</div>` : ''}
      ${artifacts ? `<div class="task-artifacts">${artifacts}${moreArtifacts}</div>` : ''}
      ${
        task.status === 'draft'
          ? `<div class="task-draft-actions">
              <button class="btn btn-primary btn-sm" type="button" data-task-action="confirm-draft" data-task-id="${escapeHtml(
                task.id
              )}">确认开工</button>
              <button class="btn btn-ghost btn-sm" type="button" data-task-action="cancel" data-task-id="${escapeHtml(
                task.id
              )}">取消</button>
            </div>`
          : ''
      }
    </div>`;
  }

  function messageHtml(message) {
    if (!message) return '';
    if (message.senderType === 'system') {
      return `<div class="message system"><div class="system-text">${escapeHtml(message.text)}</div></div>`;
    }
    if (message.senderType === 'task') {
      const task = taskById(message.taskId) || message.task;
      return `<div class="message task-message">${taskCard(task)}</div>`;
    }
    const isDigital = message.senderType === 'digital';
    const node = isDigital ? nodeById(message.senderId) : null;
    const senderUser = isDigital ? null : state.users.find((user) => user.id === message.senderId);
    const avatar = isDigital
      ? (node && node.digitalHuman.avatar) || message.senderName.slice(0, 1)
      : (senderUser && senderUser.name ? senderUser.name : message.senderName || '人').slice(0, 1);
    const color = isDigital && node ? safeColor(node.digitalHuman.color) : '#52718d';
    const robotAvatar = isDigital && node ? nodeRobotAvatar(node) : '';
    const isSelf = !isDigital && message.senderType === 'user' && state.user && message.senderId === state.user.id;
    const mentionedMe =
      !isDigital &&
      Array.isArray(message.mentions) &&
      Boolean(
        state.user &&
          message.mentions.some(
            (mention) => mention.type === 'user' && mention.id === state.user.id
          )
      );
    const resultTask = isDigital && message.taskId ? taskById(message.taskId) : null;
    const completionClaim = /已完成|产物已上传|等待验收/i.test(String(message.text || ''));
    const failedResult = resultTask && resultTask.status === 'failed' && completionClaim;
    const displayText = failedResult
      ? `任务实际未完成：${String(resultTask.summary || '未产生有效交付物').slice(0, 600)}`
      : message.text;
    const isResultMessage = /已完成|执行失败|失败|已上传|等待验收|未完成/i.test(String(message.text || ''));
    const allResultArtifacts =
      isResultMessage && !failedResult && resultTask && Array.isArray(resultTask.artifacts)
        ? resultTask.artifacts
            .filter((artifact) => !isInternalArtifact(artifact))
            .map((artifact) => ({ ...artifact, downloadUrl: artifact.downloadUrl || artifact.url }))
        : [];
    const coreResultArtifacts = allResultArtifacts.filter((artifact) => artifact.core);
    const shownResultArtifacts = coreResultArtifacts.length
      ? coreResultArtifacts
      : allResultArtifacts.slice(0, 3);
    const restResultArtifacts = allResultArtifacts.filter(
      (artifact) => !shownResultArtifacts.includes(artifact)
    );
    const resultLabel = coreResultArtifacts.length ? '核心交付' : '任务产物';
    if (isDigital && displayText) {
      ttsTexts.set(String(message.id || message.seq || ''), String(displayText).slice(0, 800));
    }
    if (message.recalled) {
      return `<div class="message system"><div class="system-text">${
        isSelf ? '你撤回了一条消息' : `${escapeHtml(message.senderName || '对方')} 撤回了一条消息`
      }</div></div>`;
    }
    return `<div class="message ${isDigital ? 'digital' : 'user'}${isSelf ? ' self' : ''}${message.pending ? ' pending' : ''}${mentionedMe ? ' mention-me' : ''}" data-message-id="${escapeHtml(
      message.id
    )}" data-message-self="${isSelf ? '1' : '0'}" data-message-digital="${isDigital ? '1' : '0'}" data-message-time="${escapeHtml(
      message.createdAt || ''
    )}">
      <div class="message-avatar" style="color:${color};border-color:${color}44;background:${color}12">${
        robotAvatar
          ? `<img src="${robotAvatar}" alt="">`
          : senderUser && senderUser.avatarUrl
            ? `<img src="${escapeHtml(senderUser.avatarUrl)}" alt="">`
            : escapeHtml(avatar)
      }</div>
      <div class="message-body">
        <div class="message-meta"><strong>${escapeHtml(message.senderName)}</strong>
          ${isDigital ? '<span class="badge accent">数字人</span>' : ''}
          ${message.kind === 'plan' ? '<span class="badge plan-badge">先给的方案</span>' : ''}
          ${message.kind === 'report' ? '<span class="badge">交付报告</span>' : ''}
          <time>${escapeHtml(formatTime(message.createdAt))}</time>
          ${mentionedMe ? '<span class="mention-you">@你</span>' : ''}
          ${
            message.intent === 'new_task'
              ? '<span class="intent-badge new">新任务</span>'
              : message.intent === 'clarify'
                ? '<span class="intent-badge merge">并入任务</span>'
                : message.intent === 'chat'
                  ? '<span class="intent-badge chat">对话</span>'
                  : ''
          }
          ${
            isDigital && message.durationMs
              ? `<span class="message-duration" title="AI 执行时长">思考 ${escapeHtml(
                  formatDuration(message.durationMs)
                )}</span>`
              : ''
          }
          ${
            isDigital && displayText
              ? `<button class="tts-btn" type="button" data-tts="${escapeHtml(
                  String(message.id || message.seq || '')
                )}" aria-label="朗读这条消息"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 9v6h3l5 4V5L7 9H4z" stroke-linejoin="round"/><path d="M16 8.5a5 5 0 010 7" stroke-linecap="round"/></svg></button>`
              : ''
          }
        </div>
        ${displayText ? `<div class="message-text">${renderMarkdown(displayText)}</div>` : ''}
        ${chatAttachmentBlock(message.attachments)}
        ${
          Array.isArray(message.reportImages) && message.reportImages.length
            ? `<div class="chat-gallery report-gallery">${message.reportImages
                .map(
                  (img) =>
                    `<figure class="chat-image"><button type="button" data-media-url="${escapeHtml(
                      img.url
                    )}" data-media-type="image" data-media-name="${escapeHtml(img.name)}"><img src="${escapeHtml(
                      img.url
                    )}" alt="${escapeHtml(img.name)}" loading="lazy" /></button><figcaption><span>${escapeHtml(
                      img.name
                    )}</span></figcaption></figure>`
                )
                .join('')}</div>`
            : ''
        }
        ${
          Array.isArray(message.artifacts) && message.artifacts.length
            ? `<div class="task-result-artifacts"><span class="task-result-label">任务成果</span><div class="task-artifacts">${message.artifacts
                .slice(0, 8)
                .map((artifact) => artifactChipMarkup(artifact))
                .join('')}${
                message.artifacts.length > 8
                  ? `<span class="artifact-more">+${message.artifacts.length - 8}</span>`
                  : ''
              }</div></div>`
            : ''
        }
        ${
          shownResultArtifacts.length
            ? `<div class="task-result-artifacts"><span class="task-result-label">${resultLabel}</span>${chatAttachmentBlock(
                shownResultArtifacts
              )}${
                restResultArtifacts.length
                  ? `<details class="artifact-more-details"><summary>还有 ${restResultArtifacts.length} 个中间文件</summary>${chatAttachmentBlock(
                      restResultArtifacts
                    )}</details>`
                  : ''
              }</div>`
            : ''
        }
      </div>
    </div>`;
  }

  function busy(button, label) {
    if (!button) return () => {};
    const original = button.textContent;
    button.disabled = true;
    button.textContent = label;
    return () => {
      button.disabled = false;
      button.textContent = original;
    };
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && typeof options.body === 'string' && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(path, { ...options, headers });
    let data = {};
    try {
      data = await response.json();
    } catch (_) {}
    if (response.status === 401) {
      showLogin();
      const err = new Error(data.error || '请先登录');
      err.status = 401;
      throw err;
    }
    if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
    return data;
  }

  function toast(message) {
    const el = $('#toast');
    $('#toastText').textContent = message;
    el.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove('show'), 3600);
  }

  function reportBootError(label, detail) {
    try {
      let box = document.getElementById('bootErrorBox');
      if (!box) {
        box = document.createElement('pre');
        box.id = 'bootErrorBox';
        box.style.cssText =
          'position:fixed;left:8px;right:8px;bottom:8px;z-index:99999;max-height:44vh;overflow:auto;margin:0;padding:10px;border-radius:10px;background:rgba(0,0,0,.88);color:#ffd9d9;font:11px/1.5 monospace;white-space:pre-wrap';
        document.body.appendChild(box);
      }
      box.textContent += label + ' :: ' + detail + '\n';
    } catch (_) {}
  }

  window.addEventListener('error', (event) => {
    const detail = `${event.message || 'error'} @ ${String(event.filename || '').split('/').pop()}:${event.lineno || 0}`;
    reportBootError('脚本错误', detail);
  });

  // 兜底：任何未捕获的异步错误都给用户一个可见提示，绝不静默
  document.addEventListener('pointerdown', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('button, .btn, .seg-btn, .nav-item') : null;
    if (!button) return;
    button.classList.add('tapped');
    setTimeout(() => button.classList.remove('tapped'), 180);
  }, { passive: true });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event && event.reason;
    const message = String((reason && reason.message) || reason || '未知错误');
    try {
      toast('操作失败：' + message);
    } catch (_) {}
  });

  async function doLogout() {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (_) {}
    state.booted = false;
    state.user = null;
    if (state.ws) state.ws.close();
    showLogin();
  }

  function openLandingLogin(open) {
    const panel = document.getElementById('landingLogin');
    if (!panel) return;
    panel.hidden = !open;
    if (open) setTimeout(() => document.getElementById('loginUser')?.focus(), 60);
  }

  function bindLanding() {
    ['#landingLoginBtn', '#landingLoginBtn2'].forEach((selector) => {
      const btn = document.querySelector(selector);
      if (btn && !btn.dataset.bound) {
        btn.dataset.bound = '1';
        btn.addEventListener('click', () => openLandingLogin(true));
      }
    });
    const close = document.getElementById('landingLoginClose');
    if (close && !close.dataset.bound) {
      close.dataset.bound = '1';
      close.addEventListener('click', () => openLandingLogin(false));
    }
    const panel = document.getElementById('landingLogin');
    if (panel && !panel.dataset.bound) {
      panel.dataset.bound = '1';
      panel.addEventListener('click', (event) => {
        if (event.target === panel) openLandingLogin(false);
      });
    }
  }

  function showLogin() {
    state.user = null;
    if (state.ws) {
      try {
        state.ws.close();
      } catch (_) {}
    }
    $('#app').hidden = true;
    $('#loginScreen').hidden = false;
    $('#loginError').textContent = '';
    bindLanding();
    openLandingLogin(false);
    try {
      const lastUser = localStorage.getItem('cf_last_username');
      const userInput = $('#loginUser');
      if (lastUser && userInput && !userInput.value) userInput.value = lastUser;
    } catch (_) {}
    const button = $('#loginBtn');
    if (button) {
      button.disabled = false;
      button.textContent = '进入工作区';
    }
  }

  function enterApp(user) {
    state.user = user;
    try {
      const bootError = document.getElementById('bootErrorBox');
      if (bootError) bootError.remove();
    } catch (_) {}
    $('#loginScreen').hidden = true;
    $('#app').hidden = false;
    renderUserChip();
  }

  function renderUserChip() {
    const user = state.user;
    if (!user) return;
    const nameEl = $('#userName');
    const avatarEl = $('#userAvatar');
    if (nameEl) nameEl.textContent = user.name;
    if (avatarEl) {
      avatarEl.innerHTML = user.avatarUrl
        ? `<img src="${escapeHtml(user.avatarUrl)}" alt="">`
        : escapeHtml((user.name || '苦').slice(0, 1));
    }
    const chip = $('#userChip');
    if (chip) chip.title = `${user.name} · ${user.role === 'admin' ? '管理员' : '成员'}`;
  }

  async function loadNotifications() {
    try {
      const data = await api('/api/notifications');
      state.notifications = data.notifications || [];
      state.notificationUnread = Number(data.unread) || 0;
      renderNotifyBadge();
    } catch (_) {}
  }

  function renderNotifyBadge() {
    const dot = $('#notifyDot');
    if (!dot) return;
    dot.hidden = state.notificationUnread <= 0;
    dot.textContent = state.notificationUnread > 9 ? '9+' : String(state.notificationUnread || '');
  }

  function renderNotifications() {
    const list = state.notifications || [];
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">NOTIFICATIONS</span><h1>通知</h1><p>任务分配、评论和 @ 提醒。</p></div>
        <div class="page-actions">
          <button class="btn btn-ghost" id="notificationsReadAll" ${state.notificationUnread ? '' : 'disabled'}>全部标为已读</button>
        </div>
      </div>
      ${
        list.length
          ? `<div class="notification-list">${list
              .map(
                (item) => `<button class="notification-row ${item.read ? 'read' : ''}" type="button" data-notification-id="${escapeHtml(
                  item.id
                )}">
                  <span class="notification-dot"></span>
                  <span class="notification-main"><strong>${escapeHtml(item.title || '通知')}</strong><span>${escapeHtml(
                    item.text || ''
                  )}</span><small>${escapeHtml(formatDateTime(item.createdAt))}</small></span>
                  <span class="badge">${item.type === 'comment' ? '评论' : item.type === 'due' ? '到期' : item.type === 'review' ? '验收' : item.type === 'failure' ? '失败' : '任务'}</span>
                </button>`
              )
              .join('')}</div>`
          : '<div class="empty-state"><strong>还没有通知</strong><span>任务分配、评论和 @ 会出现在这里。</span></div>'
      }
    </div>`;
    $('#notificationsReadAll').addEventListener('click', async () => {
      try {
        await api('/api/notifications/read', { method: 'POST', body: '{}' });
        state.notifications = state.notifications.map((item) => ({ ...item, read: true }));
        state.notificationUnread = 0;
        renderNotifyBadge();
        renderNotifications();
      } catch (err) {
        toast(err.message);
      }
    });
    $('#view').querySelectorAll('[data-notification-id]').forEach((button) => {
      button.addEventListener('click', async () => {
        const item = state.notifications.find((entry) => entry.id === button.dataset.notificationId);
        if (!item) return;
        if (!item.read) {
          try {
            await api('/api/notifications/read', {
              method: 'POST',
              body: JSON.stringify({ ids: [item.id] }),
            });
          } catch (_) {}
          item.read = true;
          state.notificationUnread = Math.max(0, state.notificationUnread - 1);
          renderNotifyBadge();
        }
        if (item.taskId) {
          openTask(item.taskId);
        } else if (item.roomId) {
          const project = state.projects.find((entry) => entry.roomId === item.roomId);
          if (project) {
            await switchProject(project.id);
            setView('chat');
          }
        }
      });
    });
  }

  function applyUserUpdate(user) {
    if (!user) return;
    state.user = { ...(state.user || {}), ...user };
    const index = state.users.findIndex((item) => item.id === user.id);
    if (index >= 0) state.users[index] = { ...state.users[index], ...user };
    else state.users.push(user);
    renderUserChip();
    if (state.view === 'admin') renderAdmin();
    if (state.view === 'chat') renderMessages();
  }

  async function startApp() {
    const data = await api('/api/bootstrap');
    state.rooms = data.rooms || [];
    state.projects = data.projects || [];
    state.nodes = data.nodes || [];
    state.tasks = data.tasks || [];
    state.users = data.users || [];
    const last = readLastPosition();
    const lastProjectId = last ? (state.projects.find((item) => item.id === last.projectId) || {}).id : '';
    state.currentProjectId =
      state.currentProjectId || lastProjectId || (state.projects[0] && state.projects[0].id) || '';
    const project = state.projects.find((item) => item.id === state.currentProjectId);
    state.currentRoomId =
      state.currentRoomId || (project && project.roomId) || (state.rooms[0] && state.rooms[0].id) || '';
    enterApp(data.user);
    bindUI();
    renderSidebar();
    await loadNotifications();
    await switchProject(state.currentProjectId, true);
    const allowedViews = ['chat', 'board', 'calendar', 'nodes', 'tasks', 'files', 'report', 'admin', 'notifications', 'settings', 'profile'];
    if (last && last.view && last.view !== 'chat' && allowedViews.includes(last.view)) {
      setView(last.view);
    }
    connectWs();
    state.booted = true;
  }

  async function boot() {
    applyFontScale(currentFontScale());
    window.addEventListener('offline', () => setNetworkBanner(true, '设备离线，等待网络恢复…'));
    window.addEventListener('online', () => {
      setNetworkBanner(false);
      connectWs();
    });
    const syncAppHeight = () => {
      const vv = window.visualViewport;
      const h = Math.round(vv ? vv.height : window.innerHeight);
      if (h > 0) document.documentElement.style.setProperty('--app-h', h + 'px');
    };
    syncAppHeight();
    window.addEventListener('resize', syncAppHeight);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncAppHeight);
      window.visualViewport.addEventListener('scroll', syncAppHeight);
    }
    bindLogin();
    try {
      const me = await api('/api/me');
      await startApp(me.user);
    } catch (err) {
      // 未登录是落地页的正常状态，不该被当成"启动失败"
      if (err && err.status === 401) {
        showLogin();
        return;
      }
      const message = String((err && err.message) || '未知错误');
      const box = document.getElementById('loginError');
      if (box) box.textContent = '启动失败：' + message;
      reportBootError('启动失败', message + ' | ' + String((err && err.stack) || '').slice(0, 300));
      showLogin();
    }
  }

  function bindLogin() {
    $('#loginForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = $('#loginBtn');
      button.disabled = true;
      button.textContent = '正在进入…';
      $('#loginError').textContent = '';
      try {
        const result = await api('/api/login', {
          method: 'POST',
          body: JSON.stringify({
            username: $('#loginUser').value.trim(),
            password: $('#loginPass').value,
          }),
        });
        try {
          localStorage.setItem('cf_last_username', $('#loginUser').value.trim());
        } catch (_) {}
        await startApp(result.user);
      } catch (err) {
        $('#loginError').textContent = err.message;
        button.disabled = false;
        button.textContent = '进入工作区';
      }
    });
    const logoutBtn = $('#logoutBtn');
    if (logoutBtn) logoutBtn.addEventListener('click', doLogout);
  }

  let uiBound = false;
  function bindUI() {
    if (uiBound) return;
    uiBound = true;

    $('#menuBtn').addEventListener('click', () => {
      setSidebarOpen(!$('#sidebar').classList.contains('open'));
    });
    $('#sidebarClose').addEventListener('click', () => setSidebarOpen(false));
    $('#sidebarBackdrop').addEventListener('click', () => setSidebarOpen(false));
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setSidebarOpen(false);
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 980) setSidebarOpen(false);
    });
    const userChipBtn = $('#userChip');
    if (userChipBtn) userChipBtn.addEventListener('click', () => setView('profile'));
    const notifyBtn = $('#notifyBtn');
    if (notifyBtn) notifyBtn.addEventListener('click', () => setView('notifications'));
    const projectSearch = $('#projectSearch');
    if (projectSearch) {
      projectSearch.addEventListener('input', () => {
        state.projectQuery = projectSearch.value;
        renderSidebar();
        const next = $('#projectSearch');
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      });
    }
    const showArchivedBtn = $('#showArchivedBtn');
    if (showArchivedBtn) {
      showArchivedBtn.addEventListener('click', () => {
        state.projectShowArchived = !state.projectShowArchived;
        renderSidebar();
      });
    }
    $$('.nav-item').forEach((button) => {
      button.addEventListener('click', () => {
        setView(button.dataset.view);
        setSidebarOpen(false);
      });
    });
    document.querySelectorAll('[data-view="nodes"].side-link').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        setView('nodes');
        setSidebarOpen(false);
      });
    });

    const inlineNewProject = $('#newProjectInlineBtn');
    if (inlineNewProject) {
      inlineNewProject.addEventListener('click', () => {
        setSidebarOpen(false);
        openProjectModal();
      });
    }
    const newTaskTopBtn = $('#newTaskBtnTop');
    if (newTaskTopBtn) newTaskTopBtn.addEventListener('click', () => openTaskModal());
    $('#taskModalClose').addEventListener('click', closeTaskModal);
    $('#taskCancel').addEventListener('click', closeTaskModal);
    $('#taskModal').addEventListener('click', (event) => {
      if (event.target === $('#taskModal')) closeTaskModal();
    });
    $('#taskTemplate').addEventListener('change', (event) => applyTaskTemplate(event.target.value));
    $('#taskMode').addEventListener('change', () => updateModeFields());
    $('#taskNode').addEventListener('change', () => {
      const node = nodeById($('#taskNode').value);
      if (node) $('#taskCaps').value = node.capabilities.join(',');
    });
    $('#taskForm').addEventListener('submit', submitTaskForm);
    bindTaskDrop();
    $('#taskAttachList').addEventListener('click', (event) => {
      const remove = event.target.closest('[data-remove-task-file]');
      if (!remove) return;
      state.taskPendingFiles.splice(Number(remove.dataset.removeTaskFile), 1);
      renderTaskFiles();
    });
    $('#drawerClose').addEventListener('click', closeDrawer);
    $('#newProjectBtn').addEventListener('click', () => {
      setSidebarOpen(false);
      openProjectModal();
    });
    $('#projectModalClose').addEventListener('click', closeProjectModal);
    $('#projectCancel').addEventListener('click', closeProjectModal);
    $('#projectModal').addEventListener('click', (event) => {
      if (event.target === $('#projectModal')) closeProjectModal();
    });
    $('#projectForm').addEventListener('submit', submitProjectForm);
    $('#projectMembersClose').addEventListener('click', closeProjectMembersModal);
    const pmModal = $('#projectMembersModal');
    if (pmModal && pmModal.dataset.tabsBound !== '1') {
      pmModal.dataset.tabsBound = '1';
      pmModal.addEventListener('click', (event) => {
        const tab = event.target && event.target.closest ? event.target.closest('[data-pm-tab]') : null;
        if (!tab) return;
        event.preventDefault();
        activateProjectMemberTab(tab.getAttribute('data-pm-tab'));
        syncSettingsFooter();
      });
    }
    const doneBtn = $('#projectMembersDone');
    if (doneBtn) doneBtn.addEventListener('click', closeProjectMembersModal);
    const cancelBtn = $('#projectSettingsCancel');
    if (cancelBtn) cancelBtn.addEventListener('click', closeProjectMembersModal);
    $('#projectMembersModal').addEventListener('click', (event) => {
      if (event.target === $('#projectMembersModal')) closeProjectMembersModal();
    });
    $('#projectAddMember').addEventListener('click', async () => {
      const project = state.projects.find((item) => item.id === state.projectMembersProjectId);
      const userId = $('#projectMemberSelect').value;
      if (!project || !userId) return;
      $('#projectMemberError').textContent = '';
      try {
        const data = await api(`/api/projects/${encodeURIComponent(project.id)}/members`, {
          method: 'POST',
          body: JSON.stringify({ userId }),
        });
        upsertProject(data.project);
        renderProjectMembersModal();
        toast('成员已加入项目');
      } catch (err) {
        $('#projectMemberError').textContent = err.message;
      }
    });
    $('#projectInviteBtn').addEventListener('click', async () => {
      const project = state.projects.find((item) => item.id === state.projectMembersProjectId);
      if (!project) return;
      $('#projectMemberError').textContent = '';
      const restoreInvite = busy($('#projectInviteBtn'), '生成中…');
      try {
        const data = await api(`/api/projects/${encodeURIComponent(project.id)}/invites`, {
          method: 'POST',
        });
        const input = $('#projectInviteUrl');
        input.value = data.inviteUrl || '';
        $('#projectInviteResult').hidden = false;
        input.select();
        try {
          await navigator.clipboard.writeText(input.value);
          toast('邀请链接已复制，7 天内有效');
        } catch (_) {
          toast('邀请链接已生成，请手动复制');
        }
      } catch (err) {
        $('#projectMemberError').textContent = err.message;
      } finally {
        restoreInvite();
      }
    });
    $('#projectInviteCopy').addEventListener('click', async () => {
      const input = $('#projectInviteUrl');
      if (!input.value) return;
      input.select();
      try {
        await navigator.clipboard.writeText(input.value);
        toast('邀请链接已复制');
      } catch (_) {
        toast('请手动复制');
      }
    });
    $('#projectMemberList').addEventListener('click', async (event) => {
      const button = event.target.closest('[data-remove-project-member]');
      if (!button) return;
      const project = state.projects.find((item) => item.id === state.projectMembersProjectId);
      if (!project) return;
      if (!window.confirm('确定把这个成员移出项目吗？')) return;
      try {
        const data = await api(
          `/api/projects/${encodeURIComponent(project.id)}/members/${encodeURIComponent(
            button.dataset.removeProjectMember
          )}`,
          { method: 'DELETE' }
        );
        upsertProject(data.project);
        renderProjectMembersModal();
        toast('成员已移出项目');
      } catch (err) {
        $('#projectMemberError').textContent = err.message;
      }
    });
    $('#mediaClose').addEventListener('click', closeMedia);
    $('#mediaViewer').addEventListener('click', (event) => {
      if (event.target === $('#mediaViewer')) closeMedia();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeMedia();
        closeProjectModal();
        closeProjectMembersModal();
      }
    });
    window.addEventListener('dragover', (event) => {
      if (hasFileDrag(event)) event.preventDefault();
    });
    window.addEventListener('drop', (event) => {
      if (hasFileDrag(event)) event.preventDefault();
    });

    $('#view').addEventListener('click', (event) => {
      const removeFile = event.target.closest('[data-remove-file]');
      if (removeFile) {
        event.preventDefault();
        state.pendingFiles.splice(Number(removeFile.dataset.removeFile), 1);
        renderPendingFiles();
        return;
      }
      const media = event.target.closest('[data-media-url]');
      if (media) {
        event.preventDefault();
        event.stopPropagation();
        openMedia(media.dataset.mediaUrl, media.dataset.mediaType, media.dataset.mediaName);
        return;
      }
      const artifact = event.target.closest('[data-artifact-link]');
      if (artifact) return;
      const card = event.target.closest('[data-task-id]');
      if (card) {
        event.preventDefault();
        openTask(card.dataset.taskId);
        return;
      }
      const nodePermissionBtn = event.target.closest('[data-node-permission]');
      if (nodePermissionBtn) {
        event.preventDefault();
        toggleNodePermission(nodePermissionBtn.dataset.nodePermission);
        return;
      }
      const nodePrivateBtn = event.target.closest('[data-node-private]');
      if (nodePrivateBtn) {
        event.preventDefault();
        toggleNodePrivacy(nodePrivateBtn.dataset.nodePrivate);
        return;
      }
      const editNode = event.target.closest('[data-edit-node]');
      if (editNode) {
        event.preventDefault();
        editDigitalHuman(editNode.dataset.editNode);
      }
    });

    $('#drawerBody').addEventListener('click', (event) => {
      const media = event.target.closest('[data-media-url]');
      if (media) {
        event.preventDefault();
        event.stopPropagation();
        openMedia(media.dataset.mediaUrl, media.dataset.mediaType, media.dataset.mediaName);
        return;
      }
      const button = event.target.closest('[data-task-action]');
      if (button) {
        event.preventDefault();
        event.stopPropagation();
        runTaskAction(button.dataset.taskAction, button.dataset.taskId);
      }
    });

    document.addEventListener('click', (event) => {
      const button = event.target.closest('[data-task-action]');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      runTaskAction(button.dataset.taskAction, button.dataset.taskId);
    });

    document.addEventListener('click', async (event) => {
      const all = event.target.closest('[data-store-attachments]');
      const one = event.target.closest('[data-store-attachment]');
      if (!all && !one) return;
      event.preventDefault();
      event.stopPropagation();
      const ids = all
        ? String(all.dataset.storeAttachments || '')
            .split(',')
            .filter(Boolean)
        : [one.dataset.storeAttachment];
      let stored = 0;
      for (const attachmentId of ids) {
        try {
          const data = await api(`/api/attachments/${encodeURIComponent(attachmentId)}/store`, {
            method: 'POST',
          });
          if (!data.ok) {
            toast(data.error || '存入工作区失败');
            break;
          }
          stored += 1;
          markStoredToWorkspace(attachmentId, data.path || '');
        } catch (error) {
          toast(error.message || '存入工作区失败');
          break;
        }
      }
      if (stored) {
        toast(stored > 1 ? `已存入 ${stored} 个文件到主理人工作区` : '已存入主理人工作区');
      }
    });

    document.addEventListener('click', (event) => {
      const button = event.target.closest('[data-transfer-action]');
      if (!button) return;
      event.preventDefault();
      runTransferAction(button.dataset.transferAction, button.dataset.transferProject);
    });

    $('#sidebar').addEventListener('click', (event) => {
      const pin = event.target.closest('[data-pin-project]');
      if (pin) {
        event.preventDefault();
        event.stopPropagation();
        toggleProjectPin(pin.dataset.pinProject);
        return;
      }
      const project = event.target.closest('[data-project-id]');
      if (project) {
        switchProject(project.dataset.projectId);
        setSidebarOpen(false);
        return;
      }
      const node = event.target.closest('[data-node-id]');
      if (node) {
        setView('nodes');
        setSidebarOpen(false);
      }
    });
  }

  const LAST_POS_KEY = 'cf_last_position_v1';

  function saveLastPosition() {
    try {
      localStorage.setItem(
        LAST_POS_KEY,
        JSON.stringify({ projectId: state.currentProjectId || '', view: state.view || 'chat' })
      );
    } catch (_) {}
  }

  function readLastPosition() {
    try {
      const raw = localStorage.getItem(LAST_POS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  const TASK_VIEWS = ['tasks', 'board', 'calendar'];
  const SETTINGS_VIEWS = ['settings', 'profile', 'report', 'admin', 'notifications', 'library'];

  function navKeyFor(view) {
    if (TASK_VIEWS.includes(view)) return 'tasks';
    if (SETTINGS_VIEWS.includes(view)) return 'settings';
    return view;
  }

  function renderProjectBar() {
    const bar = $('#projectBar');
    if (!bar) return;
    const projectViews = ['chat', 'tasks', 'board', 'calendar', 'files'];
    const project = state.projects.find((item) => item.id === state.currentProjectId);
    if (!state.user || !project || !projectViews.includes(state.view)) {
      bar.hidden = true;
      bar.innerHTML = '';
      const topMembersHidden = $('#topMembers');
      if (topMembersHidden) {
        topMembersHidden.hidden = true;
        topMembersHidden.innerHTML = '';
      }
      const topNameHidden = $('#topProjectName');
      if (topNameHidden) {
        topNameHidden.hidden = true;
        topNameHidden.textContent = '';
      }
      const topSettingsHidden = $('#topProjectSettings');
      if (topSettingsHidden) topSettingsHidden.hidden = true;
      const topNewTaskHidden = $('#topNewTask');
      if (topNewTaskHidden) topNewTaskHidden.hidden = true;
      return;
    }
    const active = state.view === 'files' ? 'files' : state.view === 'chat' ? 'chat' : 'tasks';
    const roomTasks = state.tasks.filter((task) => task.roomId === project.roomId);
    const activeCount = roomTasks.filter((task) =>
      ['queued', 'assigned', 'running', 'review'].includes(task.status)
    ).length;
    const canManage = state.user.role === 'admin' || project.createdBy === state.user.id;
    const members = Array.isArray(project.members) && project.members.length ? project.members : [];
    const ownerId = project.ownerNodeId || (project.room && project.room.chatNodeId) || '';
    const owner = ownerId ? state.nodes.find((node) => node.id === ownerId) : null;
    const ownerCaps = owner ? (owner.capabilities || []).join(' / ') : '';
    const ownerChip = owner
      ? `<span class="pb-owner ${owner.status === 'online' ? 'on' : 'off'}" title="项目负责人：${escapeHtml(
          owner.digitalHuman.name
        )}${ownerCaps ? ' · ' + escapeHtml(ownerCaps) : ''}">${escapeHtml(
          owner.digitalHuman.name
        )}<span class="pb-owner-caps">${ownerCaps ? ' · ' + escapeHtml(ownerCaps) : ''}</span></span>`
      : '<span class="pb-owner off" title="还没指定负责人">未指定负责人</span>';
    bar.hidden = false;
    bar.innerHTML = `${projectTabs(active, activeCount)}`;

    const topProjectName = $('#topProjectName');
    if (topProjectName) {
      topProjectName.textContent = project.name;
      topProjectName.hidden = false;
    }
    // 顶栏的项目操作按钮
    const topSettings = $('#topProjectSettings');
    const topNewTask = $('#topNewTask');
    if (topSettings) {
      topSettings.hidden = !canManage;
      topSettings.dataset.projectId = project.id;
    }
    if (topNewTask) {
      topNewTask.hidden = false;
      topNewTask.dataset.roomId = project.roomId;
    }

    // 成员名单放到顶部那一栏
    const topMembers = $('#topMembers');
    if (topMembers) {
      if (!members.length) {
        topMembers.hidden = true;
        topMembers.innerHTML = '';
      } else {
        topMembers.hidden = false;
        topMembers.title = `项目成员：${members.map((member) => member.name).join('、')}`;
        topMembers.dataset.projectId = project.id;
        const ownerAvatar = owner
          ? `<span class="pb-member owner ${owner.status === 'online' ? 'online' : 'offline'}" title="主理人：${escapeHtml(
              owner.digitalHuman.name
            )}（${owner.status === 'online' ? '在线' : '离线'}）">
               <img src="${nodeRobotAvatar(owner)}" alt="" />
               <i class="member-dot"></i>
             </span>`
          : '';
        topMembers.innerHTML =
          ownerAvatar +
          members
            .slice(0, 4)
            .map(
              (member) =>
                `<span class="pb-member${member.id === state.user.id ? ' self' : ''}">${
                  member.avatarUrl
                    ? `<img src="${escapeHtml(member.avatarUrl)}" alt="">`
                    : escapeHtml((member.name || '?').slice(0, 1))
                }</span>`
            )
            .join('') +
          (members.length > 4 ? `<span class="pb-member more">+${members.length - 4}</span>` : '');
      }
    }
  }

  function projectTabs(active, taskCount) {
    const tabs = [
      ['chat', '聊天'],
      ['tasks', '任务'],
      ['files', '文件'],
    ];
    return `<div class="seg project-tabs">${tabs
      .map(([view, label]) => {
        const badge =
          view === 'tasks' && taskCount
            ? `<i class="seg-badge" title="未完成任务 ${taskCount} 个">${taskCount}</i>`
            : '';
        return `<button type="button" class="seg-btn${view === active ? ' active' : ''}" data-project-view="${view}">${label}${badge}</button>`;
      })
      .join('')}</div>`;
  }

  function taskViewTabs(active) {
    const tabs = [
      ['tasks', '列表'],
      ['board', '看板'],
      ['calendar', '日历'],
    ];
    return `<div class="seg">${tabs
      .map(
        ([view, label]) =>
          `<button type="button" class="seg-btn${view === active ? ' active' : ''}" data-task-view="${view}">${label}</button>`
      )
      .join('')}</div>`;
  }

  const FONT_SCALE_KEY = 'cf_font_scale';

  function currentFontScale() {
    try {
      const saved = Number(localStorage.getItem(FONT_SCALE_KEY));
      if (saved >= 0.8 && saved <= 1.4) return saved;
    } catch (_) {}
    return 1;
  }

  function applyFontScale(value) {
    const scale = Number(value) || 1;
    document.documentElement.style.setProperty('--fs', String(scale));
    try {
      localStorage.setItem(FONT_SCALE_KEY, String(scale));
    } catch (_) {}
  }

  function renderSettings() {
    const isAdmin = Boolean(state.user && state.user.role === 'admin');
    const cards = [
      ['profile', '个人资料', '头像、显示名、登录密码'],
      ['notifications', '通知', '任务分配、评论和 @ 提醒'],
      ['report', '报表', '项目与任务产出统计'],
      state.user && !state.user.external ? ['library', '资料库', '公司 PPT / UE / Unity 资料目录'] : null,
      isAdmin ? ['admin', '管理', '成员、接入码与系统配置'] : null,
    ].filter(Boolean);
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">SETTINGS</span><h1>设置</h1><p>账号、通知与系统配置。</p></div></div>
      <div class="settings-section">
        <h3>显示</h3>
        <div class="settings-row">
          <span>字体大小</span>
          <div class="seg" id="fontScaleSeg">
            ${[
              ['0.92', '小'],
              ['1', '标准'],
              ['1.12', '大'],
              ['1.24', '特大'],
            ]
              .map(
                ([value, label]) =>
                  `<button type="button" class="seg-btn${
                    String(currentFontScale()) === value ? ' active' : ''
                  }" data-font-scale="${value}">${label}</button>`
              )
              .join('')}
          </div>
        </div>
      </div>
      <div class="settings-grid">
        ${cards
          .map(
            ([view, title, desc]) =>
              `<button type="button" class="settings-card" data-settings-view="${view}"><strong>${title}</strong><span>${desc}</span></button>`
          )
          .join('')}
      </div>
      <div class="settings-section">
        <h3>账号</h3>
        <div class="settings-row">
          <span>${escapeHtml((state.user && state.user.name) || '当前账号')}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-logout>退出登录</button>
        </div>
      </div>
    </div>`;
  }

  function setView(view) {
    if (['tasks', 'board', 'calendar', 'files'].includes(view) && state.currentRoomId) {
      markResultsSeen(state.currentRoomId);
    }
    if (view === 'admin' && (!state.user || state.user.role !== 'admin')) view = 'chat';
    state.view = view;
    saveLastPosition();
    const key = navKeyFor(view);
    $$('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.view === key));
    renderSidebar();
    renderView();
  }

  async function switchProject(projectId, initial = false) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) return;
    state.currentProjectId = project.id;
    state.pendingFiles = [];
    saveLastPosition();
    // 先给即时反馈：高亮项目、换项目栏、显示“正在打开”，再去拉消息
    renderSidebar();
    renderProjectBar();
    const view = $('#view');
    if (view) {
      view.innerHTML = `<div class="page"><div class="empty-state" style="min-height:220px"><strong>正在打开「${escapeHtml(
        project.name
      )}」…</strong><span>先加载最新消息</span></div></div>`;
    }
    await switchRoom(project.roomId, initial);
  }

  async function switchRoom(roomId, initial = false) {
    if (!roomId) return;
    const previousRoomId = state.currentRoomId;
    if (previousRoomId && previousRoomId !== roomId) rememberTaskFilter(previousRoomId);
    const project = state.projects.find((item) => item.roomId === roomId);
    if (project) state.currentProjectId = project.id;
    state.currentRoomId = roomId;
    state.chatUserScrolled = false;
    markRoomRead(roomId);
    markResultsSeen(roomId);
    if (previousRoomId !== roomId || initial) applyTaskFilter(roomId);
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(roomId)}/messages?limit=30`);
      if (state.currentRoomId !== roomId) return;
      state.messages = data.messages || [];
      state.messagesHasMore = Boolean(data.hasMore);
      state.messagesLoadingOlder = false;
    } catch (err) {
      if (state.currentRoomId !== roomId) return;
      state.messages = [];
      state.messagesHasMore = false;
      toast(err.message);
    }
    try {
      const focusData = await api(`/api/rooms/${encodeURIComponent(roomId)}/ai-focus`);
      if (state.currentRoomId !== roomId) return;
      state.aiFocus = focusData.focus || null;
    } catch (_) {
      state.aiFocus = null;
    }
    if (state.currentRoomId !== roomId) return;
    if (state.view !== 'chat') {
      state.view = 'chat';
      $$('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.view === 'chat'));
    }
    renderSidebar();
    renderView();
    if (!initial) {
      const room = state.rooms.find((r) => r.id === roomId);
      if (room) room.lastMessage = room.lastMessage;
    }
  }

  async function toggleProjectPin(projectId) {
    if (!projectId) return;
    const pinned = new Set((state.user && state.user.pinnedProjects) || []);
    const next = !pinned.has(projectId);
    try {
      const data = await api(`/api/projects/${encodeURIComponent(projectId)}/pin`, {
        method: 'POST',
        body: JSON.stringify({ pinned: next }),
      });
      if (state.user) state.user.pinnedProjects = data.pinnedProjects || [];
      renderSidebar();
      toast(next ? '项目已置顶' : '已取消置顶');
    } catch (err) {
      toast(err.message);
    }
  }

  function renderSidebar() {
    const online = state.nodes.filter((node) => node.status === 'online');
    $('#onlineText').textContent = `${online.length} 台在线`;
    const onlinePillDot = $('#onlinePill .dot');
    if (onlinePillDot) {
      onlinePillDot.classList.toggle('online', online.length > 0);
      onlinePillDot.classList.toggle('offline', online.length === 0);
    }
    $('#roomCount').textContent = String(state.projects.length);
    const showArchivedBtn = $('#showArchivedBtn');
    if (showArchivedBtn) {
      showArchivedBtn.textContent = state.projectShowArchived ? '隐藏归档' : '归档';
      showArchivedBtn.classList.toggle('active', state.projectShowArchived);
    }
    const adminNav = document.querySelector('.nav-item[data-view="admin"]');
    if (adminNav) adminNav.hidden = !(state.user && state.user.role === 'admin');
    const external = Boolean(state.user && state.user.external);
    const newProjectBtn = $('#newProjectBtn');
    if (newProjectBtn) newProjectBtn.hidden = external;
    const inlineNewProjectBtn = $('#newProjectInlineBtn');
    if (inlineNewProjectBtn) inlineNewProjectBtn.hidden = external;


    const projectQuery = String(state.projectQuery || '').trim().toLowerCase();
    const pinnedList = (state.user && state.user.pinnedProjects) || [];
    const pinnedProjects = new Set(pinnedList);
    const pinOrder = new Map(pinnedList.map((projectId, index) => [projectId, index]));
    const visibleProjects = (
      projectQuery
        ? state.projects.filter((project) =>
            [project.name, project.description, project.lastMessage && project.lastMessage.text]
              .join(' ')
              .toLowerCase()
              .includes(projectQuery)
          )
        : state.projects
    )
      .filter(
        (project) =>
          state.projectShowArchived || !project.archived || project.id === state.currentProjectId
      )
      .sort((a, b) => {
        const aOrder = pinOrder.has(a.id) ? pinOrder.get(a.id) : 9999;
        const bOrder = pinOrder.has(b.id) ? pinOrder.get(b.id) : 9999;
        return aOrder - bOrder;
      });
    $('#roomList').innerHTML = visibleProjects.length
      ? visibleProjects
      .map((project) => {
        const last = project.lastMessage;
        const preview = last
          ? `${last.senderType === 'digital' ? '@' : ''}${last.text || (last.attachmentCount ? '附件' : '')}`
          : '还没有消息';
        const openTasks = state.tasks.filter(
          (task) =>
            task.roomId === project.roomId &&
            !['done', 'cancelled', 'failed'].includes(task.status)
        ).length;
        const roomTasks = state.tasks.filter((task) => task.roomId === project.roomId);
        const running = roomTasks.some((task) => task.status === 'running');
        const latest = roomTasks
          .slice()
          .sort((a, b) =>
            String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt))
          )[0];
        const validArtifacts = latest
          ? (latest.artifacts || []).filter((artifact) => {
              const name = String(artifact.name || '').toLowerCase();
              return !name.startsWith('_') && !name.includes('write_test');
            })
          : [];
        const unreadCount = (state.unreadRooms && state.unreadRooms[project.roomId]) || 0;
        const resultAt =
          latest && ['review', 'done'].includes(latest.status) && validArtifacts.length
            ? String(latest.updatedAt || latest.createdAt || '')
            : '';
        const seenAt = (state.seenResults && state.seenResults[project.roomId]) || '';
        const newResults = Boolean(resultAt && resultAt > seenAt);
        const projectDot =
          unreadCount > 0
            ? `<span class="project-dot unread" data-tip="${unreadCount} 条未读消息，进入后自动清除"></span>`
            : newResults
              ? `<span class="project-dot result" data-tip="有新的完成成果，查看后自动清除"></span>`
              : running
                ? '<span class="project-dot running" data-tip="任务执行中"></span>'
                : '<span class="project-dot empty" aria-hidden="true"></span>';
        return `<button class="room-item project-item ${project.id === state.currentProjectId ? 'active' : ''} ${
          project.archived ? 'archived' : ''
        }" data-project-id="${escapeHtml(
          project.id
        )}" style="--project-color:${safeColor(project.color)}">
          ${projectDot}
          <span class="room-copy"><strong>${escapeHtml(project.name)}</strong><span>${escapeHtml(preview || '还没有消息')}</span></span>
          ${
            openTasks
              ? `<span class="project-badge" data-tip="未完成任务 ${openTasks} 个：待分配 / 执行中 / 待验收" title="未完成任务 ${openTasks} 个（不含已完成 / 已取消 / 失败）" aria-label="未完成任务 ${openTasks} 个">${openTasks}</span>`
              : ''
          }
          <span class="project-pin${pinnedProjects.has(project.id) ? ' active' : ''}" data-pin-project="${escapeHtml(
            project.id
          )}" role="button" title="${
            pinnedProjects.has(project.id) ? '取消置顶' : '置顶项目'
          }" aria-label="${
            pinnedProjects.has(project.id) ? '取消置顶' : '置顶项目'
          }">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 4h6l-1 6 4 3v2h-5v5l-1 2-1-2v-5H6v-2l4-3-1-6z" stroke-linejoin="round"/></svg>
          </span>
        </button>`;
      })
      .join('')
      : '<div class="side-empty">没有匹配项目</div>';

    const seenNodeNames = new Set();
    const mini = state.nodes
      .slice()
      .sort((a, b) => (b.status === 'online') - (a.status === 'online'))
      .filter((node) => {
        if (seenNodeNames.has(node.name)) return false;
        seenNodeNames.add(node.name);
        return true;
      })
      .slice(0, 6)
      .map(
        (node) => `<button class="node-mini" data-node-id="${escapeHtml(node.id)}">
          <span class="avatar node-dog-avatar"><img src="${nodeRobotAvatar(node)}" alt="" /></span>
          <span class="meta"><strong>${escapeHtml(node.digitalHuman.name)}</strong><span>${escapeHtml(
            node.status === 'online' ? node.name : '离线 · ' + node.name
          )}</span></span>
          <i class="dot ${node.status === 'online' ? 'online' : 'offline'}"></i>
        </button>`
      )
      .join('');
    $('#nodeMini').innerHTML =
      mini || '<div class="empty-state" style="min-height:80px;border:0;padding:12px">还没有工作站上线</div>';
  }

  function renderView() {
    renderProjectBar();
    if (state.view === 'chat') renderChat();
    else if (state.view === 'board') renderBoard();
    else if (state.view === 'calendar') renderCalendar();
    else if (state.view === 'nodes') renderNodes();
    else if (state.view === 'tasks') renderTasks();
    else if (state.view === 'files') renderFiles();
    else if (state.view === 'report') renderReport();
    else if (state.view === 'admin') renderAdmin();
    else if (state.view === 'profile') renderProfile();
    else if (state.view === 'notifications') renderNotifications();
    else if (state.view === 'settings') renderSettings();
    else if (state.view === 'library') renderLibrary();
    setTimeout(syncChatHeight, 0);
    setTimeout(updateComposerHeight, 0);
    setTimeout(updateComposerHeight, 120);
    setTimeout(syncChatHeight, 120);
    setTimeout(maybeShowPermissionPrompt, 250);
  }

  function currentRoom() {
    const direct = state.rooms.find((room) => room.id === state.currentRoomId);
    if (direct) return direct;
    const project = state.projects.find((item) => item.id === state.currentProjectId);
    return (project && project.room) || state.rooms[0];
  }

  // ---------------- 项目任务面板 ----------------
  function openChatTasks() {
    const roomId = state.currentRoomId;
    if (!roomId) return;
    closeChatTasks();
    const room = state.rooms.find((item) => item.id === roomId);
    const tasks = state.tasks.filter((task) => task.roomId === roomId);
    const groups = [
      ['进行中', ['queued', 'assigned', 'running']],
      ['待验收', ['review']],
      ['已完成', ['done', 'failed', 'cancelled']],
    ];
    const body = groups
      .map(([label, statuses]) => {
        const list = tasks.filter((task) => statuses.includes(task.status));
        if (!list.length) return '';
        const rows = list
          .map(
            (task) => `<button class="task-sheet-row" data-task-open="${escapeHtml(task.id)}">
              <span class="t">${escapeHtml(task.title)}</span>
              ${Number(task.round) > 1 ? `<span class="m">第${Number(task.round)}轮</span>` : ''}
              ${statusPill(task.status)}
            </button>`
          )
          .join('');
        return `<div class="task-sheet-group"><h4>${label} · ${list.length}</h4>${rows}</div>`;
      })
      .join('');
    const mask = document.createElement('div');
    mask.className = 'task-sheet-mask';
    mask.id = 'chatTaskMask';
    mask.innerHTML = `<div class="task-sheet" role="dialog" aria-label="项目任务">
      <div class="task-sheet-head">
        <h3>${escapeHtml((room && room.name) || '项目')} · 任务</h3>
        <button class="icon-btn" id="chatTaskClose" aria-label="关闭">✕</button>
      </div>
      <div class="task-sheet-body">${body || '<div class="empty-state" style="min-height:140px">这个项目还没有任务</div>'}</div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask) closeChatTasks();
    });
    const closeBtn = mask.querySelector('#chatTaskClose');
    if (closeBtn) closeBtn.addEventListener('click', closeChatTasks);
    mask.querySelectorAll('[data-task-open]').forEach((row) => {
      row.addEventListener('click', async () => {
        const taskId = row.getAttribute('data-task-open');
        closeChatTasks();
        await openTask(taskId);
      });
    });
  }

  function closeChatTasks() {
    const mask = document.getElementById('chatTaskMask');
    if (mask) mask.remove();
  }
  function renderAiFocus() {
    const bar = document.getElementById('aiFocusBar');
    const label = document.getElementById('aiFocusText');
    if (!bar || !label) return;
    if (!state.aiFocus) {
      bar.hidden = true;
      return;
    }
    const remaining = Math.max(
      0,
      Math.round((Date.parse(state.aiFocus.expiresAt) - Date.now()) / 1000)
    );
    if (remaining <= 0) {
      state.aiFocus = null;
      bar.hidden = true;
      return;
    }
    const owner = state.nodes.find((node) => node.id === state.aiFocus.nodeId);
    const name = owner ? owner.digitalHuman.name : 'AI';
    const minutes = Math.floor(remaining / 60);
    const seconds = String(remaining % 60).padStart(2, '0');
    bar.hidden = false;
    label.textContent = `正在和${name}对话 · 还剩 ${minutes}:${seconds}`;
  }

  async function endAiFocus() {
    const roomId = state.currentRoomId;
    if (!roomId) return;
    try {
      await api(`/api/rooms/${encodeURIComponent(roomId)}/ai-focus`, { method: 'POST' });
      state.aiFocus = null;
      renderAiFocus();
      toast('已结束与 AI 的对话');
    } catch (err) {
      toast(err.message);
    }
  }

  setInterval(() => {
    if (state.view === 'chat') renderAiFocus();
  }, 1000);
  function renderChat() {
    const room = currentRoom();
    if (!room) {
      $('#view').innerHTML = '<div class="page"><div class="empty-state">还没有项目</div></div>';
      return;
    }
    const project = state.projects.find((item) => item.roomId === room.id);
    const ownerId = project
      ? project.ownerNodeId || (project.room && project.room.chatNodeId) || ''
      : '';
    const owner = ownerId ? state.nodes.find((node) => node.id === ownerId) : null;
    const ownerHint = owner
      ? `负责人：${escapeHtml(owner.digitalHuman.name)}${
          (owner.capabilities || []).length
            ? ' · ' + escapeHtml((owner.capabilities || []).join(' / '))
            : ''
        }${owner.status === 'online' ? '' : ' · 离线'}`
      : '负责人未指定 · 先在「项目设置」里选，或发消息时 @数字人';
    const roomTasks = state.tasks.filter((task) => task.roomId === room.id);
    const activeTaskCount = roomTasks.filter((task) =>
      ['queued', 'assigned', 'running', 'review'].includes(task.status)
    ).length;
    const canManage = Boolean(
      state.user &&
        project &&
        (state.user.role === 'admin' || project.createdBy === state.user.id)
    );
    $('#view').innerHTML = `<div class="chat-view">
      <div class="messages" id="messages"></div>
      <button class="new-msg-pill" id="newMsgPill" type="button" hidden>有新消息</button>
      <div class="ai-focus-bar" id="aiFocusBar" hidden>
        <span class="ai-focus-dot"></span>
        <span id="aiFocusText">正在和 AI 对话</span>
        <button type="button" class="ai-focus-end" id="aiFocusEnd">结束</button>
      </div>
      <div class="chat-composer">
        <div class="composer-box" style="position:relative">
          <div class="composer-attachments" id="composerAttachments"></div>
          <button class="composer-mode" id="composerMode" type="button" aria-label="切换语音输入">
            <svg class="mode-icon mode-mic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3M9 21h6" stroke-linecap="round" stroke-linejoin="round" /></svg>
            <svg class="mode-icon mode-keyboard" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="2.5" y="6" width="19" height="12" rx="2.5" /><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M6 13.5h.01M9.5 13.5h.01M13 13.5h.01M16.5 13.5h.01M8 16.5h8" stroke-linecap="round" /></svg>
          </button>
          <textarea id="composerInput" rows="1" placeholder="发消息…"></textarea>
          <button class="voice-hold" id="voiceHold" type="button" hidden>按住 说话</button>
          <div class="composer-foot">
            <div class="composer-tools">
              <span class="composer-hint">${ownerHint} · ${
                project && project.room && project.room.aiReplyMode === 'all'
                  ? 'AI 每条都回复'
                  : '普通聊天不触发 AI；@数字人 可讨论/提问；下任务用「新建任务」'
              } · Enter 发送</span>
            </div>
            <div class="composer-actions">
              <button class="composer-add" id="composerAdd" type="button" aria-label="上传图片或视频" title="上传图片 / 视频">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14" stroke-linecap="round" /></svg>
              </button>
              <input type="file" id="composerFile" accept="image/*,video/*" multiple hidden />
              <button class="btn btn-primary btn-sm" id="composerSend">发送</button>
            </div>
          </div>
          <div class="mention-pop" id="mentionPop" hidden></div>
        </div>
      </div>
    </div>`;
    renderMessages();
    renderAiFocus();
    renderPendingFiles();
    // 单个元素缺失不能拖垮整个输入区：统一包一层
    try {
    const chatNewTaskBtn = $('#chatNewTask');
    if (chatNewTaskBtn) chatNewTaskBtn.addEventListener('click', () => openTaskModal({ roomId: room.id }));
    const membersBtn = $('#chatMembers');
    if (membersBtn) membersBtn.addEventListener('click', () => openProjectMembersModal(project.id));
    const sendBtn = $('#composerSend');
    if (sendBtn) sendBtn.addEventListener('click', sendMessage);
    const addBtn = $('#composerAdd');
    const fileInput = $('#composerFile');
    if (addBtn && fileInput) {
      addBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', (event) => {
        const picked = event.target.files ? Array.from(event.target.files) : [];
        event.target.value = '';
        if (!picked.length) return;
        addPendingFiles(picked);
        const input = $('#composerInput');
        if (input) input.focus({ preventScroll: true });
      });
    }
    bindComposerMode();
    bindComposerDrop();
    const input = $('#composerInput');
    input.addEventListener('keydown', (event) => {
      const mentionPop = $('#mentionPop');
      const mentionOpen = mentionPop && !mentionPop.hidden && state.mentionItems.length > 0;
      if (mentionOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        state.mentionIndex =
          (state.mentionIndex + delta + state.mentionItems.length) %
          state.mentionItems.length;
        paintMentionActive();
        return;
      }
      if (mentionOpen && (event.key === 'Enter' || event.key === 'Tab')) {
        event.preventDefault();
        chooseMention();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendMessage();
      }
      if (event.key === 'Escape') hideMention();
    });
    input.addEventListener('input', updateMention);
    input.addEventListener('paste', (event) => {
      const files = event.clipboardData ? Array.from(event.clipboardData.files || []) : [];
      if (files.length) {
        event.preventDefault();
        addPendingFiles(files);
      }
    });
    bindMentionPop();
    const focusEndBtn = $('#aiFocusEnd');
    if (focusEndBtn) focusEndBtn.addEventListener('click', endAiFocus);
    } catch (err) {
      reportBootError('聊天输入区绑定失败', String((err && err.message) || err));
    }
  }

  function fileExtension(name) {
    const value = String(name || '');
    const index = value.lastIndexOf('.');
    return index >= 0 ? value.slice(index + 1).toLowerCase() : '';
  }

  function isSupportedFile(file) {
    return Boolean(file && ATTACHMENT_EXTENSIONS.has(fileExtension(file.name)));
  }

  function fileBadge(file) {
    const ext = fileExtension(file.name);
    if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return '▧';
    if (['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(ext)) return '▶';
    if (['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz'].includes(ext)) return '▦';
    if (['txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml', 'ini', 'conf'].includes(ext)) return '▤';
    if (ext === 'pdf') return 'PDF';
    if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext)) return 'DOC';
    if (['blend', 'fbx', 'obj', 'glb', 'gltf', 'usd', 'usda', 'usdc', 'usdz', 'abc', 'stl'].includes(ext)) return '3D';
    return '▧';
  }

  function rejectFiles(files) {
    const names = files.slice(0, 3).map((file) => file.name || '未命名文件').join('、');
    const more = files.length > 3 ? ` 等 ${files.length} 个` : '';
    toast(`不支持 ${names}${more}；支持图片、视频、文本、压缩包、PDF/Office 和常用 3D 文件`);
  }

  function addPendingFiles(fileList) {
    const rejected = [];
    for (const file of Array.from(fileList || [])) {
      if (!file) continue;
      if (!file.size) {
        rejected.push(file);
        continue;
      }
      if (!isSupportedFile(file)) {
        rejected.push(file);
        continue;
      }
      if (file.size > MAX_ATTACHMENT_SIZE) {
        toast(`${file.name} 超过 200MB`);
        continue;
      }
      state.pendingFiles.push(file);
    }
    if (rejected.length) rejectFiles(rejected);
    renderPendingFiles();
  }

  function addTaskFiles(fileList) {
    const rejected = [];
    for (const file of Array.from(fileList || [])) {
      if (!file) continue;
      if (!file.size) {
        rejected.push(file);
        continue;
      }
      if (!isSupportedFile(file)) {
        rejected.push(file);
        continue;
      }
      if (file.size > MAX_ATTACHMENT_SIZE) {
        toast(`${file.name} 超过 200MB`);
        continue;
      }
      state.taskPendingFiles.push(file);
    }
    if (rejected.length) rejectFiles(rejected);
    renderTaskFiles();
  }

  function hasFileDrag(event) {
    return Boolean(
      event.dataTransfer &&
        Array.from(event.dataTransfer.types || []).includes('Files')
    );
  }

  function bindComposerDrop() {
    const host = $('.chat-view');
    const box = $('.composer-box');
    if (!host || !box) return;
    let depth = 0;
    host.addEventListener('dragenter', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      depth += 1;
      box.classList.add('drag-over');
    });
    host.addEventListener('dragover', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      box.classList.add('drag-over');
    });
    host.addEventListener('dragleave', (event) => {
      if (!hasFileDrag(event)) return;
      depth -= 1;
      if (depth <= 0) {
        depth = 0;
        box.classList.remove('drag-over');
      }
    });
    host.addEventListener('drop', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      depth = 0;
      box.classList.remove('drag-over');
      addPendingFiles(event.dataTransfer.files);
    });
  }

  function bindTaskDrop() {
    const form = $('#taskForm');
    const drop = $('#taskAttachDrop');
    if (!form || !drop) return;
    let depth = 0;
    form.addEventListener('dragenter', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      depth += 1;
      drop.classList.add('drag-over');
    });
    form.addEventListener('dragover', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      drop.classList.add('drag-over');
    });
    form.addEventListener('dragleave', (event) => {
      if (!hasFileDrag(event)) return;
      depth -= 1;
      if (depth <= 0) {
        depth = 0;
        drop.classList.remove('drag-over');
      }
    });
    form.addEventListener('drop', (event) => {
      if (!hasFileDrag(event)) return;
      event.preventDefault();
      depth = 0;
      drop.classList.remove('drag-over');
      addTaskFiles(event.dataTransfer.files);
    });
    form.addEventListener('paste', (event) => {
      const files = event.clipboardData ? Array.from(event.clipboardData.files || []) : [];
      if (!files.length) return;
      event.preventDefault();
      addTaskFiles(files);
    });
  }

  function renderPendingFiles() {
    const container = $('#composerAttachments');
    if (!container) return;
    container.innerHTML = state.pendingFiles
      .map(
        (file, index) => `<span class="pending-file">${fileBadge(file)} ${escapeHtml(
          file.name
        )} <small>${formatBytes(file.size)}</small><button type="button" data-remove-file="${index}" aria-label="移除">×</button></span>`
      )
      .join('');
    container.hidden = !state.pendingFiles.length;
  }

  function isVideoFile(file) {
    return String(file.type || '').startsWith('video/');
  }

  function renderTaskFiles() {
    const container = $('#taskAttachList');
    if (!container) return;
    container.innerHTML = state.taskPendingFiles
      .map(
        (file, index) => `<span class="pending-file">${fileBadge(file)} ${escapeHtml(
          file.name
        )}<button type="button" data-remove-task-file="${index}" aria-label="移除">×</button></span>`
      )
      .join('');
  }

  let unseenCount = 0;
  const ttsTexts = new Map();
  let ttsAudio = null;
  let ttsKey = '';

  let ttsToken = 0;
  let ttsPlayingKey = '';

  function stopTtsPlayback() {
    ttsToken += 1;
    ttsPlayingKey = '';
    if (ttsAudio) {
      try {
        ttsAudio.pause();
      } catch (_) {}
      ttsAudio = null;
    }
    document.querySelectorAll('.tts-btn.playing, .tts-btn.loading').forEach((el) => {
      el.classList.remove('playing');
      el.classList.remove('loading');
    });
  }

  async function fetchTtsChunk(text) {
    const response = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || '语音合成失败');
    }
    return response.blob();
  }

  function playBlob(blob, token) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.preload = 'auto';
      ttsAudio = audio;
      const cleanup = () => {
        URL.revokeObjectURL(url);
        if (ttsAudio === audio) ttsAudio = null;
      };
      audio.onended = () => {
        cleanup();
        resolve();
      };
      audio.onerror = () => {
        cleanup();
        reject(new Error('音频解码失败'));
      };
      audio.play().catch((error) => {
        cleanup();
        reject(error);
      });
      const guard = setInterval(() => {
        if (token !== ttsToken) {
          clearInterval(guard);
          try {
            audio.pause();
          } catch (_) {}
          cleanup();
          resolve();
        }
      }, 300);
      audio.addEventListener('ended', () => clearInterval(guard), { once: true });
    });
  }

  // 分段流式朗读：第一段合成完就播，后面的边播边取
  async function playMessageAudio(button) {
    const key = button.dataset.tts || '';
    const text = ttsTexts.get(key) || '';
    if (!text) return;
    if (ttsPlayingKey === key) {
      stopTtsPlayback();
      return;
    }
    stopTtsPlayback();
    const token = ttsToken;
    ttsPlayingKey = key;
    button.classList.add('loading');
    try {
      const response = await fetch('/api/tts/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || '语音合成失败');
      }
      const plan = await response.json();
      const chunks = Array.isArray(plan.chunks) && plan.chunks.length ? plan.chunks : [text];
      button.classList.remove('loading');
      button.classList.add('playing');
      let pending = fetchTtsChunk(chunks[0]);
      for (let index = 0; index < chunks.length; index += 1) {
        if (token !== ttsToken) break;
        const blob = await pending;
        if (index + 1 < chunks.length) pending = fetchTtsChunk(chunks[index + 1]);
        if (token !== ttsToken) break;
        await playBlob(blob, token);
      }
    } catch (error) {
      if (token === ttsToken) toast((error && error.message) || '语音合成失败');
    } finally {
      if (token === ttsToken) {
        button.classList.remove('playing');
        button.classList.remove('loading');
        ttsPlayingKey = '';
      }
    }
  }
  /* ---------------- 消息右键 / 长按菜单 ---------------- */
  function ensureMessageMenu() {
    let menu = document.getElementById('messageMenu');
    if (menu) return menu;
    menu = document.createElement('div');
    menu.id = 'messageMenu';
    menu.className = 'message-menu';
    menu.hidden = true;
    menu.innerHTML = `
      <button type="button" data-mm="copy">复制</button>
      <button type="button" data-mm="quote">引用</button>
      <button type="button" data-mm="recall">撤回</button>
      <button type="button" data-mm="delete">删除</button>`;
    document.body.appendChild(menu);
    menu.addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-mm]');
      if (!btn) return;
      event.stopPropagation();
      const target = state.messageMenuTarget;
      hideMessageMenu();
      if (!target) return;
      const message = state.messages.find((item) => item.id === target);
      if (!message) return;
      const action = btn.dataset.mm;
      if (action === 'copy') {
        const text = String(message.text || '');
        try {
          await navigator.clipboard.writeText(text);
          toast('已复制');
        } catch (_) {
          toast('复制失败，请长按文字手动复制');
        }
      } else if (action === 'quote') {
        const input = $('#composerInput');
        if (!input) return;
        const quoted = String(message.text || '')
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n');
        input.value = `${quoted}\n\n${input.value}`;
        autoGrowComposer(input);
        input.focus();
        setView('chat');
      } else if (action === 'recall') {
        try {
          await api(`/api/messages/${encodeURIComponent(message.id)}`, { method: 'DELETE' });
          toast('已撤回');
        } catch (error) {
          toast(error.message || '撤回失败');
        }
      } else if (action === 'delete') {
        state.hiddenMessages = state.hiddenMessages || {};
        state.hiddenMessages[message.id] = 1;
        try {
          localStorage.setItem('cf_hidden_messages_v1', JSON.stringify(state.hiddenMessages));
        } catch (_) {}
        renderMessages();
        toast('已从本机删除');
      }
    });
    return menu;
  }

  function hideMessageMenu() {
    const menu = document.getElementById('messageMenu');
    if (menu) menu.hidden = true;
  }

  function showMessageMenu(messageId, x, y) {
    const menu = ensureMessageMenu();
    const message = state.messages.find((item) => item.id === messageId);
    if (!message) return;
    state.messageMenuTarget = messageId;
    const isSelf = message.senderType === 'user' && state.user && message.senderId === state.user.id;
    const isAdmin = state.user && state.user.role === 'admin';
    const recent = Date.now() - Date.parse(message.createdAt) < 2 * 60 * 1000;
    menu.querySelector('[data-mm="recall"]').hidden = !(isSelf && (recent || isAdmin));
    menu.querySelector('[data-mm="copy"]').hidden = !String(message.text || '').trim();
    menu.hidden = false;
    const rect = menu.getBoundingClientRect();
    const left = Math.min(Math.max(8, x), window.innerWidth - rect.width - 8);
    const top = Math.min(Math.max(8, y), window.innerHeight - rect.height - 8);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function bindMessageMenu() {
    let pressTimer = null;
    const container = document.getElementById('messages');
    if (!container || container.dataset.menuBound) return;
    container.dataset.menuBound = '1';
    container.addEventListener('contextmenu', (event) => {
      const bubble = event.target.closest('[data-message-id]');
      if (!bubble) return;
      event.preventDefault();
      showMessageMenu(bubble.dataset.messageId, event.clientX, event.clientY);
    });
    container.addEventListener(
      'touchstart',
      (event) => {
        const bubble = event.target.closest('[data-message-id]');
        if (!bubble) return;
        const touch = event.touches[0];
        pressTimer = setTimeout(() => {
          showMessageMenu(bubble.dataset.messageId, touch.clientX, touch.clientY);
        }, 480);
      },
      { passive: true }
    );
    const cancel = () => {
      if (pressTimer) clearTimeout(pressTimer);
      pressTimer = null;
    };
    container.addEventListener('touchend', cancel);
    container.addEventListener('touchmove', cancel);
    document.addEventListener('click', (event) => {
      const menu = document.getElementById('messageMenu');
      if (!menu || menu.hidden) return;
      if (event.target.closest('#messageMenu')) return;
      hideMessageMenu();
    });
  }

  function renderMessages() {
    const container = $('#messages');
    if (!container) return;
    if (container.dataset.olderBound !== '1') {
      container.dataset.olderBound = '1';
      container.addEventListener('scroll', () => {
        if (container.dataset.ready !== '1') return;
        if (
          state.chatUserScrolled &&
          container.scrollTop < 80 &&
          state.messagesHasMore &&
          !state.messagesLoadingOlder
        ) {
          loadOlderMessages();
        }
      });
      container.addEventListener(
        'wheel',
        () => {
          state.chatUserScrolled = true;
        },
        { passive: true }
      );
      container.addEventListener(
        'touchmove',
        () => {
          state.chatUserScrolled = true;
        },
        { passive: true }
      );
      container.addEventListener('click', (event) => {
        if (event.target.closest('#loadOlderMessages')) {
          event.preventDefault();
          loadOlderMessages();
        }
      });
    }
    const roomChanged = container.dataset.roomId !== (state.currentRoomId || '');
    const stick = roomChanged || isNearBottom(container);
    const typing = state.chatTyping[state.currentRoomId];
    const typingLabel =
      typing && typing.status === 'tool'
        ? '执行中'
        : typing && typing.status === 'writing'
          ? '整理回复'
          : typing && typing.status === 'thinking'
            ? '思考中'
            : '处理中';
    const typingNode = typing ? nodeById(typing.nodeId) : null;
    const typingHtml = typing
      ? `<div class="message typing"><div class="message-avatar">${
          typingNode
            ? `<img src="${nodeRobotAvatar(typingNode)}" alt="">`
            : escapeHtml((typing.name || 'DSH').slice(0, 1))
        }</div><div class="message-body"><div class="message-meta"><strong>${escapeHtml(
          typing.name || '数字人'
        )}</strong><span class="badge">DSH</span><time>${typingLabel}</time>${
          typing.startedAt
            ? `<span class="typing-elapsed" id="typingElapsed">${escapeHtml(
                formatDuration(Date.now() - Date.parse(typing.startedAt))
              )}</span>`
            : ''
        }</div><div class="typing-status"><span class="typing-pulse"></span><span>${escapeHtml(
          typing.detail || '正在处理'
        )}</span></div></div></div>`
      : '';
    state.hiddenMessages = state.hiddenMessages || {};
    const roomMessages = state.messages.filter(
      (message) =>
        (!message.roomId || message.roomId === state.currentRoomId) &&
        !state.hiddenMessages[message.id]
    );
    if (!roomMessages.length && !typing) {
      container.innerHTML =
        '<div class="empty-state"><strong>还没有消息</strong><span>直接发消息和数字人对话；@数字人 下发任务。</span></div>';
      return;
    }
    const parts = [];
    let lastTs = 0;
    roomMessages.forEach((message) => {
      const ts = message && message.createdAt ? new Date(message.createdAt).getTime() : 0;
      if (ts && (!lastTs || ts - lastTs > 5 * 60 * 1000)) {
        parts.push(`<div class="time-sep"><span>${escapeHtml(formatChatTime(message.createdAt))}</span></div>`);
      }
      if (ts) lastTs = ts;
      parts.push(messageHtml(message));
    });
    const olderHtml = state.messagesHasMore
      ? `<div class="chat-load-older"><button type="button" id="loadOlderMessages"${
          state.messagesLoadingOlder ? ' disabled' : ''
        }>${state.messagesLoadingOlder ? '加载更早消息…' : '加载更早消息'}</button></div>`
      : '';
    container.innerHTML = olderHtml + parts.join('') + typingHtml;
    container.dataset.roomId = state.currentRoomId || '';
    bindMessageMenu();
    const pill = $('#newMsgPill');
    if (stick) {
      unseenCount = 0;
      container.scrollTop = container.scrollHeight;
      if (pill) pill.hidden = true;
    } else if (!state.messagesLoadingOlder) {
      unseenCount += 1;
      if (pill) {
        pill.textContent = unseenCount > 1 ? `${unseenCount} 条新消息` : '有新消息';
        pill.hidden = false;
      }
    } else if (pill) {
      pill.hidden = true;
    }
    container.dataset.ready = '1';
  }

  async function loadOlderMessages() {
    if (state.messagesLoadingOlder || !state.messagesHasMore) return;
    const roomId = state.currentRoomId;
    if (!roomId) return;
    const roomMessages = state.messages.filter(
      (message) => !message.roomId || message.roomId === roomId
    );
    const oldest = roomMessages[0];
    if (!oldest) return;
    const container = $('#messages');
    const previousHeight = container ? container.scrollHeight : 0;
    const previousTop = container ? container.scrollTop : 0;
    state.messagesLoadingOlder = true;
    renderMessages();
    try {
      const data = await api(
        `/api/rooms/${encodeURIComponent(roomId)}/messages?limit=30&before=${encodeURIComponent(
          oldest.id
        )}`
      );
      if (state.currentRoomId !== roomId) return;
      const existing = new Set(state.messages.map((message) => message.id));
      const older = (data.messages || []).filter((message) => !existing.has(message.id));
      state.messages = [...older, ...state.messages];
      state.messagesHasMore = Boolean(data.hasMore);
    } catch (err) {
      toast(err.message);
    } finally {
      if (state.currentRoomId !== roomId) {
        state.messagesLoadingOlder = false;
        return;
      }
      state.messagesLoadingOlder = false;
      state.chatUserScrolled = false;
      renderMessages();
      if (container) {
        container.scrollTop = container.scrollHeight - previousHeight + previousTop;
      }
    }
  }

  // 图片超过 100KB 时在浏览器里压缩后再上传（保留透明通道用 webp，否则 jpeg）
  const IMAGE_MAX_BYTES = 100 * 1024;

  async function compressImageUnder(file, maxBytes = IMAGE_MAX_BYTES) {
    try {
      const isImage = /^image\//.test(file.type || '') || /\.(png|jpe?g|webp|bmp)$/i.test(file.name || '');
      if (!isImage) return file;
      if (file.size <= maxBytes) return file;
      if (/gif$/i.test(file.type || '') || /\.gif$/i.test(file.name || '')) return file;

      const bitmap = await createImageBitmap(file).catch(() => null);
      if (!bitmap) return file;
      let width = bitmap.width;
      let height = bitmap.height;
      const maxSide = 2000;
      if (Math.max(width, height) > maxSide) {
        const scale = maxSide / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const supportsWebp = (() => {
        try {
          return document.createElement('canvas').toDataURL('image/webp').indexOf('image/webp') === 0;
        } catch (_) {
          return false;
        }
      })();
      const mime = supportsWebp ? 'image/webp' : 'image/jpeg';

      const render = (w, h, quality) =>
        new Promise((resolve) => {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!supportsWebp) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
          }
          ctx.drawImage(bitmap, 0, 0, w, h);
          canvas.toBlob((blob) => resolve(blob), mime, quality);
        });

      let quality = 0.86;
      let blob = await render(width, height, quality);
      while (blob && blob.size > maxBytes && quality > 0.42) {
        quality -= 0.1;
        blob = await render(width, height, quality);
      }
      while (blob && blob.size > maxBytes && width > 520) {
        width = Math.round(width * 0.82);
        height = Math.round(height * 0.82);
        blob = await render(width, height, 0.8);
      }
      if (!blob || blob.size >= file.size) {
        bitmap.close && bitmap.close();
        return file;
      }
      const ext = supportsWebp ? 'webp' : 'jpg';
      const baseName = String(file.name || 'image').replace(/\.[^.]+$/, '');
      const compressed = new File([blob], `${baseName}.${ext}`, { type: mime, lastModified: Date.now() });
      bitmap.close && bitmap.close();
      return compressed;
    } catch (_) {
      return file;
    }
  }

  async function uploadRoomFile(roomId, file) {
    const prepared = await compressImageUnder(file);
    file = prepared;
    const response = await fetch(
      `/api/rooms/${encodeURIComponent(roomId)}/attachments?name=${encodeURIComponent(file.name)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      }
    );
    let data = {};
    try {
      data = await response.json();
    } catch (_) {}
    if (response.status === 401) {
      showLogin();
      throw new Error('请先登录');
    }
    if (!response.ok) throw new Error(data.error || `上传 ${file.name} 失败`);
    return data.attachment;
  }

  async function sendMessage() {
    const input = $('#composerInput');
    if (!input) return;
    const text = input.value.trim();
    if (!text && !state.pendingFiles.length) return;
    const button = $('#composerSend');
    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    button.disabled = true;
    button.textContent = state.pendingFiles.length ? '上传中…' : '发送中…';
    // 先本地回显：不等服务器，让用户立刻看到自己发的这条
    const localMessage = {
      id: localId,
      clientId: localId,
      roomId: state.currentRoomId,
      senderType: 'user',
      senderId: state.user ? state.user.id : '',
      senderName: state.user ? state.user.name : '我',
      text,
      createdAt: new Date().toISOString(),
      attachments: [],
      pending: true,
    };
    if (text) {
      state.messages.push(localMessage);
      renderMessages();
    }
    input.value = '';
    const restore = () => {
      state.messages = state.messages.filter((item) => item.id !== localId);
      renderMessages();
      if (text) {
        input.value = text;
        autoGrowComposer(input);
      }
    };
    try {
      const attachments = [];
      for (const file of state.pendingFiles) {
        attachments.push((await uploadRoomFile(state.currentRoomId, file)).id);
      }
      const result = await api(`/api/rooms/${encodeURIComponent(state.currentRoomId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({ text, attachments, clientId: localId, mode: 'chat' }),
      });
      state.pendingFiles = [];
      renderPendingFiles();
      hideMention();
      state.messages = state.messages.filter((item) => item.id !== localId);
      if (result.message) upsertMessage(result.message);
      if (result.task) {
        upsertTask(result.task);
        openTask(result.task.id);
      }
      renderMessages();
      renderSidebar();
      // 发出去就收起键盘，腾出屏幕看回复
      hideSoftKeyboard(input);
    } catch (err) {
      restore();
      toast('发送失败：' + (err.message || '网络异常') + '（内容已放回输入框）');
      input.focus();
    } finally {
      button.disabled = false;
      button.textContent = '发送';
    }
  }

  // 收起软键盘：只在触屏/App 壳里做，桌面端保持焦点方便连续输入
  function hideSoftKeyboard(input) {
    const touch =
      (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
      (navigator.maxTouchPoints || 0) > 0 ||
      (window.plus && window.plus.key);
    if (!touch) return;
    try {
      if (input) input.blur();
      const active = document.activeElement;
      if (active && typeof active.blur === 'function') active.blur();
    } catch (_) {}
    try {
      if (window.plus && plus.key && typeof plus.key.hideSoftKeyBoard === 'function') {
        plus.key.hideSoftKeyBoard();
      }
    } catch (_) {}
  }

  function saveUnread() {
    try {
      localStorage.setItem('cf_unread_rooms_v1', JSON.stringify(state.unreadRooms || {}));
    } catch (_) {}
  }

  function saveSeenResults() {
    try {
      localStorage.setItem('cf_seen_results_v1', JSON.stringify(state.seenResults || {}));
    } catch (_) {}
  }

  function markResultsSeen(roomId) {
    if (!roomId) return;
    state.seenResults = state.seenResults || {};
    state.seenResults[roomId] = new Date().toISOString();
    saveSeenResults();
    renderSidebar();
  }

  function markRoomRead(roomId) {
    if (!roomId || !state.unreadRooms) return;
    if (!state.unreadRooms[roomId]) return;
    delete state.unreadRooms[roomId];
    saveUnread();
    renderSidebar();
  }

  function upsertMessage(message) {
    if (!message || !message.id) return;
    if (!message.roomId || message.roomId === state.currentRoomId) {
      let index = state.messages.findIndex((item) => item.id === message.id);
      const clientId = message.clientId ? String(message.clientId) : '';
      if (clientId) {
        const localIndex = state.messages.findIndex(
          (item) => item.pending && (item.id === clientId || item.clientId === clientId)
        );
        if (localIndex >= 0) {
          if (index >= 0 && index !== localIndex) state.messages.splice(index, 1);
          state.messages[localIndex] = message;
          index = localIndex;
        }
      }
      if (index < 0) state.messages.push(message);
    }
    if (message.roomId && message.roomId !== state.currentRoomId && message.senderType !== 'system') {
      state.unreadRooms = state.unreadRooms || {};
      state.unreadRooms[message.roomId] = (state.unreadRooms[message.roomId] || 0) + 1;
      saveUnread();
    }
    const project = state.projects.find((item) => item.roomId === message.roomId);
    // 过程性提示（收到/进度/断线）不算新消息，不更新侧栏预览、不点亮未读
    if (project && !message.ephemeralKey && message.senderType !== 'system') {
      project.lastMessage = {
        text: message.text,
        senderName: message.senderName,
        senderType: message.senderType,
        attachmentCount: (message.attachments || []).length,
        createdAt: message.createdAt,
      };
    }
  }

  function updateMention() {
    const input = $('#composerInput');
    const pop = $('#mentionPop');
    if (!input || !pop) return;
    const match = input.value.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) {
      pop.hidden = true;
      return;
    }
    const query = match[1].toLowerCase();
    const room = currentRoom();
    const project = state.projects.find((item) => item.roomId === (room && room.id));
    const members = (project && Array.isArray(project.members) ? project.members : []).filter(
      (member) =>
        member &&
        member.id &&
        (!query ||
          String(member.name || '').toLowerCase().includes(query) ||
          String(member.username || '').toLowerCase().includes(query))
    );
    const ownerId = project
      ? project.ownerNodeId || (project.room && project.room.chatNodeId) || ''
      : '';
    const owner = ownerId ? state.nodes.find((node) => node.id === ownerId) : null;
    const items = members.map((member) => ({
      type: 'user',
      id: member.id,
      name: member.name,
      insert: member.username || member.name,
      user: member,
    }));
    if (
      owner &&
      (!query ||
        (owner.digitalHuman.name || '').toLowerCase().includes(query) ||
        (owner.name || '').toLowerCase().includes(query))
    ) {
      items.push({
        type: 'node',
        id: owner.id,
        name: owner.digitalHuman.name,
        insert: owner.digitalHuman.name,
        node: owner,
      });
    }
    state.mentionItems = items;
    if (!items.length) {
      state.mentionIndex = 0;
      pop.innerHTML = '<div class="mention-empty">没有匹配的成员或主理人</div>';
    } else {
      state.mentionIndex = Math.max(0, Math.min(state.mentionIndex, items.length - 1));
      pop.innerHTML = items
        .map((item, index) => {
          const avatar =
            item.type === 'user' ? avatarMarkup(item.user) : nodeAvatarMarkup(item.node);
          const sub =
            item.type === 'user'
              ? `@${escapeHtml(item.user.username || '')}`
              : `主理人 · ${escapeHtml(item.node.name || '')}`;
          return `<button type="button" class="mention-item${
            index === state.mentionIndex ? ' active' : ''
          }" data-mention-index="${index}">${avatar}<span>${escapeHtml(
            item.name
          )} <small style="color:var(--faint)">${sub}</small></span></button>`;
        })
        .join('');
    }
    pop.hidden = false;
    // 用视口坐标定位，避免受绝对定位的输入区/滚动容器影响
    const anchor = $('.composer-box') || input;
    const rect = anchor.getBoundingClientRect();
    const viewportHeight = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
    const width = Math.min(300, Math.max(200, Math.round(rect.width)));
    const bottom = Math.max(8, Math.round(viewportHeight - rect.top + 8));
    pop.style.position = 'fixed';
    pop.style.width = width + 'px';
    pop.style.left = Math.max(8, Math.round(rect.left)) + 'px';
    pop.style.bottom = bottom + 'px';
    pop.style.top = 'auto';
    pop.style.right = 'auto';
    paintMentionActive();
  }

  function hideMention() {
    const pop = $('#mentionPop');
    if (pop) pop.hidden = true;
    state.mentionItems = [];
    state.mentionIndex = 0;
  }

  function paintMentionActive() {
    const pop = $('#mentionPop');
    if (!pop) return;
    const buttons = [...pop.querySelectorAll('[data-mention-index]')];
    buttons.forEach((button, index) => {
      button.classList.toggle('active', index === state.mentionIndex);
    });
    const active = buttons[state.mentionIndex];
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function chooseMention(index = state.mentionIndex) {
    const item = state.mentionItems[index];
    const input = $('#composerInput');
    if (!item || !input) return;
    const name = item.insert || item.name;
    input.value = input.value.replace(/(?:^|\s)@([^\s@]*)$/, (match) => {
      const prefix = match.startsWith(' ') ? ' ' : '';
      return `${prefix}@${name} `;
    });
    hideMention();
    input.focus();
    autoGrowComposer(input);
  }

  function bindMentionPop() {
    const pop = $('#mentionPop');
    if (!pop) return;
    pop.addEventListener('click', (event) => {
      const button = event.target.closest('[data-mention-index]');
      if (!button) return;
      const index = Number(button.dataset.mentionIndex);
      if (Number.isFinite(index)) chooseMention(index);
    });
  }

  function filteredTasks() {
    const filter = state.taskFilter;
    const query = String(filter.q || '').trim().toLowerCase();
    const tasks = state.tasks.filter((task) => {
      if (state.taskScope === 'current' && task.roomId !== state.currentRoomId) return false;
      if (query) {
        const haystack = [
          task.title,
          task.description,
          task.createdByName,
          taskAssignee(task),
          ...(task.tags || []),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      if (filter.status === 'open') {
        if (['done', 'cancelled', 'failed'].includes(task.status)) return false;
      } else if (filter.status !== 'all' && task.status !== filter.status) {
        return false;
      }
      if (filter.priority !== 'all' && task.priority !== filter.priority) return false;
      if (filter.due !== 'all') {
        if (!task.dueAt) return false;
        const dueKey = localDateKey(task.dueAt);
        const today = new Date();
        const todayKey = localDateKey(today);
        if (!dueKey) return false;
        if (filter.due === 'overdue') {
          if (['done', 'cancelled'].includes(task.status)) return false;
          if (dueKey >= todayKey) return false;
        } else if (filter.due === 'today') {
          if (dueKey !== todayKey) return false;
        } else if (filter.due === 'week') {
          const end = new Date(today);
          end.setDate(end.getDate() + 7);
          const endKey = localDateKey(end);
          if (dueKey < todayKey || dueKey > endKey) return false;
        }
      }
      if (filter.assignee !== 'all') {
        const [type, id] = filter.assignee.split(':');
        if (type === 'human' && (task.assigneeType !== 'human' || task.assigneeId !== id)) return false;
        if (type === 'node' && (task.assigneeType !== 'node' || task.assigneeId !== id)) return false;
      }
      if (filter.tag !== 'all' && !(task.tags || []).includes(filter.tag)) return false;
      if (
        filter.mine &&
        task.createdBy !== state.user.id &&
        !(task.assigneeType === 'human' && task.assigneeId === state.user.id)
      ) {
        return false;
      }
      return true;
    });
    const priorityRank = { high: 0, normal: 1, low: 2 };
    const direction = state.taskSortDir === 'asc' ? 1 : -1;
    tasks.sort((a, b) => {
      if (state.taskSort === 'priority') {
        const diff = (priorityRank[a.priority] ?? 1) - (priorityRank[b.priority] ?? 1);
        if (diff !== 0) return diff * direction;
      } else if (state.taskSort === 'due') {
        const aDue = a.dueAt ? parseDateValue(a.dueAt).getTime() : Number.POSITIVE_INFINITY;
        const bDue = b.dueAt ? parseDateValue(b.dueAt).getTime() : Number.POSITIVE_INFINITY;
        if (aDue !== bDue) return (aDue - bDue) * direction;
      }
      return (
        String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)) *
        direction
      );
    });
    return tasks;
  }

  function taskFilterBar(count) {
    const tags = Array.from(new Set(state.tasks.flatMap((task) => task.tags || []))).sort();
    const assignees = [
      ...state.users.map((user) => ({ value: `human:${user.id}`, label: user.name })),
      ...state.nodes.map((node) => ({
        value: `node:${node.id}`,
        label: node.digitalHuman.name + ' · ' + node.name,
      })),
    ];
    const f = state.taskFilter;
    const hasAdvanced =
      f.priority !== 'all' ||
      f.due !== 'all' ||
      f.assignee !== 'all' ||
      f.tag !== 'all' ||
      state.taskScope === 'current' ||
      state.taskSort !== 'updated';
    const chips = [
      ['all', '全部'],
      ['open', '进行中'],
      ['review', '待验收'],
      ['done', '已完成'],
      ['failed', '失败'],
    ]
      .map(
        ([value, label]) =>
          `<button type="button" class="task-chip${f.status === value ? ' active' : ''}" data-task-status="${value}">${label}</button>`
      )
      .join('');
    return `<div class="task-filters">
      <div class="task-filter-row">
        <input id="taskFilterSearch" value="${escapeHtml(
          f.q
        )}" placeholder="搜索任务" />
        <button type="button" class="task-filter-toggle${f.mine ? ' active' : ''}" id="taskFilterMine">我的</button>
      </div>
      <div class="task-status-chips">${chips}</div>
      <select id="taskFilterStatus" hidden>
        ${[
          ['all', '全部'],
          ['open', '未完成'],
          ['draft', '草稿'],
          ['queued', '待分配'],
          ['assigned', '已分配'],
          ['running', '进行中'],
          ['review', '待验收'],
          ['done', '已完成'],
          ['failed', '失败'],
          ['cancelled', '已取消'],
        ]
          .map(
            ([value, label]) =>
              `<option value="${value}" ${f.status === value ? 'selected' : ''}>${label}</option>`
          )
          .join('')}
      </select>
      <span class="filter-count">${count} 个</span>
    </div>`;
  }

  function bindTaskFilters(rerender) {
    // 状态胶囊
    document.querySelectorAll('[data-task-status]').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.taskFilter.status = chip.getAttribute('data-task-status');
        saveTaskPrefs();
        rerender();
      });
    });
    // 高级筛选：默认收起
    const toggle = $('#taskFilterToggle');
    const more = $('#taskMoreFilters');
    if (toggle && more) {
      toggle.addEventListener('click', () => {
        more.hidden = !more.hidden;
        toggle.classList.toggle('active', !more.hidden);
      });
    }
    const search = $('#taskFilterSearch');
    if (search) {
      search.addEventListener('input', () => {
        state.taskFilter.q = search.value;
        rerender();
        const next = $('#taskFilterSearch');
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      });
    }
    const status = $('#taskFilterStatus');
    if (status) {
      status.addEventListener('change', () => {
        state.taskFilter.status = status.value;
        saveTaskPrefs();
        rerender();
      });
    }
    const assignee = $('#taskFilterAssignee');
    if (assignee) {
      assignee.addEventListener('change', () => {
        state.taskFilter.assignee = assignee.value;
        saveTaskPrefs();
        rerender();
      });
    }
    const due = $('#taskFilterDue');
    if (due) {
      due.addEventListener('change', () => {
        state.taskFilter.due = due.value;
        saveTaskPrefs();
        rerender();
      });
    }
    const priority = $('#taskFilterPriority');
    if (priority) {
      priority.addEventListener('change', () => {
        state.taskFilter.priority = priority.value;
        saveTaskPrefs();
        rerender();
      });
    }
    const tag = $('#taskFilterTag');
    if (tag) {
      tag.addEventListener('change', () => {
        state.taskFilter.tag = tag.value;
        saveTaskPrefs();
        rerender();
      });
    }
    const sort = $('#taskFilterSort');
    if (sort) {
      sort.addEventListener('change', () => {
        state.taskSort = sort.value;
        state.taskSortDir = sort.value === 'updated' ? 'desc' : 'asc';
        saveTaskPrefs();
        rerender();
      });
    }
    const scope = $('#taskFilterScope');
    if (scope) {
      scope.addEventListener('change', () => {
        state.taskScope = scope.value;
        saveTaskPrefs();
        rerender();
      });
    }
    const sortDir = $('#taskSortDir');
    if (sortDir) {
      sortDir.addEventListener('click', () => {
        state.taskSortDir = state.taskSortDir === 'asc' ? 'desc' : 'asc';
        saveTaskPrefs();
        rerender();
      });
    }
    const mine = $('#taskFilterMine');
    if (mine) {
      mine.addEventListener('click', () => {
        state.taskFilter.mine = !state.taskFilter.mine;
        saveTaskPrefs();
        rerender();
      });
    }
    const reset = $('#taskFilterReset');
    if (reset) {
      reset.addEventListener('click', () => {
        state.taskFilter = { q: '', status: 'all', priority: 'all', due: 'all', assignee: 'all', tag: 'all', mine: false };
        saveTaskPrefs();
        rerender();
      });
    }
  }

  function renderBoard() {
    const tasks = filteredTasks();
    const columns = BOARD_COLUMNS.map((column) => {
      const columnTasks = tasks.filter((task) => column.statuses.includes(task.status));
      return `<section class="board-col">
        <div class="board-col-head">${escapeHtml(column.title)}<span class="count">${columnTasks.length}</span></div>
        <div class="board-col-body">
          ${
            columnTasks.length
              ? columnTasks
                  .map(
                    (task) => `<div class="board-card" data-task-id="${escapeHtml(task.id)}">
                      <div class="board-card-title">${escapeHtml(task.title)}</div>
                      <div class="board-card-meta"><span>${escapeHtml(taskAssignee(task))}</span>${
                        task.dueAt ? `<span>${escapeHtml(formatDateTime(task.dueAt))}</span>` : ''
                      }</div>
                      ${
                        (task.tags || []).length
                          ? `<div class="task-tags">${(task.tags || [])
                              .map((tag) => `<span class="task-tag">#${escapeHtml(tag)}</span>`)
                              .join('')}</div>`
                          : ''
                      }
                      ${
                        (task.subtasks || []).length || (task.comments || []).length || (task.blockedBy || []).length
                          ? `<div class="task-card-stats"><span>${
                              (task.subtasks || []).filter((item) => item.done).length
                            }/${(task.subtasks || []).length} 子任务</span><span>${
                              (task.comments || []).length
                            } 评论</span>${
                              (task.blockedBy || []).length
                                ? `<span>阻塞 ${(task.blockedBy || []).length}</span>`
                                : ''
                            }</div>`
                          : ''
                      }
                    </div>`
                  )
                  .join('')
              : '<div class="board-empty">暂无任务</div>'
          }
        </div>
      </section>`;
    }).join('');
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">PIPELINE</span><h1>任务看板</h1><p>待分配 → 进行中 → 待验收 → 已完成。点击卡片查看日志与成果。</p></div>
        <div class="page-actions">${taskViewTabs('board')}<button class="btn btn-primary" id="boardNewTask">新建任务</button></div></div>
      ${taskFilterBar(tasks.length)}
      <div class="board">${columns}</div>
    </div>`;
    $('#boardNewTask').addEventListener('click', () => openTaskModal());
    bindTaskFilters(renderBoard);
  }

  function reportAssigneeName(task) {
    if (task.assigneeType === 'node') {
      const node = nodeById(task.assigneeId);
      return (node && node.digitalHuman.name) || task.assigneeName || '未分配';
    }
    return task.assigneeName || '未分配';
  }

  function reportAssigneeAvatar(task) {
    if (task.assigneeType === 'node') {
      const node = nodeById(task.assigneeId);
      return node ? nodeAvatarMarkup(node, 'report-avatar') : '<span class="report-avatar">?</span>';
    }
    const user = state.users.find((entry) => entry.id === task.assigneeId);
    return user ? avatarMarkup(user, 'report-avatar') : '<span class="report-avatar">?</span>';
  }

  const DATA_TYPE_LABELS = { ppt: 'PPT', ue: 'UE', unity: 'Unity', other: '其他' };

  async function loadDataItems() {
    if (state.libraryLoading) return;
    state.libraryLoading = true;
    try {
      const data = await api('/api/data-items');
      state.dataItems = data.items || [];
      state.libraryLoaded = true;
    } catch (err) {
      toast(err.message);
    } finally {
      state.libraryLoading = false;
      if (state.view === 'library') renderLibrary();
    }
  }

  function renderLibrary() {
    if (!state.libraryLoaded) loadDataItems();
    const query = String(state.libraryQuery || '').trim().toLowerCase();
    const type = state.libraryType || 'all';
    const items = (state.dataItems || []).filter((item) => {
      if (type !== 'all' && item.type !== type) return false;
      if (!query) return true;
      return [item.title, item.client, item.year, item.location, item.notes, ...(item.tags || [])]
        .join(' ')
        .toLowerCase()
        .includes(query);
    });
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">DATA LIBRARY</span><h1>公司资料库</h1><p>只登记位置和元数据，不复制大文件；先解决“资料在哪”。</p></div>
        <div class="page-actions"><button class="btn btn-ghost" type="button" id="libraryExportBtn">导出 CSV</button><button class="btn btn-ghost" type="button" id="libraryTemplateBtn">CSV 模板</button><button class="btn btn-ghost" type="button" id="libraryImportBtn">导入 CSV</button><button class="btn btn-primary" type="button" id="libraryAddBtn">新增资料</button><input id="libraryImportFile" type="file" accept=".csv,text/csv" hidden /></div></div>
      <div class="library-toolbar">
        <input id="librarySearch" value="${escapeHtml(state.libraryQuery || '')}" placeholder="搜索名称、客户、年份、标签、位置" />
        <select id="libraryTypeFilter">
          ${[
            ['all', '全部类型'],
            ['ppt', 'PPT'],
            ['ue', 'UE'],
            ['unity', 'Unity'],
            ['other', '其他'],
          ]
            .map(
              ([value, label]) =>
                `<option value="${value}" ${type === value ? 'selected' : ''}>${label}</option>`
            )
            .join('')}
        </select>
        <span class="filter-count">${items.length} 条</span>
      </div>
      <form class="library-form" id="libraryForm" hidden>
        <div class="library-form-grid">
          <label>名称<input id="libraryTitle" maxlength="80" placeholder="例如：2023 公司介绍 PPT" /></label>
          <label>类型<select id="libraryType"><option value="ppt">PPT</option><option value="ue">UE</option><option value="unity">Unity</option><option value="other">其他</option></select></label>
          <label>客户/项目<input id="libraryClient" maxlength="60" /></label>
          <label>年份<input id="libraryYear" maxlength="10" placeholder="2023" /></label>
          <label>标签<input id="libraryTags" maxlength="200" placeholder="逗号分隔，例如：品牌,展厅" /></label>
          <label class="library-location">位置<input id="libraryLocation" maxlength="500" placeholder="\\\\NAS\\CompanyData\\... 或网盘链接" /></label>
          <label class="library-notes">说明<textarea id="libraryNotes" rows="2" maxlength="2000" placeholder="版本、负责人、注意事项"></textarea></label>
        </div>
        <div class="library-form-actions">
          <button class="btn btn-primary btn-sm" type="submit">保存资料</button>
          <button class="btn btn-ghost btn-sm" type="button" id="libraryCancel">取消</button>
        </div>
      </form>
      <div class="library-list">
        ${
          items.length
            ? items
                .map((item) => {
                  const canManage = state.user && (state.user.role === 'admin' || item.createdBy === state.user.id);
                  return `<article class="library-card">
                    <div class="library-card-head"><strong>${escapeHtml(item.title)}</strong><span class="badge">${DATA_TYPE_LABELS[item.type] || '其他'}</span>${item.location ? `<button class="library-copy" type="button" data-library-copy="${escapeHtml(item.location)}">复制</button>` : ''}${canManage ? `<button class="library-edit" type="button" data-library-edit="${escapeHtml(item.id)}">编辑</button><button class="library-delete" type="button" data-library-delete="${escapeHtml(item.id)}" aria-label="删除资料">×</button>` : ''}</div>
                    <div class="library-meta">${[item.client, item.year].filter(Boolean).map(escapeHtml).join(' · ') || '未填客户/年份'}</div>
                    <div class="library-location-text">${escapeHtml(item.location || '未登记位置')}</div>
                    <div class="library-tags">${(item.tags || []).map((tag) => `<button type="button" class="library-tag" data-library-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`).join('')}</div>
                    ${item.notes ? `<p>${escapeHtml(item.notes)}</p>` : ''}
                  </article>`;
                })
                .join('')
            : '<div class="empty-state"><strong>还没有资料</strong><span>先登记一条 PPT 或 UE/Unity 工程的位置。</span></div>'
        }
      </div>
    </div>`;
    const search = $('#librarySearch');
    search.addEventListener('input', () => {
      state.libraryQuery = search.value;
      renderLibrary();
      const next = $('#librarySearch');
      if (next) {
        next.focus();
        next.setSelectionRange(next.value.length, next.value.length);
      }
    });
    $('#libraryTypeFilter').addEventListener('change', (event) => {
      state.libraryType = event.target.value;
      renderLibrary();
    });
    const resetLibraryForm = () => {
      state.editingDataItemId = '';
      $('#libraryForm').hidden = true;
      $('#libraryTitle').value = '';
      $('#libraryType').value = 'ppt';
      $('#libraryClient').value = '';
      $('#libraryYear').value = '';
      $('#libraryTags').value = '';
      $('#libraryLocation').value = '';
      $('#libraryNotes').value = '';
      const submit = $('#libraryForm button[type="submit"]');
      if (submit) submit.textContent = '保存资料';
    };
    $('#libraryAddBtn').addEventListener('click', () => {
      state.editingDataItemId = '';
      $('#libraryForm').hidden = false;
      $('#libraryForm button[type="submit"]').textContent = '保存资料';
      $('#libraryTitle').focus();
    });
    $$('[data-library-edit]').forEach((button) => {
      button.addEventListener('click', () => {
        const item = state.dataItems.find((entry) => entry.id === button.dataset.libraryEdit);
        if (!item) return;
        state.editingDataItemId = item.id;
        $('#libraryTitle').value = item.title || '';
        $('#libraryType').value = item.type || 'other';
        $('#libraryClient').value = item.client || '';
        $('#libraryYear').value = item.year || '';
        $('#libraryTags').value = (item.tags || []).join(',');
        $('#libraryLocation').value = item.location || '';
        $('#libraryNotes').value = item.notes || '';
        $('#libraryForm').hidden = false;
        $('#libraryForm button[type="submit"]').textContent = '保存修改';
        $('#libraryTitle').focus();
      });
    });
    $$('[data-library-tag]').forEach((button) => {
      button.addEventListener('click', () => {
        state.libraryQuery = button.dataset.libraryTag || '';
        renderLibrary();
        const next = $('#librarySearch');
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      });
    });
    $$('[data-library-copy]').forEach((button) => {
      button.addEventListener('click', async () => {
        const location = button.dataset.libraryCopy || '';
        try {
          await navigator.clipboard.writeText(location);
          toast('位置已复制');
        } catch (_) {
          const area = document.createElement('textarea');
          area.value = location;
          document.body.appendChild(area);
          area.select();
          document.execCommand('copy');
          area.remove();
          toast('位置已复制');
        }
      });
    });
    $('#libraryExportBtn').addEventListener('click', () => {
      const cell = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
      const rows = [
        ['名称', '类型', '客户', '年份', '标签', '位置', '说明'],
        ...items.map((item) => [
          item.title,
          DATA_TYPE_LABELS[item.type] || '其他',
          item.client,
          item.year,
          (item.tags || []).join(','),
          item.location,
          item.notes,
        ]),
      ];
      const content = `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`;
      const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `公司资料库-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    const importFile = $('#libraryImportFile');
    $('#libraryTemplateBtn').addEventListener('click', () => {
      const content =
        '\uFEFF名称,类型,客户,年份,标签,位置,说明\r\n' +
        '示例：2023 公司介绍 PPT,PPT,赛因斯,2023,"品牌,公司介绍","\\\\NAS\\CompanyData\\ppt\\2023.pptx","旧版公司介绍"\r\n';
      const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = '公司资料库-导入模板.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    $('#libraryImportBtn').addEventListener('click', () => importFile.click());
    importFile.addEventListener('change', async () => {
      const file = importFile.files && importFile.files[0];
      if (!file) return;
      const parseCsv = (text) => {
        const rows = [];
        let row = [];
        let field = '';
        let quoted = false;
        const source = String(text || '').replace(/^\uFEFF/, '');
        for (let index = 0; index < source.length; index += 1) {
          const char = source[index];
          if (quoted) {
            if (char === '"' && source[index + 1] === '"') {
              field += '"';
              index += 1;
            } else if (char === '"') {
              quoted = false;
            } else {
              field += char;
            }
          } else if (char === '"') {
            quoted = true;
          } else if (char === ',') {
            row.push(field);
            field = '';
          } else if (char === '\n' || char === '\r') {
            if (char === '\r' && source[index + 1] === '\n') index += 1;
            row.push(field);
            field = '';
            if (row.some((cell) => String(cell).trim())) rows.push(row);
            row = [];
          } else {
            field += char;
          }
        }
        row.push(field);
        if (row.some((cell) => String(cell).trim())) rows.push(row);
        return rows;
      };
      const typeMap = { ppt: 'ppt', ue: 'ue', unity: 'unity', '其他': 'other' };
      const rows = parseCsv(await file.text());
      if (rows.length < 2) return toast('CSV 至少要有表头和一行数据');
      const headers = rows[0].map((cell) => String(cell).trim().toLowerCase());
      const pick = (row, names) => {
        for (const name of names) {
          const index = headers.indexOf(name);
          if (index >= 0) return String(row[index] || '').trim();
        }
        return '';
      };
      let imported = 0;
      let skipped = 0;
      const existingKeys = new Set(
        (state.dataItems || []).map(
          (item) => `${String(item.title || '').trim().toLowerCase()}|${String(item.location || '').trim().toLowerCase()}`
        )
      );
      for (const row of rows.slice(1)) {
        const title = pick(row, ['title', '名称', '资料名称']);
        if (!title) continue;
        const location = pick(row, ['location', '位置', '路径']);
        const dedupeKey = `${title.toLowerCase()}|${location.toLowerCase()}`;
        if (existingKeys.has(dedupeKey)) {
          skipped += 1;
          continue;
        }
        const rawType = pick(row, ['type', '类型']).toLowerCase();
        try {
          await api('/api/data-items', {
            method: 'POST',
            body: JSON.stringify({
              title,
              type: typeMap[rawType] || typeMap[rawType.split('/')[0]] || 'other',
              client: pick(row, ['client', '客户', '客户/项目']),
              year: pick(row, ['year', '年份']),
              tags: pick(row, ['tags', '标签'])
                .split(/[,，;；]/)
                .map((tag) => tag.trim())
                .filter(Boolean),
              location,
              notes: pick(row, ['notes', '说明', '备注']),
            }),
          });
          existingKeys.add(dedupeKey);
          imported += 1;
        } catch (_) {}
      }
      importFile.value = '';
      state.libraryLoaded = false;
      await loadDataItems();
      toast(
        imported
          ? `已导入 ${imported} 条资料${skipped ? `，跳过 ${skipped} 条重复` : ''}`
          : skipped
            ? `全部 ${skipped} 条都是重复资料`
            : '没有可导入的行'
      );
    });
    $('#libraryCancel').addEventListener('click', () => resetLibraryForm());
    $('#libraryForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const title = $('#libraryTitle').value.trim();
      if (!title) return toast('先填资料名称');
      const editingId = state.editingDataItemId;
      try {
        const data = await api(
          editingId ? `/api/data-items/${encodeURIComponent(editingId)}` : '/api/data-items',
          {
            method: editingId ? 'PATCH' : 'POST',
            body: JSON.stringify({
              title,
              type: $('#libraryType').value,
              client: $('#libraryClient').value.trim(),
              year: $('#libraryYear').value.trim(),
              tags: $('#libraryTags').value.split(',').map((tag) => tag.trim()).filter(Boolean),
              location: $('#libraryLocation').value.trim(),
              notes: $('#libraryNotes').value.trim(),
            }),
          }
        );
        if (editingId) {
          state.dataItems = state.dataItems.map((item) =>
            item.id === editingId ? data.item : item
          );
        } else {
          state.dataItems.unshift(data.item);
        }
        state.libraryLoaded = true;
        resetLibraryForm();
        renderLibrary();
        toast(editingId ? '资料已保存' : '资料已登记');
      } catch (err) {
        toast(err.message);
      }
    });
    $$('[data-library-delete]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (!window.confirm('删除这条资料登记？不会删除磁盘上的文件。')) return;
        try {
          await api(`/api/data-items/${encodeURIComponent(button.dataset.libraryDelete)}`, {
            method: 'DELETE',
          });
          state.dataItems = state.dataItems.filter((item) => item.id !== button.dataset.libraryDelete);
          renderLibrary();
          toast('资料登记已删除');
        } catch (err) {
          toast(err.message);
        }
      });
    });
  }

  function renderReport() {
    const project = state.projects.find((item) => item.id === state.currentProjectId);
    if (!project) {
      $('#view').innerHTML = '<div class="page"><div class="empty-state">还没有项目</div></div>';
      return;
    }
    const allTasks = state.tasks.filter((task) => task.roomId === project.roomId);
    const nowDate = new Date();
    let cutoff = 0;
    if (state.reportRange === '7d') cutoff = nowDate.getTime() - 7 * 24 * 3600 * 1000;
    else if (state.reportRange === '30d') cutoff = nowDate.getTime() - 30 * 24 * 3600 * 1000;
    else if (state.reportRange === 'month') cutoff = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).getTime();
    const tasks = cutoff
      ? allTasks.filter((task) => new Date(task.createdAt).getTime() >= cutoff)
      : allTasks;
    const rangeLabel =
      state.reportRange === '7d'
        ? '近 7 天'
        : state.reportRange === '30d'
          ? '近 30 天'
          : state.reportRange === 'month'
            ? '本月'
            : '全部时间';
    const nowMs = Date.now();
    const done = tasks.filter((task) => task.status === 'done');
    const active = tasks.filter((task) => ['assigned', 'running'].includes(task.status));
    const review = tasks.filter((task) => task.status === 'review');
    const overdue = tasks.filter((task) => {
      if (!task.dueAt || ['done', 'cancelled'].includes(task.status)) return false;
      return parseDateValue(task.dueAt).getTime() < nowMs;
    });
    const completion = tasks.length ? Math.round((done.length / tasks.length) * 100) : 0;
    const statuses = ['draft', 'queued', 'assigned', 'running', 'review', 'done', 'failed', 'cancelled'];
    const statusCounts = Object.fromEntries(statuses.map((status) => [status, tasks.filter((task) => task.status === status).length]));
    const workloads = new Map();
    for (const task of tasks) {
      const name = reportAssigneeName(task);
      if (!workloads.has(name)) {
        workloads.set(name, { name, total: 0, done: 0, open: 0, task });
      }
      const entry = workloads.get(name);
      entry.total += 1;
      if (task.status === 'done') entry.done += 1;
      if (!['done', 'cancelled'].includes(task.status)) entry.open += 1;
    }
    const workloadRows = Array.from(workloads.values()).sort((a, b) => b.total - a.total);
    const recent = done
      .filter((task) => task.completedAt)
      .sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)))
      .slice(0, 5);
    const overdueRows = overdue
      .sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)))
      .slice(0, 5);
    const trendAssignees = Array.from(new Set(done.map((task) => reportAssigneeName(task)))).sort();
    if (state.trendAssignee !== 'all' && !trendAssignees.includes(state.trendAssignee)) {
      state.trendAssignee = 'all';
    }
    const trendTasks =
      state.trendAssignee === 'all'
        ? done
        : done.filter((task) => reportAssigneeName(task) === state.trendAssignee);
    const effectiveTrend =
      state.trendRange === 'auto'
        ? state.reportRange === '30d'
          ? '30d'
          : state.reportRange === 'month'
            ? 'month'
            : '7d'
        : state.trendRange;
    const trendCount =
      effectiveTrend === '30d' ? 30 : effectiveTrend === 'month' ? new Date().getDate() : 7;
    const trendDays = Array.from({ length: trendCount }, (_, index) => {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (trendCount - 1 - index));
      const key = localDateKey(date);
      return {
        key,
        label:
          trendCount <= 7 || index % 5 === 0 || index === trendCount - 1
            ? `${date.getMonth() + 1}/${date.getDate()}`
            : '',
        count: trendTasks.filter((task) => task.completedAt && localDateKey(task.completedAt) === key).length,
      };
    });
    const trendLabel =
      effectiveTrend === '30d' ? '最近 30 天' : effectiveTrend === 'month' ? '本月' : '最近 7 天';
    const trendMax = Math.max(1, ...trendDays.map((day) => day.count));
    const trendHtml = trendDays
      .map(
        (day) => `<div class="trend-col">
          <span class="trend-value">${day.count}</span>
          <span class="trend-bar"><i style="height:${Math.round((day.count / trendMax) * 100)}%"></i></span>
          <small>${day.label}</small>
        </div>`
      )
      .join('');
    const statusRows = statuses
      .map((status) => {
        const count = statusCounts[status];
        const percent = tasks.length ? Math.round((count / tasks.length) * 100) : 0;
        return `<div class="report-status-row">
          <span class="report-status-name"><i class="report-dot ${statusInfo(status).className}"></i>${escapeHtml(
            statusInfo(status).label
          )}</span>
          <span class="report-bar"><span style="width:${percent}%"></span></span>
          <strong>${count}</strong>
        </div>`;
      })
      .join('');
    const workloadHtml = workloadRows
      .map((entry) => {
        const percent = entry.total ? Math.round((entry.done / entry.total) * 100) : 0;
        return `<div class="report-workload-row">
          ${reportAssigneeAvatar(entry.task)}
          <div class="report-workload-main"><div><strong>${escapeHtml(entry.name)}</strong><small>${entry.done}/${entry.total} 完成 · ${entry.open} 未完成</small></div><span class="report-bar"><span style="width:${percent}%"></span></span></div>
        </div>`;
      })
      .join('');
    const taskLink = (task) => `<button type="button" class="report-task-link" data-task-id="${escapeHtml(task.id)}">
      <span>${escapeHtml(task.title)}</span><small>${escapeHtml(formatDateTime(task.completedAt || task.dueAt))}</small>
    </button>`;
    $('#view').innerHTML = `<div class="page report-page">
      <div class="page-head"><div><span class="mono-label">PROJECT REPORT</span><h1>项目报表</h1><p>${escapeHtml(
        project.name
      )} · ${rangeLabel} · 基于当前项目 ${tasks.length} 个任务，不做工时估算。</p></div>
        <div class="report-actions">
          <select id="reportRange">
            ${[
              ['all', '全部时间'],
              ['7d', '近 7 天'],
              ['30d', '近 30 天'],
              ['month', '本月'],
            ]
              .map(
                ([value, label]) =>
                  `<option value="${value}" ${state.reportRange === value ? 'selected' : ''}>${label}</option>`
              )
              .join('')}
          </select>
          <button class="btn btn-ghost btn-sm" type="button" id="reportExport" ${
            tasks.length ? '' : 'disabled'
          }>导出 CSV</button>
        </div>
      </div>
      <div class="report-cards">
        <div class="report-card"><span>总任务</span><strong>${tasks.length}</strong><small>当前项目</small></div>
        <div class="report-card"><span>已完成</span><strong>${done.length}</strong><small>完成率 ${completion}%</small></div>
        <div class="report-card"><span>进行中</span><strong>${active.length}</strong><small>执行中/已分配</small></div>
        <div class="report-card"><span>待验收</span><strong>${review.length}</strong><small>等待确认</small></div>
        <div class="report-card ${overdue.length ? 'warn' : ''}"><span>已逾期</span><strong>${overdue.length}</strong><small>未完成且过截止</small></div>
        <div class="report-card"><span>完成率</span><strong>${completion}%</strong><small>${done.length}/${tasks.length}</small></div>
      </div>
      ${
        tasks.length
          ? `<div class="report-layout">
              <section class="report-panel"><h2>状态分布</h2>${statusRows}</section>
              <section class="report-panel"><h2>成员 / 工作站工作量</h2>${
                workloadHtml || '<span class="log-item">还没有分配记录</span>'
              }</section>
            </div>
            <div class="report-layout">
              <section class="report-panel"><h2>逾期任务</h2>${
                overdueRows.length
                  ? overdueRows.map(taskLink).join('')
                  : '<span class="log-item">没有逾期任务</span>'
              }</section>
              <section class="report-panel"><h2>最近完成</h2>${
                recent.length ? recent.map(taskLink).join('') : '<span class="log-item">还没有完成记录</span>'
              }</section>
            </div>
            <section class="report-panel report-trend-panel">
              <div class="report-panel-head">
                <h2>${trendLabel}完成</h2>
                <div class="report-trend-actions">
                  <select id="trendAssignee">
                    <option value="all">全部成员</option>
                    ${trendAssignees
                      .map(
                        (name) =>
                          `<option value="${escapeHtml(name)}" ${
                            state.trendAssignee === name ? 'selected' : ''
                          }>${escapeHtml(name)}</option>`
                      )
                      .join('')}
                  </select>
                  <select id="trendRange">
                    ${[
                      ['auto', '跟随筛选'],
                      ['7d', '7 天'],
                      ['30d', '30 天'],
                      ['month', '本月'],
                    ]
                      .map(
                        ([value, label]) =>
                          `<option value="${value}" ${state.trendRange === value ? 'selected' : ''}>${label}</option>`
                      )
                      .join('')}
                  </select>
                  <button class="btn btn-ghost btn-sm" type="button" id="trendExport">导出</button>
                </div>
              </div>
              <div class="trend-bars" style="--trend-columns:${trendDays.length}">${trendHtml}</div>
            </section>`
          : '<div class="empty-state"><strong>这个项目还没有任务</strong><span>新建任务后，这里会出现状态分布和工作量。</span></div>'
      }
    </div>`;
    const rangeSelect = $('#reportRange');
    if (rangeSelect) {
      rangeSelect.addEventListener('change', () => {
        state.reportRange = rangeSelect.value;
        renderReport();
      });
    }
    const exportButton = $('#reportExport');
    if (exportButton) {
      exportButton.addEventListener('click', () => exportReportCsv(tasks, project));
    }
    const trendSelect = $('#trendRange');
    if (trendSelect) {
      trendSelect.addEventListener('change', () => {
        state.trendRange = trendSelect.value;
        renderReport();
      });
    }
    const trendAssigneeSelect = $('#trendAssignee');
    if (trendAssigneeSelect) {
      trendAssigneeSelect.addEventListener('change', () => {
        state.trendAssignee = trendAssigneeSelect.value;
        renderReport();
      });
    }
    const trendExportButton = $('#trendExport');
    if (trendExportButton) {
      trendExportButton.addEventListener('click', () =>
        exportTrendCsv(project, trendDays, trendLabel, state.trendAssignee)
      );
    }
  }

  function exportAutomationLogs() {
    const project = state.projects.find((item) => item.id === state.projectMembersProjectId);
    if (!project) return;
    const logs = (Array.isArray(project.automationLogs) ? project.automationLogs : []).slice().reverse();
    if (!logs.length) return toast('还没有自动化记录');
    const cell = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
    const rows = [
      ['时间', '类型', '任务', '创建者'],
      ...logs.map((log) => [
        formatDateTime(log.at),
        log.type === 'failure' ? '失败' : log.type === 'config' ? '配置' : '验收',
        log.taskTitle || '',
        log.userName || '',
      ]),
    ];
    const content = `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`;
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = String(project.name || '项目').replace(/[\\/:*?"<>|]/g, '_');
    link.href = url;
    link.download = `${safeName}-自动化记录.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('自动化记录已导出');
  }

  function exportTrendCsv(project, trendDays, trendLabel, assignee) {
    const cell = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
    const rows = [
      ['项目', project.name],
      ['范围', trendLabel],
      ['成员', assignee === 'all' ? '全部成员' : assignee],
      [],
      ['日期', '完成数'],
      ...trendDays.map((day) => [day.key, day.count]),
    ];
    const content = `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`;
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = String(project.name || '项目').replace(/[\\/:*?"<>|]/g, '_');
    link.href = url;
    link.download = `${safeName}-完成趋势.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('趋势已导出');
  }

  function exportReportCsv(tasks, project) {    const cell = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
    const done = tasks.filter((task) => task.status === 'done');
    const active = tasks.filter((task) => ['assigned', 'running'].includes(task.status));
    const review = tasks.filter((task) => task.status === 'review');
    const overdue = tasks.filter((task) => {
      if (!task.dueAt || ['done', 'cancelled'].includes(task.status)) return false;
      return parseDateValue(task.dueAt).getTime() < Date.now();
    });
    const completion = tasks.length ? `${Math.round((done.length / tasks.length) * 100)}%` : '0%';
    const rows = [
      ['汇总', '总任务', '已完成', '进行中', '待验收', '逾期', '完成率'],
      ['', tasks.length, done.length, active.length, review.length, overdue.length, completion],
      [],
      ['任务', '状态', '执行者', '截止时间', '完成时间'],
    ];
    for (const task of tasks) {
      rows.push([
        task.title,
        statusInfo(task.status).label,
        reportAssigneeName(task),
        task.dueAt ? formatDateTime(task.dueAt) : '',
        task.completedAt ? formatDateTime(task.completedAt) : '',
      ]);
    }
    const content = `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`;
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = String(project.name || '项目').replace(/[\\/:*?"<>|]/g, '_');
    link.href = url;
    link.download = `${safeName}-报表.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('报表已导出');
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function localDateKey(value) {
    const date = parseDateValue(value);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function startOfWeek(date) {
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    const offset = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - offset);
    return start;
  }

  function renderCalendar() {
    const now = new Date();
    if (!state.calendarMonth) {
      state.calendarMonth = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
    }
    if (!state.calendarWeekStart) state.calendarWeekStart = localDateKey(startOfWeek(now));
    const [yearText, monthText] = state.calendarMonth.split('-');
    const year = Number(yearText);
    const month = Number(monthText);
    const mode = state.calendarMode === 'week' ? 'week' : 'month';
    const project = state.projects.find((item) => item.id === state.currentProjectId);
    const projectTasks = state.tasks.filter(
      (task) => task.dueAt && (!state.currentRoomId || task.roomId === state.currentRoomId)
    );
    const byDate = new Map();
    for (const task of projectTasks) {
      const key = localDateKey(task.dueAt);
      if (!key) continue;
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key).push(task);
    }
    for (const list of byDate.values()) {
      list.sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
    }
    const todayKey = localDateKey(now);
    const taskButtons = (key, limit = 3) => {
      const dayTasks = byDate.get(key) || [];
      const shown = dayTasks.slice(0, limit);
      return `${shown
        .map(
          (task) =>
            `<button type="button" class="calendar-task status-${statusInfo(task.status).className}" draggable="true" data-task-id="${escapeHtml(
              task.id
            )}" data-calendar-task="${escapeHtml(task.id)}" title="${escapeHtml(task.title)}"><i></i>${escapeHtml(
              task.title
            )}</button>`
        )
        .join('')}${dayTasks.length > limit ? `<span class="calendar-more">+${dayTasks.length - limit}</span>` : ''}`;
    };
    const cells = [];
    let title = '';
    if (mode === 'week') {
      const start = parseDateValue(state.calendarWeekStart) || startOfWeek(now);
      const end = new Date(start);
      end.setDate(end.getDate() + 6);
      title = `${start.getMonth() + 1} 月 ${start.getDate()} 日 – ${end.getMonth() + 1} 月 ${end.getDate()} 日`;
      for (let index = 0; index < 7; index += 1) {
        const date = new Date(start);
        date.setDate(date.getDate() + index);
        const key = localDateKey(date);
        cells.push(`<div class="calendar-cell ${key === todayKey ? 'today' : ''}" data-calendar-date="${key}">
          <div class="calendar-date">${date.getMonth() + 1}/${date.getDate()}</div>
          <div class="calendar-tasks">${taskButtons(key, 5)}</div>
        </div>`);
      }
    } else {
      const first = new Date(year, month - 1, 1);
      const startOffset = (first.getDay() + 6) % 7;
      const daysInMonth = new Date(year, month, 0).getDate();
      for (let index = 0; index < startOffset; index += 1) {
        cells.push('<div class="calendar-cell muted"></div>');
      }
      for (let day = 1; day <= daysInMonth; day += 1) {
        const key = `${year}-${pad2(month)}-${pad2(day)}`;
        cells.push(`<div class="calendar-cell ${key === todayKey ? 'today' : ''}" data-calendar-date="${key}">
          <div class="calendar-date">${day}</div>
          <div class="calendar-tasks">${taskButtons(key, 3)}</div>
        </div>`);
      }
      while (cells.length % 7 !== 0) cells.push('<div class="calendar-cell muted"></div>');
      title = `${year} 年 ${month} 月`;
    }
    $('#view').innerHTML = `<div class="page calendar-page">
      <div class="page-head"><div><span class="mono-label">CALENDAR</span><h1>项目日历</h1><p>${escapeHtml(
        project ? project.name : '当前项目'
      )} · 有截止时间的任务 ${projectTasks.length} 个。</p></div>
        <div class="page-actions calendar-actions">
          ${taskViewTabs('calendar')}
          <button class="btn ${mode === 'month' ? 'btn-primary' : 'btn-ghost'} btn-sm" id="calendarModeMonth" type="button">月</button>
          <button class="btn ${mode === 'week' ? 'btn-primary' : 'btn-ghost'} btn-sm" id="calendarModeWeek" type="button">周</button>
          <button class="btn btn-ghost btn-sm" id="calendarPrev" type="button">‹ 上${mode === 'week' ? '周' : '月'}</button>
          <button class="btn btn-ghost btn-sm" id="calendarToday" type="button">今天</button>
          <button class="btn btn-ghost btn-sm" id="calendarNext" type="button">下${mode === 'week' ? '周' : '月'} ›</button>
        </div></div>
      <div class="calendar-title">${title}</div>
      <div class="calendar ${mode === 'week' ? 'calendar-week-view' : ''}">
        <div class="calendar-weekdays"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>
        <div class="calendar-grid ${mode === 'week' ? 'week' : ''}">${cells.join('')}</div>
      </div>
    </div>`;
    const move = (delta) => {
      if (mode === 'week') {
        const start = parseDateValue(state.calendarWeekStart) || startOfWeek(now);
        start.setDate(start.getDate() + delta * 7);
        state.calendarWeekStart = localDateKey(start);
        state.calendarMonth = `${start.getFullYear()}-${pad2(start.getMonth() + 1)}`;
      } else {
        const date = new Date(year, month - 1 + delta, 1);
        state.calendarMonth = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
      }
      renderCalendar();
    };
    $('#calendarPrev').addEventListener('click', () => move(-1));
    $('#calendarNext').addEventListener('click', () => move(1));
    $('#calendarToday').addEventListener('click', () => {
      const current = new Date();
      state.calendarMonth = `${current.getFullYear()}-${pad2(current.getMonth() + 1)}`;
      state.calendarWeekStart = localDateKey(startOfWeek(current));
      renderCalendar();
    });
    $('#calendarModeMonth').addEventListener('click', () => {
      state.calendarMode = 'month';
      renderCalendar();
    });
    $('#calendarModeWeek').addEventListener('click', () => {
      state.calendarMode = 'week';
      if (!state.calendarWeekStart) state.calendarWeekStart = localDateKey(startOfWeek(now));
      renderCalendar();
    });
    let draggedTaskId = '';
    $$('[data-calendar-task]').forEach((taskButton) => {
      taskButton.addEventListener('dragstart', (event) => {
        draggedTaskId = taskButton.dataset.calendarTask;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', draggedTaskId);
        taskButton.classList.add('dragging');
      });
      taskButton.addEventListener('dragend', () => taskButton.classList.remove('dragging'));
    });
    $$('.calendar-cell[data-calendar-date]').forEach((cell) => {
      cell.addEventListener('dragover', (event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        cell.classList.add('drag-over');
      });
      cell.addEventListener('dragleave', () => cell.classList.remove('drag-over'));
      cell.addEventListener('drop', async (event) => {
        event.preventDefault();
        cell.classList.remove('drag-over');
        const taskId = event.dataTransfer.getData('text/plain') || draggedTaskId;
        const dueAt = cell.dataset.calendarDate;
        if (!taskId || !dueAt) return;
        try {
          const data = await api(`/api/tasks/${encodeURIComponent(taskId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ dueAt }),
          });
          upsertTask(data.task);
          renderCalendar();
          toast(`截止日期已改为 ${dueAt}`);
        } catch (err) {
          toast(err.message);
        }
      });
    });
  }

  function bridgeSupportsPermission(node) {
    const match = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec(
      String((node && node.agentVersion) || '')
    );
    if (!match) return false;
    return (
      Number(match[1]) > 0 ||
      Number(match[2]) > 3 ||
      (Number(match[2]) === 3 && Number(match[3]) >= 3)
    );
  }

  function renderNodes() {
    const cards = state.nodes
      .map((node) => {
        const current = node.currentTaskId ? taskById(node.currentTaskId) : null;
        const permissionFull = node.permissionMode === 'danger-full-access';
        const permissionSupported = bridgeSupportsPermission(node);
        return `<article class="node-card">
          <div class="node-card-head">
            <div class="dh-avatar node-dog-avatar"><img src="${nodeRobotAvatar(node)}" alt="" /></div>
            <div><h3>${escapeHtml(node.digitalHuman.name)}</h3><p>${escapeHtml(node.name)} · ${escapeHtml(
              node.digitalHuman.persona || ''
            )}</p></div>
            <span class="node-status"><i class="dot ${node.status === 'online' ? 'online' : 'offline'}"></i>${
              node.status === 'online' ? '在线' : '离线'
            }</span>
          </div>
          <div class="node-card-body">
            <div class="caps"><span class="node-perm${permissionFull ? ' full' : ''}">${
              permissionFull ? '完全权限' : '沙箱'
            }</span>${(node.capabilities || [])
              .map((cap) => `<span class="cap">${escapeHtml(cap)}</span>`)
              .join('') || '<span class="cap">未打标签</span>'}</div>
            <div class="node-row"><span>当前任务</span><strong>${escapeHtml(
              current ? current.title : '空闲'
            )}</strong></div>
            <div class="node-row"><span>负载</span><strong>${Math.round((node.load || 0) * 100)}%</strong></div>
            <div class="node-row"><span>Agent</span><strong>${escapeHtml(node.agentVersion || '—')}</strong></div>
            <div class="node-row"><span>文件夹</span><strong>${
              node.private
                ? `私有${node.ownerName ? ' · ' + escapeHtml(node.ownerName) : ''}`
                : '公开'
            }</strong></div>
            ${
              node.status !== 'online'
                ? '<p class="node-offline-hint">桥接已退出，平台无法远程拉起；需要在那台电脑上启动 dsh-bridge。</p>'
                : ''
            }
          </div>
          <div class="node-card-foot">
            ${
              node.status === 'online'
                ? `<button class="btn btn-ghost btn-sm" data-reconnect-node="${escapeHtml(
                    node.id
                  )}">强制重连</button>`
                : `<a class="btn btn-ghost btn-sm" href="/downloads/install-bridge-autostart.ps1" download title="下载后在该电脑上用 PowerShell（管理员）运行">下载自愈脚本</a>`
            }
            <button class="btn btn-ghost btn-sm" type="button" data-node-permission="${escapeHtml(
              node.id
            )}" ${node.status === 'online' && permissionSupported ? '' : 'disabled'} title="${
              permissionSupported ? '' : '这台机器的桥接低于 0.3.3，先更新 dsh-bridge.js'
            }">${permissionFull ? '切回沙箱' : '切到完全权限'}</button>
            ${
              state.user && (state.user.role === 'admin' || node.ownerId === state.user.id)
                ? `<button class="btn btn-ghost btn-sm" type="button" data-node-private="${escapeHtml(
                    node.id
                  )}" title="私有化后只有创建人能浏览和新建文件夹，其他人只能在已有工作区内工作">${
                    node.private ? '取消私有' : '设为私有'
                  }</button>`
                : ''
            }
            ${
              current
                ? `<button class="btn btn-ghost btn-sm" data-task-id="${escapeHtml(current.id)}">查看任务</button>`
                : ''
            }
            ${
              state.user && state.user.role === 'admin'
                ? `<button class="btn btn-ghost btn-sm" data-edit-node="${escapeHtml(node.id)}">编辑数字人 / 设备</button>`
                : ''
            }
          </div>
        </article>`;
      })
      .join('');
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">WORKSTATIONS</span><h1>工作站与数字人</h1><p>每台工作站绑定一个数字人。Agent 主动外连调度中心，不需要开放入站端口。</p></div>
        <div class="page-actions"><button class="btn btn-ghost" id="refreshNodes">刷新</button></div></div>
      ${
        cards
          ? `<div class="node-grid">${cards}</div>`
          : '<div class="empty-state"><strong>还没有工作站</strong><span>运行 <code>node platform/agent-sim.js</code> 或配置真实 Agent。</span></div>'
      }
    </div>`;
    $('#refreshNodes').addEventListener('click', async () => {
      const data = await api('/api/nodes');
      state.nodes = data.nodes;
      renderSidebar();
      renderNodes();
    });
  }

  function permissionTask() {
    const cutoff = Date.now() - 24 * 3600 * 1000;
    return state.tasks
      .filter(
        (task) =>
          task.status === 'failed' &&
          (!state.currentRoomId || task.roomId === state.currentRoomId) &&
          Date.parse(task.updatedAt || task.createdAt || '') >= cutoff &&
          /PERMISSION_REQUIRED|PermissionDenied|UnauthorizedAccessException|访问被拒绝|拒绝访问|权限不足|完全权限|没有有效.*交付|未产生.*交付/i.test(
            String(task.summary || '')
          )
      )
      .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))[0];
  }

  function permissionDirectory(task) {
    const match = String(task.summary || '').match(/[A-Za-z]:\\[^\s"'`]+/);
    let value = match ? match[0] : '';
    value = value.replace(/[.,;:)\]]+$/, '');
    value = value.replace(/[\\/][^\\/]+$/, '');
    return value || '任务 OUT_DIR（见任务详情）';
  }

  function permissionSeen(taskId) {
    try {
      const seen = JSON.parse(localStorage.getItem('cf_permission_seen_v1') || '[]');
      return Array.isArray(seen) && seen.includes(taskId);
    } catch (_) {
      return false;
    }
  }

  function markPermissionSeen(taskId) {
    try {
      const seen = JSON.parse(localStorage.getItem('cf_permission_seen_v1') || '[]');
      if (!Array.isArray(seen)) return;
      if (!seen.includes(taskId)) seen.push(taskId);
      localStorage.setItem('cf_permission_seen_v1', JSON.stringify(seen.slice(-50)));
    } catch (_) {}
  }

  function showPermissionPrompt(task) {
    const modal = $('#permissionModal');
    if (!modal) return;
    $('#permissionSummary').textContent = `任务「${task.title}」没有产生交付物。平台没有切换到其他方案，也不会自动开全机权限。`;
    $('#permissionPath').textContent = permissionDirectory(task);
    modal.dataset.taskId = task.id;
    modal.hidden = false;
    if (modal.dataset.bound === '1') return;
    modal.dataset.bound = '1';
    const close = () => {
      modal.hidden = true;
      markPermissionSeen(modal.dataset.taskId);
    };
    $('#permissionClose').addEventListener('click', close);
    $('#permissionDismiss').addEventListener('click', close);
    modal.addEventListener('click', (event) => {
      if (event.target === modal) close();
    });
    $('#permissionCopy').addEventListener('click', async () => {
      const value = $('#permissionPath').textContent;
      try {
        await navigator.clipboard.writeText(value);
        toast('任务目录已复制');
      } catch (_) {
        const area = document.createElement('textarea');
        area.value = value;
        document.body.appendChild(area);
        area.select();
        try {
          document.execCommand('copy');
          toast('任务目录已复制');
        } finally {
          area.remove();
        }
      }
    });
    $('#permissionGoTask').addEventListener('click', () => {
      modal.hidden = true;
      markPermissionSeen(modal.dataset.taskId);
      openTask(modal.dataset.taskId);
    });
  }

  function maybeShowPermissionPrompt() {
    if (!state.user || !state.tasks.length) return;
    const modal = $('#permissionModal');
    if (!modal || !modal.hidden) return;
    const task = permissionTask();
    if (!task || permissionSeen(task.id)) return;
    showPermissionPrompt(task);
  }

  function renderTasks() {
    const tasks = filteredTasks()
      .slice()
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const rows = tasks
      .map(
        (task) => `<div class="task-row" data-task-id="${escapeHtml(task.id)}">
          <div><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(
            [
              (task.tags || []).map((tag) => `#${tag}`).join(' '),
              (task.requiredCapabilities || []).join(' / '),
              taskAutoModeLabel(task),
            ]
              .filter(Boolean)
              .join(' · ')
          )}</small></div>
          <div class="task-cell-status">
            ${statusPill(task.status)}
            ${taskProgressBar(task, true)}
            ${
              task.status === 'failed'
                ? `<button class="task-retry-link" type="button" data-task-action="retry" data-task-id="${escapeHtml(
                    task.id
                  )}" onclick="event.stopPropagation()">重试</button>`
                : ''
            }
          </div>
          <div class="task-cell-owner" title="${escapeHtml(taskAssignee(task))}">${escapeHtml(
            taskAssignee(task)
          )}</div>
          <div>${escapeHtml(formatDateTime(task.updatedAt))}</div>
          <div>${task.dueAt ? escapeHtml(formatDateTime(task.dueAt)) : '—'}</div>
        </div>`
      )
      .join('');
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">TASKS</span><h1>任务</h1><p>${tasks.length} 个任务。点击查看执行日志与成果。</p></div>
        <div class="page-actions">${taskViewTabs('tasks')}<button class="btn btn-primary" id="tasksNewTask">新建任务</button></div></div>
      ${taskFilterBar(tasks.length)}
      ${
        rows
          ? `<div class="task-table"><div class="task-table-head"><span>任务</span><span>状态</span><span>执行者</span><span>更新时间</span><span>截止</span></div>${rows}</div>`
          : '<div class="empty-state"><strong>没有匹配的任务</strong><span>调整筛选条件，或在聊天里 @数字人。</span></div>'
      }
    </div>`;
    $('#tasksNewTask').addEventListener('click', () => openTaskModal());
    bindTaskFilters(renderTasks);
  }

  function fileCategory(file) {
    const ext = fileExtension(file.name);
    const mime = String(file.mime || '');
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz'].includes(ext)) return 'archive';
    if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf'].includes(ext)) return 'doc';
    if (['blend', 'fbx', 'obj', 'glb', 'gltf', 'usd', 'usda', 'usdc', 'usdz', 'abc', 'stl'].includes(ext)) {
      return 'model';
    }
    if (mime.startsWith('text/') || ['txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml', 'ini', 'conf'].includes(ext)) {
      return 'text';
    }
    return 'other';
  }

  function fileTypeBadge(file) {
    const category = fileCategory(file);
    if (category === 'image') return 'IMG';
    if (category === 'video') return 'VID';
    if (category === 'archive') return 'ZIP';
    if (category === 'doc') return fileExtension(file.name).toUpperCase().slice(0, 3) || 'DOC';
    if (category === 'model') return '3D';
    if (category === 'text') return 'TXT';
    return 'FILE';
  }

  async function renderFiles() {
    const project = state.projects.find((item) => item.id === state.currentProjectId);
    if (!project) {
      $('#view').innerHTML = '<div class="page"><div class="empty-state">还没有项目</div></div>';
      return;
    }
    $('#view').innerHTML = `<div class="page"><div class="empty-state">正在加载项目文件…</div></div>`;
    try {
      const data = await api(`/api/projects/${encodeURIComponent(project.id)}/files`);
      if (state.view !== 'files' || state.currentProjectId !== project.id) return;
      state.projectFiles = data.files || [];
      renderFilesView(project);
    } catch (err) {
      if (state.view !== 'files') return;
      $('#view').innerHTML = `<div class="page"><div class="empty-state">${escapeHtml(err.message)}</div></div>`;
    }
  }

  function renderFilesView(project) {
    const filter = state.fileFilter;
    const query = String(filter.q || '').trim().toLowerCase();
    const hasPrimary = state.projectFiles.some((file) => file.primary === true);
    const primaryFilter = filter.primary === 'primary' && !hasPrimary ? 'all' : filter.primary;
    const files = state.projectFiles.filter((file) => {
      if (primaryFilter === 'primary' && file.primary !== true) return false;
      if (primaryFilter === 'process' && file.primary === true) return false;
      if (filter.type !== 'all' && fileCategory(file) !== filter.type) return false;
      if (!query) return true;
      return [file.name, file.taskTitle, file.source].join(' ').toLowerCase().includes(query);
    });
    const rows = files
      .map((file) => {
        const isImage = fileCategory(file) === 'image';
        const isVideo = fileCategory(file) === 'video';
        const preview = isImage
          ? `<button type="button" class="file-preview" data-media-url="${escapeHtml(
              file.url
            )}" data-media-type="image" data-media-name="${escapeHtml(file.name)}"><img src="${escapeHtml(
              file.thumbUrl || file.url
            )}" alt="" loading="lazy" decoding="async"></button>`
          : isVideo
            ? `<button type="button" class="file-preview video" data-media-url="${escapeHtml(
                file.url
              )}" data-media-type="video" data-media-name="${escapeHtml(file.name)}">${
                file.thumbUrl
                  ? `<img src="${escapeHtml(file.thumbUrl)}" alt="" loading="lazy" decoding="async">`
                  : `<video src="${escapeHtml(file.url)}" muted preload="metadata"></video>`
              }<span class="play-badge">▶</span></button>`
            : `<span class="file-type">${escapeHtml(fileTypeBadge(file))}</span>`;
        const sourceLabel =
          file.source === 'artifact' ? '任务成果' : file.source === 'task' ? '任务参考' : '聊天附件';
        return `<article class="file-card">
          <div class="file-card-preview">${preview}</div>
          <div class="file-card-main">
            <strong title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</strong>
            ${file.primary ? '<span class="file-primary-badge">主要成果</span>' : ''}
            <small>${escapeHtml(sourceLabel)}${file.taskTitle ? ` · ${escapeHtml(file.taskTitle)}` : ''}</small>
            <small>${escapeHtml(formatBytes(file.size))} · ${escapeHtml(formatDateTime(file.createdAt))}</small>
          </div>
          <div class="file-card-actions">
            <button type="button" class="file-star${file.primary ? ' on' : ''}" data-file-star="${escapeHtml(
              file.id
            )}" title="${file.primary ? '取消主要成果' : '标记为主要成果'}" aria-label="标记为主要成果">★</button>
            ${fileViewerKind(file) !== 'other'
              ? `<button type="button" class="btn btn-ghost btn-sm" data-media-url="${escapeHtml(
                  file.url
                )}" data-media-type="${fileViewerKind(file)}" data-media-name="${escapeHtml(file.name)}">查看</button>`
              : ''}
            <a class="btn btn-ghost btn-sm" href="${escapeHtml(file.downloadUrl)}">下载</a>
          </div>
        </article>`;
      })
      .join('');
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">PROJECT FILES</span><h1>项目文件</h1><p>${escapeHtml(
        project.name
      )} · 聊天附件、任务参考素材和任务成果，共 ${state.projectFiles.length} 个。${
        primaryFilter === 'primary' ? '当前只显示主要成果，切「全部」可看过程文件。' : ''
      }</p></div></div>
      <div class="task-filters">
        <input id="fileFilterSearch" value="${escapeHtml(filter.q)}" placeholder="搜索文件名、任务或来源" />
        <div class="seg" id="filePrimarySeg">
          ${[
            ['all', '全部'],
            ['primary', '主要成果'],
            ['process', '过程文件'],
          ]
            .map(
              ([value, label]) =>
                `<button type="button" class="seg-btn${
                  primaryFilter === value ? ' active' : ''
                }" data-file-primary="${value}">${label}</button>`
            )
            .join('')}
        </div>
        <select id="fileFilterType">
          ${[
            ['all', '全部类型'],
            ['image', '图片'],
            ['video', '视频'],
            ['text', '文本'],
            ['archive', '压缩包'],
            ['doc', '文档'],
            ['model', '3D'],
            ['other', '其他'],
          ]
            .map(
              ([value, label]) =>
                `<option value="${value}" ${filter.type === value ? 'selected' : ''}>${label}</option>`
            )
            .join('')}
        </select>
        <span class="filter-count">${files.length} 个文件</span>
      </div>
      ${
        files.length
          ? `<div class="file-grid">${rows}</div>`
          : '<div class="empty-state"><strong>没有匹配的文件</strong><span>聊天发附件、任务加参考素材或产出成果后，会聚合到这里。</span></div>'
      }
    </div>`;
    const search = $('#fileFilterSearch');
    search.addEventListener('input', () => {
      state.fileFilter.q = search.value;
      renderFilesView(project);
      const next = $('#fileFilterSearch');
      if (next) {
        next.focus();
        next.setSelectionRange(next.value.length, next.value.length);
      }
    });
    $('#fileFilterType').addEventListener('change', () => {
      state.fileFilter.type = $('#fileFilterType').value;
      renderFilesView(project);
    });
  }

  function avatarMarkup(user, className = 'user-avatar') {
    const initial = escapeHtml(((user && user.name) || '?').slice(0, 1));
    if (user && user.avatarUrl) {
      return `<span class="${className}"><img src="${escapeHtml(user.avatarUrl)}" alt=""></span>`;
    }
    return `<span class="${className}">${initial}</span>`;
  }

  function renderProfile() {
    const user = state.user;
    if (!user) return;
    const roleLabel = user.role === 'admin' ? '管理员' : '成员';
    const initial = escapeHtml((user.name || '?').slice(0, 1));
    const avatar = user.avatarUrl
      ? `<img src="${escapeHtml(user.avatarUrl)}" alt="">`
      : initial;
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">PROFILE</span><h1>个人设置</h1><p>头像、显示名和登录密码。头像会显示在聊天与成员列表。</p></div></div>
      <div class="profile-grid">
        <section class="panel profile-card">
          <div class="profile-avatar" id="profileAvatar">${avatar}</div>
          <h2>${escapeHtml(user.name)}</h2>
          <p>@${escapeHtml(user.username)} · ${roleLabel}</p>
          <div class="profile-actions">
            <button class="btn btn-ghost btn-sm" id="avatarPick">更换头像</button>
            ${user.avatarUrl ? '<button class="btn btn-ghost btn-sm" id="avatarRemove">移除头像</button>' : ''}
          </div>
          <input type="file" id="avatarFile" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
          <p class="profile-note">支持 PNG / JPEG / GIF / WebP，2MB 内。</p>
        </section>
        <section class="panel">
          <h2>基本资料</h2>
          <form id="profileForm">
            <label for="profileName">显示名</label>
            <input id="profileName" maxlength="24" value="${escapeHtml(user.name)}" required>
            <div class="profile-readonly"><span>账号</span><strong>@${escapeHtml(user.username)}</strong></div>
            <div class="profile-readonly"><span>角色</span><strong>${roleLabel}</strong></div>
            <button class="btn btn-primary btn-sm" type="submit">保存资料</button>
            <p class="form-error" id="profileError"></p>
          </form>
          <h2 style="margin-top:22px">修改密码</h2>
          <form id="profilePasswordForm">
            <label for="profileCurrentPassword">当前密码</label>
            <input id="profileCurrentPassword" type="password" required>
            <label for="profileNewPassword">新密码（至少 8 位）</label>
            <input id="profileNewPassword" type="password" required>
            <label for="profileConfirmPassword">确认新密码</label>
            <input id="profileConfirmPassword" type="password" required>
            <button class="btn btn-primary btn-sm" type="submit">更新密码</button>
            <p class="form-error" id="profilePasswordError"></p>
          </form>
        </section>
      </div>
    </div>`;

    $('#avatarPick').addEventListener('click', () => $('#avatarFile').click());
    $('#avatarFile').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) {
        toast('头像不能超过 2MB');
        return;
      }
      try {
        // 头像超过 100KB 先压缩再上传
        const originalSize = file.size;
        const prepared = await compressImageUnder(file, 100 * 1024);
        const uploadFile = prepared || file;
        const response = await fetch('/api/me/avatar', {
          method: 'POST',
          headers: { 'Content-Type': uploadFile.type || 'application/octet-stream' },
          body: uploadFile,
        });
        let data = {};
        try {
          data = await response.json();
        } catch (_) {}
        if (response.status === 401) {
          showLogin();
          return;
        }
        if (!response.ok) throw new Error(data.error || '头像上传失败');
        applyUserUpdate(data.user);
        renderProfile();
        const savedKb = Math.round(originalSize / 1024);
        const nowKb = Math.round((uploadFile.size || 0) / 1024);
        toast(
          nowKb < savedKb ? `头像已更新（${savedKb}KB 压缩到 ${nowKb}KB）` : '头像已更新'
        );
      } catch (err) {
        toast(err.message);
      }
    });
    const remove = $('#avatarRemove');
    if (remove) {
      remove.addEventListener('click', async () => {
        try {
          const data = await api('/api/me/avatar', { method: 'DELETE' });
          applyUserUpdate(data.user);
          renderProfile();
          toast('头像已移除');
        } catch (err) {
          toast(err.message);
        }
      });
    }
    $('#profileForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = $('#profileName').value.trim();
      if (!name) {
        $('#profileError').textContent = '显示名不能为空';
        return;
      }
      try {
        const data = await api('/api/me', { method: 'PATCH', body: JSON.stringify({ name }) });
        applyUserUpdate(data.user);
        renderProfile();
        toast('资料已更新');
      } catch (err) {
        $('#profileError').textContent = err.message;
      }
    });
    $('#profilePasswordForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const next = $('#profileNewPassword').value;
      const confirm = $('#profileConfirmPassword').value;
      if (next.length < 8) {
        $('#profilePasswordError').textContent = '新密码至少 8 位';
        return;
      }
      if (next !== confirm) {
        $('#profilePasswordError').textContent = '两次输入的新密码不一致';
        return;
      }
      try {
        await api('/api/me/password', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: $('#profileCurrentPassword').value,
            newPassword: next,
          }),
        });
        $('#profileCurrentPassword').value = '';
        $('#profileNewPassword').value = '';
        $('#profileConfirmPassword').value = '';
        $('#profilePasswordError').textContent = '';
        toast('密码已更新');
      } catch (err) {
        $('#profilePasswordError').textContent = err.message;
      }
    });
  }

  function renderAdmin() {
    if (!state.user || state.user.role !== 'admin') {
      $('#view').innerHTML =
        '<div class="page"><div class="empty-state"><strong>需要管理员权限</strong><span>请使用 admin 账号登录。</span></div></div>';
      return;
    }
    const users = state.users
      .map(
        (user) => `<div class="user-row">${avatarMarkup(user)}<div><strong>${escapeHtml(
          user.name
        )}</strong><small>@${escapeHtml(
          user.username
        )}</small></div><span class="badge ${user.role === 'admin' ? 'accent' : ''}">${escapeHtml(
          user.role === 'admin' ? '管理员' : '成员'
        )}</span>${user.external ? '<span class="badge">外部</span>' : ''}</div>`
      )
      .join('');
    $('#view').innerHTML = `<div class="page">
      <div class="page-head"><div><span class="mono-label">CONTROL ROOM</span><h1>管理</h1><p>成员、接入信息与兜底入口。</p></div></div>
      <div class="admin-grid">
        <section class="panel"><h2>成员</h2><p>当前工作区成员与角色。</p><div class="user-list">${users}</div>
          <form id="userForm"><label for="newUserName">显示名</label><input id="newUserName" placeholder="例如：模型组小李" required>
            <div class="form-grid"><div><label for="newUsername">账号</label><input id="newUsername" placeholder="xiaoli" required></div>
            <div><label for="newUserRole">角色</label><select id="newUserRole"><option value="member">成员</option><option value="admin">管理员</option></select></div></div>
            <label for="newUserPass">初始密码</label><input id="newUserPass" type="text" placeholder="至少 6 位" required>
            <button class="btn btn-primary btn-sm" type="submit">创建成员</button>
            <p class="form-error" id="userError"></p></form>
        </section>
        <section class="panel"><h2>接入工作站</h2><p>工作站 Agent 主动外连。启动参数：</p>
          <pre class="code-block">node platform/agent-sim.js
node platform/agent.js --node-id node-real-01 \\
  --name "3D 工作站 02" --caps blender,render \\
  --command "node platform/demo-runner.js"</pre>
          <p style="margin-top:10px">Join Key 由部署环境变量 <code style="color:var(--accent)">CF_JOIN_KEY</code> 配置。机房 dsh-bridge 需要填这一项。</p>
          <div class="join-key-row">
            <input id="joinKeyValue" readonly placeholder="点击右侧按钮读取">
            <button class="btn btn-ghost btn-sm" type="button" id="joinKeyBtn">显示 / 复制</button>
          </div>
          <button class="btn btn-primary btn-sm" type="button" id="enrollBtn" style="margin-top:10px">生成一次性接入码</button>
          <div class="enroll-result" id="enrollResult" hidden>
            <input id="enrollUrl" readonly placeholder="生成后的接入链接">
            <button class="btn btn-ghost btn-sm" type="button" id="enrollCopy">复制接入链接</button>
            <p id="enrollExpiry"></p>
          </div>
          <h2 style="margin-top:20px">远程桌面兜底</h2>
          <p>任务失败/需要人工排障时，可打开独立部署的「曜阳远控」。</p>
          <a class="btn btn-ghost btn-sm" href="http://${escapeHtml(location.hostname)}:8686/" target="_blank" rel="noreferrer" style="margin-top:10px">打开远程桌面</a>
        </section>
      </div>
    </div>`;
    $('#userForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await api('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            username: $('#newUsername').value.trim(),
            password: $('#newUserPass').value,
            name: $('#newUserName').value.trim(),
            role: $('#newUserRole').value,
          }),
        });
        const data = await api('/api/bootstrap');
        state.users = data.users;
        toast('成员已创建');
        renderAdmin();
      } catch (err) {
        $('#userError').textContent = err.message;
      }
    });
    $('#joinKeyBtn').addEventListener('click', async () => {
      try {
        const data = await api('/api/admin/join-key');
        const input = $('#joinKeyValue');
        input.value = data.joinKey || '';
        input.select();
        try {
          await navigator.clipboard.writeText(input.value);
          toast('Join Key 已复制');
        } catch (_) {
          toast('Join Key 已显示，请手动复制');
        }
      } catch (err) {
        toast(err.message);
      }
    });
    $('#enrollBtn').addEventListener('click', async () => {
      try {
        const data = await api('/api/admin/enrollment', { method: 'POST' });
        const input = $('#enrollUrl');
        input.value = data.joinUrl || '';
        $('#enrollExpiry').textContent = `有效期 ${data.expiresInMinutes || 15} 分钟，一次性使用。`;
        $('#enrollResult').hidden = false;
        input.select();
        try {
          await navigator.clipboard.writeText(input.value);
          toast('接入链接已复制，发给机房电脑');
        } catch (_) {
          toast('接入链接已生成，请手动复制');
        }
      } catch (err) {
        toast(err.message);
      }
    });
    $('#enrollCopy').addEventListener('click', async () => {
      const input = $('#enrollUrl');
      if (!input.value) return;
      input.select();
      try {
        await navigator.clipboard.writeText(input.value);
        toast('接入链接已复制');
      } catch (_) {
        toast('请手动复制');
      }
    });
  }

  function syncSettingsFooter() {
    const footer = $('#projectSettingsFooter');
    if (!footer) return;
    const active = document.querySelector('.pm-tab.active');
    footer.hidden = !active || active.getAttribute('data-pm-tab') !== 'settings';
  }

  function updateWorkspaceCurrent(project) {
    const box = $('#projectWorkspaceCurrent');
    if (!box) return;
    const current = project || state.projects.find((item) => item.id === state.projectMembersProjectId);
    const input = $('#projectSettingsWorkspace');
    const value = input ? input.value.trim() : (current && current.workspace) || '';
    if (value) {
      box.innerHTML = `<span>已选工作区</span><code>${escapeHtml(value)}</code>`;
    } else {
      box.innerHTML = '<span>当前工作区</span><em>默认（执行电脑的 workspaces 目录）</em>';
    }
  }

  function openProjectMembersModal(projectId, tab = 'members') {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project || !state.user) return;
    if (state.user.role !== 'admin' && project.createdBy !== state.user.id) return;
    state.projectMembersProjectId = projectId;
    state.projectMembersTab = tab === 'settings' ? 'settings' : 'members';
    state.editingMilestoneId = '';
    state.editingFieldId = '';
    $('#projectMembersModal').hidden = false;
    $('#projectMemberError').textContent = '';
    $('#projectInviteResult').hidden = true;
    renderProjectMembersModal();
  }

  function closeProjectMembersModal() {
    $('#projectMembersModal').hidden = true;
    state.projectMembersProjectId = '';
  }

  function removeProjectLocally(projectId) {
    const removed = state.projects.find((project) => project.id === projectId);
    state.projects = state.projects.filter((project) => project.id !== projectId);
    const roomIds = new Set(state.projects.map((project) => project.roomId));
    state.rooms = state.rooms.filter((room) => roomIds.has(room.id));
    if (removed) {
      state.tasks = state.tasks.filter((task) => task.roomId !== removed.roomId);
      state.messages = state.messages.filter((message) => message.roomId !== removed.roomId);
    }
    if (state.projectMembersProjectId === projectId) closeProjectMembersModal();
    if (!state.projects.length) {
      state.currentProjectId = '';
      state.currentRoomId = '';
      renderSidebar();
      renderView();
    } else if (state.currentProjectId === projectId) {
      switchProject(state.projects[0].id);
    } else {
      renderSidebar();
    }
  }

  function renderProjectTransferBox(project) {
    const section = document.getElementById('projectTransferSection');
    const box = document.getElementById('projectTransferBox');
    if (!section || !box) return;
    const transfer = project && project.ownerTransfer;
    if (!transfer) {
      section.hidden = true;
      box.innerHTML = '';
      return;
    }
    section.hidden = false;
    const labels = {
      packaging: '正在整理交接包…',
      transferring: '正在传输…',
      awaiting_manual: '等待手工拷贝',
      checking: '正在检查新机器…',
      awaiting_align: '有差异，等待补齐',
      aligning: '正在补齐差异…',
      done: '交接完成',
      failed: '交接失败',
    };
    const status = transfer.status || 'packaging';
    const source = state.nodes.find((node) => node.id === transfer.sourceNodeId);
    const target = state.nodes.find((node) => node.id === transfer.targetNodeId);
    const sourceName = source ? source.digitalHuman.name : '旧主理人';
    const targetName = target ? target.digitalHuman.name : '新主理人';
    const pkg = transfer.package || {};
    const targetRoot = String(transfer.targetRoot || '').replace(/[\\/]+$/, '');
    const targetPath = transfer.targetWorkspace
      ? targetRoot
        ? `${targetRoot}\\${transfer.targetWorkspace}`
        : transfer.targetWorkspace
      : '';
    const diff = transfer.diff || null;
    const canManage = Boolean(
      state.user && (state.user.role === 'admin' || project.createdBy === state.user.id)
    );
    const actionButton = (action, label) =>
      `<button type="button" class="btn btn-ghost btn-sm" data-transfer-action="${action}" data-transfer-project="${escapeHtml(
        project.id
      )}">${label}</button>`;
    const actions = [];
    if (canManage && status === 'failed') {
      actions.push(actionButton('retry-p2p', '重试 P2P'));
      actions.push(actionButton('retry-manual', '改用手工拷贝'));
      actions.push(actionButton('skip', '放弃同步，直接切换'));
    }
    if (canManage && status === 'awaiting_manual') {
      actions.push(actionButton('check', '我已拷好，检查'));
    }
    if (canManage && status === 'awaiting_align') {
      actions.push(actionButton('align', '补齐差异'));
      actions.push(actionButton('check', '重新检查'));
    }
    box.innerHTML = `<div class="transfer-card">
      <div class="transfer-status">
        <span class="transfer-pill ${escapeHtml(status)}">${escapeHtml(labels[status] || status)}</span>
        <strong>${escapeHtml(sourceName)} → ${escapeHtml(targetName)}</strong>
        <span class="badge">${
          transfer.mode === 'manual'
            ? '手工拷贝'
            : transfer.mode === 'skip'
              ? '放弃同步'
              : 'P2P 直传'
        }</span>
      </div>
      ${transfer.error ? `<p class="transfer-error">${escapeHtml(transfer.error)}</p>` : ''}
      ${
        pkg.archivePath
          ? `<p class="transfer-line">交接包：<code>${escapeHtml(pkg.archivePath)}</code>${
              pkg.size ? ` · ${formatBytes(pkg.size)}` : ''
            }${pkg.files != null ? ` · ${pkg.files} 个文件` : ''}</p>`
          : ''
      }
      ${
        targetPath && (transfer.mode === 'manual' || status === 'failed' || status === 'awaiting_manual')
          ? `<p class="transfer-line">新机器工作区：<code>${escapeHtml(targetPath)}</code></p>`
          : ''
      }
      ${
        status === 'awaiting_manual'
          ? '<p class="form-hint">把交接包通过 U 盘/网盘拷到新机器，解压到上面的工作区，然后点「我已拷好，检查」。</p>'
          : ''
      }
      ${
        diff
          ? `<p class="transfer-line">检查结果：缺失 ${diff.missingCount || 0} 个，版本不同 ${
              diff.mismatchCount || 0
            } 个，多出 ${diff.extraCount || 0} 个</p>`
          : ''
      }
      ${
        status === 'failed' && transfer.mode === 'p2p'
          ? '<p class="form-hint">直连失败通常是两台机器不在同一内网。点「改用手工拷贝」，或把两台机器放到同一局域网后重试 P2P。</p>'
          : ''
      }
      ${
        status === 'done'
          ? `<p class="transfer-line">已切换到 ${escapeHtml(targetName)}，工作区：${escapeHtml(
              project.workspace || '默认'
            )}</p>`
          : ''
      }
      ${actions.length ? `<div class="transfer-actions">${actions.join('')}</div>` : ''}
    </div>`;
  }

  async function runTransferAction(action, projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project || !project.ownerTransfer) return;
    const transfer = project.ownerTransfer;
    try {
      if (action === 'skip') {
        openOwnerTransferDialog(projectId, transfer.targetNodeId, transfer.sourceNodeId, null, 'skip');
        return;
      }
      if (action === 'retry-p2p' || action === 'retry-manual') {
        const mode = action === 'retry-manual' ? 'manual' : 'p2p';
        await api(`/api/projects/${encodeURIComponent(projectId)}/owner-transfer`, {
          method: 'POST',
          body: JSON.stringify({
            targetNodeId: transfer.targetNodeId,
            targetWorkspace: transfer.targetWorkspace,
            mode,
          }),
        });
        toast(
          mode === 'manual'
            ? '已改用手工拷贝：按交接包提示拷好后点「我已拷好，检查」'
            : '已重新开始 P2P 直传'
        );
      } else if (action === 'check') {
        await api(`/api/projects/${encodeURIComponent(projectId)}/owner-transfer/check`, {
          method: 'POST',
        });
        toast('正在检查新机器上的文件…');
      } else if (action === 'align') {
        await api(`/api/projects/${encodeURIComponent(projectId)}/owner-transfer/align`, {
          method: 'POST',
        });
        toast('开始补齐差异…');
      }
    } catch (error) {
      toast(error.message || '交接操作失败');
    }
  }

  function renderProjectAiOwners(project) {
    const box = $('#projectAiOwners');
    if (!box) return;
    const ownerId = project.ownerNodeId || (project.room && project.room.chatNodeId) || '';
    const nodes = state.nodes.filter((node) => node.bridge);
    box.innerHTML = nodes.length
      ? nodes
          .map((node) => {
            const active = node.id === ownerId;
            return `<button type="button" class="ai-owner-row${active ? ' active' : ''}" data-set-owner="${
              node.id
            }">
              <span class="avatar node-dog-avatar"><img src="${nodeRobotAvatar(node)}" alt="" /></span>
              <span class="grow"><strong>${escapeHtml(node.digitalHuman.name)}</strong><small>${escapeHtml(
                node.name
              )} · ${node.status === 'online' ? '在线' : '离线'}</small></span>
              <span class="ai-owner-state">${active ? '当前主理人' : '设为主理人'}</span>
            </button>`;
          })
          .join('')
      : '<div class="empty-state" style="min-height:70px">还没有接入 DSH 工作站</div>';
  }

  function activateProjectMemberTab(key) {
    const modal = $('#projectMembersModal');
    if (!modal) return;
    const membersMode = key === 'members';
    modal.querySelectorAll('[data-pm-tab]').forEach((btn) => {
      const btnKey = btn.getAttribute('data-pm-tab');
      // 从头像栏进来只给「成员与 AI」；从设置进来不给这一页
      btn.hidden = membersMode ? btnKey !== 'members' : btnKey === 'members';
      btn.classList.toggle('active', btnKey === key);
    });
    const tabsBar = modal.querySelector('.pm-tabs');
    if (tabsBar) {
      const visible = Array.from(tabsBar.querySelectorAll('[data-pm-tab]')).filter((btn) => !btn.hidden);
      tabsBar.hidden = visible.length <= 1;
    }
    modal.querySelectorAll('[data-pm-panel]').forEach((panel) => {
      panel.hidden = panel.getAttribute('data-pm-panel') !== key;
    });
    const title = $('#projectMembersTitle');
    const project = state.projects.find((item) => item.id === state.projectMembersProjectId);
    if (title && project) {
      title.textContent =
        key === 'settings' ? `项目设置 · ${project.name}` : `成员与 AI · ${project.name}`;
    }
    const mono = modal.querySelector('.mono-label');
    if (mono) mono.textContent = key === 'settings' ? 'PROJECT SETTINGS' : 'MEMBERS & AI';
  }

  function renderProjectMembersModal() {
    const project = state.projects.find((item) => item.id === state.projectMembersProjectId);
    if (!project) {
      closeProjectMembersModal();
      return;
    }
    const members = Array.isArray(project.members) ? project.members : [];
    const memberIds = new Set(members.map((member) => member.id));
    $('#projectMembersTitle').textContent = `项目设置 · ${project.name}`;
    $('#projectMemberList').innerHTML = members.length
      ? members
          .map(
            (member) => `<div class="member-row">
              ${avatarMarkup(member)}
              <div class="member-info"><strong>${escapeHtml(member.name)}</strong><small>@${escapeHtml(
                member.username
              )}</small></div>
              ${member.id === project.createdBy ? '<span class="badge accent">创建者</span>' : ''}
              ${member.external ? '<span class="badge">外部</span>' : ''}
              ${
                member.id !== project.createdBy && member.id !== state.user.id
                  ? `<button class="member-remove" type="button" data-remove-project-member="${escapeHtml(
                      member.id
                    )}" aria-label="移除成员">×</button>`
                  : ''
              }
            </div>`
          )
          .join('')
      : '<div class="empty-state">还没有成员</div>';

    // 已注册但还没加入本项目的账号都可以加（含通过邀请注册的外部账号）
    const eligible = state.users.filter((user) => !memberIds.has(user.id));
    const select = $('#projectMemberSelect');
    select.innerHTML = eligible.length
      ? eligible
          .map(
            (user) =>
              `<option value="${escapeHtml(user.id)}">${escapeHtml(user.name)} · @${escapeHtml(
                user.username
              )}${user.external ? '（外部账号）' : ''}</option>`
          )
          .join('')
      : '<option value="">没有可添加的账号</option>';
    $('#projectAddMember').disabled = !eligible.length;
    const reviewNotify = $('#projectReviewNotify');
    const failureNotify = $('#projectFailureNotify');
    if (reviewNotify) {
      reviewNotify.checked = !(project.automation && project.automation.reviewNotifyCreator === false);
    }
    if (failureNotify) {
      failureNotify.checked = !(project.automation && project.automation.failureNotifyCreator === false);
    }
    const bindAutomationToggle = (checkbox) => {
      if (!checkbox || checkbox.dataset.bound === '1') return;
      checkbox.dataset.bound = '1';
      checkbox.addEventListener('change', async () => {
        const projectId = state.projectMembersProjectId;
        try {
          const data = await api(`/api/projects/${encodeURIComponent(projectId)}/automation`, {
            method: 'POST',
            body: JSON.stringify({
              reviewNotifyCreator: reviewNotify ? reviewNotify.checked : true,
              failureNotifyCreator: failureNotify ? failureNotify.checked : true,
            }),
          });
          upsertProject(data.project);
          toast('自动化已更新');
        } catch (err) {
          toast(err.message);
        }
      });
    };
    bindAutomationToggle(reviewNotify);
    bindAutomationToggle(failureNotify);
    activateProjectMemberTab(state.projectMembersTab || 'members');
    renderProjectAiOwners(project);
    const settingsActions = document.querySelector('.project-settings-actions');
    if (settingsActions) {
      const canManageProject = state.user && (state.user.role === 'admin' || project.createdBy === state.user.id);
      settingsActions.hidden = !canManageProject;
    }
    $('#projectSettingsName').value = project.name;
    $('#projectSettingsDesc').value = project.description || '';
    const workspaceInput = $('#projectSettingsWorkspace');
    if (workspaceInput) workspaceInput.value = project.workspace || '';
    const aiReplySelect = $('#projectSettingsAiReply');
    if (aiReplySelect) aiReplySelect.value = (project.room && project.room.aiReplyMode) || 'mention';
    if (workspaceInput && workspaceInput.dataset.currentBound !== '1') {
      workspaceInput.dataset.currentBound = '1';
      workspaceInput.addEventListener('input', () => updateWorkspaceCurrent());
    }
    updateWorkspaceCurrent(project);
    bindWorkspaceNodeSelects();
    refreshWorkspaceNodes(project.chatNodeId || (project.room && project.room.chatNodeId) || '');
    renderProjectTransferBox(project);

    const settingsSave = $('#projectSettingsSave');
    if (settingsSave && settingsSave.dataset.bound !== '1') {
      settingsSave.dataset.bound = '1';
      settingsSave.addEventListener('click', async () => {
        const current = state.projects.find((item) => item.id === state.projectMembersProjectId);
        if (!current) return;
        const name = $('#projectSettingsName').value.trim();
        if (name.length < 2) return toast('项目名至少 2 个字');
        const colorBox = $('#projectSettingsColors');
        const activeColor = colorBox ? colorBox.querySelector('[data-project-color].active') : null;
        const restoreSave = busy(settingsSave, '保存中…');
        try {
          const data = await api(`/api/projects/${encodeURIComponent(current.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({
              name,
              description: $('#projectSettingsDesc').value.trim(),
              workspace: ($('#projectSettingsWorkspace') ? $('#projectSettingsWorkspace').value.trim() : ''),
              aiReplyMode: $('#projectSettingsAiReply') ? $('#projectSettingsAiReply').value : 'mention',
              color: activeColor ? activeColor.dataset.projectColor : current.color,
            }),
          });
          upsertProject(data.project);
          renderSidebar();
          if (state.view === 'chat') renderView();
          toast('项目设置已保存');
          closeProjectMembersModal();
        } catch (err) {
          toast(err.message);
        } finally {
          restoreSave();
        }
      });
    }
    const projectDelete = $('#projectDeleteBtn');
    if (projectDelete && projectDelete.dataset.bound !== '1') {
      projectDelete.dataset.bound = '1';
      projectDelete.addEventListener('click', async () => {
        const current = state.projects.find((item) => item.id === state.projectMembersProjectId);
        if (!current) return;
        if (
          !window.confirm(
            `删除项目「${current.name}」？项目里的任务、聊天和成果都会一起删除，无法恢复。`
          )
        ) {
          return;
        }
        try {
          await api(`/api/projects/${encodeURIComponent(current.id)}`, { method: 'DELETE' });
          removeProjectLocally(current.id);
          toast('项目已删除');
        } catch (err) {
          toast(err.message);
        }
      });
    }
    const projectArchive = $('#projectArchiveBtn');
    projectArchive.textContent = project.archived ? '取消归档' : '归档项目';
    if (projectArchive.dataset.bound !== '1') {
      projectArchive.dataset.bound = '1';
      projectArchive.addEventListener('click', async () => {
        const current = state.projects.find((item) => item.id === state.projectMembersProjectId);
        if (!current) return;
        try {
          const data = await api(`/api/projects/${encodeURIComponent(current.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ archived: !current.archived }),
          });
          upsertProject(data.project);
          renderSidebar();
          renderProjectMembersModal();
          toast(data.project.archived ? '项目已归档' : '项目已取消归档');
        } catch (err) {
          toast(err.message);
        }
      });
    }
    const logs = Array.isArray(project.automationLogs) ? project.automationLogs.slice(-8).reverse() : [];
    const logBox = $('#automationLogBox');
    if (logBox) {
      logBox.hidden = !logs.length;
      $('#automationLogList').innerHTML = logs
        .map(
          (log) => `<div class="automation-log-row">
            <span class="badge">${
              log.type === 'failure' ? '失败' : log.type === 'config' ? '配置' : '验收'
            }</span>
            <strong title="${escapeHtml(log.taskTitle || '')}">${escapeHtml(log.taskTitle || '')}</strong>
            <small>${escapeHtml(log.userName || '')} · ${escapeHtml(formatDateTime(log.at))}</small>
          </div>`
        )
        .join('');
    }
    const logExport = $('#automationLogExport');
    if (logExport && logExport.dataset.bound !== '1') {
      logExport.dataset.bound = '1';
      logExport.addEventListener('click', exportAutomationLogs);
    }
    const milestones = Array.isArray(project.milestones) ? project.milestones : [];
    const milestoneList = $('#projectMilestoneList');
    if (milestoneList) {
      milestoneList.innerHTML = milestones.length
        ? milestones
            .map((milestone) => {
              const milestoneTasks = state.tasks.filter(
                (task) => task.roomId === project.roomId && task.milestoneId === milestone.id
              );
              const count = milestoneTasks.length;
              const doneCount = milestoneTasks.filter((task) => task.status === 'done').length;
              return `<div class="milestone-row">
                <div class="milestone-row-main"><strong>${escapeHtml(milestone.name)}</strong><small>${escapeHtml(
                  milestone.dueAt || '未设置日期'
                )} · ${doneCount}/${count} 完成</small></div>
                <button type="button" class="milestone-edit" data-edit-milestone="${escapeHtml(
                  milestone.id
                )}">编辑</button>
                <button type="button" data-remove-milestone="${escapeHtml(
                  milestone.id
                )}" aria-label="删除里程碑">×</button>
              </div>`;
            })
            .join('')
        : '<span class="log-item">还没有里程碑</span>';
      milestoneList.querySelectorAll('[data-edit-milestone]').forEach((button) => {
        button.addEventListener('click', () => {
          const milestone = milestones.find((item) => item.id === button.dataset.editMilestone);
          if (!milestone) return;
          state.editingMilestoneId = milestone.id;
          $('#projectMilestoneName').value = milestone.name;
          $('#projectMilestoneDue').value = String(milestone.dueAt || '').slice(0, 10);
          $('#projectMilestoneAdd').textContent = '保存';
          $('#projectMilestoneCancel').hidden = false;
          $('#projectMilestoneName').focus();
        });
      });
      milestoneList.querySelectorAll('[data-remove-milestone]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!window.confirm('删除这个里程碑？关联任务会取消里程碑。')) return;
          try {
            const data = await api(
              `/api/projects/${encodeURIComponent(project.id)}/milestones/${encodeURIComponent(
                button.dataset.removeMilestone
              )}`,
              { method: 'DELETE' }
            );
            upsertProject(data.project);
            renderProjectMembersModal();
            toast('里程碑已删除');
          } catch (err) {
            toast(err.message);
          }
        });
      });
    }
    const milestoneAdd = $('#projectMilestoneAdd');
    const milestoneCancel = $('#projectMilestoneCancel');
    const resetMilestoneForm = () => {
      state.editingMilestoneId = '';
      $('#projectMilestoneName').value = '';
      $('#projectMilestoneDue').value = '';
      if (milestoneAdd) milestoneAdd.textContent = '添加';
      if (milestoneCancel) milestoneCancel.hidden = true;
    };
    if (milestoneCancel && milestoneCancel.dataset.bound !== '1') {
      milestoneCancel.dataset.bound = '1';
      milestoneCancel.addEventListener('click', resetMilestoneForm);
    }
    if (milestoneAdd && milestoneAdd.dataset.bound !== '1') {
      milestoneAdd.dataset.bound = '1';
      milestoneAdd.addEventListener('click', async () => {
        const name = $('#projectMilestoneName').value.trim();
        if (!name) return toast('先填里程碑名称');
        const editingId = state.editingMilestoneId;
        try {
          const data = await api(
            editingId
              ? `/api/projects/${encodeURIComponent(project.id)}/milestones/${encodeURIComponent(editingId)}`
              : `/api/projects/${encodeURIComponent(project.id)}/milestones`,
            {
              method: editingId ? 'PATCH' : 'POST',
              body: JSON.stringify({ name, dueAt: $('#projectMilestoneDue').value }),
            }
          );
          upsertProject(data.project);
          resetMilestoneForm();
          renderProjectMembersModal();
          toast(editingId ? '里程碑已保存' : '里程碑已添加');
        } catch (err) {
          toast(err.message);
        }
      });
    }
    const fields = Array.isArray(project.customFields) ? project.customFields : [];
    const fieldList = $('#projectFieldList');
    if (fieldList) {
      fieldList.innerHTML = fields.length
        ? fields
            .map(
              (field) => `<div class="field-row">
                <span>${escapeHtml(field.name)}</span>
                <button type="button" class="field-edit" data-edit-field="${escapeHtml(
                  field.id
                )}">编辑</button>
                <button type="button" data-remove-field="${escapeHtml(
                  field.id
                )}" aria-label="删除字段">×</button>
              </div>`
            )
            .join('')
        : '<span class="log-item">还没有项目字段</span>';
      fieldList.querySelectorAll('[data-edit-field]').forEach((button) => {
        button.addEventListener('click', () => {
          const field = fields.find((item) => item.id === button.dataset.editField);
          if (!field) return;
          state.editingFieldId = field.id;
          $('#projectFieldName').value = field.name;
          $('#projectFieldAdd').textContent = '保存';
          $('#projectFieldCancel').hidden = false;
          $('#projectFieldName').focus();
        });
      });
      fieldList.querySelectorAll('[data-remove-field]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!window.confirm('删除这个字段？所有任务上的值会一起清除。')) return;
          try {
            const data = await api(
              `/api/projects/${encodeURIComponent(project.id)}/fields/${encodeURIComponent(
                button.dataset.removeField
              )}`,
              { method: 'DELETE' }
            );
            upsertProject(data.project);
            renderProjectMembersModal();
            toast('字段已删除');
          } catch (err) {
            toast(err.message);
          }
        });
      });
    }
    const fieldAdd = $('#projectFieldAdd');
    const fieldCancel = $('#projectFieldCancel');
    const resetFieldForm = () => {
      state.editingFieldId = '';
      $('#projectFieldName').value = '';
      if (fieldAdd) fieldAdd.textContent = '添加';
      if (fieldCancel) fieldCancel.hidden = true;
    };
    if (fieldCancel && fieldCancel.dataset.bound !== '1') {
      fieldCancel.dataset.bound = '1';
      fieldCancel.addEventListener('click', resetFieldForm);
    }
    if (fieldAdd && fieldAdd.dataset.bound !== '1') {
      fieldAdd.dataset.bound = '1';
      fieldAdd.addEventListener('click', async () => {
        const name = $('#projectFieldName').value.trim();
        if (!name) return toast('先填字段名');
        const editingId = state.editingFieldId;
        try {
          const data = await api(
            editingId
              ? `/api/projects/${encodeURIComponent(project.id)}/fields/${encodeURIComponent(editingId)}`
              : `/api/projects/${encodeURIComponent(project.id)}/fields`,
            {
              method: editingId ? 'PATCH' : 'POST',
              body: JSON.stringify({ name }),
            }
          );
          upsertProject(data.project);
          resetFieldForm();
          renderProjectMembersModal();
          toast(editingId ? '字段已保存' : '字段已添加');
        } catch (err) {
          toast(err.message);
        }
      });
    }
    syncSettingsFooter();
  }

  function openProjectModal() {
    $('#projectModal').hidden = false;
    $('#projectName').value = '';
    $('#projectDesc').value = '';
    $('#projectWorkspace').value = '';
    const workspaceNode = $('#projectWorkspaceNode');
    if (workspaceNode) workspaceNode.value = '';
    bindWorkspaceNodeSelects();
    refreshWorkspaceNodes();
    $('#projectError').textContent = '';
    setTimeout(() => $('#projectName').focus(), 60);
  }

  function closeProjectModal() {
    const modal = $('#projectModal');
    if (modal && !modal.hidden) modal.hidden = true;
  }

  async function submitProjectForm(event) {
    event.preventDefault();
    const name = $('#projectName').value.trim();
    if (!name) {
      $('#projectError').textContent = '请填写项目名';
      return;
    }
    const button = $('#projectSubmit');
    button.disabled = true;
    try {
      const result = await api('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: $('#projectDesc').value.trim(),
          workspace: ($('#projectWorkspace') ? $('#projectWorkspace').value.trim() : ''),
          chatNodeId: $('#projectWorkspaceNode') ? $('#projectWorkspaceNode').value || '' : '',
        }),
      });
      upsertProject(result.project);
      closeProjectModal();
      await switchProject(result.project.id);
      toast('项目已创建，已进入独立群聊');
    } catch (err) {
      $('#projectError').textContent = err.message;
    } finally {
      button.disabled = false;
    }
  }

  function upsertProject(project) {
    if (!project) return;
    const index = state.projects.findIndex((item) => item.id === project.id);
    if (index >= 0) state.projects[index] = project;
    else state.projects.push(project);
    if (project.room) {
      const roomIndex = state.rooms.findIndex((room) => room.id === project.room.id);
      if (roomIndex >= 0) state.rooms[roomIndex] = project.room;
      else state.rooms.push(project.room);
    }
    renderSidebar();
    const modal = $('#projectMembersModal');
    if (modal && !modal.hidden && state.projectMembersProjectId === project.id) {
      renderProjectTransferBox(project);
    }
  }

  function buildTemplateOptions() {
    $('#taskTemplate').innerHTML = TASK_TEMPLATES.map(
      (template) =>
        `<option value="${escapeHtml(template.id)}">${escapeHtml(template.name)}</option>`
    ).join('');
  }

  function applyTaskTemplate(templateId) {
    const template = TASK_TEMPLATES.find((item) => item.id === templateId);
    if (!template) return;
    $('#templateNote').textContent = template.note;
    if (template.id === 'general') return;
    $('#taskTitle').value = template.title || '';
    $('#taskDesc').value = template.description || '';
    $('#taskMode').value = 'auto';
    $('#taskAutoCaps').value = template.caps || '';
    $('#taskPriority').value = template.priority || 'normal';
    updateModeFields();
  }

  function buildTaskOptions() {
    buildTemplateOptions();
    $('#taskRoom').innerHTML = state.projects
      .map(
        (project) =>
          `<option value="${escapeHtml(project.roomId)}">${escapeHtml(project.name)}</option>`
      )
      .join('');
    $('#taskNode').innerHTML = state.nodes
      .map(
        (node) =>
          `<option value="${escapeHtml(node.id)}">${escapeHtml(node.name)} · ${escapeHtml(
            node.digitalHuman.name
          )}${node.status === 'online' ? '' : '（离线）'}</option>`
      )
      .join('');
    $('#taskHuman').innerHTML = state.users
      .map((user) => `<option value="${escapeHtml(user.id)}">${escapeHtml(user.name)}</option>`)
      .join('');
  }

  function updateModeFields() {
    const mode = $('#taskMode').value;
    $$('.mode-node').forEach((el) => (el.hidden = mode !== 'node'));
    $$('.mode-human').forEach((el) => (el.hidden = mode !== 'human'));
    $$('.mode-auto').forEach((el) => (el.hidden = mode !== 'auto'));
  }

  function openTaskModal(preset = {}) {
    buildTaskOptions();
    $('#taskModal').hidden = false;
    $('#taskError').textContent = '';
    $('#taskTemplate').value = 'general';
    $('#templateNote').textContent = TASK_TEMPLATES[0].note;
    $('#taskTitle').value = preset.title || '';
    $('#taskDesc').value = preset.description || '';
    $('#taskRoom').value = preset.roomId || state.currentRoomId;
    $('#taskMode').value = preset.mode || 'auto';
    $('#taskPriority').value = 'normal';
    $('#taskCaps').value = '';
    $('#taskAutoCaps').value = preset.capabilities || '';
    $('#taskDue').value = '';
    state.taskPendingFiles = [];
    renderTaskFiles();
    updateModeFields();
    setTimeout(() => $('#taskTitle').focus(), 60);
  }

  function closeTaskModal() {
    $('#taskModal').hidden = true;
    state.taskPendingFiles = [];
    const list = $('#taskAttachList');
    if (list) list.innerHTML = '';
  }

  async function submitTaskForm(event) {
    event.preventDefault();
    const title = $('#taskTitle').value.trim();
    if (!title) {
      $('#taskError').textContent = '请填写任务标题';
      return;
    }
    const mode = $('#taskMode').value;
    const body = {
      title,
      description: $('#taskDesc').value.trim(),
      roomId: $('#taskRoom').value,
      priority: $('#taskPriority').value,
      dueAt: $('#taskDue').value ? new Date($('#taskDue').value).toISOString() : null,
    };
    if (mode === 'node') {
      body.targetNodeId = $('#taskNode').value;
      body.requiredCapabilities = $('#taskCaps').value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (mode === 'human') {
      body.assigneeType = 'human';
      body.assigneeId = $('#taskHuman').value;
    } else {
      body.requiredCapabilities = $('#taskAutoCaps').value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    const button = $('#taskSubmit');
    button.disabled = true;
    button.textContent = state.taskPendingFiles.length ? '上传参考素材…' : '下发中…';
    try {
      const inputAttachments = [];
      for (const file of state.taskPendingFiles) {
        inputAttachments.push((await uploadRoomFile(body.roomId, file)).id);
      }
      body.inputAttachments = inputAttachments;
      const result = await api('/api/tasks', { method: 'POST', body: JSON.stringify(body) });
      upsertTask(result.task);
      state.taskPendingFiles = [];
      closeTaskModal();
      toast('任务已下发');
      if (result.task.roomId !== state.currentRoomId) {
        await switchRoom(result.task.roomId);
      } else if (state.view !== 'chat') {
        setView('chat');
      }
      openTask(result.task.id);
      renderSidebar();
    } catch (err) {
      $('#taskError').textContent = err.message;
    } finally {
      button.disabled = false;
      button.textContent = '下发任务';
    }
  }

  function upsertTask(task) {
    if (!task) return;
    const index = state.tasks.findIndex((item) => item.id === task.id);
    if (index >= 0) state.tasks[index] = task;
    else state.tasks.unshift(task);
    if (state.selectedTaskId === task.id) renderDrawer(task);
  }

  function upsertNode(node) {
    if (!node) return;
    const index = state.nodes.findIndex((item) => item.id === node.id);
    if (index >= 0) state.nodes[index] = node;
    else state.nodes.push(node);
  }

  // 抽屉高度按可视区域实时算，避免底部按钮被系统栏/手势条盖住
  function fitDrawerToViewport() {
    const drawer = $('#taskDrawer');
    if (!drawer) return;
    const vv = window.visualViewport;
    const height = vv ? Math.round(vv.height) : window.innerHeight;
    const top = vv ? Math.round(vv.offsetTop) : 0;
    drawer.style.top = `${top}px`;
    drawer.style.bottom = 'auto';
    drawer.style.height = `${height}px`;
    drawer.style.maxHeight = `${height}px`;
  }

  function bindDrawerViewport() {
    if (window.__drawerViewportBound) return;
    window.__drawerViewportBound = true;
    const handler = () => {
      const drawer = $('#taskDrawer');
      if (drawer && !drawer.hidden) fitDrawerToViewport();
    };
    window.addEventListener('resize', handler);
    window.addEventListener('orientationchange', handler);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handler);
      window.visualViewport.addEventListener('scroll', handler);
    }
  }

  async function openTask(taskId) {
    if (!taskId) return;
    state.selectedTaskId = taskId;
    $('#taskDrawer').hidden = false;
    bindDrawerViewport();
    fitDrawerToViewport();
    $('#drawerTitle').textContent = '任务';
    $('#drawerBody').innerHTML = '<div class="empty-state">加载中…</div>';
    try {
      const data = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
      upsertTask(data.task);
      renderDrawer(data.task);
    } catch (err) {
      $('#drawerBody').innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  // 完成任务的图文验收报告
  function taskReportHtml(task) {
    if (!task || !['review', 'done'].includes(task.status)) return '';
    const list = (task.artifacts || []).filter(Boolean);
    const images = list
      .filter((a) => String(a.mime || '').startsWith('image/'))
      .slice(0, 6);
    const others = list.filter((a) => !String(a.mime || '').startsWith('image/'));
    const summary = String(task.summary || '').trim();
    const summaryHtml = summary
      ? renderMarkdown(summary)
      : '<p class="report-empty">这一轮没有文字总结；可以直接看下面的成果文件。</p>';
    const imageHtml = images.length
      ? `<div class="report-images">${images
          .map(
            (img) =>
              `<button type="button" class="report-image" data-media-url="${escapeHtml(
                img.url
              )}" data-media-type="image" data-media-name="${escapeHtml(img.name)}">
                <img src="${escapeHtml(img.thumbUrl || img.url)}" alt="${escapeHtml(img.name)}" loading="lazy">
                <span>${escapeHtml(img.name)}</span>
              </button>`
          )
          .join('')}</div>`
      : '';
    const fileHtml = others.length
      ? `<div class="report-files">${others
          .slice(0, 12)
          .map(
            (f) =>
              `<a class="report-file" href="${escapeHtml(f.url)}" target="_blank" rel="noreferrer">
                <span class="report-file-name">${escapeHtml(f.name)}</span>
                <small>${escapeHtml(formatBytes(f.size))}</small>
              </a>`
          )
          .join('')}</div>`
      : '';
    return `<section class="task-report">
      <div class="task-report-head">
        <span class="mono-label">DELIVERY REPORT</span>
        <strong>${task.status === 'done' ? '已验收' : '待验收'}</strong>
      </div>
      <div class="task-report-body">${summaryHtml}</div>
      ${imageHtml}
      ${fileHtml}
      <p class="task-report-hint">共 ${list.length} 个成果文件，${images.length} 张图；点图片可放大查看。</p>
    </section>`;
  }

  function renderDrawer(task) {
    if (!task) return;
    $('#drawerTitle').textContent =
      Number(task.round || 1) > 1 ? `${task.title}（第 ${task.round} 轮）` : task.title;
    const artifacts = (task.artifacts || [])
      .map((artifact) => {
        const isImage = String(artifact.mime || '').startsWith('image/');
        const isVideo = String(artifact.mime || '').startsWith('video/');
        const mediaAttrs =
          isImage || isVideo
            ? `data-media-url="${artifact.url}" data-media-type="${isVideo ? 'video' : 'image'}" data-media-name="${escapeHtml(
                artifact.name
              )}"`
            : '';
        const thumb = isImage
          ? `<img class="artifact-thumb" src="${artifact.url}" alt="">`
          : `<span class="artifact-thumb" style="display:grid;place-items:center;color:var(--muted);font-size:9px">${isVideo ? '▶' : 'FILE'}</span>`;
        return `<a class="artifact-row" href="${artifact.url}" ${mediaAttrs} target="_blank" rel="noreferrer">${thumb}<span class="grow"><strong>${escapeHtml(
          artifact.name
        )}</strong><small>${escapeHtml(formatBytes(artifact.size))}</small></span><span class="badge">${isVideo || isImage ? '查看' : '打开'}</span></a>`;
      })
      .join('');
    const logs = (task.logs || [])
      .slice(-30)
      .map(
        (log) =>
          `<div class="log-item ${log.level === 'error' ? 'error' : ''}"><span class="time">${escapeHtml(
            formatTime(log.at)
          )}</span>${escapeHtml(log.text)}</div>`
      )
      .join('');
    const visual = (task.artifacts || []).find((artifact) =>
      /^(image|video)\//.test(String(artifact.mime || ''))
    );
    const visualType = visual && String(visual.mime).startsWith('video/') ? 'video' : 'image';
    const visualData =
      visual && visualType === 'image'
        ? `data-media-url="${visual.url}" data-media-type="image" data-media-name="${escapeHtml(visual.name)}"`
        : '';
    const visualHtml = visual
      ? `<div class="artifact-preview" ${visualData}>${
          visualType === 'video'
            ? `<video src="${visual.url}" controls preload="metadata" poster="${visual.thumbUrl || ''}"></video>`
            : `<img src="${visual.thumbUrl || visual.url}" alt="${escapeHtml(visual.name)}" loading="lazy" decoding="async">`
        }</div>`
      : '';
    const canManage =
      state.user &&
      (state.user.role === 'admin' || state.user.id === task.createdBy || state.user.id === task.assigneeId);
    const fieldProject = state.projects.find((item) => item.roomId === task.roomId);
    const customFields = fieldProject && Array.isArray(fieldProject.customFields) ? fieldProject.customFields : [];
    const canManageFields =
      state.user &&
      fieldProject &&
      (state.user.role === 'admin' || fieldProject.createdBy === state.user.id);
    const actions = [];
    // 删除权限：任务创建者 / 项目创建者 / 管理员
    const canDelete =
      state.user &&
      (state.user.role === 'admin' ||
        task.createdBy === state.user.id ||
        (fieldProject && fieldProject.createdBy === state.user.id));
    if (canManage && task.status === 'draft') {
      actions.push(
        `<button class="btn btn-primary btn-sm" data-task-action="confirm-draft" data-task-id="${escapeHtml(
          task.id
        )}">确认开工</button>`
      );
      actions.push(
        `<button class="btn btn-ghost btn-sm" data-task-action="cancel" data-task-id="${escapeHtml(
          task.id
        )}">取消草稿</button>`
      );
    }
    if (canManage) {
      if (['failed', 'cancelled'].includes(task.status)) {
        actions.push(
          `<button class="btn btn-primary btn-sm" data-task-action="retry" data-task-id="${escapeHtml(
            task.id
          )}">重试</button>`
        );
      }
      if (['queued', 'assigned', 'running'].includes(task.status)) {
        actions.push(
          `<button class="btn btn-ghost btn-sm" data-task-action="reassign" data-task-id="${escapeHtml(
            task.id
          )}">转分配</button>`
        );
        actions.push(
          `<button class="btn btn-danger btn-sm" data-task-action="cancel" data-task-id="${escapeHtml(
            task.id
          )}">取消任务</button>`
        );
      }
      if (task.status === 'review') {
        actions.push(
          `<button class="btn btn-primary btn-sm" data-task-action="accept" data-task-id="${escapeHtml(
            task.id
          )}">验收通过</button>`
        );
        actions.push(
          `<button class="btn btn-ghost btn-sm" data-task-action="reject" data-task-id="${escapeHtml(
            task.id
          )}">打回重做</button>`
        );
      }
      if (task.assigneeType === 'human' && ['assigned', 'running'].includes(task.status)) {
        actions.push(
          `<button class="btn btn-primary btn-sm" data-task-action="complete" data-task-id="${escapeHtml(
            task.id
          )}">标记完成</button>`
        );
      }
      if (task.status === 'review') {
        actions.push(
          `<button class="btn btn-primary btn-sm" data-task-action="complete" data-task-id="${escapeHtml(
            task.id
          )}">验收通过</button>`
        );
      }
    }
    if (canDelete) {
      actions.push(
        `<button class="btn btn-danger btn-sm" data-task-action="delete" data-task-id="${escapeHtml(
          task.id
        )}">删除任务</button>`
      );
    }
    $('#drawerBody').innerHTML = `
      <div class="drawer-section">${statusPill(task.status)}
        ${taskProgressBar(task)}
        ${taskReportHtml(task)}
        ${task.description && task.description.length > 400 ? '<p class="task-longdesc-hint">任务书较长，已在下方完整保存，可滚动查看。</p>' : ''}
        <label class="drawer-desc-label" for="taskDescEditor">任务描述</label>
        <textarea class="drawer-desc-editor" id="taskDescEditor" rows="6" maxlength="20000" placeholder="这个任务要做什么、交付什么、什么算完成，都可以写在这里">${escapeHtml(
          task.description || ''
        )}</textarea>
        <div class="drawer-desc-actions">
          ${canManage ? '<button class="btn btn-ghost btn-sm" type="button" id="aiDraftDesc">AI 起草</button>' : ''}
          ${canManage ? '<button class="btn btn-primary btn-sm" type="button" id="saveTaskDesc">保存描述</button>' : ''}
          <button class="btn btn-ghost btn-sm" type="button" id="watchTaskBtn">${
            (task.watchers || []).includes(state.user.id) ? '取消关注' : '关注任务'
          }</button>
        </div>
      </div>
      <details class="drawer-advanced">
        <summary>更多设置 · 标签 / 项目字段 / 里程碑 / 依赖</summary>
      <div class="drawer-section"><h3>标签</h3>
        <div class="task-tags">
          ${(task.tags || [])
            .map(
              (tag) =>
                `<span class="task-tag">#${escapeHtml(tag)}<button type="button" data-remove-task-tag="${escapeHtml(
                  tag
                )}" aria-label="移除标签">×</button></span>`
            )
            .join('') || '<span class="log-item">暂无标签</span>'}
        </div>
        <form class="inline-form" id="taskTagForm">
          <input id="taskTagInput" maxlength="24" placeholder="添加标签，例如：渲染 / 待确认" />
          <button class="btn btn-ghost btn-sm" type="submit">添加</button>
        </form>
      </div>
      <div class="drawer-section"><h3>里程碑</h3>
        ${
          (fieldProject && Array.isArray(fieldProject.milestones) ? fieldProject.milestones : []).length
            ? `<div class="milestone-current">${escapeHtml(
                ((fieldProject.milestones || []).find((item) => item.id === task.milestoneId) || {}).name ||
                  '未关联里程碑'
              )}${
                task.milestoneId
                  ? ` · ${escapeHtml(
                      ((fieldProject.milestones || []).find((item) => item.id === task.milestoneId) || {}).dueAt || ''
                    )}`
                  : ''
              }</div>`
            : '<span class="log-item">还没有项目里程碑</span>'
        }
        <form class="inline-form" id="milestoneAssignForm">
          <select id="milestoneSelect">
            <option value="">不关联里程碑</option>
            ${(fieldProject && Array.isArray(fieldProject.milestones) ? fieldProject.milestones : [])
              .map(
                (milestone) =>
                  `<option value="${escapeHtml(milestone.id)}" ${
                    milestone.id === task.milestoneId ? 'selected' : ''
                  }>${escapeHtml(milestone.name)}${milestone.dueAt ? ` · ${escapeHtml(milestone.dueAt)}` : ''}</option>`
              )
              .join('')}
          </select>
          <button class="btn btn-ghost btn-sm" type="submit">保存关联</button>
        </form>
        ${
          canManageFields
            ? `<form class="inline-form" id="addMilestoneForm">
                <input id="newMilestoneName" maxlength="60" placeholder="添加里程碑，例如：一阶段验收" />
                <input id="newMilestoneDue" type="date" />
                <button class="btn btn-ghost btn-sm" type="submit">添加</button>
              </form>`
            : ''
        }
      </div>
      <div class="drawer-section"><h3>依赖</h3>
        ${
          (task.blockedBy || []).length
            ? `<div class="dependency-list">${(task.blockedBy || [])
                .map((blockerId) => {
                  const blocker = taskById(blockerId);
                  if (!blocker) return '';
                  const open = !['done', 'cancelled'].includes(blocker.status);
                  return `<div class="dependency-row ${open ? 'blocked' : ''}">
                    <span class="badge">${open ? '阻塞中' : '已完成'}</span>
                    <button type="button" class="dependency-title" data-task-id="${escapeHtml(
                      blocker.id
                    )}">${escapeHtml(blocker.title)}</button>
                    <button type="button" data-remove-dependency="${escapeHtml(
                      blocker.id
                    )}" aria-label="移除依赖">×</button>
                  </div>`;
                })
                .join('')}</div>`
            : '<span class="log-item">没有前置依赖</span>'
        }
        ${
          (task.blockedBy || []).some((blockerId) => {
            const blocker = taskById(blockerId);
            return blocker && !['done', 'cancelled'].includes(blocker.status);
          })
            ? '<p class="blocked-warning">还有前置任务未完成，建议完成后再验收这个任务。</p>'
            : ''
        }
        <form class="inline-form" id="dependencyForm">
          <select id="dependencySelect">
            ${state.tasks
              .filter(
                (entry) =>
                  entry.roomId === task.roomId &&
                  entry.id !== task.id &&
                  !(task.blockedBy || []).includes(entry.id)
              )
              .map(
                (entry) =>
                  `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.title)} · ${escapeHtml(
                    statusInfo(entry.status).label
                  )}</option>`
              )
              .join('') || '<option value="">没有可添加的前置任务</option>'}
          </select>
          <button class="btn btn-ghost btn-sm" type="submit">添加前置</button>
        </form>
      </div>
      </details>
      <div class="drawer-section"><h3>子任务 ${
        (task.subtasks || []).filter((item) => item.done).length
      }/${(task.subtasks || []).length}</h3>
        <div class="subtask-list">${
          (task.subtasks || [])
            .map(
              (item) => `<label class="subtask-row ${item.done ? 'done' : ''}">
                <input type="checkbox" data-subtask-toggle="${escapeHtml(item.id)}" ${
                item.done ? 'checked' : ''
              } />
                <span>${escapeHtml(item.title)}</span>
                <button type="button" data-remove-subtask="${escapeHtml(item.id)}" aria-label="删除子任务">×</button>
              </label>`
            )
            .join('') || '<span class="log-item">暂无子任务</span>'
        }</div>
        <form class="inline-form" id="subtaskForm">
          <input id="subtaskInput" maxlength="200" placeholder="添加子任务" />
          <button class="btn btn-ghost btn-sm" type="submit">添加</button>
        </form>
      </div>
      <div class="drawer-section"><h3>评论 ${(task.comments || []).length}</h3>
        <div class="task-comments">${
          (task.comments || [])
            .map((comment) => {
              const author = state.users.find((entry) => entry.id === comment.userId);
              return `<div class="task-comment">
                <div class="task-comment-head"><strong>${escapeHtml(
                  author ? author.name : comment.userName || '成员'
                )}</strong><time>${escapeHtml(formatDateTime(comment.createdAt))}</time></div>
                <p>${escapeHtml(comment.text)}</p>
              </div>`;
            })
            .join('') || '<span class="log-item">还没有评论</span>'
        }</div>
        <form id="taskCommentForm">
          <textarea id="taskCommentInput" rows="2" maxlength="2000" placeholder="写评论；@成员 会通知对方"></textarea>
          <div class="inline-form"><span class="form-hint">支持 @显示名 或 @账号</span><button class="btn btn-primary btn-sm" type="submit">发表评论</button></div>
        </form>
      </div>
      <div class="drawer-section"><h3>基本信息</h3><dl class="kv">
        <dt>执行者</dt><dd>${escapeHtml(taskAssignee(task))}</dd>
        <dt>创建人</dt><dd>${escapeHtml(task.createdByName || '—')}</dd>
        <dt>截止</dt><dd>${escapeHtml(formatDateTime(task.dueAt))}</dd>
        <dt>创建</dt><dd>${escapeHtml(formatDateTime(task.createdAt))}</dd>
        <dt>尝试</dt><dd>${Number(task.attempts) || 0} 次</dd>
        <dt>能力</dt><dd>${escapeHtml((task.requiredCapabilities || []).join(' / ') || '—')}</dd>
        <dt>自动推进</dt><dd>${escapeHtml(taskAutoModeLabel(task))}</dd>
        <dt>里程碑</dt><dd>${escapeHtml(task.milestone || '—')}</dd>
      </dl></div>
      <div class="drawer-section"><h3>进度 ${Number(task.progress) || 0}%</h3>
        <div class="progress"><i style="width:${Math.max(0, Math.min(100, Number(task.progress) || 0))}%"></i></div>
        ${task.summary ? `<p class="drawer-desc" style="margin-top:10px">${escapeHtml(task.summary)}</p>` : ''}
      </div>
      ${visualHtml ? `<div class="drawer-section"><h3>成果预览</h3>${visualHtml}</div>` : ''}
      ${
        (task.inputAttachments || []).length
          ? `<div class="drawer-section"><h3>参考素材（已传给工作站）</h3>${attachmentGrid(
              task.inputAttachments,
              'drawer-refs'
            )}</div>`
          : ''
      }
      <div class="drawer-section"><h3>执行日志</h3><div class="logs">${logs || '<span class="log-item">暂无日志</span>'}</div></div>
      <div class="drawer-section"><h3>成果文件</h3><div class="artifact-list">${
        artifacts || '<span class="log-item">还没有成果</span>'
      }</div></div>
    `;
    const foot = $('#drawerFoot');
    if (foot) {
      foot.hidden = !actions.length;
      foot.innerHTML = actions.length ? `<div class="drawer-actions">${actions.join('')}</div>` : '';
    }
    bindTaskDrawer(task);
  }

  function bindTaskDrawer(task) {
    const refresh = async () => {
      const data = await api(`/api/tasks/${encodeURIComponent(task.id)}`);
      upsertTask(data.task);
      renderDrawer(data.task);
      renderView();
      renderSidebar();
    };
    const report = (err) => toast(err.message);
    const watch = $('#watchTaskBtn');
    if (watch) {
      watch.addEventListener('click', async () => {
        try {
          await api(`/api/tasks/${encodeURIComponent(task.id)}/watch`, { method: 'POST' });
          await refresh();
        } catch (err) {
          report(err);
        }
      });
    }
    $('#taskTagForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const tag = $('#taskTagInput').value.trim();
      if (!tag) return;
      try {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/tags`, {
          method: 'POST',
          body: JSON.stringify({ tag }),
        });
        $('#taskTagInput').value = '';
        await refresh();
      } catch (err) {
        report(err);
      }
    });
    $('#dependencyForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const blockerId = $('#dependencySelect').value;
      if (!blockerId) return;
      try {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/dependencies`, {
          method: 'POST',
          body: JSON.stringify({ blockerId }),
        });
        await refresh();
      } catch (err) {
        report(err);
      }
    });
    const saveTaskDesc = $('#saveTaskDesc');
    if (saveTaskDesc) {
      saveTaskDesc.addEventListener('click', async () => {
        const editor = $('#taskDescEditor');
        if (!editor) return;
        const done = busy(saveTaskDesc, '保存中…');
        try {
          await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ description: editor.value }),
          });
          toast('描述已保存');
        } catch (err) {
          toast('保存失败：' + err.message);
        } finally {
          done();
        }
      });
    }
    const aiDraftDesc = $('#aiDraftDesc');
    if (aiDraftDesc) {
      aiDraftDesc.addEventListener('click', async () => {
        const done = busy(aiDraftDesc, 'AI 起草中…');
        try {
          const data = await api(`/api/tasks/${encodeURIComponent(task.id)}/draft-description`, {
            method: 'POST',
          });
          const editor = $('#taskDescEditor');
          if (editor && data.description) editor.value = data.description;
          toast('已起草，确认后点「保存描述」');
        } catch (err) {
          toast('AI 起草失败：' + err.message);
        } finally {
          done();
        }
      });
    }
    $('#milestoneAssignForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/milestone`, {
          method: 'PATCH',
          body: JSON.stringify({ milestoneId: $('#milestoneSelect').value }),
        });
        await refresh();
        toast('里程碑已更新');
      } catch (err) {
        report(err);
      }
    });
    const addMilestoneForm = $('#addMilestoneForm');
    if (addMilestoneForm) {
      addMilestoneForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const name = $('#newMilestoneName').value.trim();
        if (!name) return;
        try {
          const data = await api(`/api/projects/${encodeURIComponent(
            (state.projects.find((item) => item.roomId === task.roomId) || {}).id
          )}/milestones`, {
            method: 'POST',
            body: JSON.stringify({ name, dueAt: $('#newMilestoneDue').value }),
          });
          upsertProject(data.project);
          await refresh();
          toast('里程碑已添加');
        } catch (err) {
          report(err);
        }
      });
    }
    $('#drawerBody').querySelectorAll('[data-remove-dependency]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api(
            `/api/tasks/${encodeURIComponent(task.id)}/dependencies/${encodeURIComponent(
              button.dataset.removeDependency
            )}`,
            { method: 'DELETE' }
          );
          await refresh();
        } catch (err) {
          report(err);
        }
      });
    });
    $('#drawerBody').querySelectorAll('[data-remove-task-tag]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api(
            `/api/tasks/${encodeURIComponent(task.id)}/tags/${encodeURIComponent(
              button.dataset.removeTaskTag
            )}`,
            { method: 'DELETE' }
          );
          await refresh();
        } catch (err) {
          report(err);
        }
      });
    });
    $('#subtaskForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const title = $('#subtaskInput').value.trim();
      if (!title) return;
      try {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/subtasks`, {
          method: 'POST',
          body: JSON.stringify({ title }),
        });
        $('#subtaskInput').value = '';
        await refresh();
      } catch (err) {
        report(err);
      }
    });
    $('#drawerBody').querySelectorAll('[data-subtask-toggle]').forEach((checkbox) => {
      checkbox.addEventListener('change', async () => {
        try {
          await api(
            `/api/tasks/${encodeURIComponent(task.id)}/subtasks/${encodeURIComponent(
              checkbox.dataset.subtaskToggle
            )}`,
            { method: 'PATCH', body: JSON.stringify({ done: checkbox.checked }) }
          );
          await refresh();
        } catch (err) {
          report(err);
        }
      });
    });
    $('#drawerBody').querySelectorAll('[data-remove-subtask]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api(
            `/api/tasks/${encodeURIComponent(task.id)}/subtasks/${encodeURIComponent(
              button.dataset.removeSubtask
            )}`,
            { method: 'DELETE' }
          );
          await refresh();
        } catch (err) {
          report(err);
        }
      });
    });
    $('#taskCommentForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = $('#taskCommentInput').value.trim();
      if (!text) return;
      try {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/comments`, {
          method: 'POST',
          body: JSON.stringify({ text }),
        });
        $('#taskCommentInput').value = '';
        await refresh();
      } catch (err) {
        report(err);
      }
    });
  }

  function closeDrawer() {
    $('#taskDrawer').hidden = true;
    state.selectedTaskId = '';
  }

  function refreshWorkspaceNodes(preferredNodeId) {
    const nodes = state.nodes
      .filter((node) => node.bridge)
      .slice()
      .sort((a, b) => {
        const aOnline = a.status === 'online';
        const bOnline = b.status === 'online';
        if (aOnline !== bOnline) return aOnline ? -1 : 1;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
    const pairs = [
      ['#projectWorkspaceNode', '#projectWorkspace'],
      ['#projectSettingsWorkspaceNode', '#projectSettingsWorkspace'],
    ];
    for (const [selectSel, inputSel] of pairs) {
      const select = document.querySelector(selectSel);
      const input = document.querySelector(inputSel);
      if (!select || !input) continue;
      const previous = select.value;
      select.innerHTML =
        '<option value="">先选择一台工作站</option>' +
        nodes
          .map((node) => {
            const caps = (node.capabilities || []).join(' / ');
            const offline = node.status !== 'online';
            return `<option value="${escapeHtml(node.id)}">${escapeHtml(
              node.digitalHuman.name
            )} · ${escapeHtml(node.name)}${caps ? ` · ${escapeHtml(caps)}` : ''}${
              offline ? ' · 离线' : ''
            }</option>`;
          })
          .join('');
      const wanted = previous || preferredNodeId || '';
      if (wanted && nodes.some((node) => node.id === wanted)) select.value = wanted;
      const selected = nodes.find((node) => node.id === select.value);
      const hasNode = Boolean(select.value);
      const online = Boolean(selected && selected.status === 'online');
      // 输入框始终可编辑：留空或填相对目录时，工作区跟着执行任务的那台机器走
      const privateLocked = Boolean(
        selected && selected.private && selected.ownerId && selected.ownerId !== state.user.id
      );
      input.disabled = privateLocked;
      input.title = privateLocked
        ? '私有工作站：只有创建人能浏览和新建文件夹，其他人只能在已有工作区内工作'
        : '';
      input.placeholder = hasNode
        ? online
          ? '点右侧「浏览…」选文件夹，或留空用该机默认目录'
          : '这台电脑当前离线；可以先保存路径，等它上线再浏览'
        : '留空 = 用执行机器的默认目录；也可填相对名，如 大航海1632';
      if (privateLocked) {
        input.placeholder = `这台工作站已私有化，只有创建人${
          selected.ownerName ? '（' + selected.ownerName + '）' : ''
        }能新建/选择文件夹`;
      }
      const button = document.querySelector(`[data-folder-picker="${input.id}"]`);
      if (button) button.disabled = !online || privateLocked;
    }
  }

  function bindWorkspaceNodeSelects() {
    for (const selectSel of ['#projectWorkspaceNode', '#projectSettingsWorkspaceNode']) {
      const select = document.querySelector(selectSel);
      if (!select || select.dataset.bound === '1') continue;
      select.dataset.bound = '1';
      select.addEventListener('change', () => refreshWorkspaceNodes());
    }
    const ownerSelect = document.querySelector('#projectSettingsWorkspaceNode');
    if (ownerSelect && ownerSelect.dataset.ownerBound !== '1') {
      ownerSelect.dataset.ownerBound = '1';
      ownerSelect.addEventListener('change', async () => {
        const projectId = state.projectMembersProjectId || state.currentProjectId;
        const project = state.projects.find((item) => item.id === projectId);
        if (!project) return;
        const currentOwner =
          project.ownerNodeId || (project.room && project.room.chatNodeId) || '';
        const targetNodeId = ownerSelect.value || '';
        if (targetNodeId === currentOwner) return;
        if (!currentOwner) {
          try {
            const data = await api(`/api/projects/${encodeURIComponent(projectId)}`, {
              method: 'PATCH',
              body: JSON.stringify({ chatNodeId: targetNodeId }),
            });
            upsertProject(data.project);
            toast('已设置主理人');
          } catch (err) {
            ownerSelect.value = currentOwner;
            toast('设置主理人失败：' + err.message);
          }
          return;
        }
        openOwnerTransferDialog(projectId, targetNodeId, currentOwner, ownerSelect);      });
    }
  }

  function openOwnerTransferDialog(projectId, targetNodeId, currentOwnerId, ownerSelect, preferredMode) {
    const project = state.projects.find((item) => item.id === projectId);
    const target = state.nodes.find((node) => node.id === targetNodeId);
    const source = state.nodes.find((node) => node.id === currentOwnerId);
    if (!project || !target) {
      if (ownerSelect) ownerSelect.value = currentOwnerId;
      return;
    }
    const versionAtLeast = (node, major, minor) => {
      const match = /dsh-bridge-(\d+)\.(\d+)\.(\d+)/.exec((node && node.agentVersion) || '');
      if (!match) return false;
      const a = Number(match[1]);
      const b = Number(match[2]);
      return a > major || (a === major && b >= minor);
    };
    const online = target.status === 'online';
    const p2pOk = online && versionAtLeast(target, 0, 5);
    const skipOk =
      online &&
      versionAtLeast(target, 0, 6) &&
      Boolean(String(target.workspacesRoot || '').trim());
    const root = String(target.workspacesRoot || '').replace(/[\\/]+$/, '');
    const separator = root.includes('\\') ? '\\' : '/';
    const defaultName = project.roomId || 'workspace';
    const skipPath = root ? `${root}${separator}${defaultName}` : defaultName;
    const preferred = preferredMode === 'skip' ? 'skip' : preferredMode === 'manual' ? 'manual' : 'p2p';
    const initialMode = preferred === 'skip' && skipOk ? 'skip' : p2pOk ? preferred : skipOk ? 'skip' : '';
    document.getElementById('ownerTransferModal')?.remove();
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.id = 'ownerTransferModal';
    modal.innerHTML = `
      <div class="modal owner-transfer-modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div><span class="mono-label">CHANGE OWNER</span><h2>更换主理人</h2></div>
          <button type="button" class="icon-btn" data-ot-close aria-label="关闭">×</button>
        </div>
        <p class="owner-transfer-target">${escapeHtml(
          source ? source.digitalHuman.name : '旧主理人'
        )} → <strong>${escapeHtml(target.digitalHuman.name)}</strong> · ${escapeHtml(target.name)}</p>
        <div class="owner-transfer-options">
          <label class="owner-transfer-option ${p2pOk ? '' : 'disabled'}">
            <input type="radio" name="owner-transfer-mode" value="p2p" ${
              initialMode === 'p2p' ? 'checked' : ''
            } ${p2pOk ? '' : 'disabled'} />
            <span><strong>P2P 直传数据</strong><small>同内网直接传；跨内网可能失败，失败后可改手工或放弃同步。</small></span>
          </label>
          <label class="owner-transfer-option ${p2pOk ? '' : 'disabled'}">
            <input type="radio" name="owner-transfer-mode" value="manual" ${
              initialMode === 'manual' ? 'checked' : ''
            } ${p2pOk ? '' : 'disabled'} />
            <span><strong>手工拷贝后检查</strong><small>生成交接包，你用 U 盘/网盘拷到新机器，检查、补齐后再切换。</small></span>
          </label>
          <label class="owner-transfer-option ${skipOk ? '' : 'disabled'}">
            <input type="radio" name="owner-transfer-mode" value="skip" ${
              initialMode === 'skip' ? 'checked' : ''
            } ${skipOk ? '' : 'disabled'} />
            <span><strong>放弃数据同步，直接建新工作区</strong><small>不传旧数据，在新机器上新建空文件夹并立即切换；旧工作区保留在原机器。</small></span>
          </label>
        </div>
        <div class="owner-transfer-skip" id="ownerTransferSkip" ${initialMode === 'skip' ? '' : 'hidden'}>
          <label class="project-setting-row"><span>新工作区文件夹</span><input id="ownerTransferFolder" maxlength="80" value="${escapeHtml(
            defaultName
          )}" /></label>
          <p class="form-hint">将在新主理人上创建：<code id="ownerTransferPath">${escapeHtml(
            skipPath
          )}</code></p>
        </div>
        ${
          !p2pOk || !skipOk
            ? `<p class="form-hint">${
                !online
                  ? '目标机器当前离线。'
                  : !p2pOk
                    ? '目标机器桥接低于 0.5.0，先更新 dsh-bridge.js。'
                    : '目标机器桥接低于 0.6.0 或未上报工作区根目录，不能直接新建工作区。'
              }</p>`
            : ''
        }
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-ot-close>取消</button>
          <button type="button" class="btn btn-primary" id="ownerTransferStart" ${
            initialMode ? '' : 'disabled'
          }>开始交接</button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const skipBox = document.getElementById('ownerTransferSkip');
    const folderInput = document.getElementById('ownerTransferFolder');
    const pathLabel = document.getElementById('ownerTransferPath');
    const startBtn = document.getElementById('ownerTransferStart');
    const close = (revert = true) => {
      modal.remove();
      if (revert && ownerSelect) ownerSelect.value = currentOwnerId;
    };
    const currentMode = () =>
      modal.querySelector('input[name="owner-transfer-mode"]:checked')?.value || '';
    const refreshSkip = () => {
      const mode = currentMode();
      if (skipBox) skipBox.hidden = mode !== 'skip';
      if (startBtn) startBtn.disabled = !mode;
      if (pathLabel && folderInput) {
        const name = String(folderInput.value || '').trim();
        pathLabel.textContent = root ? `${root}${separator}${name}` : name;
      }
    };
    modal.addEventListener('change', refreshSkip);
    if (folderInput) folderInput.addEventListener('input', refreshSkip);
    modal.addEventListener('click', async (event) => {
      if (event.target === modal || event.target.closest('[data-ot-close]')) {
        close(true);
        return;
      }
      if (event.target.closest('#ownerTransferStart')) {
        const mode = currentMode();
        if (!mode) return;
        const name = String((folderInput && folderInput.value) || '').trim();
        if (mode === 'skip') {
          if (!name) {
            toast('先填新工作区文件夹名');
            return;
          }
          if (/[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') {
            toast('文件夹名不能包含 \\ / : * ? " < > |');
            return;
          }
        }
        const restore = busy(startBtn, mode === 'skip' ? '创建中…' : '开始中…');
        try {
          await api(`/api/projects/${encodeURIComponent(projectId)}/owner-transfer`, {
            method: 'POST',
            body: JSON.stringify({
              targetNodeId,
              targetWorkspace: mode === 'skip' ? name : project.roomId,
              mode,
            }),
          });
          if (mode === 'skip') {
            close(false);
            if (ownerSelect) ownerSelect.value = targetNodeId;
            toast('已放弃数据同步，新工作区已创建，主理人已切换');
          } else {
            close(true);
            toast(
              mode === 'p2p'
                ? 'P2P 交接已开始；可在「数据交接」看状态'
                : '手工交接已开始：到「数据交接」看交接包，拷好后点检查'
            );
          }
        } catch (error) {
          toast(error.message || '交接失败');
        } finally {
          restore();
        }
        return;
      }
    });
    refreshSkip();
  }

  async function openFolderPicker(inputId) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const online = state.nodes.filter((node) => node.status === 'online');
    if (!online.length) {
      toast('没有在线的工作站，无法浏览它的文件夹');
      return;
    }
    const selectSel = inputId === 'projectWorkspace' ? '#projectWorkspaceNode' : '#projectSettingsWorkspaceNode';
    const select = document.querySelector(selectSel);
    const nodeId = select ? select.value : '';
    if (!nodeId) {
      toast('先在上面选择目标电脑，再浏览它的文件夹');
      return;
    }
    const selectedNode = state.nodes.find((node) => node.id === nodeId);
    if (!selectedNode || selectedNode.status !== 'online') {
      toast('这台电脑当前离线，不能浏览文件夹');
      return;
    }
    if (selectedNode.private && selectedNode.ownerId && selectedNode.ownerId !== state.user.id) {
      toast(
        `这台工作站已私有化，只有创建人${
          selectedNode.ownerName ? '（' + selectedNode.ownerName + '）' : ''
        }能浏览和新建文件夹`
      );
      return;
    }
    let currentPath = String(input.value || '').trim();
    document.getElementById('folderPicker')?.remove();
    const sheet = document.createElement('div');
    sheet.className = 'modal-backdrop';
    sheet.id = 'folderPicker';
    sheet.innerHTML = `
      <div class="modal folder-modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div><span class="mono-label">BROWSE FOLDER</span><h2>选择目标电脑上的文件夹</h2></div>
          <button type="button" class="icon-btn" data-folder-close aria-label="关闭">×</button>
        </div>
        <div class="folder-node-label">目标电脑：${escapeHtml(selectedNode.name)}</div>
        <div class="folder-path" id="folderPath">${escapeHtml(currentPath || '（根目录）')}</div>
        <div class="folder-list" id="folderList"><div class="empty-state" style="min-height:80px">读取中…</div></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="folderNew">新建文件夹</button>
          <button type="button" class="btn btn-ghost btn-sm" id="folderUp">上一级</button>
          <button type="button" class="btn btn-ghost" data-folder-close>取消</button>
          <button type="button" class="btn btn-primary" id="folderChoose">选择此文件夹</button>
        </div>
      </div>`;
    document.body.appendChild(sheet);

    const render = async (target) => {
      const list = document.getElementById('folderList');
      const pathLabel = document.getElementById('folderPath');
      if (!list) return;
      list.innerHTML = '<div class="empty-state" style="min-height:80px">读取中…</div>';
      try {
        const data = await api(`/api/nodes/${encodeURIComponent(nodeId)}/fs`, {
          method: 'POST',
          body: JSON.stringify({ path: target || '' }),
        });
        if (!data.ok) throw new Error(data.error || '读取失败');
        currentPath = data.path || '';
        pathLabel.textContent = currentPath || '（根目录 / 盘符）';
        sheet.dataset.parent = data.parent || '';
        list.innerHTML = (data.dirs || []).length
          ? data.dirs
              .map(
                (dir) =>
                  `<button type="button" class="folder-row" data-folder-open="${escapeHtml(dir)}">📁 ${escapeHtml(
                    dir.split(/[\\/]/).filter(Boolean).pop() || dir
                  )}</button>`
              )
              .join('')
          : '<div class="empty-state" style="min-height:80px">这个目录下没有子文件夹</div>';
      } catch (error) {
        const message = String((error && error.message) || '读取失败');
        const bridgeOld = /及时回应|没有回应/.test(message);
        list.innerHTML = `<div class="empty-state" style="min-height:110px">
          <strong>${escapeHtml(bridgeOld ? '这台机器没有回应浏览请求' : message)}</strong>
          ${
            bridgeOld
              ? `<span style="text-align:left;line-height:1.7">如果它跑的是旧版桥接，请在那台电脑上更新一次：<br>
                  1. 下载 <code>https://pm.currygogo.top/downloads/dsh-bridge.js</code> 覆盖 <code>dsh-bridge.js</code><br>
                  2. 重启桥接（或等 3 分钟，看门狗会自动拉起）</span>`
              : ''
          }
          <button type="button" class="btn btn-ghost btn-sm" id="folderRetry">重试</button>
        </div>`;
        const retry = document.getElementById('folderRetry');
        if (retry) retry.addEventListener('click', () => render(target));
      }
    };

    sheet.addEventListener('click', async (event) => {
      if (event.target === sheet || event.target.closest('[data-folder-close]')) {
        sheet.remove();
        return;
      }
      const open = event.target.closest('[data-folder-open]');
      if (open) {
        await render(open.getAttribute('data-folder-open'));
        return;
      }
      if (event.target.closest('#folderUp')) {
        await render(sheet.dataset.parent || '');
        return;
      }
      if (event.target.closest('#folderNew')) {
        const name = window.prompt('新建文件夹名称');
        if (!name) return;
        const data = await api(`/api/nodes/${encodeURIComponent(nodeId)}/mkdir`, {
          method: 'POST',
          body: JSON.stringify({ path: currentPath, name: name.trim() }),
        });
        if (!data.ok) {
          toast(data.error || '新建文件夹失败');
          return;
        }
        toast('已新建：' + (data.path || name.trim()));
        await render(currentPath);
        return;
      }
      if (event.target.closest('#folderChoose')) {
        input.value = currentPath;
        updateWorkspaceCurrent();
        sheet.remove();
        toast('工作区已选择：' + (currentPath || '默认目录'));
        return;
      }
    });

    render(currentPath);
  }

  async function openReassignSheet(taskId) {
    const task = state.tasks.find((item) => item.id === taskId);
    if (!task) return;
    const project = state.projects.find((item) => item.roomId === task.roomId);
    const onlineNodes = state.nodes.filter((node) => node.status === 'online');
    const members = (project && project.members ? project.members : []).filter(
      (member) => member.id !== task.assigneeId
    );
    document.getElementById('reassignModal')?.remove();
    const sheet = document.createElement('div');
    sheet.className = 'modal-backdrop';
    sheet.id = 'reassignModal';
    sheet.innerHTML = `
      <div class="modal reassign-modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div><span class="mono-label">REASSIGN</span><h2>转分配任务</h2></div>
          <button type="button" class="icon-btn" data-reassign-close aria-label="关闭">×</button>
        </div>
        <p class="form-hint">当前：${escapeHtml(taskAssignee(task))}（${escapeHtml((STATUS[task.status] && STATUS[task.status].label) || task.status)}）</p>
        <h3 class="reassign-title">在线工作站</h3>
        <div class="reassign-list">
          ${onlineNodes
            .filter((node) => node.id !== task.assigneeId)
            .map(
              (node) => `<button type="button" class="reassign-row" data-reassign-node="${escapeHtml(
                node.id
              )}">${nodeAvatarMarkup(node)}<span class="grow"><strong>${escapeHtml(
                node.digitalHuman.name
              )}</strong><small>${escapeHtml(node.name)}</small></span><span class="badge accent">在线</span></button>`
            )
            .join('') || '<div class="empty-state" style="min-height:70px">没有其他在线工作站</div>'}
        </div>
        <h3 class="reassign-title">项目成员</h3>
        <div class="reassign-list">
          ${members
            .map(
              (member) => `<button type="button" class="reassign-row" data-reassign-human="${escapeHtml(
                member.id
              )}">${avatarMarkup(member)}<span class="grow"><strong>${escapeHtml(
                member.name
              )}</strong><small>@${escapeHtml(member.username)}</small></span></button>`
            )
            .join('') || '<div class="empty-state" style="min-height:70px">项目里还没有其他成员</div>'}
        </div>
        <div class="modal-actions"><button class="btn btn-ghost" type="button" data-reassign-close>关闭</button></div>
      </div>`;
    document.body.appendChild(sheet);
    sheet.addEventListener('click', async (event) => {
      if (event.target === sheet || event.target.closest('[data-reassign-close]')) {
        sheet.remove();
        return;
      }
      const nodeBtn = event.target.closest('[data-reassign-node]');
      const humanBtn = event.target.closest('[data-reassign-human]');
      if (!nodeBtn && !humanBtn) return;
      const target = nodeBtn || humanBtn;
      const done = busy(target, '转分配中…');
      try {
        await api(`/api/tasks/${encodeURIComponent(taskId)}/reassign`, {
          method: 'POST',
          body: JSON.stringify(
            nodeBtn
              ? { assigneeType: 'node', assigneeId: nodeBtn.getAttribute('data-reassign-node') }
              : { assigneeType: 'human', assigneeId: humanBtn.getAttribute('data-reassign-human') }
          ),
        });
        sheet.remove();
        const data = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
        upsertTask(data.task);
        renderDrawer(data.task);
        renderView();
        renderSidebar();
        toast('已转分配');
      } catch (err) {
        done();
        toast('转分配失败：' + err.message);
      }
    });
  }

  async function runTaskAction(action, taskId) {
    if (!taskId) return;
    if (action === 'reassign') {
      openReassignSheet(taskId);
      return;
    }
    try {
      if (action === 'confirm-draft') {
        await api(`/api/tasks/${encodeURIComponent(taskId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'queued' }),
        });
      } else if (action === 'retry') {
        await api(`/api/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST' });
      } else if (action === 'cancel') {
        await api(`/api/tasks/${encodeURIComponent(taskId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'cancelled' }),
        });
      } else if (action === 'accept') {
        await api(`/api/tasks/${encodeURIComponent(taskId)}/complete`, { method: 'POST' });
        toast('已验收通过，下游任务自动解锁');
      } else if (action === 'reject') {
        const reason = window.prompt('打回原因（会写进任务描述，AI 按这个重做）', '产出不完整，请补齐');
        if (reason === null) return;
        await api(`/api/tasks/${encodeURIComponent(taskId)}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        });
        toast('已打回，任务重新排队');
      } else if (action === 'complete') {
        await api(`/api/tasks/${encodeURIComponent(taskId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'done' }),
        });
      } else if (action === 'delete') {
        if (!confirm('删除这个任务？任务记录和它的产物都会一起删掉，不能恢复。')) return;
        await api(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
        state.tasks = state.tasks.filter((item) => item.id !== taskId);
        if (state.selectedTaskId === taskId) {
          state.selectedTaskId = '';
          $('#taskDrawer').hidden = true;
        }
        renderView();
        renderSidebar();
        toast('任务已删除');
        return;
      }
      const data = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
      upsertTask(data.task);
      renderDrawer(data.task);
      renderView();
      renderSidebar();
      toast('任务已更新');
    } catch (err) {
      toast(err.message);
    }
  }

  async function toggleNodePermission(nodeId) {
    const node = nodeById(nodeId);
    if (!node) return;
    const target =
      node.permissionMode === 'danger-full-access' ? 'workspace-write' : 'danger-full-access';
    if (
      target === 'danger-full-access' &&
      !window.confirm('完全权限会让 Agent 以当前用户权限读写整台机器，确定切换？')
    ) {
      return;
    }
    try {
      const data = await api(`/api/nodes/${encodeURIComponent(nodeId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ permissionMode: target }),
      });
      upsertNode(data.node);
      renderSidebar();
      renderNodes();
      toast(target === 'danger-full-access' ? '已切到完全权限' : '已切回沙箱');
    } catch (err) {
      toast(err.message);
    }
  }

  async function toggleNodePrivacy(nodeId) {
    const node = nodeById(nodeId);
    if (!node) return;
    const next = !node.private;
    if (
      next &&
      !window.confirm(
        `把「${node.name}」设为私有化工作站？\n\n开启后只有创建人（${
          node.ownerName || (state.user && state.user.name) || '当前账号'
        }）能浏览它的文件夹和新建文件夹；其他人只能在已经建好的工作区里工作。`
      )
    ) {
      return;
    }
    try {
      const data = await api(`/api/nodes/${encodeURIComponent(nodeId)}/privacy`, {
        method: 'POST',
        body: JSON.stringify({
          private: next,
          ownerId: next ? node.ownerId || (state.user && state.user.id) || '' : undefined,
        }),
      });
      upsertNode(data.node);
      renderSidebar();
      renderNodes();
      toast(next ? '已设为私有工作站' : '已取消私有');
    } catch (err) {
      toast('设置失败：' + err.message);
    }
  }

  async function editDigitalHuman(nodeId) {
    const node = nodeById(nodeId);
    if (!node) return;
    const name = window.prompt('数字人名称（聊天里显示）', node.digitalHuman.name);
    if (name === null) return;
    const deviceName = window.prompt('接入设备名称（工作站名）', node.name);
    if (deviceName === null) return;
    const persona = window.prompt('人设/职责', node.digitalHuman.persona || '');
    if (persona === null) return;
    const caps = window.prompt('能力标签（逗号分隔）', node.capabilities.join(','));
    if (caps === null) return;
    try {
      const data = await api(`/api/nodes/${encodeURIComponent(nodeId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: deviceName.trim() || node.name,
          digitalHuman: { ...node.digitalHuman, name: name.trim() || node.digitalHuman.name, persona },
          capabilities: caps.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });
      upsertNode(data.node);
      renderSidebar();
      renderNodes();
      toast('数字人和设备名已更新');
    } catch (err) {
      toast(err.message);
    }
  }

  function setNetworkBanner(offline, text) {
    const banner = document.getElementById('netBanner');
    if (!banner) return;
    banner.hidden = !offline;
    const label = document.getElementById('netBannerText');
    if (label && text) label.textContent = text;
  }

  function connectWs() {
    if (!state.user) return;
    if (state.ws && [WebSocket.OPEN, WebSocket.CONNECTING].includes(state.ws.readyState)) return;
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://${location.host}/ws/app`);
    state.ws = ws;
    ws.addEventListener('open', () => {
      state.chatTyping = {};
      setNetworkBanner(false);
      if (state.view === 'chat') renderMessages();
      // 断线期间的数据会过期，重连后拉一次全量，避免界面显示“停滞 X 小时”其实是旧数据
      api('/api/bootstrap')
        .then((data) => {
          state.tasks = data.tasks || state.tasks;
          state.nodes = data.nodes || state.nodes;
          state.projects = data.projects || state.projects;
          state.rooms = data.rooms || state.rooms;
          renderSidebar();
          if (state.view === 'tasks' || state.view === 'board') renderView();
          if (state.selectedTaskId) {
            const fresh = state.tasks.find((item) => item.id === state.selectedTaskId);
            if (fresh) renderDrawer(fresh);
          }
        })
        .catch(() => {});
    });
    ws.addEventListener('close', () => {
      if (!state.user) return;
      setNetworkBanner(true, navigator.onLine === false ? '设备离线，等待网络恢复…' : '网络断开，正在重连…');
    });
    ws.addEventListener('error', () => {
      if (!state.user) return;
      setNetworkBanner(true, '连接异常，正在重试…');
    });
    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }
      if (msg.type === 'message.removed') {
        const gone = new Set(msg.ids || []);
        state.messages = state.messages.filter((item) => !gone.has(item.id));
        if (msg.roomId === state.currentRoomId) renderMessages();
        return;
      }
      if (msg.type === 'message') {
        upsertMessage(msg.message);
        if (msg.message.roomId === state.currentRoomId) {
          if (state.view !== 'chat') setView('chat');
          else renderMessages();
        }
        renderSidebar();
        if (msg.message.task) upsertTask(msg.message.task);
        if (state.view === 'board' || state.view === 'tasks') renderView();
      } else if (msg.type === 'chat.typing') {
        if (msg.active) {
          state.chatTyping[msg.roomId] = {
            nodeId: msg.nodeId || '',
            name: msg.name || '数字人',
            status: msg.status || 'thinking',
            detail: msg.detail || '',
            startedAt:
              msg.startedAt ||
              (state.chatTyping[msg.roomId] && state.chatTyping[msg.roomId].startedAt) ||
              '',
          };
        } else {
          delete state.chatTyping[msg.roomId];
        }
        if (msg.roomId === state.currentRoomId && state.view === 'chat') renderMessages();
      } else if (msg.type === 'user') {
        applyUserUpdate(msg.user);
      } else if (msg.type === 'notification') {
        if (msg.notification) {
          state.notifications = [msg.notification, ...state.notifications].slice(0, 50);
          state.notificationUnread += 1;
          renderNotifyBadge();
          toast(msg.notification.title || '有新通知');
          if (state.view === 'notifications') renderNotifications();
        }
      } else if (msg.type === 'task.deleted') {
        state.tasks = state.tasks.filter((item) => item.id !== msg.taskId);
        if (state.selectedTaskId === msg.taskId) {
          state.selectedTaskId = '';
          const drawer = $('#taskDrawer');
          if (drawer) drawer.hidden = true;
        }
        renderView();
        renderSidebar();
      } else if (msg.type === 'task') {
        upsertTask(msg.task);
        if (state.view === 'chat' && state.messages.some((item) => item.taskId === msg.task.id)) {
          renderMessages();
        }
        if (state.view === 'board' || state.view === 'tasks') renderView();
        if (state.selectedTaskId === msg.task.id) renderDrawer(msg.task);
        renderSidebar();
      } else if (msg.type === 'project') {
        upsertProject(msg.project);
        if (msg.project.id !== state.currentProjectId) {
          toast(`新项目：${msg.project.name}`);
        }
        if (state.projectMembersProjectId === msg.project.id) renderProjectMembersModal();
      } else if (msg.type === 'project.removed') {
        if (!state.projects.some((project) => project.id === msg.projectId)) return;
        removeProjectLocally(msg.projectId);
        toast(msg.deleted ? '项目已删除' : '你已被移出这个项目');
      } else if (msg.type === 'node') {
        upsertNode(msg.node);
        renderSidebar();
        if (state.view === 'nodes') renderNodes();
      }
    });
    ws.addEventListener('close', () => {
      state.ws = null;
      if (!state.user) return;
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = setTimeout(connectWs, 3000);
    });
    ws.addEventListener('error', () => {});
  }

  // ---------------- 手机端边缘手势 ----------------
  // 左缘向右滑：出侧栏；侧栏已开时再从左缘右滑：问是否退出；从右往左滑：收起侧栏
  function bindEdgeGestures() {
    const EDGE = 26;
    const DIST = 56;
    let sx = 0, sy = 0, st = 0, armed = false;

    const sidebarEl = () => $('#sidebar');
    const isOpen = () => Boolean(sidebarEl() && sidebarEl().classList.contains('open'));
    const mobile = () => window.innerWidth <= 980;

    window.addEventListener('touchstart', (event) => {
      if (!mobile() || event.touches.length !== 1) { armed = false; return; }
      const touch = event.touches[0];
      if (!isOpen() && touch.clientX > EDGE) { armed = false; return; }
      if (isOpen() && event.target && event.target.closest && event.target.closest('input, textarea')) {
        armed = false;
        return;
      }
      sx = touch.clientX;
      sy = touch.clientY;
      st = Date.now();
      armed = true;
    }, { passive: true });

    window.addEventListener('touchend', (event) => {
      if (!armed) return;
      armed = false;
      const touch = event.changedTouches && event.changedTouches[0];
      if (!touch) return;
      const dx = touch.clientX - sx;
      const dy = touch.clientY - sy;
      if (Date.now() - st > 800 || Math.abs(dy) > 70 || Math.abs(dx) < DIST) return;

      if (isOpen()) {
        if (dx < 0) { setSidebarOpen(false); return; }
        if (sx <= EDGE) requestAppExit();
        return;
      }
      if (sx <= EDGE && dx > 0) {
        // 子页面（任务详情 / 弹窗 / 大图 / 侧栏 / 非聊天页）优先退回去
        if (closeTopLayer()) return;
        // 已经在首页：问要不要退出应用
        requestAppExit();
      }
    }, { passive: true });
  }

  // 从左侧边缘右滑：先关掉最上层的子页面，没有子页面才问要不要退出
  function closeTopLayer() {
    const viewer = document.getElementById('mediaViewer');
    if (viewer && !viewer.hidden) {
      closeMedia();
      return true;
    }
    const drawer = document.getElementById('taskDrawer');
    if (drawer && !drawer.hidden) {
      drawer.hidden = true;
      if (typeof state !== 'undefined') state.selectedTaskId = '';
      return true;
    }
    const backdrops = Array.from(document.querySelectorAll('.modal-backdrop')).filter(
      (modal) => !modal.hidden
    );
    if (backdrops.length) {
      const top = backdrops[backdrops.length - 1];
      // 尽量走各自的关闭逻辑，避免残留状态
      const closer = top.querySelector('[data-close], #drawerClose, .modal-close');
      if (closer && typeof closer.click === 'function') closer.click();
      else top.hidden = true;
      return true;
    }
    const sidebarOpen =
      document.body.classList.contains('sidebar-open') ||
      document.getElementById('sidebar')?.classList.contains('open');
    if (sidebarOpen) {
      setSidebarOpen(false);
      return true;
    }
    // 不在聊天页（设置 / 看板 / 日历等）也当作子页面，退回聊天
    if (typeof state !== 'undefined' && state.view && state.view !== 'chat') {
      setView('chat');
      return true;
    }
    return false;
  }

  function requestAppExit() {
    // 在 App 壳里：交给原生弹确认框，确认后退出
    if (window.uni && typeof window.uni.postMessage === 'function') {
      window.uni.postMessage({ data: { action: 'request-exit' } });
      return;
    }
    if (window.confirm('退出苦力狗工厂？')) window.close();
  }

  // 聊天区高度：键盘弹起 / 视口变化时按"可视区域 - 聊天区顶部"算，保证输入框不被挡
  function updateComposerHeight() {
    const composer = document.querySelector('.chat-composer');
    if (!composer) return;
    const h = Math.round(composer.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty('--composer-h', h + 'px');
  }

  function syncChatHeight() {
    const chat = document.querySelector('.chat-view');
    if (!chat) {
      document.documentElement.style.removeProperty('--chat-height');
      return;
    }
    const viewport = window.visualViewport;
    const visible = viewport ? viewport.height : window.innerHeight;
    const offsetTop = viewport ? viewport.offsetTop : 0;
    const top = chat.getBoundingClientRect().top - offsetTop;
    if (!visible || top < 0) return;
    // 高度交给 flex 布局（100% + min-height:0），这里只负责把消息滚到底
    const box = $('#messages');
    const input = $('#composerInput');
    if (box && input && document.activeElement === input) box.scrollTop = box.scrollHeight;
  }

  // 输入框：默认一行，输入多了再长高（最多约 4 行）
  function autoGrowComposer(input) {
    if (!input) return;
    input.style.height = 'auto';
    const max = 118;
    const next = Math.min(input.scrollHeight, max);
    input.style.height = Math.max(38, next) + 'px';
  }

  // ---------------- 文字 / 语音 切换 ----------------
  let composerMode = 'text';

  function setComposerMode(voice) {
    const box = document.querySelector('.composer-box');
    if (!box) return;
    composerMode = voice ? 'voice' : 'text';
    box.classList.toggle('voice-mode', Boolean(voice));
    const input = $('#composerInput');
    const hold = $('#voiceHold');
    if (input) input.hidden = Boolean(voice);
    if (hold) hold.hidden = !voice;
    if (!voice && input) {
      input.focus({ preventScroll: true });
      autoGrowComposer(input);
    }
    syncChatHeight();
  }

  // ---------------- 语音录制（按住说话）+ ASR ----------------
  let voiceRecorder = null;
  let voiceChunks = [];
  let voiceStream = null;
  let voiceBusy = false;

  // 原生录音桥：App 壳录完把 base64 回传过来（WebView 里 getUserMedia 不可用时的兜底）
  let nativeVoiceBridge = false;
  let nativeVoiceResolve = null;
  let nativeVoiceReject = null;
  let nativeVoiceTimer = null;
  let pendingTicket = null;

  function bridgePost(payload) {
    if (window.uni && typeof window.uni.postMessage === 'function') {
      window.uni.postMessage({ data: payload });
      return true;
    }
    return false;
  }

  function nativeMode() {
    if (nativeVoiceBridge) return true;
    try {
      if (window.uni && window.uni.webView && typeof window.uni.webView.getEnv === 'function') {
        const env = window.uni.webView.getEnv();
        if (env && env.plus) return true;
      }
    } catch (_) {}
    return /Html5Plus|uni-app/i.test(navigator.userAgent);
  }

  // 立刻开始轮询（250ms 一次），同时兼容老壳的 base64 推送
  async function transcribeNative(ticket, pushed) {
    let pushedBase64 = '';
    pushed.then((value) => {
      if (value) pushedBase64 = value;
    });
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (pushedBase64) return { base64: pushedBase64 };
      const data = await api(`/api/asr/result?ticket=${encodeURIComponent(ticket)}`);
      if (data.status === 'done') return { text: String(data.text || '') };
      if (data.status === 'error') throw new Error(data.error || '识别失败');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('识别超时，请重试');
  }

  if (typeof window !== 'undefined') {
    window.__nativeVoiceReady = () => {
      nativeVoiceBridge = true;
    };
    window.__nativeVoice = (base64) => {
      if (nativeVoiceTimer) {
        clearTimeout(nativeVoiceTimer);
        nativeVoiceTimer = null;
      }
      const resolve = nativeVoiceResolve;
      nativeVoiceResolve = null;
      nativeVoiceReject = null;
      if (resolve) resolve(String(base64 || ''));
    };
    window.__nativeVoiceError = (message) => {
      if (nativeVoiceTimer) {
        clearTimeout(nativeVoiceTimer);
        nativeVoiceTimer = null;
      }
      const reject = nativeVoiceReject;
      nativeVoiceResolve = null;
      nativeVoiceReject = null;
      if (reject) reject(new Error(String(message || '录音失败')));
    };
  }

  function base64ToBlob(base64, mime) {
    const clean = String(base64 || '').replace(/^data:[^,]*,/, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  async function startVoiceCapture() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前环境不支持录音');
    }
    voiceStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    voiceChunks = [];
    const preferWebm =
      window.MediaRecorder && MediaRecorder.isTypeSupported('audio/webm;codecs=opus');
    voiceRecorder = new MediaRecorder(
      voiceStream,
      preferWebm ? { mimeType: 'audio/webm;codecs=opus' } : undefined
    );
    voiceRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size) voiceChunks.push(event.data);
    };
    voiceRecorder.start();
  }

  function stopVoiceCapture() {
    return new Promise((resolve) => {
      const recorder = voiceRecorder;
      voiceRecorder = null;
      const cleanup = () => {
        if (voiceStream) voiceStream.getTracks().forEach((track) => track.stop());
        voiceStream = null;
      };
      if (!recorder) {
        cleanup();
        resolve(null);
        return;
      }
      recorder.onstop = () => {
        cleanup();
        resolve(new Blob(voiceChunks, { type: recorder.mimeType || 'audio/webm' }));
      };
      try {
        recorder.stop();
      } catch (_) {
        cleanup();
        resolve(null);
      }
    });
  }

  // webm/opus -> 16k 单声道 wav（Fun-ASR 要 wav/mp3/opus）
  async function encodeWav16k(blob) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('当前环境不支持音频处理');
    const buffer = await blob.arrayBuffer();
    const ctx = new Ctx();
    const decoded = await ctx.decodeAudioData(buffer);
    const rate = 16000;
    const frames = Math.max(1, Math.ceil(decoded.duration * rate));
    const offline = new OfflineAudioContext(1, frames, rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    if (ctx.close) ctx.close();
    const samples = rendered.getChannelData(0);
    const out = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(out);
    const str = (offset, value) => {
      for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
    };
    str(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    str(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    let offset = 44;
    for (let i = 0; i < samples.length; i += 1, offset += 2) {
      const sample = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    return new Blob([out], { type: 'audio/wav' });
  }

  async function transcribeVoice(blob, format = 'wav') {
    const audio = format === 'mp3' ? blob : await encodeWav16k(blob);
    const response = await fetch('/api/asr', {
      method: 'POST',
      headers: {
        'Content-Type': audio.type || (format === 'mp3' ? 'audio/mpeg' : 'audio/wav'),
        'X-Audio-Format': format,
      },
      body: audio,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `识别失败（${response.status}）`);
    return String(data.text || '').trim();
  }

  function insertVoiceText(text) {
    const input = $('#composerInput');
    if (!input) return;
    const value = input.value || '';
    const needsSpace = value && !/\s$/.test(value);
    input.value = value + (needsSpace ? ' ' : '') + text;
    autoGrowComposer(input);
    input.focus({ preventScroll: true });
    input.selectionStart = input.selectionEnd = input.value.length;
    syncChatHeight();
  }

  function bindComposerMode() {
    const mode = $('#composerMode');
    const hold = $('#voiceHold');
    if (mode) {
      mode.addEventListener('click', () => setComposerMode(composerMode !== 'voice'));
    }
    if (!hold) return;
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    let pressing = false;
    let startedAt = 0;
    let recording = false;
    let viaNative = false;

    const reset = () => {
      hold.classList.remove('pressing');
      hold.textContent = '按住 说话';
    };

    const start = async (event) => {
      if (voiceBusy || pressing) return;
      if (event && event.cancelable) event.preventDefault();
      pressing = true;
      startedAt = Date.now();
      hold.classList.add('pressing');
      hold.textContent = finePointer ? '点击结束' : '松开 结束';
      if (navigator.vibrate) navigator.vibrate(8);

      if (nativeMode()) {
        // App 里：交给原生录音机，避开 WebView 的麦克风限制
        recording = true;
        viaNative = true;
        // 按下就先取票据，松手时可以直接上传，省一个往返
        pendingTicket = api('/api/asr/ticket', { method: 'POST' }).catch(() => null);
        bridgePost({ action: 'record-start' });
        return;
      }

      try {
        await startVoiceCapture();
        recording = true;
      } catch (error) {
        pressing = false;
        reset();
        const name = (error && error.name) || '';
        const raw = String((error && error.message) || '');
        if (name === 'NotAllowedError' || name === 'SecurityError' || /denied|permission/i.test(raw)) {
          toast('麦克风被拒绝：到系统设置里给「苦力狗工厂」打开麦克风权限');
        } else {
          toast(raw || '无法使用麦克风');
        }
      }
    };

    const end = async (event, force) => {
      if (!pressing) return;
      pressing = false;
      hold.classList.remove('pressing');
      const held = Date.now() - startedAt;
      if (!recording) {
        reset();
        return;
      }
      recording = false;

      const finish = (text) => {
        if (!text) {
          toast('没听清，再说一次');
          return;
        }
        insertVoiceText(text);
        // 语音识别完成直接发出去（不用再点发送）
        sendMessage();
      };

      if (viaNative) {
        viaNative = false;
        if (!force && held < 400) {
          bridgePost({ action: 'record-cancel' });
          reset();
          toast('长按住说话');
          return;
        }
        hold.textContent = '识别中…';
        voiceBusy = true;
        try {
          const ticket = (await pendingTicket) || (await api('/api/asr/ticket', { method: 'POST' }));
          pendingTicket = null;
          const pushed = new Promise((resolve) => {
            nativeVoiceResolve = (base64) => resolve(String(base64 || ''));
          });
          bridgePost({ action: 'record-stop', ticket: ticket.ticket });
          const result = await transcribeNative(ticket.ticket, pushed);
          if (result.text !== undefined) {
            finish(result.text);
          } else {
            finish(await transcribeVoice(base64ToBlob(result.base64, 'audio/mpeg'), 'mp3'));
          }
        } catch (error) {
          toast((error && error.message) || '识别失败');
        } finally {
          voiceBusy = false;
          reset();
          syncChatHeight();
        }
        return;
      }

      if (!force && held < 400) {
        await stopVoiceCapture();
        reset();
        toast('长按住说话');
        return;
      }
      hold.textContent = '识别中…';
      voiceBusy = true;
      try {
        const blob = await stopVoiceCapture();
        if (!blob || blob.size < 1500) throw new Error('录音太短，再说一次');
        finish(await transcribeVoice(blob));
      } catch (error) {
        toast((error && error.message) || '识别失败');
      } finally {
        voiceBusy = false;
        reset();
        syncChatHeight();
      }
    };

    // 长按/右键都不要弹系统的选择菜单
    hold.addEventListener('contextmenu', (event) => event.preventDefault());
    if (finePointer) {
      // 桌面/网页版：点一下开始录音，再点一下结束并识别
      let desktopRecording = false;
      hold.addEventListener('click', async (event) => {
        event.preventDefault();
        if (desktopRecording) {
          desktopRecording = false;
          await end(event, true);
          return;
        }
        desktopRecording = true;
        await start(event);
      });
    } else {
      hold.addEventListener('touchstart', start, { passive: false });
      hold.addEventListener('touchend', end);
      hold.addEventListener('touchcancel', end);
      hold.addEventListener('mousedown', start);
      hold.addEventListener('mouseup', end);
    }
  }

  // ---------------- 微信风格的聊天交互 ----------------
  function setupChatMobileUX() {
    // 1. 键盘弹起时输入区跟手：按可视区域算出聊天区可用高度
    const viewport = window.visualViewport;
    if (viewport) {
      viewport.addEventListener('resize', () => {
        syncChatHeight();
        updateComposerHeight();
        const pop = document.getElementById('mentionPop');
        if (pop && !pop.hidden) updateMention();
      });
      viewport.addEventListener('scroll', syncChatHeight);
    }
    window.addEventListener('resize', () => {
      syncChatHeight();
      updateComposerHeight();
    });
    window.addEventListener('orientationchange', () => setTimeout(syncChatHeight, 250));
    syncChatHeight();
    updateComposerHeight();
    setTimeout(updateComposerHeight, 120);
    setTimeout(syncChatHeight, 300);
    setTimeout(syncChatHeight, 1200);
    document.addEventListener('click', () => setTimeout(syncChatHeight, 60));

    // 输入框自动长高
    document.addEventListener('input', (event) => {
      const target = event.target;
      if (!target || target.id !== 'composerInput') return;
      autoGrowComposer(target);
      syncChatHeight();
    });

    // 2. 点消息区 / 标题区收起键盘
    document.addEventListener('click', (event) => {
      const input = $('#composerInput');
      if (!input || document.activeElement !== input) return;
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest('.chat-composer')) return;
      if (target.closest('#messages') || target.closest('.chat-head')) input.blur();
    });

    // 3. 回到底部时清掉"新消息"提示
    document.addEventListener('scroll', (event) => {
      const el = event.target;
      if (!el || el.id !== 'messages') return;
      if (!isNearBottom(el)) return;
      unseenCount = 0;
      const pill = $('#newMsgPill');
      if (pill) pill.hidden = true;
    }, true);

    // 4. 点击"新消息"回到底部
    document.addEventListener('click', (event) => {
      const pill = event.target && event.target.closest ? event.target.closest('#newMsgPill') : null;
      if (!pill) return;
      const box = $('#messages');
      if (box) box.scrollTop = box.scrollHeight;
      unseenCount = 0;
      pill.hidden = true;
    });

    // 4.3 任务视图切换（列表 / 看板 / 日历）与设置入口
    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest('#topProjectSettings')) {
        event.preventDefault();
        const project = state.projects.find((item) => item.id === state.currentProjectId);
        if (project) openProjectMembersModal(project.id, 'settings');
        return;
      }
      if (target.closest('#topNewTask')) {
        event.preventDefault();
        openTaskModal({ roomId: state.currentRoomId });
        return;
      }
      const ownerBtn = target.closest('[data-set-owner]');
      if (ownerBtn) {
        event.preventDefault();
        const projectId = state.projectMembersProjectId;
        const nodeId = ownerBtn.getAttribute('data-set-owner');
        if (projectId) {
          api(`/api/projects/${encodeURIComponent(projectId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ chatNodeId: nodeId }),
          })
            .then((data) => {
              upsertProject(data.project);
              renderSidebar();
              renderProjectBar();
              renderProjectMembersModal();
              toast('已设为主理人');
            })
            .catch((err) => toast('设置失败：' + err.message));
        }
        return;
      }
      const logoutTrigger = target.closest('[data-logout]');
      if (logoutTrigger) {
        event.preventDefault();
        doLogout();
        return;
      }
      const topMembersBtn = target.closest('#topMembers');
      if (topMembersBtn) {
        event.preventDefault();
        const projectId = topMembersBtn.dataset.projectId;
        if (projectId) openProjectMembersModal(projectId);
        return;
      }
      const folderPicker = target.closest('[data-folder-picker]');
      if (folderPicker) {
        event.preventDefault();
        openFolderPicker(folderPicker.getAttribute('data-folder-picker'));
        return;
      }
      const reconnectBtn = target.closest('[data-reconnect-node]');
      if (reconnectBtn) {
        event.preventDefault();
        const nodeId = reconnectBtn.getAttribute('data-reconnect-node');
        const done = busy(reconnectBtn, '重连中…');
        api(`/api/nodes/${encodeURIComponent(nodeId)}/reconnect`, { method: 'POST' })
          .then((data) => {
            if (data.ok) {
              toast('已通知该工作站重连');
            } else {
              toast(data.hint || '这台机器不在线，平台连不到它');
            }
            setTimeout(() => {
              api('/api/bootstrap')
                .then((data) => {
                  state.nodes = data.nodes || state.nodes;
                  renderSidebar();
                  if (state.view === 'nodes') renderNodes();
                })
                .catch(() => {});
            }, 1500);
          })
          .catch((err) => toast('重连失败：' + err.message))
          .finally(() => done());
        return;
      }
      const pbAction = target.closest('[data-pb-action]');
      if (pbAction) {
        event.preventDefault();
        const action = pbAction.getAttribute('data-pb-action');
        const project = state.projects.find((item) => item.id === state.currentProjectId);
        if (action === 'tasks') openChatTasks();
        else if (action === 'settings' && project) openProjectMembersModal(project.id);
        else if (action === 'new-task') openTaskModal({ roomId: state.currentRoomId });
        else if (action === 'members' && project) openProjectMembersModal(project.id);
        else if (action === 'invite' && project) openProjectMembersModal(project.id);
        return;
      }
      const projectTab = target.closest('[data-project-view]');
      if (projectTab) {
        event.preventDefault();
        const view = projectTab.getAttribute('data-project-view');
        if (view === 'tasks') state.taskScope = 'current';
        setView(view);
        return;
      }
      const tab = target.closest('[data-task-view]');
      if (tab) {
        event.preventDefault();
        setView(tab.getAttribute('data-task-view'));
        return;
      }
      const primaryChip = target.closest('[data-file-primary]');
      if (primaryChip) {
        event.preventDefault();
        state.fileFilter.primary = primaryChip.getAttribute('data-file-primary');
        const project = state.projects.find((item) => item.id === state.currentProjectId);
        if (project) renderFilesView(project);
        return;
      }
      const star = target.closest('[data-file-star]');
      if (star) {
        event.preventDefault();
        const fileId = star.getAttribute('data-file-star');
        const file = (state.projectFiles || []).find((item) => item.id === fileId);
        const next = !(file && file.primary);
        api('/api/files/primary', { method: 'POST', body: JSON.stringify({ id: fileId, primary: next }) })
          .then(() => {
            if (file) file.primary = next;
            const project = state.projects.find((item) => item.id === state.currentProjectId);
            if (project) renderFilesView(project);
          })
          .catch((err) => toast(err.message));
        return;
      }
      const fontBtn = target.closest('[data-font-scale]');
      if (fontBtn) {
        event.preventDefault();
        applyFontScale(fontBtn.getAttribute('data-font-scale'));
        renderSettings();
        return;
      }
      const card = target.closest('[data-settings-view]');
      if (card) {
        event.preventDefault();
        setView(card.getAttribute('data-settings-view'));
      }
    });

    // 4.4 点头部「任务」打开项目任务面板
    document.addEventListener('click', (event) => {
      const entry = event.target && event.target.closest ? event.target.closest('#chatTasksBtn') : null;
      if (!entry) return;
      event.preventDefault();
      openChatTasks();
    });

    // 4.5 点小喇叭朗读这条消息
    document.addEventListener('click', (event) => {
      const button = event.target && event.target.closest ? event.target.closest('.tts-btn') : null;
      if (!button) return;
      event.preventDefault();
      playMessageAudio(button);
    });

    // 5. 长按消息文字复制
    let pressTimer = null;
    const cancelPress = () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };
    document.addEventListener('touchstart', (event) => {
      const text = event.target && event.target.closest ? event.target.closest('.message-text') : null;
      if (!text) return;
      cancelPress();
      pressTimer = setTimeout(() => {
        const content = (text.innerText || '').trim();
        if (!content) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(content).then(() => toast('已复制')).catch(() => {});
        } else {
          toast('长按选中后手动复制');
        }
        if (navigator.vibrate) navigator.vibrate(10);
      }, 550);
    }, { passive: true });
    ['touchend', 'touchmove', 'touchcancel'].forEach((name) => {
      document.addEventListener(name, cancelPress, { passive: true });
    });
  }

  // WS 收不到推送时的兜底：轮询当前会话 + 回到前台时刷新
  async function pollCurrentRoom() {
    if (!state.user || !state.currentRoomId) return;
    if (state.ws && state.ws.readyState === WebSocket.OPEN) return;
    const roomId = state.currentRoomId;
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(roomId)}/messages?limit=30`);
      if (roomId !== state.currentRoomId) return;
      const list = data.messages || [];
      const existing = new Set((state.messages || []).map((message) => message.id));
      const incoming = list.filter((message) => !existing.has(message.id));
      if (!incoming.length) return;
      state.messages = [...state.messages, ...incoming];
      if (state.view === 'chat') renderMessages();
    } catch (_) {}
  }

  function setupSyncFallback() {
    setInterval(pollCurrentRoom, 5000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      connectWs();
      pollCurrentRoom();
    });
    window.addEventListener('focus', () => {
      connectWs();
      pollCurrentRoom();
      if (state.currentRoomId) markRoomRead(state.currentRoomId);
    });
  }
  setInterval(() => {
    const elapsed = document.getElementById('typingElapsed');
    if (!elapsed) return;
    const typing = state.chatTyping[state.currentRoomId];
    if (!typing || !typing.startedAt) return;
    const started = Date.parse(typing.startedAt);
    if (Number.isNaN(started)) return;
    elapsed.textContent = formatDuration(Date.now() - started);
  }, 1000);

  bindEdgeGestures();
  setupChatMobileUX();
  setupSyncFallback();

  boot();
})();
