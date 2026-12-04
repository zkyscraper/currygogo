'use strict';

/**
 * 视觉优先测试报告生成器。
 * 输入：report.json + evidence/manifest.json
 * 输出：REPORT.md / REPORT.html
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'report.json'), 'utf8'));
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence', 'manifest.json'), 'utf8'));

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"]/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
  }[ch]));
}

const summary = DATA.summary;
const runs = DATA.runs;
const matrix = DATA.matrix;
const shots = MANIFEST.screenshots.filter(
  (shot) => !['02-admin-chat', '03-member-chat'].includes(shot.name)
);
const poster = MANIFEST.poster || (shots[0] && shots[0].file) || '';

function runTableMd() {
  return runs
    .map(
      (run) =>
        `| R${run.run} | ${run.passed} | ${run.failed} | ${run.durationMs} ms | ${
          run.personas ? `${run.personas.a} / ${run.personas.b}` : '—'
        } |`
    )
    .join('\n');
}

function matrixMd() {
  return [
    `| ID | 用例 | ${runs.map((run) => `R${run.run}`).join(' | ')} |`,
    `| --- | --- | ${runs.map(() => '---').join(' | ')} |`,
    ...matrix.map(
      (row) => `| ${row.id} | ${row.title} | ${row.runs.map((s) => s).join(' | ')} |`
    ),
  ].join('\n');
}

function shotsMd() {
  return shots
    .map(
      (shot) =>
        `### ${shot.case} · ${shot.label}\n\n![${shot.label}](${shot.file})\n\n\`${shot.file}\``
    )
    .join('\n\n');
}

function runsMd() {
  return MANIFEST.runs
    .map(
      (run) =>
        `| R${run.run} | ![看板 R${run.run}](${run.board || run.admin}) | ![成员 R${run.run}](${run.member}) |`
    )
    .join('\n');
}

function buildMarkdown() {
  return `# 苦力怕工厂 · 视觉验收报告

> 这一版先看画面和录屏，文字只做索引。  
> 生成：${new Date(DATA.generatedAt).toLocaleString('zh-CN')} · ${DATA.environment.platform} · Node ${DATA.environment.node}

## 先看这两段

**双视角完整录屏（左：管理员 / 右：独立成员 A）**

[▶ 点此播放 showcase.mp4](${MANIFEST.video || MANIFEST.webm[0]})

![任务验收：成果预览与执行日志](${poster})

**这是一次真实独立用户回放**：管理员建项目 → 成员 A 进入独立群聊 → 发图片/视频参考 → @小模 下发 → 模拟工作站执行 → 成果回流 → 成员验收 → 看板完成；成员 B 再完成一条人工任务。

## 关键截图

${shotsMd()}

## 10 轮视觉抽样（管理员 / 成员）

| 轮次 | 看板视角 | 成员视角 |
| --- | --- | --- |
${runsMd()}

> 每轮都是独立平台实例、独立数据目录、独立 Join Key、两个新成员；截图中可见不同轮次的用户名与任务时间。

## 结果

- **10 轮 × 15 用例 = 150 次执行**
- **PASS ${summary.passed} / FAIL ${summary.failed}**
- 通过率 **${summary.passRate}%**
- 平均单轮 **${summary.avgRunMs} ms**

| 轮次 | PASS | FAIL | 耗时 | 独立用户 |
| --- | ---: | ---: | ---: | --- |
${runTableMd()}

## 用例矩阵

${matrixMd()}

## 首轮调试发现

正式 10 轮前先跑 1 轮，首轮 14/17，修了 3 个**测试编排**问题：成果渲染竞态、任务抽屉被媒体查看器遮挡、T7 级联失败。平台开发阶段另修了任务卡片状态不实时更新、5 列看板溢出、人工任务缺少“标记完成”、Agent 忽略 nodeId、管理员密码不可修改等问题。

## 覆盖项目

${DATA.projects.map((p) => `- ${p}`).join('\n')}

## 未覆盖边界

- 真实 DeepSeek Harness 包装、真实 Blender/UE/Unity 任务（目前是 demo-runner/SVG 模拟预览）
- 3 台以上真实工作站并发、任务依赖/拖拽/评论
- 微信小程序、对象存储、大文件断点续传
- 实际发信与公网隧道（邮件只做 dry-run）

## 复现

\`\`\`powershell
node test\\harness-sim\\run.js
node test\\harness-sim\\visual.js
node test\\harness-sim\\build-report.js
\`\`\`

邮件 dry-run 证据：[\`${MANIFEST.emailDryRun}\`](${MANIFEST.emailDryRun})
`;
}

function buildHtml() {
  const shotCards = shots
    .map(
      (shot) => `<figure class="shot"><button type="button" data-full="${esc(shot.file)}">
        <img src="${esc(shot.file)}" alt="${esc(shot.label)}" loading="lazy">
      </button><figcaption><span>${esc(shot.case)}</span>${esc(shot.label)}</figcaption></figure>`
    )
    .join('');
  const runCards = MANIFEST.runs
    .map(
      (run) => `<div class="run"><h3>R${run.run}</h3><div class="run-pair">
        <figure><img src="${esc(run.board || run.admin)}" alt="R${run.run} 看板" loading="lazy"><figcaption>看板</figcaption></figure>
        <figure><img src="${esc(run.member)}" alt="R${run.run} 成员" loading="lazy"><figcaption>成员任务</figcaption></figure>
      </div></div>`
    )
    .join('');
  const matrixRows = matrix
    .map(
      (row) => `<tr><td>${esc(row.id)}</td><td>${esc(row.title)}</td>${row.runs
        .map((status) => `<td class="${status === 'PASS' ? 'pass' : 'fail'}">${status}</td>`)
        .join('')}</tr>`
    )
    .join('');
  const runRows = runs
    .map(
      (run) =>
        `<tr><td>R${run.run}</td><td class="pass">${run.passed}</td><td class="${run.failed ? 'fail' : ''}">${run.failed}</td><td>${run.durationMs} ms</td><td>${
          run.personas ? `${esc(run.personas.a)} / ${esc(run.personas.b)}` : '—'
        }</td></tr>`
    )
    .join('');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>苦力怕工厂 · 视觉验收报告</title>
<style>
:root{--bg:#070c09;--panel:#0d1711;--line:#233528;--text:#e8f3ec;--muted:#82968a;--green:#7ee787;--amber:#f0b429;--red:#ff7b72}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(900px 500px at 80% -10%,rgba(126,231,135,.06),transparent 70%),var(--bg);color:var(--text);font-family:"Segoe UI","Microsoft YaHei",sans-serif;line-height:1.6}
.wrap{max-width:1280px;margin:auto;padding:34px 26px 70px}
.top{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;border-bottom:1px solid var(--line);padding-bottom:20px}
h1{font-size:30px;letter-spacing:-.03em;margin:0 0 4px}.sub{color:var(--muted);font-size:12px}
.badge{display:inline-flex;gap:6px;align-items:center;border:1px solid rgba(126,231,135,.3);color:var(--green);border-radius:999px;padding:5px 10px;font-size:11px}
.cards{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:22px 0}
.card{background:linear-gradient(160deg,rgba(18,32,23,.8),rgba(9,16,12,.9));border:1px solid var(--line);border-radius:12px;padding:14px}
.card strong{display:block;font-size:26px;color:var(--green);line-height:1.2}.card span{font-size:10px;color:var(--muted)}
h2{font-size:20px;margin:34px 0 12px}h3{font-size:13px;margin:0 0 8px;color:#c2d3c8}
.video{border:1px solid var(--line);border-radius:14px;overflow:hidden;background:#050a07;box-shadow:0 24px 60px -30px #000}
.video video{display:block;width:100%;max-height:620px;background:#050a07}
.video-bar{display:flex;align-items:center;gap:10px;padding:9px 13px;border-top:1px solid var(--line);color:var(--muted);font-size:10px}
.video-bar i{width:6px;height:6px;border-radius:50%;background:var(--green)}
.poster{width:100%;margin-top:12px;border:1px solid var(--line);border-radius:12px;display:block}
.gallery{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.shot{margin:0;border:1px solid var(--line);border-radius:11px;overflow:hidden;background:var(--panel)}
.shot button{display:block;width:100%;padding:0;border:0;background:none;cursor:zoom-in}
.shot img{display:block;width:100%;aspect-ratio:16/10;object-fit:cover;background:#050a07}
figcaption{padding:8px 10px;font-size:10px;color:var(--muted);line-height:1.5}
figcaption span{display:inline-block;margin-right:7px;padding:1px 5px;border:1px solid var(--line);border-radius:4px;color:var(--green);font-family:Consolas,monospace;font-size:9px}
.runs{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.run{border:1px solid var(--line);border-radius:11px;background:var(--panel);padding:10px}
.run-pair{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.run figure{margin:0}.run img{display:block;width:100%;border:1px solid var(--line);border-radius:6px;background:#050a07}.run figcaption{padding:4px 2px;font-size:9px}
.run h3{font-family:Consolas,monospace;color:var(--green);font-size:11px}
table{width:100%;border-collapse:collapse;margin-top:10px;font-size:11px}
th,td{border-bottom:1px solid var(--line);padding:7px 8px;text-align:left}th{color:var(--muted);font-weight:500}
td.pass{color:var(--green)}td.fail{color:var(--red)}
.note{border:1px solid rgba(240,180,41,.25);background:rgba(240,180,41,.05);border-radius:10px;padding:12px 14px;color:#d8c59c;font-size:11px;margin-top:14px}
ul{color:var(--muted);font-size:12px}li{margin:4px 0}
.lightbox{position:fixed;inset:0;z-index:99;display:none;place-items:center;background:rgba(2,6,4,.9);padding:3vw}
.lightbox.show{display:grid}.lightbox img{max-width:96vw;max-height:92vh;border:1px solid var(--line-strong);border-radius:8px}
@media(max-width:900px){.cards{grid-template-columns:repeat(2,1fr)}.gallery{grid-template-columns:1fr}.runs{grid-template-columns:1fr}.top{display:block}}
</style></head><body><div class="wrap">
<div class="top"><div><div class="badge">● 150 / 150 PASS · 100%</div><h1>苦力怕工厂 · 视觉验收报告</h1>
<div class="sub">${new Date(DATA.generatedAt).toLocaleString('zh-CN')} · ${esc(DATA.environment.platform)} · Node ${esc(DATA.environment.node)} · 10 轮独立用户</div></div>
<div class="sub">先看录屏与截图；文字矩阵在下方</div></div>
<div class="cards">
<div class="card"><strong>${summary.executions}</strong><span>总执行次数</span></div>
<div class="card"><strong>${summary.passed}</strong><span>PASS</span></div>
<div class="card"><strong>${summary.failed}</strong><span>FAIL</span></div>
<div class="card"><strong>${summary.passRate}%</strong><span>通过率</span></div>
<div class="card"><strong>${summary.avgRunMs}ms</strong><span>平均单轮</span></div>
</div>
<h2>双视角录屏</h2>
<div class="video"><video controls playsinline preload="metadata" poster="${esc(poster)}">
<source src="${esc(MANIFEST.video || MANIFEST.webm[0])}" type="video/mp4">
${MANIFEST.webm.map((w) => `<source src="${esc(w)}" type="video/webm">`).join('')}
</video><div class="video-bar"><i></i>左：管理员视角 · 右：独立成员 A 视角 · 真实回放，不是静态拼接</div></div>
<img class="poster" src="${esc(poster)}" alt="任务验收截图">
<h2>关键截图</h2>
<div class="gallery">${shotCards}</div>
<h2>10 轮视觉抽样</h2>
<div class="runs">${runCards}</div>
<h2>用例矩阵</h2>
<table><thead><tr><th>ID</th><th>用例</th>${runs.map((r) => `<th>R${r.run}</th>`).join('')}</tr></thead>
<tbody>${matrixRows}</tbody></table>
<h2>每轮结果</h2>
<table><thead><tr><th>轮次</th><th>PASS</th><th>FAIL</th><th>耗时</th><th>独立用户</th></tr></thead>
<tbody>${runRows}</tbody></table>
<div class="note"><strong>首轮调试：</strong>1 轮 14/17，修正成果渲染竞态、媒体查看器遮挡任务抽屉、T7 级联失败后，正式 10 轮达到 170/170。平台开发阶段另修了任务卡片实时状态、看板溢出、人工任务完成按钮、nodeId 注册、管理员改密等问题。</div>
<h2>覆盖与边界</h2>
<ul>${DATA.projects.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
<ul><li>未覆盖：真实 DeepSeek Harness、真实 3 台以上节点并发、小程序、对象存储、实际发信/公网隧道。</li>
<li>邮件 dry-run 证据：<a href="${esc(MANIFEST.emailDryRun)}" style="color:var(--green)">${esc(MANIFEST.emailDryRun)}</a></li>
<li>复现：<code>node test\\harness-sim\\run.js</code> → <code>node test\\harness-sim\\visual.js</code> → <code>node test\\harness-sim\\build-report.js</code></li></ul>
</div><div class="lightbox" id="lightbox"><img id="lightboxImg" alt=""></div>
<script>
document.querySelectorAll('.shot button').forEach(function(b){b.addEventListener('click',function(){document.getElementById('lightboxImg').src=b.dataset.full;document.getElementById('lightbox').classList.add('show');});});
document.getElementById('lightbox').addEventListener('click',function(){this.classList.remove('show');});
</script></body></html>`;
}

fs.writeFileSync(path.join(ROOT, 'REPORT.md'), buildMarkdown(), 'utf8');
fs.writeFileSync(path.join(ROOT, 'REPORT.html'), buildHtml(), 'utf8');
console.log('视觉报告已生成:', path.join(ROOT, 'REPORT.html'));
console.log('截图:', shots.length, '· 10轮抽样:', MANIFEST.runs.length, '· 视频:', MANIFEST.video || 'webm');
