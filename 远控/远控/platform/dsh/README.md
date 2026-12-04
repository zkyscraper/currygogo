# DSH 桥 · 机房工作站接入

平台只做「远程用户 ↔ 机房 DSH」的沟通层；**机房电脑上继续跑 DeepSeek Harness（DSH）**，不需要做 EXE。

```text
浏览器用户
   │ HTTPS / WSS
   ▼
苦力狗工厂平台（pm.currygogo.top）
   ▲
   │ WSS / HTTPS（机器主动外连）
   ▼
dsh-bridge.js（机房工作站常驻）
   │ stdin / stdout
   ▼
dsh --profile headless（真实 DSH）
   │
   └─ 项目工作区 / OUT_DIR → 成果回传
```

## 它解决什么

- **聊天**：用户在项目群里发消息，平台把消息、项目上下文和历史转给 DSH；DSH 的回复以数字人身份回到聊天，产物作为聊天附件。
- **任务**：用户在「任务」模式 @数字人，或从「新建任务」下发；桥用同一个 DSH session 执行，扫描 `OUT_DIR` 上传成果到任务卡。
- **规则只写一次**：[AGENTS.md](AGENTS.md) 会复制到每个项目工作区，DSH 自动读取；不需要每个项目写提示词。
- **上下文连续**：每个项目映射一个 DSH session，下一条消息用 `--session-id` 续跑，桥把映射存在本地 `bridge-state.json`。

## 自助接入（推荐）

不用手动填配置：

1. 管理员登录 `https://pm.currygogo.top/` →「管理」→「接入工作站」→「生成一次性接入码」；
2. 把生成的 `https://pm.currygogo.top/join?code=...` 链接发给机房电脑；
3. 机房电脑打开链接（或让 DSH 读这个页面），复制页面上的 PowerShell 命令执行；
4. 脚本会自动下载桥、写配置、启动，日志出现「注册成功」即完成。

一次性接入码 15 分钟内有效、只能使用一次；真 Key 和 Join Key 不会出现在公开页面上。

## 环境要求

- Windows / Linux 工作站，Node.js 18+
- 已安装 DeepSeek Harness，能找到 `dsh` / `dsh.cmd`
- **平台服务器**配一次 `DEEPSEEK_API_KEY`（LLM 网关用）；机房工作站默认不需要 Key

## 快速开始

1. 把 `platform/dsh-bridge.js`、`platform/dsh/`、项目根目录的 `package.json` 和 `node_modules/ws` 复制到机房工作站（或直接复制整个 `platform`）。
2. 安装依赖（如果只复制了源码）：

   ```powershell
   npm install --omit=dev
   ```

3. 配置：

   ```powershell
   Copy-Item platform\dsh\bridge.config.example.json platform\dsh\bridge.config.json
   notepad platform\dsh\bridge.config.json
   ```

   至少改 `joinKey`、`nodeId`、`name`、`dsh`、`dshHome`、`workspaces`。

4. **模型 Key 不用在机房配**。桥默认走平台 LLM 网关：
   - 平台服务器 `/etc/creeper-factory.env` 配一次 `DEEPSEEK_API_KEY`；
   - 桥注册后拿到节点令牌，DSH 通过 `DEEPSEEK_BASE_URL=https://pm.currygogo.top/llm/anthropic` 调用；
   - 真 Key 只在服务器，节点令牌泄露也只能调用网关，不能带走真 Key。

   如果你确实想让某台机器直连 DeepSeek，才在启动环境里设置 `DEEPSEEK_API_KEY` 并把 `useGateway` 设为 `false`。

5. 启动：

   ```powershell
   node platform\dsh-bridge.js --config platform\dsh\bridge.config.json
   ```

   看到「注册成功」后，平台「工作站」页会出现一台带 `dsh` 能力标签的节点。

6. 在平台项目群聊里：
   - 直接发消息 = 聊天，默认由唯一在线的 DSH 数字人回复；
   - 多个数字人在线时用 `@小模` 指定；
   - 切到「任务」再发 = 下发任务，走任务卡和成果回流。

## 本地 mock 测试（不需要 API Key）

先确认平台 ↔ 桥 ↔ 回复/任务闭环，不调真实模型：

```powershell
node platform\dsh-bridge.js `
  --server http://127.0.0.1:8687 `
  --join-key creeper-dev `
  --node-id node-dsh-mock `
  --name "DSH Mock" `
  --dsh "node F:\完整路径\platform\dsh\mock-dsh.js" `
  --dsh-home "$env:TEMP\dsh-mock-home" `
  --workspaces "$env:TEMP\dsh-mock-work"
```

mock 会返回固定文本，并在 `OUT_DIR` 写一个 md + 一个 svg，用来验证聊天附件和任务成果上传。

## 配置项

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `server` | `http://127.0.0.1:8687` | 平台地址；线上填 `https://pm.currygogo.top` |
| `joinKey` | `creeper-dev` | 平台的 `CF_JOIN_KEY` |
| `nodeId` | `node-dsh-01` | 本机节点 ID，每台机器唯一 |
| `name` | `DSH 工作站 01` | 节点显示名 |
| `digitalName` | `小模` | 数字人名；多台机器建议区分 |
| `digitalAvatar` | 名字首字 | 头像字 |
| `caps` | `dsh,blender,render` | 能力标签；`dsh` 会自动加 |
| `dsh` | `dsh` | DSH 命令；Windows 可填 `C:\DSH\...\dsh.cmd` |
| `dshHome` | `~/.dsh` | DSH 的 HOME，用于读取 session 映射 |
| `workspaces` | `platform/dsh-workspaces` | 每个项目的工作区根目录 |
| `useGateway` | `true` | 默认走平台 LLM 网关；设 `false` 才用本机 Key 直连 |
| `llmBaseUrl` | `<server>/llm/anthropic` | 平台 LLM 网关地址 |
| `llmSearchBaseUrl` | `<server>/llm` | 联网搜索等附属 API 的网关地址 |
| `permissionMode` | `workspace-write` | DSH 权限预设 |
| `approvalPolicy` | `never` | 无人值守必须为 `never` |
| `timeoutMinutes` | `30` | 单次执行超时 |

## 规则文件（重点）

`platform/dsh/AGENTS.md` 是**所有项目共用**的沟通契约，桥启动/切换项目时会复制到：

```text
<workspaces>/<roomId>/AGENTS.md
```

DSH 的原生 `AGENTS.md` 加载链会读取它（`$DSH_HOME/AGENTS.md` → 项目链），所以不需要每个项目重复写。项目级的 `AGENTS.md` 可以只写项目事实，不写沟通规则。

每个项目的输出目录：

```text
<workspaces>/<roomId>/out/<requestId 或 taskId>
```

桥会把这个绝对路径写进提示词，并设置同名环境变量 `OUT_DIR`。DSH 生成的交付物直接放这里，聊天产物会作为附件回传，任务产物上传到任务卡。

## 工作区与 session

- 每个平台项目 → 一个工作区 → 一个 DSH session。
- 新会话第一次执行后，桥从 `$DSH_HOME/storages/workspace.json` 找到该工作区新增的 `session-...`，写入 `bridge-state.json`。
- 后续聊天/任务带 `--session-id` 续跑。
- 换机器或删工作区时，删掉 `bridge-state.json` 即可重新建会话。

## 模型 Key 放在哪（推荐：平台网关）

```text
机房工作站                         平台服务器                       DeepSeek
dsh ── token ──► /llm/anthropic ── 真 Key ──► api.deepseek.com
```

- 真 `DEEPSEEK_API_KEY` 只放在平台服务器 `/etc/creeper-factory.env`，不发给机房。
- 桥注册后拿到节点令牌（`nodeToken`），在启动 DSH 时注入：
  - `DEEPSEEK_API_KEY=<nodeToken>`
  - `DEEPSEEK_BASE_URL=https://pm.currygogo.top/llm/anthropic`
  - `DEEPSEEK_SEARCH_BASE_URL=https://pm.currygogo.top/llm`
- 平台网关校验令牌哈希、替换成真 Key，再转发给 DeepSeek；流式响应原样回传。
- 换机器/重注册会换新令牌；真 Key 要换只改服务器一处，不用动机房。

> 这样机房电脑上不需要输入 Key；节点令牌泄露也只能调用网关，拿不到真 Key。平台侧仍建议给网关加每节点限额/用量统计，防止共享池被刷。

## 启动预检

新版桥启动时会先请求一次 `/llm/anthropic`（不带令牌），日志会直接告诉你问题：

- `LLM 网关预检：正常（无令牌 401，说明 Key 已配置）` → 可以正常跑；
- `503` → 平台服务器还没配 `DEEPSEEK_API_KEY`；
- `404` → `server` 指向的平台是旧版，或地址写错；
- `useGateway=false 且没有 DEEPSEEK_API_KEY` → 真实 DSH 会报 `MISSING_CREDENTIAL`，改成 `useGateway=true` 或配本地直连 Key。

> 如果启动日志里**没有**「模型凭据：平台 LLM 网关」这一行，说明你用的是旧版桥，请重新下载当前便携包。

## 实时工作状态

新版桥（`dsh-bridge-0.2.0` 起）用 `dsh --json` 读取 run 事件，从 `tool_call` 里提取当前动作，聊天状态条会显示：

- `正在打开 Blender`
- `正在导入模型`
- `正在渲染`
- `正在执行脚本`
- `正在读取 / 写入 xxx`
- `正在搜索 / 访问网页`

旧桥只会显示通用状态或三个点；如果状态条一直不动，先确认机房用的是最新便携包。DSH 的 `--json` 事件包括 `session`、`status`、`tool_call`、`tool_result`、`text`、`final`，桥不会把原始 JSON 当回复。

## 常见问题

**`MISSING_CREDENTIAL: llm-deepseek: no API key`**

两种可能：

- 走网关：平台服务器还没配 `DEEPSEEK_API_KEY`，网关会返回 503；在服务器 env 配好后重启 `creeper-factory`。
- 直连：`useGateway=false` 但本机没设 `DEEPSEEK_API_KEY`。

DSH 桌面端的账号登录凭据不会自动传给 headless CLI；这也是默认走平台网关的原因。

**`LLM 网关未配置 DEEPSEEK_API_KEY` / 503**

在服务器上设置一次（不会进 shell 历史）：

```bash
ssh -t root@182.92.10.98
read -s -p "DeepSeek API Key: " K; echo
grep -v '^DEEPSEEK_API_KEY=' /etc/creeper-factory.env > /tmp/cf.env
printf 'DEEPSEEK_API_KEY=%s\n' "$K" >> /tmp/cf.env
install -m 600 /tmp/cf.env /etc/creeper-factory.env
rm -f /tmp/cf.env
unset K
systemctl restart creeper-factory
```

或直接编辑：

```bash
sudo nano /etc/creeper-factory.env
# 加一行：DEEPSEEK_API_KEY=sk-...
sudo systemctl restart creeper-factory
```

**网关 401**

节点令牌无效或节点已离线。桥重连会重新注册并拿到新令牌；确认 `bridge` 节点在线。

**`spawn C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe ENOENT`**

DSH 在解析工作区/系统信息时找不到 PowerShell。先确认：

- 在工作区目录下手动运行 `dsh --profile headless --dump-config` 是否正常；
- 工作区不要用会被清理的临时目录；
- `dshHome` 指向真实的 `~/.dsh`。

**聊天一直没有回复**

- 平台「工作站」页看桥是否在线、`bridge` 是否为真；
- 看桥日志是否收到 `chat.request`、是否启动 DSH；
- 多台 DSH 在线时要用 `@数字人` 指定，否则平台会提示有多个对象。

**数字人重名**

默认示例节点和桥都叫「小模」时，任务会优先选在线的那个；建议用 `--digital-name` 给不同机器起不同名字，或在管理页改。

## 安全

- 真 `DEEPSEEK_API_KEY` 只放平台服务器 env，不落到机房；机房只有短期节点令牌。
- DSH 权限用 `workspace-write`，`approvalPolicy=never` 仅适用于无人值守的可信机房。
- 桥只执行启动时配置的 DSH 命令，不执行任务正文里的任意 shell；任务正文只作为 DSH 输入。
- 平台侧：聊天附件上传只允许处理中的节点请求；聊天回复只接受对应 `requestId` 的节点；LLM 网关只接受在线 bridge 节点的令牌。
- 网关日志只记录 node / path / status / 耗时，不记录 prompt 和 Key。
