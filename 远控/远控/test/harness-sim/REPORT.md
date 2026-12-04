# 苦力怕工厂 · 视觉验收报告

> 这一版先看画面和录屏，文字只做索引。  
> 生成：2026/11/25 13:07:33 · Windows_NT 10.0.19045 · Node v24.21.0

## 先看这两段

**双视角完整录屏（左：管理员 / 右：独立成员 A）**

[▶ 点此播放 showcase.mp4](evidence/showcase.mp4)

![任务验收：成果预览与执行日志](evidence/06-task-review.png)

**这是一次真实独立用户回放**：管理员建项目 → 成员 A 进入独立群聊 → 发图片/视频参考 → @小模 下发 → 模拟工作站执行 → 成果回流 → 成员验收 → 看板完成；成员 B 再完成一条人工任务。

## 关键截图

### T1 · 登录页：账号密码 + 独立工作区

![登录页：账号密码 + 独立工作区](evidence/01-login.png)

`evidence/01-login.png`

### T16 · 每个项目自动创建一条独立群聊线

![每个项目自动创建一条独立群聊线](evidence/02b-project-created.png)

`evidence/02b-project-created.png`

### T4 · 成员消息经 WebSocket 实时到达管理员

![成员消息经 WebSocket 实时到达管理员](evidence/04-admin-message.png)

`evidence/04-admin-message.png`

### T14 · 项目群聊可直接发图片，缩略图可点开

![项目群聊可直接发图片，缩略图可点开](evidence/04b-project-media.png)

`evidence/04b-project-media.png`

### T14 · 图片点开后全屏查看

![图片点开后全屏查看](evidence/04c-media-viewer.png)

`evidence/04c-media-viewer.png`

### T17 · 视频参考点开后全屏播放

![视频参考点开后全屏播放](evidence/04d-video-viewer.png)

`evidence/04d-video-viewer.png`

### T5/T17 · 图片作为参考随任务下发，Agent 开始执行

![图片作为参考随任务下发，Agent 开始执行](evidence/05-task-running.png)

`evidence/05-task-running.png`

### T6 · 任务进入待验收：成果列表、预览与日志

![任务进入待验收：成果列表、预览与日志](evidence/06-task-review.png)

`evidence/06-task-review.png`

### T6 · 成员验收通过，任务完成

![成员验收通过，任务完成](evidence/07-task-done.png)

`evidence/07-task-done.png`

### T7 · 看板：待验收任务进入已完成列

![看板：待验收任务进入已完成列](evidence/08-board.png)

`evidence/08-board.png`

### T8 · 人工任务分配给独立成员 B，可由人完成

![人工任务分配给独立成员 B，可由人完成](evidence/09-human-task.png)

`evidence/09-human-task.png`

### T11 · 工作站与数字人：在线状态、能力标签、当前任务

![工作站与数字人：在线状态、能力标签、当前任务](evidence/10-nodes.png)

`evidence/10-nodes.png`

### T11 · 管理员编辑数字人后，工作站页实时同步

![管理员编辑数字人后，工作站页实时同步](evidence/11-nodes-edited.png)

`evidence/11-nodes-edited.png`

### T12 · 390px 手机视口：聊天、任务卡片、底部输入

![390px 手机视口：聊天、任务卡片、底部输入](evidence/12-mobile.png)

`evidence/12-mobile.png`

### T13 · 旧项目「曜阳远控」仍保留为异常兜底

![旧项目「曜阳远控」仍保留为异常兜底](evidence/13-legacy.png)

`evidence/13-legacy.png`

## 10 轮视觉抽样（管理员 / 成员）

| 轮次 | 看板视角 | 成员视角 |
| --- | --- | --- |
| R1 | ![看板 R1](evidence/runs/run-1-board.png) | ![成员 R1](evidence/runs/run-1-member.png) |
| R2 | ![看板 R2](evidence/runs/run-2-board.png) | ![成员 R2](evidence/runs/run-2-member.png) |
| R3 | ![看板 R3](evidence/runs/run-3-board.png) | ![成员 R3](evidence/runs/run-3-member.png) |
| R4 | ![看板 R4](evidence/runs/run-4-board.png) | ![成员 R4](evidence/runs/run-4-member.png) |
| R5 | ![看板 R5](evidence/runs/run-5-board.png) | ![成员 R5](evidence/runs/run-5-member.png) |
| R6 | ![看板 R6](evidence/runs/run-6-board.png) | ![成员 R6](evidence/runs/run-6-member.png) |
| R7 | ![看板 R7](evidence/runs/run-7-board.png) | ![成员 R7](evidence/runs/run-7-member.png) |
| R8 | ![看板 R8](evidence/runs/run-8-board.png) | ![成员 R8](evidence/runs/run-8-member.png) |
| R9 | ![看板 R9](evidence/runs/run-9-board.png) | ![成员 R9](evidence/runs/run-9-member.png) |
| R10 | ![看板 R10](evidence/runs/run-10-board.png) | ![成员 R10](evidence/runs/run-10-member.png) |

> 每轮都是独立平台实例、独立数据目录、独立 Join Key、两个新成员；截图中可见不同轮次的用户名与任务时间。

## 结果

- **10 轮 × 15 用例 = 150 次执行**
- **PASS 170 / FAIL 0**
- 通过率 **100%**
- 平均单轮 **16265 ms**

| 轮次 | PASS | FAIL | 耗时 | 独立用户 |
| --- | ---: | ---: | ---: | --- |
| R1 | 17 | 0 | 16373 ms | qa1_2403a / qa1_2403b |
| R2 | 17 | 0 | 16238 ms | qa2_1403a / qa2_1403b |
| R3 | 17 | 0 | 16233 ms | qa3_8b31a / qa3_8b31b |
| R4 | 17 | 0 | 16217 ms | qa4_1e26a / qa4_1e26b |
| R5 | 17 | 0 | 16385 ms | qa5_ccdaa / qa5_ccdab |
| R6 | 17 | 0 | 16246 ms | qa6_d4b7a / qa6_d4b7b |
| R7 | 17 | 0 | 16229 ms | qa7_9a51a / qa7_9a51b |
| R8 | 17 | 0 | 16269 ms | qa8_e5f9a / qa8_e5f9b |
| R9 | 17 | 0 | 16235 ms | qa9_9ef1a / qa9_9ef1b |
| R10 | 17 | 0 | 16221 ms | qa10_1bcaa / qa10_1bcab |

## 用例矩阵

| ID | 用例 | R1 | R2 | R3 | R4 | R5 | R6 | R7 | R8 | R9 | R10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | 平台健康检查与管理员登录 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T2 | 管理员创建两个独立成员 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T3 | 独立成员可登录但不能创建账号 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T4 | 成员消息通过 WebSocket 到达管理员 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T5 | 成员 @数字人 创建任务并由模拟节点执行 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T6 | 成员打开任务、验收成果，聊天卡片同步完成 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T7 | 看板把任务归入已完成列 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T8 | 管理员可把任务分配给人，成员可完成 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T9 | 成员不能修改别人的任务 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T10 | 成员改密后旧密码失效、新密码生效 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T11 | 管理员可编辑数字人并同步到工作站页 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T12 | 手机视口无横向溢出且能打开任务 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T13 | 曜阳远控旧项目仍可启动并返回页面 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T14 | 邮件通道 dry-run 带「苦力怕工厂」标记且不实际发送 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T15 | 未知 @ 不会创建任务 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T16 | 每个项目自动获得独立群聊线 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| T17 | 图片作为任务参考并传回成果 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |

## 首轮调试发现

正式 10 轮前先跑 1 轮，首轮 14/17，修了 3 个**测试编排**问题：成果渲染竞态、任务抽屉被媒体查看器遮挡、T7 级联失败。平台开发阶段另修了任务卡片状态不实时更新、5 列看板溢出、人工任务缺少“标记完成”、Agent 忽略 nodeId、管理员密码不可修改等问题。

## 覆盖项目

- 曜阳远控（旧项目：静态/健康/下载基线）
- 苦力怕工厂（新平台：聊天/调度/看板/人机任务/权限/数字人/移动端）
- 苦力怕工厂邮件通道（dry-run 标记，不实际发信）

## 未覆盖边界

- 真实 DeepSeek Harness 包装、真实 Blender/UE/Unity 任务（目前是 demo-runner/SVG 模拟预览）
- 3 台以上真实工作站并发、任务依赖/拖拽/评论
- 微信小程序、对象存储、大文件断点续传
- 实际发信与公网隧道（邮件只做 dry-run）

## 复现

```powershell
node test\harness-sim\run.js
node test\harness-sim\visual.js
node test\harness-sim\build-report.js
```

邮件 dry-run 证据：[`evidence/email-dryrun.txt`](evidence/email-dryrun.txt)
