'use strict';

/**
 * 生成视觉证据：关键流程截图 + 管理员/成员双视角录屏。
 * 独立实例 8695 / 8696，不碰正式数据。
 * 用法：node test/harness-sim/visual.js
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { chromium } = require('playwright-core');
const { findChromium } = require('../browser');

const ROOT = path.resolve(__dirname, '..', '..');
const EVIDENCE = path.join(__dirname, 'evidence');
const DATA = path.join(EVIDENCE, 'platform-data');
const LEGACY_DATA = path.join(EVIDENCE, 'legacy-data');
const RAW = path.join(EVIDENCE, 'raw');
const JOIN_KEY = 'visual-join-' + Date.now().toString(36);
const ADMIN_PASSWORD = 'VisualAdmin123';
const BASE = 'http://127.0.0.1:8695';
const LEGACY = 'http://127.0.0.1:8696';
const FFMPEG = 'C:\\ffmpeg\\bin\\ffmpeg.exe';
const PY = 'C:\\Users\\Administrator\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe';
const browserPath = findChromium();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function reset(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function start(name, script, env) {
  const out = fs.openSync(path.join(RAW, `${name}.out.log`), 'w');
  const err = fs.openSync(path.join(RAW, `${name}.err.log`), 'w');
  const child = spawn(process.execPath, [script], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', out, err],
    windowsHide: true,
  });
  child.on('error', () => {});
  return child;
}

async function waitUntil(fn, timeout = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await fn()) return true;
    } catch (_) {}
    await sleep(150);
  }
  throw new Error('等待超时');
}

async function loginApi(username, password) {
  const response = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return { status: response.status, cookie: (response.headers.get('set-cookie') || '').split(';')[0] };
}

async function callApi(cookie, pathname, method = 'GET', body) {
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try {
    data = await response.json();
  } catch (_) {}
  return { status: response.status, data };
}

async function shot(page, name, label, caseId) {
  await page.waitForTimeout(350);
  const file = path.join(EVIDENCE, `${name}.png`);
  await page.screenshot({ path: file });
  screenshots.push({ file: `evidence/${name}.png`, name, label, case: caseId });
  return file;
}

const screenshots = [];

async function main() {
  fs.rmSync(EVIDENCE, { recursive: true, force: true });
  fs.mkdirSync(RAW, { recursive: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(LEGACY_DATA, { recursive: true });

  const platform = start('platform', 'platform/server.js', {
    PLATFORM_PORT: '8695',
    CF_DATA: DATA,
    CF_JOIN_KEY: JOIN_KEY,
    CF_ADMIN_PASSWORD: ADMIN_PASSWORD,
  });
  await waitUntil(async () => (await fetch(`${BASE}/api/health`)).ok);
  const agent = start('agent', 'platform/agent-sim.js', {
    CF_SERVER: BASE,
    CF_JOIN_KEY: JOIN_KEY,
    CF_NODE_ID: 'node-sim-3d',
    CF_NODE_NAME: '3D 工作站 01',
    CF_CAPS: 'blender,render',
  });
  await waitUntil(async () => (await (await fetch(`${BASE}/api/health`)).json()).online >= 1);
  const legacy = start('legacy', 'server/server.js', {
    PORT: '8696',
    HOST: '127.0.0.1',
    YAOYANG_DATA: LEGACY_DATA,
  });
  await waitUntil(async () => (await fetch(`${LEGACY}/api/health`)).ok);

  const browser = await chromium.launch({
    ...(browserPath ? { executablePath: browserPath } : {}),
    headless: true,
    args: ['--force-device-scale-factor=1'],
  });

  const viewport = { width: 1440, height: 1000 };
  const adminContext = await browser.newContext({
    viewport,
    recordVideo: { dir: RAW, size: viewport },
  });
  const admin = await adminContext.newPage();
  await admin.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await shot(admin, '01-login', '登录页：账号密码 + 独立工作区', 'T1');
  await admin.fill('#loginUser', 'admin');
  await admin.fill('#loginPass', ADMIN_PASSWORD);
  await admin.click('#loginBtn');
  await admin.waitForSelector('#app:not([hidden])');
  await shot(admin, '02-admin-chat', '管理员进入总控群，工作站已上线', 'T1');

  const adminLogin = await loginApi('admin', ADMIN_PASSWORD);
  const suffix = Date.now().toString(36);
  const projectName = `多设备协同-${suffix}`;
  await admin.click('#newProjectBtn');
  await admin.fill('#projectName', projectName);
  await admin.fill('#projectDesc', '多用户、多工作站、图片/视频参考的独立群聊线');
  await admin.click('#projectSubmit');
  await admin.waitForSelector('#projectModal', { state: 'hidden' });
  await admin.waitForFunction(
    (name) => document.querySelector('.chat-title h1')?.textContent.includes(name),
    projectName,
    { timeout: 8000 }
  );
  await shot(admin, '02b-project-created', '每个项目自动创建一条独立群聊线', 'T16');
  const memberA = { username: `visual_a_${suffix}`, password: `VisualA${suffix}!`, name: '独立用户 A' };
  const memberB = { username: `visual_b_${suffix}`, password: `VisualB${suffix}!`, name: '独立用户 B' };
  for (const user of [memberA, memberB]) {
    const created = await callApi(adminLogin.cookie, '/api/users', 'POST', {
      username: user.username,
      password: user.password,
      name: user.name,
      role: 'member',
    });
    user.id = created.data.user.id;
  }

  const memberContext = await browser.newContext({
    viewport,
    recordVideo: { dir: RAW, size: viewport },
  });
  const member = await memberContext.newPage();
  await member.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await member.fill('#loginUser', memberA.username);
  await member.fill('#loginPass', memberA.password);
  await member.click('#loginBtn');
  await member.waitForSelector('#app:not([hidden])');
  await member.locator('.project-item').filter({ hasText: projectName }).click();
  await member.waitForFunction(
    (name) => document.querySelector('.chat-title h1')?.textContent.includes(name),
    projectName,
    { timeout: 8000 }
  );
  await shot(member, '03-member-chat', '独立成员 A 登录，进入自己的项目群聊', 'T3');

  await member.fill('#composerInput', '周老师好，我是独立用户 A，开始回放测试。');
  await member.click('#composerSend');
  await admin.waitForFunction(
    () => document.getElementById('messages').textContent.includes('独立用户 A'),
    { timeout: 8000 }
  );
  await shot(admin, '04-admin-message', '成员消息经 WebSocket 实时到达管理员', 'T4');

  const referencePath = path.join(ROOT, 'docs', 'reference-scene.svg');
  await member.setInputFiles('#chatFileInput', referencePath);
  await member.waitForSelector('.pending-file');
  await member.fill('#composerInput', '这是本项目的参考图，先发到群聊里。');
  await member.click('#composerSend');
  await member.waitForSelector('.message-attachments [data-media-url]', { timeout: 8000 });
  await shot(member, '04b-project-media', '项目群聊可直接发图片，缩略图可点开', 'T14');
  await member.click('.message-attachments [data-media-url]');
  await member.waitForSelector('#mediaViewer:not([hidden])');
  await sleep(400);
  await shot(member, '04c-media-viewer', '图片点开后全屏查看', 'T14');
  await member.click('#mediaClose');

  await member.setInputFiles('#chatFileInput', path.join(ROOT, 'docs', 'reference-video.mp4'));
  await member.waitForSelector('.pending-file');
  await member.fill('#composerInput', '再发一段视频参考，点开可直接播放。');
  await member.click('#composerSend');
  await member.waitForSelector('.message-attachments .video-thumb', { timeout: 15000 });
  await member.click('.message-attachments .video-thumb');
  await member.waitForSelector('#mediaViewer:not([hidden])');
  await sleep(500);
  await shot(member, '04d-video-viewer', '视频参考点开后全屏播放', 'T17');
  await member.click('#mediaClose');

  const taskTitle = `根据参考图生成三视图预览-${suffix}`;
  await member.setInputFiles('#chatFileInput', referencePath);
  await member.waitForSelector('.pending-file');
  await member.fill('#composerInput', `@小模 ${taskTitle}`);
  await member.click('#composerSend');
  await member.waitForSelector('.task-card', { timeout: 8000 });
  await sleep(700);
  await shot(member, '05-task-running', '图片作为参考随任务下发，Agent 开始执行', 'T5/T17');

  await waitUntil(async () => {
    const tasks = await callApi(adminLogin.cookie, '/api/tasks');
    return (tasks.data.tasks || []).some((task) => task.title === taskTitle && task.status === 'review');
  }, 20000);
  const task = (await callApi(adminLogin.cookie, '/api/tasks')).data.tasks.find((item) => item.title === taskTitle);
  const taskCard = member.locator('.task-card').filter({ hasText: taskTitle }).last();
  await taskCard.locator('.task-card-title').click();
  await member.waitForSelector('#drawerBody .artifact-row', { timeout: 8000 });
  await shot(member, '06-task-review', '任务进入待验收：成果列表、预览与日志', 'T6');
  await member.click('[data-task-action="complete"]');
  await waitUntil(async () => {
    const result = await callApi(adminLogin.cookie, `/api/tasks/${task.id}`);
    return result.data.task.status === 'done';
  }, 10000);
  await shot(member, '07-task-done', '成员验收通过，任务完成', 'T6');

  await admin.click('.nav-item[data-view="board"]');
  await admin.waitForTimeout(450);
  await shot(admin, '08-board', '看板：待验收任务进入已完成列', 'T7');

  const humanTitle = `人工任务：确认分镜清单-${suffix}`;
  const human = await callApi(adminLogin.cookie, '/api/tasks', 'POST', {
    title: humanTitle,
    description: '分配给独立用户 B 的人工验收任务',
    roomId: 'room_general',
    assigneeType: 'human',
    assigneeId: memberB.id,
  });
  const memberBContext = await browser.newContext({ viewport });
  const memberBPage = await memberBContext.newPage();
  await memberBPage.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await memberBPage.fill('#loginUser', memberB.username);
  await memberBPage.fill('#loginPass', memberB.password);
  await memberBPage.click('#loginBtn');
  await memberBPage.waitForSelector('#app:not([hidden])');
  await memberBPage.click('.nav-item[data-view="tasks"]');
  await memberBPage.waitForTimeout(350);
  await memberBPage.locator('.task-row').filter({ hasText: humanTitle }).click();
  await memberBPage.waitForSelector('#taskDrawer:not([hidden])');
  await shot(memberBPage, '09-human-task', '人工任务分配给独立成员 B，可由人完成', 'T8');
  await memberBPage.click('[data-task-action="complete"]');
  await waitUntil(async () => {
    const result = await callApi(adminLogin.cookie, `/api/tasks/${human.data.task.id}`);
    return result.data.task.status === 'done';
  }, 10000);

  await admin.click('.nav-item[data-view="nodes"]');
  await admin.waitForTimeout(400);
  await shot(admin, '10-nodes', '工作站与数字人：在线状态、能力标签、当前任务', 'T11');
  await callApi(adminLogin.cookie, '/api/nodes/node-sim-3d', 'PATCH', {
    digitalHuman: { name: '小模·验收', avatar: '模', color: '#7ee787', persona: '3D 建模与渲染助手' },
  });
  await admin.reload({ waitUntil: 'networkidle' });
  await admin.waitForSelector('#app:not([hidden])');
  await admin.click('.nav-item[data-view="nodes"]');
  await admin.waitForTimeout(400);
  await shot(admin, '11-nodes-edited', '管理员编辑数字人后，工作站页实时同步', 'T11');

  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const mobile = await mobileContext.newPage();
  await mobile.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await mobile.fill('#loginUser', 'admin');
  await mobile.fill('#loginPass', ADMIN_PASSWORD);
  await mobile.click('#loginBtn');
  await mobile.waitForSelector('#app:not([hidden])');
  await shot(mobile, '12-mobile', '390px 手机视口：聊天、任务卡片、底部输入', 'T12');

  const legacyContext = await browser.newContext({ viewport });
  const legacyPage = await legacyContext.newPage();
  await legacyPage.goto(`${LEGACY}/`, { waitUntil: 'networkidle' });
  await shot(legacyPage, '13-legacy', '旧项目「曜阳远控」仍保留为异常兜底', 'T13');

  const emailOutput = execFileSync(
    PY,
    [path.join(ROOT, 'mail', 'send_reply.py'), '--dry-run', '--subject', '回复：视觉验收', '--body', 'dry-run'],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 }
  );
  fs.writeFileSync(path.join(EVIDENCE, 'email-dryrun.txt'), emailOutput, 'utf8');

  const adminVideo = admin.video();
  const memberVideo = member.video();
  await adminContext.close();
  await memberContext.close();
  await memberBContext.close();
  await mobileContext.close();
  await legacyContext.close();
  const adminVideoPath = await adminVideo.path();
  const memberVideoPath = await memberVideo.path();
  fs.copyFileSync(adminVideoPath, path.join(EVIDENCE, 'admin-view.webm'));
  fs.copyFileSync(memberVideoPath, path.join(EVIDENCE, 'member-view.webm'));
  await browser.close();

  let video = '';
  try {
    video = path.join(EVIDENCE, 'showcase.mp4');
    execFileSync(
      FFMPEG,
      [
        '-y',
        '-i', path.join(EVIDENCE, 'admin-view.webm'),
        '-i', path.join(EVIDENCE, 'member-view.webm'),
        '-filter_complex',
        '[0:v]scale=960:-2[a];[1:v]scale=960:-2[b];[a][b]hstack=inputs=2[v]',
        '-map', '[v]',
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '23',
        '-pix_fmt', 'yuv420p',
        video,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 120000 }
    );
  } catch (err) {
    video = '';
    console.log('ffmpeg 合并失败，保留 webm:', err.message);
  }

  const runs = [];
  for (let run = 1; run <= 10; run += 1) {
    const boardShot = path.join(__dirname, 'runs', `run-${run}`, 'board.png');
    const memberShot = path.join(__dirname, 'runs', `run-${run}`, 'member-task.png');
    if (!fs.existsSync(boardShot) || !fs.existsSync(memberShot)) continue;
    fs.mkdirSync(path.join(EVIDENCE, 'runs'), { recursive: true });
    fs.copyFileSync(boardShot, path.join(EVIDENCE, 'runs', `run-${run}-board.png`));
    fs.copyFileSync(memberShot, path.join(EVIDENCE, 'runs', `run-${run}-member.png`));
    runs.push({
      run,
      board: `evidence/runs/run-${run}-board.png`,
      member: `evidence/runs/run-${run}-member.png`,
    });
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    video: video ? 'evidence/showcase.mp4' : '',
    webm: ['evidence/admin-view.webm', 'evidence/member-view.webm'],
    poster: 'evidence/06-task-review.png',
    screenshots,
    runs,
    emailDryRun: 'evidence/email-dryrun.txt',
  };
  fs.writeFileSync(path.join(EVIDENCE, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log('视觉证据已生成：', path.join(EVIDENCE, 'manifest.json'));
  console.log('视频：', video || 'webm only');

  for (const child of [agent, platform, legacy]) {
    try {
      child.kill();
    } catch (_) {}
  }
  await sleep(500);
}

main().catch((err) => {
  console.error('VISUAL_FAILED', err);
  process.exit(1);
});
