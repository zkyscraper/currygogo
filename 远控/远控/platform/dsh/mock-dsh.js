'use strict';

/**
 * 模拟 DSH 可执行文件，用于桥接层的本地端到端测试。
 * 用法：node platform/dsh/mock-dsh.js --profile headless ... -
 * 真实 DSH 从 stdin 读任务；这里也读 stdin，然后输出一条最终回复。
 */
const fs = require('fs');
const path = require('path');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
  });
}

function safeName(name) {
  return path.basename(name).replace(/[<>:"/\\|?*]/g, '_');
}

(async () => {
  const prompt = await readStdin();
  const delay = Math.max(0, Number(process.env.MOCK_DELAY_MS) || 350);
  await new Promise((resolve) => setTimeout(resolve, delay));

  const outDir = process.env.OUT_DIR || '';
  const isTask = /TASK_JSON|任务 ID|任务标题/.test(prompt);
  const userLine = (prompt.match(/用户消息：\n([\s\S]*?)(?:\n\n|$)/) || [])[1] || prompt.slice(0, 120);

  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    const title = isTask ? '模拟任务产物' : '模拟对话产物';
    fs.writeFileSync(
      path.join(outDir, safeName(`${title}.md`)),
      `# ${title}\n\n收到：\n\n${prompt.slice(0, 4000)}\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(outDir, safeName(`${title}.svg`)),
      `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <rect width="960" height="540" fill="#f3f0e9"/>
  <rect x="40" y="40" width="880" height="460" rx="16" fill="#fcfbf8" stroke="#ded7cb"/>
  <text x="80" y="120" fill="#2b2721" font-family="Microsoft YaHei, sans-serif" font-size="34">${title}</text>
  <text x="80" y="180" fill="#6f5f49" font-family="Microsoft YaHei, sans-serif" font-size="18">mock DSH · ${new Date().toLocaleString('zh-CN')}</text>
  <text x="80" y="240" fill="#4e483e" font-family="Microsoft YaHei, sans-serif" font-size="16">${String(userLine).replace(/[<>&]/g, '').slice(0, 60)}</text>
</svg>`,
      'utf8'
    );
  }

  const reply = isTask
    ? `模拟 DSH 已执行任务。产物已写入 OUT_DIR${outDir ? `（${outDir}）` : ''}，请查看任务卡成果。`
    : `模拟 DSH 收到消息：${userLine.trim().slice(0, 200)}\n\n这是一条本地 mock 回复，用于验证「平台 → 桥 → DSH → 平台」的链路。`;
  process.stdout.write(reply + '\n');
})();
