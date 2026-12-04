'use strict';

/**
 * 键盘注入测试：打开一个临时 WinForms 文本框，通过远程会话说输入中文和组合键。
 * 用法：node test/keyboard.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');

const base = process.env.YAOYANG_BASE || 'http://127.0.0.1:8686';
const wsBase = base.replace(/^http/, 'ws');
const outFile = path.join(os.tmpdir(), 'yaoyang-input-test.txt');
const readyFile = outFile + '.ready';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForFile(file, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (fs.existsSync(file)) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeout) {
        clearInterval(timer);
        reject(new Error('等待临时输入窗口超时'));
      }
    }, 150);
  });
}

function config() {
  return JSON.parse(
    fs.readFileSync(path.join(process.env.APPDATA, 'YaoyangRemote', 'agent-config.json'), 'utf8')
  );
}

function textOf(file) {
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8');
}

async function main() {
  try {
    fs.unlinkSync(outFile);
  } catch (_) {}
  try {
    fs.unlinkSync(readyFile);
  } catch (_) {}

  const noSpawn = process.env.YAOYANG_NO_SPAWN === '1';

  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "Get-Process | Where-Object {$_.MainWindowTitle -eq 'Yaoyang Input Test'} | Stop-Process -Force -ErrorAction SilentlyContinue",
      ],
      { encoding: 'utf8', windowsHide: true }
    );
  } catch (_) {}

  if (!noSpawn) {
    const script = path.join(__dirname, 'input-window.ps1');
    const command = `Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${script}'`;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', command], {
      encoding: 'utf8',
      windowsHide: true,
    });
    await waitForFile(readyFile, 18000);
  } else {
    fs.writeFileSync(outFile, '');
    const result = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "Add-Type -AssemblyName Microsoft.VisualBasic; $p=Get-Process | Where-Object {$_.MainWindowTitle -eq 'Yaoyang Input Test'} | Select-Object -First 1; if($p){ [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id); 'ok' } else { 'missing' }",
      ],
      { encoding: 'utf8', windowsHide: true }
    ).trim();
    if (result !== 'ok') throw new Error('找不到临时输入窗口');
  }
  console.log('[ok] 临时输入窗口已打开');
  await sleep(noSpawn ? 2200 : 800);

  const cfg = config();
  const response = await fetch(`${base}/api/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: cfg.DeviceId, password: cfg.Password }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(payload));

  const ws = new WebSocket(`${wsBase}/ws/viewer`);
  let authorized = false;
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    if (msg.type === 'auth-ok') authorized = true;
  });
  ws.send(JSON.stringify({ type: 'auth', ticket: payload.ticket }));
  for (let i = 0; i < 40 && !authorized; i += 1) await sleep(100);
  if (!authorized) throw new Error('鉴权超时');
  await sleep(500);

  const lines = [];
  function key(vk, down, ext = false) {
    ws.send(JSON.stringify({ type: 'key', vk, down, ext }));
  }
  function typeText(text) {
    ws.send(JSON.stringify({ type: 'text', text }));
  }

  typeText('曜阳远控输入测试 ABC123');
  await sleep(1600);
  lines.push(textOf(outFile));
  console.log('[info] 中文输入结果:', JSON.stringify(lines[0]));

  key(13, true);
  key(13, false);
  await sleep(120);
  typeText('second line 456');
  await sleep(1200);
  lines.push(textOf(outFile));
  console.log('[info] 回车后结果:', JSON.stringify(lines[1]));

  key(16, true);
  key(36, true, true);
  key(36, false, true);
  key(16, false);
  await sleep(150);
  typeText('REPLACED');
  await sleep(1200);
  lines.push(textOf(outFile));
  console.log('[info] Shift+Home 后结果:', JSON.stringify(lines[2]));

  ws.send(JSON.stringify({ type: 'bye' }));
  await sleep(200);
  ws.close();

  if (!lines[0].includes('曜阳远控输入测试')) throw new Error('中文 Unicode 输入失败');
  if (!lines[1].includes('\n') || !lines[1].includes('second line')) throw new Error('回车输入失败');
  if (!lines[2].includes('REPLACED') || lines[2].includes('second line')) {
    throw new Error('Shift+Home 组合键失败');
  }
  console.log('[pass] 键盘注入测试通过');

  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "Get-Process | Where-Object {$_.MainWindowTitle -eq 'Yaoyang Input Test'} | Stop-Process -Force -ErrorAction SilentlyContinue",
      ],
      { encoding: 'utf8', windowsHide: true }
    );
  } catch (_) {}
}

main().catch((err) => {
  console.error('[fail]', err.message || err);
  process.exit(1);
});
