# 曜阳远控 · YaoYang Remote

> **2026-11-25 方向调整**：新增「苦力狗工厂」——面向 **DCC 制作 / 展厅集成** 的工作站协同平台，入口见 [platform/README.md](platform/README.md)。  
> 原「曜阳远控」保留为任务异常时的远程桌面兜底，不再作为主产品。

> 像向日葵一样，用浏览器远程控制 Windows。无需客户端插件，画面、键鼠、剪贴板、文件都走一条 WebSocket。

曜阳远控是一套**可自托管**的网页远程桌面：被控电脑运行一个 50 KB 的主机端，控制端只需要现代浏览器。服务器由你自己部署，设备号、访问密码、会话记录都留在你的机器上。

![落地页](docs/landing.png)

---

## 功能

| 能力 | 说明 |
| --- | --- |
| 浏览器远程桌面 | 主机端采集屏幕，JPEG 帧通过 WebSocket 实时传输，可调画质/帧率/缩放 |
| 键鼠直控 | Windows 原生 `SendInput` 注入，支持组合键、拖拽、滚轮、多显示器坐标映射 |
| 中文文字输入 | 通过 Unicode 逐字注入，不受输入法影响，适合中文、长文本、特殊字符 |
| 双向剪贴板 | 主机复制 → 浏览器；浏览器输入 → 主机。支持自动同步到本机剪贴板（HTTPS） |
| 文件互传 | 远端共享文件夹内浏览、上传、下载，带实时进度；与画面复用同一条 WebSocket |
| 多显示器 | 自动识别所有屏幕，会话中随时切换 |
| 断线恢复 | 主机端掉线后保留会话 60 秒，主机端重连即恢复画面；控制端刷新可凭恢复令牌继续 |
| 安全准入 | scrypt 密码、一次性票据、设备令牌、失败限流、单会话独占、审计日志 |
| 全屏与画质 | 四档画质预设，全屏、适应窗口、实时延迟/帧率/码率显示 |

**当前版本只支持 Windows 作为被控端**（Windows 10 / 11 自带 .NET Framework 4.8）。浏览器端不限系统。

---

## 快速开始

### 1. 环境

- Node.js 18+（只在服务器上需要）
- Windows 10 / 11（被控电脑）
- .NET Framework 4.5+（Win10/11 自带；编译主机端需要 `csc.exe`）

### 2. 启动服务

在项目根目录执行：

```powershell
npm install
npm run build:agent
.\start.ps1
```

如果 PowerShell 执行策略拦截：

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

也可以直接双击 **`start.bat`**。`start.ps1` 会检查依赖，缺少主机端时自动编译，然后在 `http://127.0.0.1:8686` 启动。

启动后控制台会打印本机与局域网地址，例如：

```text
http://127.0.0.1:8686
http://192.168.1.10:8686
```

### 3. 在被控电脑运行主机端

把 `agent\dist\YaoyangAgent.exe` 复制到被控电脑（或直接在网页上点“下载 Windows 主机端”），双击运行。窗口会显示：

```text
设备号：526 908 431
访问密码：K7M2QX
设备名称：设计工作站
```

主机端第一次运行会在 `%APPDATA%\YaoyangRemote\agent-config.json` 创建设备身份，并自动连接编译时写入的服务器地址。**保持窗口运行**，关闭窗口即断开。

### 4. 连接

在任意设备的浏览器打开服务地址，输入 9 位设备号与 6 位访问密码，点击“连接远程桌面”。

进入会话后：

1. 点击画面捕获键盘；
2. 鼠标点击/拖拽/滚轮直接操作远端；
3. 右上角切换画质、显示器、全屏；
4. 左侧工具栏打开文件传输和剪贴板；
5. 按 `Esc` 释放键盘，`F11` 全屏，断开按钮结束会话。

---

## 主机端

### 命令行参数

```powershell
YaoyangAgent.exe --server ws://192.168.1.10:8686/ws/agent --name "办公室电脑"
```

参数会写回配置文件，下次启动继续使用。服务器 IP 变化后，用这种方式更新即可，无需重新编译。

### 控制台命令

| 命令 | 作用 |
| --- | --- |
| `pass` | 重置访问密码（同步到服务器，旧恢复令牌立即失效） |
| `name <名称>` | 修改设备名称 |
| `id` | 重新显示设备号与密码 |
| `folder` | 打开共享文件夹 |
| `status` | 查看连接与会话状态 |
| `help` | 查看帮助 |
| `quit` | 退出主机端 |

### 配置文件

```text
%APPDATA%\YaoyangRemote\agent-config.json
```

包含服务器地址、设备号、访问密码、设备令牌。密码以明文保存在本机配置中，请确保 Windows 账户与磁盘安全。

### 共享文件夹

```text
C:\Users\<用户名>\Downloads\YaoyangRemote
```

文件传输被严格限制在这个目录内，浏览器不能读取共享目录以外的路径。单文件上限 4 GB；浏览器下载会把文件放在内存中，超大文件请分卷。

### 重新生成设备身份

删除配置文件后重新运行主机端即可。若服务器里残留旧设备记录，不影响新设备号注册；需要清理时可停止服务后编辑 `data/devices.json`。

---

## 架构

```text
┌──────────────────┐      WS / WSS      ┌──────────────────┐      WS / WSS      ┌──────────────────┐
│  浏览器控制端     │ ◄────────────────► │  Node.js 服务     │ ◄────────────────► │ Windows 主机端    │
│  Canvas + JS      │   JSON + 二进制帧   │  鉴权 / 会话 / 中继 │   屏幕 / 输入 / 文件 │  C# + SendInput   │
└──────────────────┘                    └──────────────────┘                    └──────────────────┘
```

- 浏览器和主机端都**主动连接服务器**，因此被控电脑不需要公网 IP 或端口映射。
- 服务器是唯一需要暴露的组件。它不解析画面内容，只做鉴权、配对与二进制转发。
- 主机端只在有控制端接入时采集屏幕；静态画面自动跳过编码，动作时立即恢复。

### 协议摘要

文本消息为 JSON：

```json
{ "type": "input", "a": "m", "x": 640, "y": 360 }
{ "type": "key", "vk": 65, "down": true, "ext": false }
{ "type": "clipboard", "text": "..." }
{ "type": "quality", "fps": 15, "quality": 66, "scale": 0.85 }
```

二进制帧头 20 字节（大端）：

```text
'S' 'R' | version | monitor | width u16 | height u16 | seq u32 | elapsedMs u32 | jpegLength u32 | JPEG...
```

文件分块 16 字节头：

```text
'S' 'F' | direction | flags | transferId u32 | offset u32 | length u32 | payload...
```

---

## 安全设计

- **密码不落明文**：服务器只保存 `scrypt` 加盐哈希（N=16384, r=8, p=1），校验使用恒定时间比较。
- **一次性连接票据**：控制端密码通过 HTTP API 校验后签发 60 秒、绑定 IP、只能使用一次的票据；浏览器 WebSocket 不重复传密码。
- **设备令牌**：主机端首次注册获得 256 位随机令牌，后续重连优先用令牌；令牌只保存 SHA-256。
- **失败限流**：控制端 5 分钟内最多 6 次失败；主机端握手单独限流；超限封禁 60–90 秒。
- **单会话独占**：同一设备同时只允许一个控制端，后加入者会收到明确的“正在被控制”。
- **会话恢复令牌**：控制端断线后 30 分钟内可凭 256 位令牌恢复；主机端改密码会立即失效全部恢复令牌。
- **来源校验**：WebSocket 校验 `Origin` 与 `Host`，防止跨站 WebSocket 劫持；反向代理改写 Host 时用 `ALLOWED_ORIGINS` 放行。
- **审计日志**：`data/audit.log` 记录设备注册、上下线、鉴权失败、会话起止、密码轮换，超过 4 MB 自动轮转。
- **最小暴露面**：文件访问被限制在共享目录；静态服务器防目录穿越；所有响应带 CSP、`X-Frame-Options: DENY`、`nosniff`。

### 重要提醒

默认的 `http://局域网IP:8686` 是**明文 HTTP/WS**。它适合可信局域网，不适合直接暴露到公网。公网使用请务必套 HTTPS/WSS；否则设备号、密码、画面和输入都可能被链路中间人看到。

主机端以当前 Windows 用户权限运行，**不能操作以管理员身份运行的窗口**（UAC 边界）。需要控制提权窗口时，用管理员身份启动主机端。

---

## 部署到公网（HTTPS）

### Caddy（推荐）

```caddyfile
remote.example.com {
    reverse_proxy 127.0.0.1:8686
}
```

Caddy 会自动申请证书并代理 WebSocket，页面使用 `https://remote.example.com`，浏览器会自动改用 `wss://`。建议同时设置：

```powershell
$env:TRUST_PROXY = '1'
```

让限流使用真实的 `X-Forwarded-For` 地址。若反向代理改写了 Host，额外设置：

```powershell
$env:ALLOWED_ORIGINS = 'https://remote.example.com'
```

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name remote.example.com;

    ssl_certificate     /etc/letsencrypt/live/remote.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/remote.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8686;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

部署后建议只对公网开放 443，8686 仅监听内网/本机。主机端的 `--server` 要改成 `wss://remote.example.com/ws/agent`。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8686` | 服务端口 |
| `HOST` | `0.0.0.0` | 监听地址；只想本机访问可设为 `127.0.0.1` |
| `TRUST_PROXY` | 关闭 | 设为 `1` 时使用 `X-Forwarded-For` 作为限流 IP |
| `ALLOWED_ORIGINS` | 空 | 额外允许的 WebSocket Origin，逗号分隔 |
| `YAOYANG_DATA` | `./data` | 设备库与审计日志目录 |

---

## 画质与带宽

| 预设 | 帧率上限 | JPEG 质量 | 缩放 | 适用场景 |
| --- | --- | --- | --- | --- |
| 高清 | 20 fps | 80 | 100% | 局域网、看文字/设计稿 |
| 均衡 | 15 fps | 66 | 85% | 默认，局域网/一般宽带 |
| 流畅 | 12 fps | 58 | 72% | 跨运营商、移动网络 |
| 省流 | 8 fps | 45 | 50% | 弱网、只做简单操作 |

1080p 桌面在“均衡”下大约 8–15 Mbps；画面静止时会显著下降。当前使用 JPEG 帧，不是 H.264/VP9，带宽高于商业串流方案，但胜在零插件、易部署。

---

## 测试

测试脚本需要服务端与主机端都在运行。

```powershell
# 30 项验收：HTTP / 协议 / 输入 / 剪贴板 / 文件 / 恢复 / UI
npm run test:qa

# 冒烟：鉴权、首帧、显示器、文件列表、延迟
npm run test:smoke

# 完整：画面、鼠标、剪贴板双向、文件上传/下载
npm run test:e2e

# 键盘：打开临时 WinForms 文本框，验证中文输入与组合键
npm run test:keyboard

# 断线恢复：结束主机端并自动重启，验证 60 秒内恢复
npm run test:reconnect

# 10 轮 × 17 用例 = 170 次独立用户回放：平台 + 旧远控 + 邮件 dry-run
node test\harness-sim\run.js
# 视觉报告（录屏 + 截图）：test\harness-sim\REPORT.html
# Markdown：test\harness-sim\REPORT.md
```

`test:e2e` 与 `test:qa` 会移动主机鼠标、写入剪贴板，并在共享目录创建测试文件后删除；请勿在正在工作的桌面上运行。`test:qa` 还会临时结束并重启主机端进程。

最近一次 30 项验收的结果与用例明细见 [test/QA-REPORT.md](test/QA-REPORT.md)。

`npm run shot` 用于生成界面截图，需要本机有 Edge/Chrome 或 Playwright Chromium。

---

## 常见问题

**主机端一直显示“正在连接服务器”**

- 确认服务器已启动，端口未被防火墙拦截；
- 检查 `%APPDATA%\YaoyangRemote\agent-config.json` 里的 `ServerUrl` 是否是当前服务器地址；
- 服务器 IP 变了：重新运行 `YaoyangAgent.exe --server ws://新IP:8686/ws/agent`。

**提示“主机端当前离线”**

主机端窗口被关闭、进程崩溃或网络断开。重新启动主机端；控制端在 60 秒内会自动恢复，超时则重新连接。

**下载按钮 404**

主机端还没编译。在项目根目录执行 `npm run build:agent`，然后刷新页面。

**点击画面没有反应**

需要先点击画面捕获键盘和鼠标。底部出现“键盘已捕获”即成功；按 `Esc` 释放。部分浏览器保留快捷键（如 `Ctrl+W`、`Alt+Tab`）无法发送给远端。

**剪贴板读取/自动同步不可用**

浏览器只在 HTTPS 或 `localhost` 下开放 Clipboard API。局域网 HTTP 访问时，可以在面板里手动复制/粘贴文本；或按上面的方式配置 HTTPS。

**无法发送 `Ctrl+Alt+Delete`**

这是 Windows 安全桌面（SAS）保护，普通应用无法通过 `SendInput` 注入。请在远端本机操作，或使用远程管理工具的安全组合键通道。

**多显示器切换后画面空白**

等待 1–2 秒让主机端重新采集；如果仍空白，切换回显示器 1 或点击“刷新”。显示器热插拔后，主机端会在下一次会话上报新的显示器列表。

---

## 目录结构

```text
yaoyang-remote/
├─ server/
│  ├─ server.js        # HTTP + WebSocket 鉴权/配对/中继
│  ├─ config.js        # 端口、路径、环境变量
│  ├─ security.js      # scrypt、令牌、限流
│  └─ store.js         # 设备库、审计日志
├─ public/
│  ├─ index.html       # 落地页 + 连接入口
│  ├─ session.html     # 远程会话界面
│  ├─ css/             # base / landing / session
│  └─ js/              # landing / session
├─ agent/
│  ├─ src/Agent.cs     # Windows 主机端（采集、注入、剪贴板、文件）
│  ├─ build.ps1        # csc 编译脚本
│  ├─ app.manifest     # DPI 感知
│  ├─ ServerDefaults.cs
│  └─ dist/YaoyangAgent.exe
├─ test/               # smoke / e2e / keyboard / reconnect / UI
├─ data/               # 运行时设备库、审计日志（git 忽略）
├─ docs/landing.png
├─ start.ps1 / start.bat / build-agent.bat / start-agent.bat
└─ package.json
```

---

## 已知限制

- 被控端仅 Windows；控制端浏览器需要支持 Canvas、WebSocket、`createImageBitmap`。
- 当前是 JPEG 帧传输，没有 H.264/VP9 硬件编码，带宽占用高于商业方案。
- 没有声音转发、没有文件断点续传、没有多控制端协同。
- 没有“主机端弹窗确认”二次准入；当前以设备号 + 密码为唯一准入门槛。
- 主机端是控制台程序，不是托盘应用；关闭窗口即退出。
- 文件下载在浏览器内存中拼装，超大文件（>800 MB）会有内存压力。
- 浏览器保留的系统级快捷键无法转发；`Ctrl+Alt+Delete` 不支持。
- 会话恢复令牌保存在 `sessionStorage`，共享浏览器环境请手动断开并关闭标签页。

---

## 说明

本项目是一个独立的远程桌面实现，与“向日葵”及其商标无关；请只用于**你拥有或获得明确授权**的设备。远程控制软件具有完整操作能力，部署和授权前请确认合规要求。

如果这个项目对你有帮助，欢迎继续扩展：H.264 编码、主机端托盘/确认弹窗、多用户权限、文件断点续传、WebRTC 直连等。


