# 苦力狗工厂 · DCC / 展厅工作站协同平台

> **为 DCC 制作与展厅集成定制的工作站协同中转站。**  
> 在项目群聊里 @ 数字人下发任务，调度中心按软件能力标签把任务送到空闲工作站，截图/录屏/成果自动回到会话。DSH 仍在本机执行，平台负责多人、多项目、多设备与素材流转。

> 行业定制说明（DCC 流水线、展厅生命周期、模板与边界）见 [INDUSTRY-DCC-EXHIBITION.md](../docs/INDUSTRY-DCC-EXHIBITION.md)。
>
> 线上入口：`https://pm.currygogo.top/`（2026-11-26 起，部署说明见 [DEPLOY-ACCESS.md](DEPLOY-ACCESS.md)）。

![项目群聊与参考素材](../docs/platform-projects.png)

![图片点开全屏查看](../docs/platform-image-viewer.png)

![视频点开直接播放](../docs/platform-video-viewer.png)

![DCC / 展厅任务模板](../docs/platform-task-templates.png)

![任务抽屉：参考素材 + 成果预览](../docs/platform-project-task.png)

## 为什么是 DCC / 展厅定制

通用聊天或 DSH 只能解决“能跑”，行业现场真正卡住的是：软件/机器不一致、参考素材找不到、交付物是截图/录屏而不是文字、甲方验收和现场联调需要留痕。苦力狗工厂把这些做进主链路：

- 项目/展项各自一条群聊线，任务和素材不串；
- 能力标签按 Blender/UE/渲染/投影/中控等软件环境匹配；
- 图片/视频参考随任务落到 Agent 的 `INPUT_DIR`，DSH 直接读；
- 验收以截图/录屏/构建包为主，保留每次尝试与日志；
- DCC 建模/渲染/打包/合成、展厅多屏联调/现场验收模板；
- 异常时保留远程桌面兜底，不把现场交给“重启试试”。

## 当前版本（MVP）

- **项目即群聊**：每个项目自动获得一条独立群聊线；消息、任务、参考素材互不串线，可新建多个项目。
- **项目负责人 + 软件能力匹配**：项目可指定一台工作站作为负责人（新建/项目设置里选，选项带软件能力标签，如 `touchdesigner`）；聊天和新建任务默认交给它，负责人离线时不会自动换机；没有负责人且多台在线时，平台先要求指定，不再随机兜底。工作站的软件标签可由管理员维护，桥重连不会覆盖。
- **聊天 + 任务单入口**：普通消息直接和机房 DSH 数字人对话；消息里 `@小模` 自动生成任务，不再有发送前的「聊天/任务」切换。沟通规则只写一份 `platform/dsh/AGENTS.md`，不用每个项目重复提示词。
- **任务协作**：每张任务卡支持标签、子任务、评论/@成员、关注人、通知；看板和任务列表支持全部项目/当前项目范围、关键词、状态、优先级、到期（逾期/今天/7 天内）、执行者、标签、「我的任务」筛选，以及最近更新/优先级/截止时间排序和升/降序切换；截止日期按本地日期解析，排序、范围和筛选都按项目分别记住，可一键清除筛选。
- **DSH 桥**：机房工作站跑 `platform/dsh-bridge.js`，把项目聊天/任务转给本机 DeepSeek Harness（`dsh --profile headless`），回复和产物自动回流；支持管理员生成一次性接入码，机房打开 `/join?code=...` 自助接入，详见 [dsh/README.md](dsh/README.md)。桥首次启动会创建 `workspaces` 根目录，给桥账号完全控制并设置 Low 完整性 `(OI)(CI)` 继承；项目继续在 `<根>\<roomId>\in|out` 下建子目录，仍保持 `workspace-write`，不需要全机权限。
- **实时工作状态**：桥用 `dsh --json` 的 `tool_call` 事件上报当前动作，状态条显示「正在打开 Blender / 正在导入模型 / 正在渲染 / 正在执行脚本」等，不再只有三个点。
- **参考素材**：聊天或任务表单可直接拖入/粘贴图片、视频、文本、压缩包、PDF、Office 文档和常用 3D 文件；缩略图点击全屏查看，视频可播放，其他文件下载。参考素材随任务下发。
- **DCC / 展厅模板**：建模材质、渲染动画、UE/Unity 打包、合成剪辑、多屏联调、现场验收，自动带入交付物、能力标签和验收口径。
- **数字人**：每台工作站绑定数字人（头像、人设、名称），管理员可同时修改数字人名和接入设备名；手工改名优先于桥上报的名字，桥重连不会覆盖。在聊天中以数字人身份回复“收到/完成/失败”。
- **调度中心**：按能力标签匹配空闲节点，指定节点优先；任务队列、优先级、截止时间、失败重试、取消、日志。
- **看板**：待分配 / 进行中 / 待验收 / 已完成 / 失败取消。
- **人机混排**：任务可以分配给工作站 Agent，也可以分配给人类成员。
- **Agent 协议**：机器主动外连调度中心，注册能力、领取任务、上报进度/日志、上传成果。
- **成果回流**：本机磁盘存储，聊天里显示文件卡片；网页/图片/PDF/视频可直接打开预览。
- **账号与权限**：账号登录，管理员/成员两级；管理员管理成员与数字人，成员看不到「管理」入口；所有人都有「个人设置」页，可改头像、显示名和密码。
- **项目成员与邀请**：项目创建者/管理员可以把已加入团队的成员拉进项目，也可以生成 7 天有效、一次性使用的外部邀请链接；外部成员只能看到被邀请的项目，不能新建项目，也不能进入管理页。
- **手机端布局**：侧栏默认完全收起为抽屉，聊天区占满屏幕；左上角菜单滑出，带遮罩/关闭按钮，点导航或项目后自动收起，桌面端保持常驻侧栏。
- **项目搜索**：侧栏项目列表支持按项目名、描述和最后一条消息即时过滤。
- **项目设置**：项目创建者/管理员可在「设置」页改项目名称、描述和颜色；颜色同步到项目清单圆点与聊天头；可归档/取消归档，也可删除项目（有进行中任务时拒绝）。
- **项目状态点**：项目清单圆点只表达状态——有任务 running 时转圈，最新任务待验收/已完成且有有效成果时绿点，其余不显示。
- **公司资料库**：设置 → 资料库，登记 PPT/UE/Unity 资料的名称、客户、年份、标签、位置和说明；支持编辑、一键复制位置、标签点选过滤、搜索/类型筛选、CSV 模板下载、批量导入（按名称+位置去重）和导出，不复制大文件，只解决“资料在哪”。
- **项目文件库**：按项目聚合聊天附件、任务参考素材和任务成果；支持搜索、按类型筛选、图片/视频预览和下载，权限与项目成员一致。
- **项目日历**：按任务截止时间展示月/周视图，支持上月/今天/下月与上周/下周切换，点击任务 chip 打开任务抽屉，任务可拖拽到另一天直接改截止日期。
- **任务依赖**：同项目任务可设置前置依赖，自动检测自依赖/重复/循环；前置未完成时调度中心不派发，手动指派/开始也会被 409 拒绝，完成后自动继续；任务抽屉和卡片显示阻塞状态。
- **到期提醒**：每 10 分钟扫描未完成任务，24 小时内到期/已逾期各提醒一次，写入站内通知；完成/取消的任务不提醒。
- **项目自定义字段**：默认「软件版本 / 输出规格 / 验收口径」，项目创建者/管理员可在成员弹窗集中添加/改名/删除文本字段；删除字段会清除任务值，改名保留值，任务抽屉直接填写保存。
- **项目里程碑**：项目可维护里程碑（名称 + 日期），任务可关联一个里程碑；项目成员弹窗集中新增/编辑/删除并显示完成进度，删除会取消任务关联。任务抽屉直接设置。
- **标准聊天布局**：自己的消息靠右、其他成员靠左、系统消息居中，带气泡和时间；数字人消息保持左侧。
- **数字人富消息**：聊天里的 Markdown 标题、列表、引用、代码和表格会正常渲染；图片只显示缩略图，点击才打开原图查看器；工程/文档进入紧凑附件列表，可直接下载。
- **机器人头像**：每个工作站按 `nodeId` 稳定生成一只独特机器人（金属、面罩、天线、侧舱组合不同），用于工作站卡片、侧栏、@ 弹层、聊天消息和 typing 状态。
- **权限失败提示**：任务因 OUT_DIR/沙箱权限失败时自动标失败并弹权限窗，显示待授权目录；只提示/复制路径，不自动提权。
- **验收通知**：任务进入「待验收」时自动通知创建者；同一轮不重复，重新进入待验收会再次提醒。项目成员弹窗里可以按项目关闭这条自动化。
- **失败通知**：任务执行失败时通知创建者，类型显示「失败」；可按项目单独开关，不影响验收通知。
- **自动化记录**：验收/失败通知发出时写入项目记录，修改通知开关时写「配置」记录；待验收/失败可选择同时通知关注人；项目成员弹窗可查看最近 8 条（服务端保留 50 条），支持导出 CSV。
- **项目报表**：项目内任务总览、状态分布、逾期、成员/工作站工作量、最近完成和完成趋势（默认跟随筛选，可切 7 天/30 天/本月、按成员拆分、导出 CSV）；支持全部/近 7 天/近 30 天/本月筛选和 CSV 导出（含汇总行），任务行可点开详情。
- **远程兜底**：保留原有「曜阳远控」，任务失败时可从管理页打开独立远控服务。

> 访问方式（局域网 / 临时内网穿透 / 正式服务器）见 [DEPLOY-ACCESS.md](DEPLOY-ACCESS.md)。

## 快速开始

```powershell
cd G:\周老师2\远控
npm install
.\start-platform.ps1
```

打开 `http://127.0.0.1:8687`，登录：

| 账号 | 密码 | 角色 |
| --- | --- | --- |
| `admin` | `admin123` | 管理员（周老师） |
| `member` | `member123` | 成员 |

另开一个窗口，启动模拟工作站：

```powershell
.\platform\start-sim.bat
```

然后在“总控项目”群聊里：

- **聊天**：直接输入 `这个项目的交付物有哪些？`，数字人直接回复；
- **任务**：切到「任务」，输入 `@小模 把角色导出 FBX 并渲染三视图`，生成任务卡片、进度和成果文件。

几秒后会看到数字人回复或任务卡片。要接真实 DSH，见 [dsh/README.md](dsh/README.md)。

## 项目、群聊与参考素材

- 左侧「项目」列表就是独立群聊线；点 `+` 新建项目，系统会自动创建同名群聊和任务空间。
- 直接把素材拖进输入框，或在输入框/任务表单里粘贴；支持图片、视频、文本、压缩包、PDF、Office 和常用 3D 文件，其他类型会被拒绝。发送后作为聊天附件；点击缩略图会全屏查看，视频直接在浏览器里播放。单个文件上限 200MB，存本机磁盘。
- 在消息里 `@数字人`，附件会随任务一起下发，成为任务的 `inputAttachments`；不 `@` 则作为聊天对话附件，桥会下载到本机工作区。任务完成/失败时，任务产物或失败原因会跟完成消息一起出现在聊天流里。
- 新建任务表单也能直接拖入/粘贴参考素材；任务卡片和任务抽屉会显示“参考素材”。
- 工作站 Agent / DSH 桥会把参考素材下载到本机 `INPUT_DIR`，DSH 直接读取即可；`TASK_JSON` 里也保留了附件 URL。

## 接入 DSH（聊天 + 任务）

机房电脑上继续跑 DeepSeek Harness，平台只做沟通层，不做机房 EXE：

```powershell
# 机房工作站（默认走平台 LLM 网关，不需要填 Key）
node platform\dsh-bridge.js --config platform\dsh\bridge.config.json
```

- 真 `DEEPSEEK_API_KEY` 只在平台服务器 `/etc/creeper-factory.env` 配一次；机房桥用节点令牌调平台 `/llm/anthropic` 网关；
- 每个平台项目 ↔ 一个 DSH session，自动续聊；
- 项目工作区里放一份 `AGENTS.md`（来自 `platform/dsh/AGENTS.md`），所有项目共用，不需要逐项目写提示词；
- 聊天回复和产物回到项目群聊，任务成果回到任务卡；
- 配置、session 映射、常见问题见 [dsh/README.md](dsh/README.md)。

## 接入真实工作站

### 1. 通用命令 Agent

```powershell
node platform\agent.js `
  --node-id node-real-01 `
  --name "3D 工作站 02" `
  --caps blender,render `
  --command "G:\周老师2\远控\platform\demo-runner.bat" `
  --cwd "G:\周老师2\远控" `
  --out "G:\周老师2\远控\platform\data\agent-out"
```

或直接双击 `platform\start-real-example.bat`，它使用 `demo-runner.bat` 生成示例报告。

Agent 把任务参数通过环境变量传给固定命令：

| 变量 | 内容 |
| --- | --- |
| `TASK_ID` | 任务 ID |
| `TASK_TITLE` | 标题 |
| `TASK_DESCRIPTION` | 补充描述 |
| `TASK_JSON` | 完整任务 JSON（含 `inputAttachments` 的 URL） |
| `INPUT_DIR` | 本次任务参考素材下载目录 |
| `INPUT_FILES` | 参考素材本机路径，`;` 分隔 |
| `OUT_DIR` | 本次任务的成果输出目录（Agent 会扫描并上传） |

Agent 只执行启动时用 `--command` 配置的固定命令，**不会执行任务正文里的任意命令**。

### 2. 接 DeepSeek Harness（任务型包装）

> 如果机房要「聊天 + 任务」都接 DSH，直接用上面的 `dsh-bridge.js`，不用自己写包装。本节只适用于「沿用固定命令 Agent，只跑任务」的场景。

把你的 DeepSeek Harness 调用封装成一个 `.bat` / `.ps1`，读取 `TASK_JSON`、`INPUT_DIR`/`INPUT_FILES`，在 `OUT_DIR` 下写出截图、录屏、PPT、模型包、网页报告等成果，成功时退出码 0，然后把该包装脚本配置为 `--command`。参考图/视频已经落在 `INPUT_DIR`，DSH 可直接读。

示例包装脚本骨架：

```bat
@echo off
rem %TASK_JSON% 是任务 JSON；%OUT_DIR% 是成果目录
node "G:\路径\to\你的-dsh-包装器.js"
```

Agent 会在命令成功后扫描 `OUT_DIR` 并上传全部成果，在聊天中生成文件卡片。

### 3. 真实节点上线

Agent 使用 `CF_JOIN_KEY` 注册（默认 `creeper-dev`，生产环境请改掉）。每台机器用不同的 `--node-id`，能力标签按软件环境填写，例如：

```text
node-real-01   blender,render
node-ue-01     unreal,sequencer
node-unity-01  unity,vr
```

## 架构

一句话：**这是 DSH 的中转站，不是替代 DSH 的调度器**。DSH 仍在工作站本地执行；平台负责多人聊天、项目分线、素材中转、任务排队和多机分发。

```text
多人浏览器 / 项目群聊 / 图片视频
            │ HTTPS + WSS
            ▼
   苦力狗工厂中转站（Node.js，8687）
   账号 · 项目群聊 · 任务队列 · 能力匹配 · 素材仓库 · 成果索引
            ▲
            │ 机器主动外连 WSS（不暴露入站端口）
            ▼
   dsh-bridge.js（机房工作站）
            │ chat.request / task.assign
            ▼
   dsh --profile headless（每个项目一个 session）
            │ AGENTS.md 统一规则 + OUT_DIR
            ▼
   DeepSeek Harness / Blender / UE / Unity / 渲染器
            │
            └── 聊天回复 / 截图 / 录屏 / 报告 → 自动回到群聊与任务卡
```

> 也保留 `agent.js` 的固定命令模式：只跑任务、不需要聊天的场景可以继续用。

### 任务状态

```text
queued → assigned → running → review → done
                    │           └→ failed → retry → queued
                    └→ cancelled
```

- `queued` 等待匹配；
- `assigned` 已锁定节点，等待 Agent 接受；
- `running` 执行中，Agent 上报进度/日志；
- `review` 执行完成，等待人工验收；
- `done` 验收通过；`failed` 失败可重试。

## API 摘要

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | `/api/login` | 登录（cookie 会话） |
| GET | `/api/bootstrap` | 用户、项目/会话、节点、任务 |
| GET/POST | `/api/projects` | 项目列表/新建项目（自动建群聊，仅创建者和管理员可见） |
| PATCH | `/api/projects/:id` | 改项目名/描述/工作区/负责人 `chatNodeId`/能力要求 `requiredCapabilities` |
| GET | `/api/projects/:id/files` | 项目文件库（聊天附件 + 任务参考 + 成果） |
| POST | `/api/projects/:id/members` | 项目创建者/管理员添加团队成员 |
| DELETE | `/api/projects/:id/members/:userId` | 移除项目成员（不能移除创建者） |
| POST | `/api/projects/:id/invites` | 生成 7 天一次性外部邀请链接 |
| POST | `/api/projects/:id/fields` | 项目创建者/管理员添加自定义字段 |
| POST | `/api/projects/:id/milestones` | 添加项目里程碑 |
| PATCH | `/api/tasks/:id/milestone` | 关联/取消任务里程碑 |
| PATCH | `/api/tasks/:id/custom-fields` | 保存任务的项目字段值 |
| GET | `/api/invites/:token` | 公开读取邀请信息 |
| POST | `/api/invites/:token/join` | 外部人员注册/登录并加入项目 |
| GET/POST | `/api/rooms/:id/messages` | 项目消息与 `@数字人` 建任务 |
| POST | `/api/rooms/:id/attachments?name=` | 上传聊天附件（图片/视频/文本/压缩包/文档/3D） |
| GET | `/api/attachments/:id` | 查看/下载参考素材（用户或节点令牌） |
| GET/POST | `/api/tasks` | 任务列表/创建（可带 `inputAttachments`） |
| GET/PATCH | `/api/tasks/:id` | 任务详情/改状态/改派 |
| POST | `/api/tasks/:id/comments` | 添加任务评论，支持 `@显示名`/`@账号` |
| POST | `/api/tasks/:id/subtasks` | 添加子任务 |
| PATCH/DELETE | `/api/tasks/:id/subtasks/:subtaskId` | 勾选/删除子任务 |
| POST | `/api/tasks/:id/tags` | 添加任务标签 |
| DELETE | `/api/tasks/:id/tags/:tag` | 移除任务标签 |
| POST | `/api/tasks/:id/dependencies` | 添加前置任务（同项目、防循环） |
| DELETE | `/api/tasks/:id/dependencies/:blockerId` | 移除前置任务 |
| POST | `/api/tasks/:id/watch` | 关注/取消关注任务 |
| GET | `/api/notifications` | 当前用户通知与未读数 |
| POST | `/api/notifications/read` | 标记单条/全部通知已读 |
| POST | `/api/tasks/:id/retry` | 重试 |
| POST | `/api/tasks/:id/artifacts?name=` | 上传成果（用户 cookie 或节点令牌） |
| GET | `/api/artifacts/:id` | 预览/下载成果 |
| GET/PATCH | `/api/nodes/:id` | 节点详情/管理员编辑数字人 |
| POST | `/api/users` | 管理员创建成员 |
| WS | `/ws/app` | 浏览器实时消息/任务/节点 |
| WS | `/ws/agent` | 工作站注册、领任务、上报 |

消息体示例：`{ "text": "看这张参考图", "attachments": ["att_..."] }`  
任务体示例：`{ "title": "...", "roomId": "room_...", "inputAttachments": ["att_..."] }`

## 数据与安全

- 数据：`platform/data/db.json`、`platform/data/uploads/`（聊天素材和任务成果都在本机磁盘）。
- 密码：scrypt 加盐哈希；会话 cookie 为 HttpOnly、SameSite=Lax。
- 项目隔离：项目列表、消息、任务、附件、成果和实时 WS 事件都按项目成员过滤；管理员默认可见全部项目，外部成员只可见被邀请项目。
- 邀请：链接 token 7 天有效、一次性使用；外部人员通过链接注册的账号标记为 `external`，不会进入团队目录，也不能新建项目。
- Agent 接入：`CF_JOIN_KEY` + 注册后下发节点令牌；节点令牌只以 SHA-256 保存。
- 成果权限：节点只能给分配给自己的任务上传成果；成员只能操作自己创建/被分配的任务。
- 生产环境请套 HTTPS/WSS，修改默认密码和 `CF_JOIN_KEY`，不要直接暴露 8687。

## 测试

服务端与模拟 Agent 启动后：

```powershell
node platform\test-flow.js      # 登录 → 聊天 @小模 → 调度 → 模拟执行 → 成果
node platform\test-real.js      # 真实命令 Agent + demo-runner
node platform\test-security.js  # 登录失败、权限、错误 Join Key
node platform\ui-e2e.js         # 浏览器登录、表单建任务、看板、工作站、管理页
node platform\ui-human.js       # 人工任务分配与完成
node platform\mobile-test.js    # 390px 手机视口

# 10 轮 × 17 用例 = 170 次独立用户回放（平台 + 旧远控 + 邮件 dry-run）
node test\harness-sim\run.js
# 视觉报告（录屏 + 截图）：test\harness-sim\REPORT.html
# Markdown：test\harness-sim\REPORT.md
```

## 目录

```text
platform/
├─ server.js             # 调度中心 + 聊天 + API + WS
├─ agent-sim.js          # 模拟工作站（安全，无命令执行）
├─ agent.js              # 通用命令 Agent
├─ demo-runner.js        # 示例任务执行器（写 HTML 报告）
├─ demo-runner.bat
├─ start-sim.bat
├─ start-real-example.bat
├─ public/
│  ├─ index.html
│  ├─ css/app.css
│  └─ js/app.js
└─ data/                 # 运行时数据库、上传成果（git 忽略）
```

## 当前边界与下一步

- 首期只做 Web/H5；微信小程序需要 AppID、主体资质和审核，放二期，接同一套 API。
- 每台节点当前并发 1 个任务；后续按 `maxConcurrent` 扩展。
- 成果存本机磁盘，后续可替换为 NAS/MinIO/S3。
- 看板目前用状态列展示，拖拽是下一阶段。
- 远程桌面兜底仍由独立的「曜阳远控」提供（默认 8686），后续可嵌入任务详情页。
