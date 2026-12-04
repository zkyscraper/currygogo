'use strict';

/* 截图：打开线上渠道页，注入令牌，保存截图。用于验收证据。 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('F:/周少聪/苦力怕工厂/远控/远控/node_modules/playwright-core');

const URL = process.argv[2] || 'https://pm.currygogo.top/channel/';
const OUT = process.argv[3] || path.join(__dirname, '..', '.shots', 'channel.png');
const token = fs.readFileSync(path.join(__dirname, '.channel-token'), 'utf8').trim();

(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1120, height: 860 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  await page.addInitScript((value) => localStorage.setItem('creeper-channel-token', value), token);
  await page.goto(URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1200);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await page.screenshot({ path: OUT, fullPage: false });
  console.log('SHOT', OUT);
  console.log('TITLE', await page.title());
  console.log('ERRORS', JSON.stringify(errors));
  await browser.close();
})().catch((err) => {
  console.error('FAILED', err.message);
  process.exit(1);
});
