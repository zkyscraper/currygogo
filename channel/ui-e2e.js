'use strict';

/* 本机回放：打开渠道页 → 发 /status → 等机房端回复 → 截图。 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('F:/周少聪/苦力怕工厂/远控/远控/node_modules/playwright-core');

const URL = process.argv[2] || 'http://127.0.0.1:8791/';
const TOKEN = process.argv[3] || 'test-token-123';
const OUT = process.argv[4] || path.join(__dirname, '..', '.shots', 'channel-e2e.png');

(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1120, height: 860 }, deviceScaleFactor: 2 });
  await page.addInitScript((value) => localStorage.setItem('creeper-channel-token', value), TOKEN);
  await page.goto(URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(800);

  await page.fill('#input', '/status');
  await page.click('#send');

  const started = Date.now();
  await page.waitForFunction(() => document.querySelectorAll('.msg.machine').length >= 1, { timeout: 20000 });
  const elapsed = Date.now() - started;

  await page.waitForTimeout(1200);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await page.screenshot({ path: OUT, fullPage: false });
  const texts = await page.$$eval('.msg', (nodes) =>
    nodes.map((node) => ({ side: node.className, text: node.querySelector('.bubble').textContent.slice(0, 200) }))
  );
  console.log('ROUND_TRIP_MS', elapsed);
  console.log('MESSAGES', JSON.stringify(texts, null, 2));
  console.log('SHOT', OUT);
  await browser.close();
})().catch((err) => {
  console.error('FAILED', err.message);
  process.exit(1);
});
