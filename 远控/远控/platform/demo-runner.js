'use strict';

/**
 * 示例任务执行器：读取 Agent 注入的 TASK_JSON，在 OUT_DIR 生成一份 HTML 报告。
 * 真实项目可把它替换为 DeepSeek Harness 包装脚本、Blender 脚本、渲染命令等。
 */
const fs = require('fs');
const path = require('path');

const task = JSON.parse(process.env.TASK_JSON || '{}');
const outDir = process.env.OUT_DIR || path.join(process.cwd(), 'out');
fs.mkdirSync(outDir, { recursive: true });

const esc = (value) =>
  String(value || '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(task.title)}</title>
<style>
body{font-family:"Microsoft YaHei",sans-serif;background:#0b120e;color:#e6f4ea;padding:40px}
.card{max-width:760px;margin:auto;border:1px solid #2b3d31;border-radius:16px;background:#111c15;padding:32px}
h1{color:#f0b429;font-size:26px;margin:0 0 8px}.tag{display:inline-block;border:1px solid #57451f;color:#ffd479;border-radius:999px;padding:2px 10px;font-size:12px}
pre{white-space:pre-wrap;background:#0a120d;border:1px solid #24352a;padding:16px;border-radius:10px}
</style></head><body><div class="card"><span class="tag">真实命令执行器 · demo</span>
<h1>${esc(task.title)}</h1><p>任务 ID：<code>${esc(task.id)}</code></p>
<pre>${esc(task.description || '无描述')}</pre>
<p>本文件由 <code>platform/demo-runner.js</code> 生成。把 Agent 的 --command 换成你的 DeepSeek Harness 包装脚本即可接入真实执行。</p>
</div></body></html>`;

fs.writeFileSync(path.join(outDir, `任务报告-${task.id}.html`), html, 'utf8');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
<defs><radialGradient id="g" cx="72%" cy="18%" r="80%"><stop offset="0" stop-color="#3b2c12"/><stop offset="1" stop-color="#0b120e"/></radialGradient></defs>
<rect width="1280" height="720" fill="url(#g)"/>
<g stroke="#f0b429" stroke-opacity=".12">${Array.from({ length: 16 }, (_, i) => `<line x1="0" y1="${460 + i * 16}" x2="1280" y2="${460 + i * 16}"/>`).join('')}</g>
<polygon points="640,210 850,330 790,590 640,650 490,590 430,330" fill="#2a2312" stroke="#f0b429" stroke-opacity=".6"/>
<polyline points="640,210 640,650" stroke="#ffd479" stroke-opacity=".45"/>
<text x="64" y="78" fill="#9b8a62" font-family="Segoe UI" font-size="14" letter-spacing="3">DEMO RUNNER / TASK PREVIEW</text>
<text x="64" y="130" fill="#fff4d6" font-family="Microsoft YaHei" font-size="32">${esc(task.title)}</text>
<text x="64" y="172" fill="#9b8a62" font-family="Microsoft YaHei" font-size="14">DEMO RUNNER · COMMAND AGENT</text>
<text x="64" y="640" fill="#f0b429" font-family="Segoe UI" font-size="14">TASK ${esc(task.id)} · ${new Date().toLocaleString('zh-CN')}</text>
</svg>`;
fs.writeFileSync(path.join(outDir, '渲染预览.svg'), svg, 'utf8');
fs.writeFileSync(
  path.join(outDir, '执行摘要.txt'),
  `任务：${task.title}\nID：${task.id}\n执行：demo-runner\n时间：${new Date().toISOString()}\n`,
  'utf8'
);
console.log('demo-runner 完成:', task.title);
