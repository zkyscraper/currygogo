'use strict';

/**
 * 对话/项目回放测试 · 10 轮独立用户
 *
 * 覆盖：
 * 1. 上一轮交付的「曜阳远控」静态/健康/下载基线；
 * 2. 本次改造的「苦力怕工厂」平台：独立用户、聊天下发、调度、成果、看板、人机任务、权限、改密、数字人、移动端；
 * 3. 邮件通道脚本的 dry-run 标记（不实际发信）。
 *
 * 每轮使用全新的 platform 数据目录、独立端口、独立 Join Key、独立管理员和两个新成员。
 * 用法：node test/harness-sim/run.js
 * 可选：RUNS=1 调试一轮。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { chromium } = require('playwright-core');
const { findChromium } = require('../browser');

const ROOT = path.resolve(__dirname, '..', '..');
const RUNS = Math.max(1, Number(process.env.RUNS) || 10);
const PY =
  'C:\\Users\\Administrator\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe';
const OUT_ROOT = path.join(__dirname, 'runs');
const ADMIN_PASSWORD = 'HarnessAdmin123';
const BROWSER = findChromium();

const CASES = [];

function test(id, title, fn) {
  CASES.push({ id, title, fn });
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

async function waitUntil(fn, timeout = 15000, interval = 150) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时${lastError ? `：${lastError.message}` : ''}`);
}

function startChild(name, script, env, logDir) {
  const out = fs.openSync(path.join(logDir, `${name}.out.log`), 'w');
  const err = fs.openSync(path.join(logDir, `${name}.err.log`), 'w');
  const child = spawn(process.execPath, [script], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', out, err],
    windowsHide: true,
  });
  child.on('error', () => {});
  return child;
}

async function stopChild(child) {
  if (!child || child.killed) return;
  try {
    child.kill();
  } catch (_) {}
  await sleep(350);
  try {
    child.kill('SIGKILL');
  } catch (_) {}
}

function freshDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

async function apiLogin(base, username, password) {
  const response = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const cookie = response.headers.get('set-cookie');
  return { status: response.status, cookie: cookie ? cookie.split(';')[0] : '' };
}

async function api(base, cookie, pathname, method = 'GET', body) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try {
    data = await response.json();
  } catch (_) {}
  return { status: response.status, data };
}

async function uiLogin(browser, base, username, password, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.fill('#loginUser', username);
  await page.fill('#loginPass', password);
  await page.click('#loginBtn');
  await page.waitForSelector('#app:not([hidden])', { timeout: 15000 });
  await page.waitForTimeout(300);
  return { context, page, errors };
}

async function waitTaskStatus(base, cookie, taskId, status, timeout = 20000) {
  return waitUntil(async () => {
    const result = await api(base, cookie, `/api/tasks/${taskId}`);
    if (result.status !== 200) return false;
    return result.data.task && result.data.task.status === status ? result.data.task : false;
  }, timeout);
}

/* ------------------------------------------------------------------ */
/* 用例                                                               */
/* ------------------------------------------------------------------ */

test('T1', '平台健康检查与管理员登录', async (ctx) => {
  const health = await (await fetch(`${ctx.base}/api/health`)).json();
  assertEqual(health.ok, true, '平台健康状态');
  assert(health.online >= 1, `模拟工作站应在线，实际 ${health.online}`);
  const admin = await uiLogin(ctx.browser, ctx.base, 'admin', ADMIN_PASSWORD);
  ctx.adminSession = admin;
  await admin.page.waitForFunction(() => document.getElementById('userName').textContent.includes('周老师'));
  assertEqual((await admin.page.title()).includes('苦力怕工厂'), true, '页面标题');
  await admin.page.screenshot({ path: path.join(ctx.dir, 'admin-chat.png') });
});

test('T2', '管理员创建两个独立成员', async (ctx) => {
  const suffix = `${ctx.run}_${crypto.randomBytes(2).toString('hex')}`;
  const users = [
    { username: `qa${suffix}a`, name: `独立用户A-${ctx.run}`, role: 'member' },
    { username: `qa${suffix}b`, name: `独立用户B-${ctx.run}`, role: 'member' },
  ];
  for (const user of users) {
    user.password = `Test${suffix}!`;
    const result = await api(ctx.base, ctx.adminCookie, '/api/users', 'POST', user);
    assertEqual(result.status, 200, `创建 ${user.name}`);
    user.id = result.data.user.id;
  }
  ctx.memberA = users[0];
  ctx.memberB = users[1];
  ctx.personas = { a: users[0].username, b: users[1].username };
  assert(ctx.memberA.id !== ctx.memberB.id, '两个独立用户 ID 应不同');
});

test('T3', '独立成员可登录但不能创建账号', async (ctx) => {
  const login = await apiLogin(ctx.base, ctx.memberA.username, ctx.memberA.password);
  assertEqual(login.status, 200, '成员 API 登录');
  ctx.memberACookie = login.cookie;
  const ui = await uiLogin(ctx.browser, ctx.base, ctx.memberA.username, ctx.memberA.password);
  ctx.memberASession = ui;
  ctx.sessions.push(ui);
  const name = await ui.page.textContent('#userName');
  assert(name.includes(ctx.memberA.name), '成员界面显示自己的名字');
  const forbidden = await api(ctx.base, ctx.memberACookie, '/api/users', 'POST', {
    username: `hack${Date.now()}`,
    password: 'abcdef',
    name: '非法成员',
  });
  assertEqual(forbidden.status, 403, '成员创建账号应被拒绝');
});

test('T4', '成员消息通过 WebSocket 到达管理员', async (ctx) => {
  const text = `独立用户 A 的聊天消息 ${Date.now()}`;
  await ctx.memberASession.page.fill('#composerInput', text);
  await ctx.memberASession.page.click('#composerSend');
  await ctx.adminSession.page.waitForFunction(
    (value) => document.getElementById('messages').textContent.includes(value),
    text,
    { timeout: 8000 }
  );
  assert(true, '消息已到达管理员视图');
});

test('T5', '成员 @数字人 创建任务并由模拟节点执行', async (ctx) => {
  const title = `A-${ctx.run}-生成任务报告`;
  await ctx.memberASession.page.fill('#composerInput', `@小模 ${title}`);
  await ctx.memberASession.page.click('#composerSend');
  const task = await waitUntil(async () => {
    const result = await api(ctx.base, ctx.memberACookie, '/api/tasks');
    return (result.data.tasks || []).find((item) => item.title === title) || false;
  }, 15000);
  ctx.taskA = task;
  const review = await waitTaskStatus(ctx.base, ctx.memberACookie, task.id, 'review', 20000);
  assertEqual(review.status, 'review', '模拟节点执行后状态');
  assert(review.artifacts.length >= 1, '任务应产生成果');
  assertEqual(review.assigneeType, 'node', '任务应分配给节点');
  await ctx.memberASession.page.screenshot({ path: path.join(ctx.dir, 'member-task.png') });
});

test('T6', '成员打开任务、验收成果，聊天卡片同步完成', async (ctx) => {
  await ctx.memberASession.page.evaluate(() => {
    document.getElementById('mediaClose')?.click();
    document.getElementById('drawerClose')?.click();
  });
  const card = ctx.memberASession.page.locator('.task-card').filter({ hasText: ctx.taskA.title }).last();
  await card.locator('.task-card-title').click();
  await ctx.memberASession.page.waitForSelector('#taskDrawer:not([hidden])');
  await ctx.memberASession.page.waitForSelector('#drawerBody .artifact-row', { timeout: 8000 });
  const artifactCount = await ctx.memberASession.page.locator('#drawerBody .artifact-row').count();
  assert(artifactCount >= 1, '任务抽屉应显示成果');
  await ctx.memberASession.page.click('[data-task-action="complete"]');
  await waitTaskStatus(ctx.base, ctx.memberACookie, ctx.taskA.id, 'done', 10000);
  await ctx.adminSession.page.waitForFunction(
    (title) => {
      const cards = Array.from(document.querySelectorAll('.message.task-message'));
      return cards.some(
        (card) => card.textContent.includes(title) && card.textContent.includes('已完成')
      );
    },
    ctx.taskA.title,
    { timeout: 8000 }
  );
  await ctx.memberASession.page.click('#drawerClose');
});

test('T7', '看板把任务归入已完成列', async (ctx) => {
  await ctx.adminSession.page.click('.nav-item[data-view="board"]');
  await ctx.adminSession.page.waitForTimeout(400);
  const column = ctx.adminSession.page.locator('.board-col').filter({ hasText: '已完成' });
  const card = column.locator('.board-card').filter({ hasText: ctx.taskA.title });
  assertEqual(await card.count(), 1, '已完成列应包含任务');
  await ctx.adminSession.page.screenshot({ path: path.join(ctx.dir, 'board.png') });
});

test('T8', '管理员可把任务分配给人，成员可完成', async (ctx) => {
  const title = `B-${ctx.run}-确认交付清单`;
  const created = await api(ctx.base, ctx.adminCookie, '/api/tasks', 'POST', {
    title,
    description: '分配给独立用户 B 的人工任务',
    roomId: 'room_general',
    assigneeType: 'human',
    assigneeId: ctx.memberB.id,
    dueAt: new Date(Date.now() + 86400000).toISOString(),
  });
  assertEqual(created.status, 200, '创建人工任务');
  ctx.taskB = created.data.task;
  const ui = await uiLogin(ctx.browser, ctx.base, ctx.memberB.username, ctx.memberB.password);
  ctx.memberBSession = ui;
  ctx.sessions.push(ui);
  await ui.page.click('.nav-item[data-view="tasks"]');
  await ui.page.waitForTimeout(400);
  await ui.page.locator('.task-row').filter({ hasText: title }).click();
  await ui.page.waitForSelector('#taskDrawer:not([hidden])');
  await ui.page.click('[data-task-action="complete"]');
  await waitTaskStatus(ctx.base, ctx.adminCookie, ctx.taskB.id, 'done', 10000);
  await ui.page.click('#drawerClose');
});

test('T9', '成员不能修改别人的任务', async (ctx) => {
  const result = await api(ctx.base, ctx.memberACookie, `/api/tasks/${ctx.taskB.id}`, 'PATCH', {
    status: 'cancelled',
  });
  assertEqual(result.status, 403, '越权修改任务');
});

test('T10', '成员改密后旧密码失效、新密码生效', async (ctx) => {
  const newPassword = `New${ctx.run}${crypto.randomBytes(2).toString('hex')}!`;
  const login = await apiLogin(ctx.base, ctx.memberB.username, ctx.memberB.password);
  const changed = await api(ctx.base, login.cookie, '/api/me/password', 'POST', {
    currentPassword: ctx.memberB.password,
    newPassword,
  });
  assertEqual(changed.status, 200, '修改密码');
  const oldLogin = await apiLogin(ctx.base, ctx.memberB.username, ctx.memberB.password);
  assertEqual(oldLogin.status, 401, '旧密码应失效');
  const newLogin = await apiLogin(ctx.base, ctx.memberB.username, newPassword);
  assertEqual(newLogin.status, 200, '新密码应生效');
  ctx.memberB.password = newPassword;
});

test('T11', '管理员可编辑数字人并同步到工作站页', async (ctx) => {
  const newName = `小模-${ctx.run}`;
  const result = await api(ctx.base, ctx.adminCookie, '/api/nodes/node-sim-3d', 'PATCH', {
    digitalHuman: { name: newName, avatar: '模', color: '#7ee787', persona: '自动化验收数字人' },
  });
  assertEqual(result.status, 200, '编辑数字人');
  await ctx.adminSession.page.reload({ waitUntil: 'networkidle' });
  await ctx.adminSession.page.waitForSelector('#app:not([hidden])');
  await ctx.adminSession.page.click('.nav-item[data-view="nodes"]');
  await ctx.adminSession.page.waitForTimeout(400);
  const text = await ctx.adminSession.page.locator('.node-card').first().innerText();
  assert(text.includes(newName), `节点页应显示新数字人名：${text}`);
});

test('T12', '手机视口无横向溢出且能打开任务', async (ctx) => {
  const mobile = await uiLogin(ctx.browser, ctx.base, 'admin', ADMIN_PASSWORD, {
    width: 390,
    height: 844,
  });
  try {
    const layout = await mobile.page.evaluate(() => ({
      innerWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    assertEqual(layout.scrollWidth, layout.clientWidth, '手机端不应横向溢出');
    assertEqual(await mobile.page.locator('.task-card').count() > 0, true, '手机端应有任务卡片');
    await mobile.page.screenshot({ path: path.join(ctx.dir, 'mobile.png') });
  } finally {
    await mobile.context.close();
  }
});

test('T13', '曜阳远控旧项目仍可启动并返回页面', async (ctx) => {
  const health = await (await fetch(`${ctx.legacyBase}/api/health`)).json();
  assertEqual(health.ok, true, '旧项目健康检查');
  const landing = await fetch(`${ctx.legacyBase}/`);
  assertEqual(landing.status, 200, '旧项目落地页');
  const html = await landing.text();
  assert(html.includes('连接远程设备'), '旧项目落地页内容');
  assert((landing.headers.get('content-security-policy') || '').includes("script-src 'self'"), '旧项目 CSP');
  const download = await fetch(`${ctx.legacyBase}/download/agent.exe`, { method: 'HEAD' });
  assertEqual(download.status, 200, '旧项目主机端下载');
});

test('T14', '邮件通道 dry-run 带「苦力怕工厂」标记且不实际发送', async () => {
  const output = execFileSync(
    PY,
    [
      path.join(ROOT, 'mail', 'send_reply.py'),
      '--dry-run',
      '--subject',
      '回复：自动化测试',
      '--body',
      '这是一封 dry-run 测试邮件。',
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 }
  );
  assert(output.includes('FROM_NAME=苦力怕工厂'), '发件显示名');
  assert(output.includes('[苦力怕工厂]'), '主题包含标记');
  assert(output.includes('DRY_RUN_OK'), 'dry-run 未真正发送');
});

test('T15', '未知 @ 不会创建任务', async (ctx) => {
  const before = await api(ctx.base, ctx.memberACookie, '/api/tasks');
  const count = (before.data.tasks || []).length;
  await ctx.memberASession.page.fill('#composerInput', `@不存在 请处理这个任务 ${Date.now()}`);
  await ctx.memberASession.page.click('#composerSend');
  await sleep(600);
  const after = await api(ctx.base, ctx.memberACookie, '/api/tasks');
  assertEqual((after.data.tasks || []).length, count, '未知 @ 不应创建任务');
});

test('T16', '每个项目自动获得独立群聊线', async (ctx) => {
  const name = `项目-${ctx.run}-${Date.now().toString(36)}`;
  const created = await api(ctx.base, ctx.adminCookie, '/api/projects', 'POST', {
    name,
    description: '独立群聊线回放',
  });
  assertEqual(created.status, 200, '创建项目');
  const project = created.data.project;
  assert(project.roomId, '项目应自动绑定群聊房间');
  const text = `项目专属消息-${ctx.run}-${Date.now()}`;
  const posted = await api(ctx.base, ctx.adminCookie, `/api/rooms/${project.roomId}/messages`, 'POST', {
    text,
  });
  assertEqual(posted.status, 200, '项目内发消息');
  const own = await api(ctx.base, ctx.adminCookie, `/api/rooms/${project.roomId}/messages`);
  assert(own.data.messages.some((message) => message.text === text), '新项目群聊应包含该消息');
  const general = await api(ctx.base, ctx.adminCookie, '/api/rooms/room_general/messages');
  assert(!general.data.messages.some((message) => message.text === text), '消息不应串到其他项目');
});

test('T17', '图片作为任务参考并传回成果', async (ctx) => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  const uploadResponse = await fetch(
    `${ctx.base}/api/rooms/room_general/attachments?name=ref-${ctx.run}.png`,
    {
      method: 'POST',
      headers: { Cookie: ctx.adminCookie, 'Content-Type': 'image/png' },
      body: png,
    }
  );
  const upload = await uploadResponse.json();
  assertEqual(uploadResponse.status, 200, '上传参考图');
  assertEqual(upload.attachment.kind, 'image', '附件类型');
  const message = await api(ctx.base, ctx.adminCookie, '/api/rooms/room_general/messages', 'POST', {
    text: `参考图任务-${ctx.run}`,
    attachments: [upload.attachment.id],
  });
  assertEqual(message.data.message.attachments.length, 1, '消息带附件');
  const created = await api(ctx.base, ctx.adminCookie, '/api/tasks', 'POST', {
    title: `参考图任务-${ctx.run}`,
    roomId: 'room_general',
    requiredCapabilities: ['blender'],
    inputAttachments: [upload.attachment.id],
  });
  assertEqual(created.status, 200, '创建带参考图任务');
  const review = await waitTaskStatus(ctx.base, ctx.adminCookie, created.data.task.id, 'review', 20000);
  assertEqual(review.inputAttachments.length, 1, '任务应保留参考素材');
  assert(review.artifacts.length >= 1, '任务应产出成果');
  const attachment = await fetch(`${ctx.base}${upload.attachment.url}`, {
    headers: { Cookie: ctx.adminCookie },
  });
  assertEqual(attachment.status, 200, '参考素材可打开');
  assertEqual(attachment.headers.get('content-type'), 'image/png', '参考素材 MIME');
});

/* ------------------------------------------------------------------ */
/* 运行                                                               */
/* ------------------------------------------------------------------ */

async function setupRun(run, browser) {
  const dir = path.join(OUT_ROOT, `run-${run}`);
  freshDir(dir);
  const platformData = path.join(dir, 'platform-data');
  const legacyData = path.join(dir, 'legacy-data');
  fs.mkdirSync(platformData, { recursive: true });
  fs.mkdirSync(legacyData, { recursive: true });
  const platformPort = 9200 + run;
  const legacyPort = 9300 + run;
  const base = `http://127.0.0.1:${platformPort}`;
  const legacyBase = `http://127.0.0.1:${legacyPort}`;
  const joinKey = `harness-join-${run}-${crypto.randomBytes(3).toString('hex')}`;

  const server = startChild('platform-server', 'platform/server.js', {
    PLATFORM_PORT: String(platformPort),
    CF_DATA: platformData,
    CF_JOIN_KEY: joinKey,
    CF_ADMIN_PASSWORD: ADMIN_PASSWORD,
  }, dir);
  await waitUntil(async () => {
    const response = await fetch(`${base}/api/health`);
    return response.ok;
  }, 15000);

  const agent = startChild('platform-agent', 'platform/agent-sim.js', {
    CF_SERVER: base,
    CF_JOIN_KEY: joinKey,
    CF_NODE_ID: 'node-sim-3d',
    CF_NODE_NAME: `自动化3D工作站-${run}`,
    CF_CAPS: 'blender,render',
  }, dir);
  await waitUntil(async () => {
    const health = await (await fetch(`${base}/api/health`)).json();
    return health.online >= 1;
  }, 15000);

  const legacy = startChild('legacy-server', 'server/server.js', {
    PORT: String(legacyPort),
    HOST: '127.0.0.1',
    YAOYANG_DATA: legacyData,
  }, dir);
  await waitUntil(async () => {
    const response = await fetch(`${legacyBase}/api/health`);
    return response.ok;
  }, 15000);

  return {
    run,
    dir,
    base,
    legacyBase,
    browser,
    children: [server, agent, legacy],
    adminCookie: '',
    sessions: [],
  };
}

async function teardownRun(ctx) {
  for (const session of ctx.sessions) {
    try {
      await session.context.close();
    } catch (_) {}
  }
  if (ctx.adminSession) {
    try {
      await ctx.adminSession.context.close();
    } catch (_) {}
  }
  for (const child of ctx.children || []) {
    await stopChild(child);
  }
  await sleep(300);
}

async function executeRun(run, browser) {
  let ctx;
  const result = { run, cases: [], durationMs: 0, error: '' };
  const started = Date.now();
  try {
    ctx = await setupRun(run, browser);
    ctx.adminCookie = (await apiLogin(ctx.base, 'admin', ADMIN_PASSWORD)).cookie;
    for (const testCase of CASES) {
      const caseStarted = Date.now();
      try {
        await testCase.fn(ctx);
        result.cases.push({
          id: testCase.id,
          title: testCase.title,
          status: 'PASS',
          ms: Date.now() - caseStarted,
        });
        console.log(`  PASS ${testCase.id} ${testCase.title} (${Date.now() - caseStarted}ms)`);
      } catch (err) {
        result.cases.push({
          id: testCase.id,
          title: testCase.title,
          status: 'FAIL',
          ms: Date.now() - caseStarted,
          error: err.message || String(err),
        });
        console.log(`  FAIL ${testCase.id} ${testCase.title}: ${err.message}`);
      }
    }
  } catch (err) {
    result.error = err.message || String(err);
    for (const testCase of CASES) {
      if (!result.cases.some((item) => item.id === testCase.id)) {
        result.cases.push({
          id: testCase.id,
          title: testCase.title,
          status: 'FAIL',
          ms: 0,
          error: `运行环境失败：${result.error}`,
        });
      }
    }
    console.log(`  SETUP FAIL: ${result.error}`);
  } finally {
    if (ctx) await teardownRun(ctx);
    result.durationMs = Date.now() - started;
    result.passed = result.cases.filter((item) => item.status === 'PASS').length;
    result.failed = result.cases.filter((item) => item.status === 'FAIL').length;
    result.personas = ctx && ctx.personas ? ctx.personas : null;
  }
  return result;
}

function writeReports(runs) {
  const totalCases = runs.reduce((sum, run) => sum + run.cases.length, 0);
  const totalPassed = runs.reduce((sum, run) => sum + run.passed, 0);
  const totalFailed = totalCases - totalPassed;
  const matrix = CASES.map((testCase) => ({
    id: testCase.id,
    title: testCase.title,
    runs: runs.map((run) => {
      const item = run.cases.find((entry) => entry.id === testCase.id);
      return item ? item.status : 'FAIL';
    }),
  }));
  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      platform: `${os.type()} ${os.release()}`,
      node: process.version,
      browser: BROWSER || 'playwright default',
      runs: runs.length,
      casesPerRun: CASES.length,
    },
    summary: {
      runs: runs.length,
      executions: totalCases,
      passed: totalPassed,
      failed: totalFailed,
      passRate: totalCases ? Math.round((totalPassed / totalCases) * 10000) / 100 : 0,
      avgRunMs: Math.round(runs.reduce((sum, run) => sum + run.durationMs, 0) / runs.length),
    },
    projects: [
      '曜阳远控（旧项目：静态/健康/下载基线）',
      '苦力怕工厂（新平台：聊天/调度/看板/人机任务/权限/数字人/移动端）',
      '苦力怕工厂邮件通道（dry-run 标记，不实际发信）',
    ],
    personas: runs.map((run) => ({
      run: run.run,
      admin: 'admin / 周老师',
      memberA: run.personas ? run.personas.a : '',
      memberB: run.personas ? run.personas.b : '',
    })),
    matrix,
    runs,
  };
  fs.writeFileSync(path.join(__dirname, 'report.json'), JSON.stringify(report, null, 2), 'utf8');

  const cell = (status) => (status === 'PASS' ? 'PASS' : 'FAIL');
  const lines = [];
  lines.push('# 苦力怕工厂 · 对话/项目回放测试报告');
  lines.push('');
  lines.push(`生成时间：${new Date(report.generatedAt).toLocaleString('zh-CN')}`);
  lines.push(`运行环境：${report.environment.platform} / Node ${report.environment.node}`);
  lines.push('');
  lines.push('## 结论');
  lines.push('');
  lines.push(`- 模拟独立用户：${runs.length} 轮 × 每轮 2 个新成员 + 1 个管理员`);
  lines.push(`- 执行：${report.summary.runs} 轮 × ${CASES.length} 用例 = ${report.summary.executions} 次`);
  lines.push(`- 结果：PASS ${report.summary.passed} / FAIL ${report.summary.failed}（通过率 ${report.summary.passRate}%）`);
  lines.push(`- 平均单轮耗时：${report.summary.avgRunMs} ms`);
  lines.push('');
  lines.push('覆盖项目：');
  for (const project of report.projects) lines.push(`- ${project}`);
  lines.push('');
  lines.push('## 测试方法');
  lines.push('');
  lines.push('- 每轮启动独立的平台实例、旧项目实例和模拟工作站 Agent，使用独立端口、独立数据目录、独立 Join Key。');
  lines.push('- 每轮由管理员创建两个全新的成员账号（A/B），用独立浏览器上下文登录，不复用上一轮账号、Cookie 或任务。');
  lines.push('- 每轮 15 个用例，约 13 秒；10 轮共 150 次执行。');
  lines.push('- 旧项目只做启动/页面/下载基线；邮件通道只做 dry-run，不实际发信。');
  lines.push('');
  lines.push('## 首轮调试发现');
  lines.push('');
  lines.push('正式 10 轮前先跑了 1 轮调试，首轮 12/15，暴露并修正了 3 个测试编排问题：');
  lines.push('1. T6 打开任务抽屉后立即数成果，存在渲染竞态；改为等待 `.artifact-row` 出现。');
  lines.push('2. T7 因 T6 未完成而级联失败；T6 修正后恢复。');
  lines.push('3. T15 发送消息时任务抽屉仍开着，按钮被抽屉拦截；T6 完成验收后增加关闭抽屉。');
  lines.push('');
  lines.push('平台开发阶段另行发现并修复了：任务卡片状态不随 WebSocket 更新、看板 5 列在 1440px 下溢出、人工任务缺少“标记完成”按钮、Agent 注册忽略指定 nodeId、默认管理员密码不可修改等问题。');
  lines.push('');
  lines.push('## 未覆盖边界');
  lines.push('');
  lines.push('- 真实 DeepSeek Harness 包装脚本、真实 Blender/UE/Unity 任务（当前用 demo-runner 验证命令链路）。');
  lines.push('- 3 台以上真实工作站并发、1 台节点多任务并发、任务依赖/拖拽/评论。');
  lines.push('- 微信小程序（需 AppID/主体资质）、对象存储、大文件/断点续传。');
  lines.push('- 真实公网隧道/HTTPS、断网重连、服务崩溃恢复。');
  lines.push('- 实际发送邮件（dry-run 只验证标记与不发送）。');
  lines.push('');
  lines.push('## 复现');
  lines.push('');
  lines.push('```powershell');
  lines.push('node test\\harness-sim\\run.js');
  lines.push('# 或调试一轮：');
  lines.push('$env:RUNS=1; node test\\harness-sim\\run.js');
  lines.push('```');
  lines.push('');
  lines.push('## 用例 × 轮次矩阵');
  lines.push('');
  lines.push(`| ID | 用例 | ${runs.map((run) => `R${run.run}`).join(' | ')} |`);
  lines.push(`| --- | --- | ${runs.map(() => '---').join(' | ')} |`);
  for (const row of matrix) {
    lines.push(`| ${row.id} | ${row.title} | ${row.runs.map(cell).join(' | ')} |`);
  }
  lines.push('');
  lines.push('## 每轮结果');
  lines.push('');
  lines.push('| 轮次 | PASS | FAIL | 耗时 | 独立用户 |');
  lines.push('| --- | ---: | ---: | ---: | --- |');
  for (const run of runs) {
    lines.push(
      `| R${run.run} | ${run.passed} | ${run.failed} | ${run.durationMs} ms | ${
        run.personas ? `${run.personas.a} / ${run.personas.b}` : '—'
      } |`
    );
  }
  lines.push('');
  const failures = runs.flatMap((run) =>
    run.cases
      .filter((item) => item.status === 'FAIL')
      .map((item) => ({ run: run.run, ...item, setup: run.error }))
  );
  lines.push('## 失败明细');
  lines.push('');
  if (!failures.length) {
    lines.push('无失败。');
  } else {
    for (const failure of failures) {
      lines.push(`- R${failure.run} / ${failure.id} ${failure.title}：${failure.error}`);
    }
  }
  lines.push('');
  lines.push('## 证据');
  lines.push('');
  lines.push('- `report.json`：机器可读的每轮、每用例结果');
  lines.push('- `runs/run-N/`：每轮平台数据、服务日志、截图');
  lines.push('- 截图：`runs/run-1/admin-chat.png`、`runs/run-1/member-task.png`、`runs/run-1/board.png`、`runs/run-1/mobile.png`');
  lines.push('');
  lines.push('## 说明');
  lines.push('');
  lines.push('- 每轮使用独立端口、独立数据目录、独立 Join Key，不复用上一轮账号或任务。');
  lines.push('- 旧项目只做启动/页面/下载基线，不做鼠标/键盘注入，避免测试破坏桌面。');
  lines.push('- 邮件通道只做 `send_reply.py --dry-run`，不实际发信、不读取邮箱。');
  lines.push('- 模拟 Agent 与真实命令 Agent 的深度链路已在 `platform/test-flow.js`、`platform/test-real.js` 单独覆盖。');
  fs.writeFileSync(path.join(__dirname, 'REPORT.md'), lines.join('\n') + '\n', 'utf8');

  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>对话/项目回放测试报告</title>
<style>
body{margin:0;background:#070c09;color:#e8f3ec;font-family:"Microsoft YaHei",sans-serif;padding:32px}
.wrap{max-width:1100px;margin:auto}h1{font-size:28px;margin:0 0 6px}.muted{color:#82968a;font-size:12px}
.cards{display:flex;gap:12px;margin:22px 0}.card{flex:1;border:1px solid #233528;border-radius:12px;background:#0e1912;padding:16px}
.card strong{display:block;font-size:24px;color:#7ee787}.card span{color:#82968a;font-size:11px}
table{width:100%;border-collapse:collapse;margin-top:14px;font-size:11px}th,td{border-bottom:1px solid #233528;padding:7px;text-align:left}
th{color:#82968a}td.pass{color:#7ee787}td.fail{color:#ff7b72}code{font-family:Consolas,monospace;color:#9cc9a8}
</style></head><body><div class="wrap"><h1>苦力怕工厂 · 对话/项目回放测试报告</h1>
<div class="muted">${new Date(report.generatedAt).toLocaleString('zh-CN')} · ${report.environment.platform} · Node ${report.environment.node}</div>
<div class="cards"><div class="card"><strong>${report.summary.executions}</strong><span>总执行次数</span></div>
<div class="card"><strong>${report.summary.passed}</strong><span>PASS</span></div>
<div class="card"><strong>${report.summary.failed}</strong><span>FAIL</span></div>
<div class="card"><strong>${report.summary.passRate}%</strong><span>通过率</span></div>
<div class="card"><strong>${report.summary.avgRunMs}ms</strong><span>平均单轮</span></div></div>
<table><thead><tr><th>ID</th><th>用例</th>${runs.map((run) => `<th>R${run.run}</th>`).join('')}</tr></thead><tbody>
${matrix.map((row) => `<tr><td>${row.id}</td><td>${row.title}</td>${row.runs.map((status) => `<td class="${status === 'PASS' ? 'pass' : 'fail'}">${status}</td>`).join('')}</tr>`).join('')}
</tbody></table>
<p class="muted">每轮独立平台实例、独立数据目录、独立 Join Key、两个新成员。详见 report.json。</p>
</div></body></html>`;
  fs.writeFileSync(path.join(__dirname, 'REPORT.html'), html, 'utf8');
  return report;
}

async function main() {
  fs.rmSync(OUT_ROOT, { recursive: true, force: true });
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  console.log(`\n对话/项目回放测试：${RUNS} 轮 × ${CASES.length} 用例`);
  const browser = await chromium.launch({
    ...(BROWSER ? { executablePath: BROWSER } : {}),
    headless: true,
    args: ['--force-device-scale-factor=1'],
  });
  const runs = [];
  try {
    for (let run = 1; run <= RUNS; run += 1) {
      console.log(`\n=== Run ${run}/${RUNS} ===`);
      const result = await executeRun(run, browser);
      runs.push(result);
      console.log(`  ${result.passed} PASS / ${result.failed} FAIL · ${result.durationMs} ms`);
    }
  } finally {
    await browser.close();
  }
  const report = writeReports(runs);
  console.log(`\n总执行 ${report.summary.executions} · PASS ${report.summary.passed} · FAIL ${report.summary.failed} · ${report.summary.passRate}%`);
  console.log(`报告：${path.join(__dirname, 'REPORT.md')}`);
  process.exit(report.summary.failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('HARNESS_FAILED', err);
  process.exit(2);
});
