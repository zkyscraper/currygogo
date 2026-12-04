'use strict';

/* 线上真实联调：远程用户在渠道页发消息，机房电脑轮询回复。全过程截图。 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('F:/周少聪/苦力怕工厂/远控/远控/node_modules/playwright-core');

const URL = 'https://pm.currygogo.top/channel/';
const TOKEN = fs.readFileSync(path.join(__dirname, '.channel-token'), 'utf8').trim();
const SHOTS = path.join(__dirname, '..', '.shots');

const turns = [
  { text: '机房电脑，在吗？', shot: 'channel-live-01-hello.png' },
  { text: '/status', shot: 'channel-live-02-status.png' },
  { text: '/dir C:\\CreeperFactory\\dsh-bridge\\workspaces', shot: 'channel-live-03-dir.png' },
  { text: '/shot', shot: 'channel-live-04-shot.png', waitImage: true },
  { text: '收到，先这样。晚点我再发指令。', shot: 'channel-live-05-end.png' },
];

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1120, height: 900 }, deviceScaleFactor: 2 });
  await page.addInitScript((value) => localStorage.setItem('creeper-channel-token', value), TOKEN);
  await page.goto(URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1500);

  for (const turn of turns) {
    const before = await page.$$eval('.msg.machine', (nodes) => nodes.length);
    const started = Date.now();
    await page.fill('#input', turn.text);
    await page.click('#send');
    await page.waitForFunction((count) => document.querySelectorAll('.msg.machine').length > count, before, {
      timeout: 45000,
    });
    const elapsed = Date.now() - started;
    if (turn.waitImage) {
      await page.waitForFunction(() => document.querySelectorAll('.msg.machine img').length > 0, { timeout: 15000 });
      await page.waitForTimeout(1200);
    }
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(SHOTS, turn.shot), fullPage: false });
    console.log(`TURN ${JSON.stringify(turn.text)} -> +${elapsed}ms  shot=${turn.shot}`);
  }

  const summary = await page.$$eval('.msg', (nodes) =>
    nodes.slice(-10).map((node) => ({
      side: node.className.includes('user') ? 'user' : 'machine',
      text: (node.querySelector('.bubble').textContent || '').slice(0, 160),
    }))
  );
  console.log('LAST_MESSAGES', JSON.stringify(summary, null, 2));
  await browser.close();
})().catch((err) => {
  console.error('FAILED', err.message);
  process.exit(1);
});
