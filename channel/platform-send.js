'use strict';

/**
 * 以平台管理员身份往指定项目群聊发一条消息（用于远程给机房 DSH 下指令、或自动化验收）。
 * 用法：node platform-send.js <roomId> <消息文件>
 */

const fs = require('fs');

const BASE = 'https://pm.currygogo.top';
const ROOM = process.argv[2];
const FILE = process.argv[3];

if (!ROOM || !FILE) {
  console.error('用法：node platform-send.js <roomId> <消息文件>');
  process.exit(1);
}

(async () => {
  const text = fs.readFileSync(FILE, 'utf8');
  const login = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: '123456' }),
  });
  if (!login.ok) throw new Error(`登录失败 HTTP ${login.status}`);
  const cookie = (login.headers.getSetCookie() || []).map((item) => item.split(';')[0]).join('; ');
  const response = await fetch(`${BASE}/api/rooms/${encodeURIComponent(ROOM)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ text, mode: 'chat' }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`发送失败 HTTP ${response.status} ${JSON.stringify(data)}`);
  console.log('SENT', data.message && data.message.id, 'CHAT', JSON.stringify(data.chat));
})().catch((err) => {
  console.error('FAILED', err.message);
  process.exit(1);
});
