# 回放测试 · 视觉证据

## 产物

- `REPORT.html`：视觉优先报告，含双视角录屏、关键截图、10 轮证据和用例矩阵
- `REPORT.md`：同一份报告的 Markdown 版
- `report.json`：每轮、每用例的机器可读结果
- `CASES.md`：15 个用例的步骤/预期/覆盖
- `evidence/showcase.mp4`：管理员 + 独立成员 A 双视角真实录屏
- `evidence/*.png`：登录、建任务、执行、成果预览、看板、人工任务、数字人、手机端、旧远控
- `evidence/runs/`：10 轮看板 + 成员任务截图

## 重新生成

```powershell
# 1. 10 轮 × 15 用例（独立端口/数据/用户）
node test\harness-sim\run.js

# 2. 独立实例生成截图与双视角录屏（8695/8696）
node test\harness-sim\visual.js

# 3. 生成视觉优先报告
node test\harness-sim\build-report.js
```

`visual.js` 需要 `ffmpeg`（当前为 `C:\ffmpeg\bin\ffmpeg.exe`），把两段 WebM 合成 `showcase.mp4`；找不到 ffmpeg 时会保留 WebM，报告仍可播放。

## 录屏说明

- 不是静态拼图：Playwright 对管理员页和成员页分别录制，再用 ffmpeg 左右拼接。
- 录屏中可见独立成员 A 登录、发消息、`@小模` 下发任务、任务执行、成果预览、验收、看板完成。
- 10 轮截图来自每轮独立实例；每轮成员账号不同，报告表格中可对照。

## 视觉产物说明

模拟 Agent 现在会生成：

- `渲染预览-<task>.svg`：深色 3D 视口风格的预览图
- `任务报告-<task>.html`：文字报告

任务卡片和任务抽屉会直接显示 SVG 预览；真实 DeepSeek Harness 接入后，把截图/录屏写入 `OUT_DIR` 即可同样显示。
