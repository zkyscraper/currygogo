'use strict';

/**
 * 断线恢复测试：连接后强制结束主机端，再重新启动，验证 60 秒宽限期内的自动恢复。
 * 用法：node test/reconnect.js
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright-core');
const { findChromium } = require('./browser');

const base = process.env.YAOYANG_BASE || 'http://127.0.0.1:8686';
const exe = path.join(__dirname, '..', 'agent', 'dist', 'YaoyangAgent.exe');

function ps(command, options = {}) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true,
    ...options,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const cfg = JSON.parse(
    fs.readFileSync(path.join(process.env.APPDATA, 'YaoyangRemote', 'agent-config.json'), 'utf8')
  );
  const executablePath = findChromium();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.goto(base + '/');
  await page.fill('#deviceId', cfg.DeviceId);
  await page.fill('#password', cfg.Password);
  await page.click('#connectSubmit');
  await page.waitForURL('**/session.html');
  await page.waitForFunction(() => document.getElementById('overlay').classList.contains('hidden'), { timeout: 20000 });
  console.log('[ok] 初始会话已建立');

  ps('Stop-Process -Name YaoyangAgent -Force -ErrorAction SilentlyContinue');
  await page.waitForFunction(
    () =>
      !document.getElementById('overlay').classList.contains('hidden') &&
      document.getElementById('overlayTitle').textContent.includes('连接中断'),
    { timeout: 10000 }
  );
  console.log('[ok] 已检测到主机端离线提示');
  await page.screenshot({ path: path.join(__dirname, '..', 'data', 'shots', 'reconnect-offline.png') });

  ps(
    `Start-Process -FilePath '${exe}' -WorkingDirectory '${path.dirname(
      exe
    )}' -WindowStyle Hidden`
  );
  await page.waitForFunction(() => document.getElementById('overlay').classList.contains('hidden'), { timeout: 25000 });
  await page.waitForTimeout(1500);
  const status = await page.evaluate(() => ({
    overlayHidden: document.getElementById('overlay').classList.contains('hidden'),
    fps: document.getElementById('metricFps').textContent,
    connection: document.getElementById('connectionLabel').textContent,
  }));
  console.log('[info]', status);
  if (!status.overlayHidden) throw new Error('画面未恢复');
  if (status.connection.includes('重连')) throw new Error('连接状态未恢复');
  console.log('[pass] 断线自动恢复通过');

  await page.click('#disconnectBtn');
  await page.click('#confirmDisconnect');
  await page.waitForTimeout(400);
  await browser.close();
}

main().catch(async (err) => {
  console.error('[fail]', err.message || err);
  process.exit(1);
});

