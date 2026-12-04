'use strict';

/**
 * 远程用户发一条消息，等机房电脑回复，打印往返耗时。
 * 用法：node roundtrip.js "消息" [超时秒数]
 */

const fs = require('fs');
const path = require('path');

const BASE = 'https://pm.currygogo.top/channel';
const TOKEN = fs.readFileSync(path.join(__dirname, '.channel-token'), 'utf8').trim();
const TEXT = process.argv[2];
const TIMEOUT = Number(process.argv[3] || 30) * 1000;

if (!TEXT) {
  console.error('用法：node roundtrip.js "消息" [超时秒数]');
  process.exit(1);
}

const headers = { 'x-channel-token': TOKEN };

async function json(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

(async () => {
  const sent = await json(`${BASE}/api/send`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: TEXT }),
  });
  const started = Date.now();
  console.log(`SENT #${sent.message.seq} ${new Date().toISOString()}`);

  while (Date.now() - started < TIMEOUT) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const data = await json(`${BASE}/api/messages?after=${sent.message.seq - 1}`, { headers });
    const reply = data.messages.find((message) => message.from === 'machine' && message.seq > sent.message.seq);
    if (reply) {
      const ms = Date.now() - started;
      console.log(`REPLY #${reply.seq} +${ms}ms ${reply.at}`);
      console.log(reply.text || '');
      if (reply.attachment) console.log(`ATTACHMENT ${reply.attachment.url}`);
      return;
    }
  }
  console.log('TIMEOUT');
  process.exit(2);
})().catch((err) => {
  console.error('FAILED', err.message);
  process.exit(1);
});
