'use strict';

/**
 * UI 截图：落地页 + 真实远程会话。
 * 用法：node test/shot.js
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { findChromium } = require('./browser');

const CHROME = findChromium();
const base = process.env.YAOYANG_BASE || 'http://127.0.0.1:8686';
const outDir = path.join(__dirname, '..', 'data', 'shots');

function loadAgentConfig() {
  const file = path.join(process.env.APPDATA, 'YaoyangRemote', 'agent-config.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const agent = loadAgentConfig();
  const browser = await chromium.launch({
    ...(CHROME ? { executablePath: CHROME } : {}),
    headless: true,
    args: ['--force-device-scale-factor=1', '--hide-scrollbars'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push('console: ' + msg.text());
  });

  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(outDir, 'landing-top.png') });
  await page.screenshot({ path: path.join(outDir, 'landing-full.png'), fullPage: true });
  console.log('[ok] landing screenshots');

  await page.fill('#deviceId', agent.DeviceId);
  await page.fill('#password', agent.Password);
  await page.click('#connectSubmit');
  await page.waitForURL('**/session.html', { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('overlay').classList.contains('hidden'), { timeout: 20000 });
  await page.waitForTimeout(1800);
  await page.screenshot({ path: path.join(outDir, 'session.png') });
  console.log('[ok] session screenshot');

  await page.click('#filesBtn');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(outDir, 'session-files.png') });
  console.log('[ok] files panel screenshot');

  await page.click('.panel-tab[data-panel="clipboard"]');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(outDir, 'session-clipboard.png') });
  console.log('[ok] clipboard panel screenshot');

  const info = await page.evaluate(() => ({
    title: document.title,
    device: document.getElementById('deviceName').textContent,
    resolution: document.getElementById('resolutionLabel').textContent,
    fps: document.getElementById('metricFps').textContent,
    latency: document.getElementById('metricLatency').textContent,
    overlayHidden: document.getElementById('overlay').classList.contains('hidden'),
  }));
  console.log('[info]', info);
  console.log('[errors]', errors.length ? errors : 'none');

  await page.evaluate(() => {
    const ws = null;
    document.getElementById('disconnectBtn').click();
    document.getElementById('confirmDisconnect').click();
  });
  await page.waitForTimeout(400);
  await browser.close();
}

main().catch(async (err) => {
  console.error('[fail]', err);
  process.exit(1);
});

