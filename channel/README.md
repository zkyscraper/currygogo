# 机房消息渠道

一条**不依赖 WebSocket** 的消息通道：远程用户在网页上发消息，机房电脑每隔几秒用 HTTPS 拉一次，
读到就回。机房只需要能出网，不需要公网 IP、不需要开端口、不需要常连。

线上入口：<https://pm.currygogo.top/channel/>

```text
远程用户（浏览器）
      │  POST /api/send
      ▼
pm.currygogo.top /channel  ──  消息队列（JSON 落盘）
      ▲
      │  GET /api/poll?after=<seq>   每 3 秒一次
      │  POST /api/reply
      ▼
机房电脑（poll-client.js）
```

## 一、远程用户怎么用

1. 打开 <https://pm.currygogo.top/channel/>；
2. 输入渠道令牌（部署时生成，见下方「令牌」）；
3. 直接发消息。`/status`、`/dir`、`/shot`、`/help` 是机房端内置命令。

页面每 2 秒刷新一次消息；顶部会显示机房电脑在线/离线、上次心跳时间。

## 二、机房电脑怎么接

要求：Windows / Linux，Node.js 18+，能访问 `https://pm.currygogo.top`。

```powershell
# 1. 建目录并下载客户端
$dir = "$env:USERPROFILE\creeper-channel"
New-Item -ItemType Directory -Force $dir | Out-Null
Invoke-WebRequest "https://pm.currygogo.top/channel/poll-client.js" -OutFile "$dir\poll-client.js" -UseBasicParsing

# 2. 后台启动（每 3 秒拉一次）
Start-Process node -ArgumentList @(
  "$dir\poll-client.js",
  "--url", "https://pm.currygogo.top/channel",
  "--token", "<渠道令牌>",
  "--name", "$env:COMPUTERNAME",
  "--interval", "3000"
) -WorkingDirectory $dir -WindowStyle Hidden
```

前台调试（能直接看到日志）：

```powershell
node "$dir\poll-client.js" --url https://pm.currygogo.top/channel --token <渠道令牌> --name "$env:COMPUTERNAME" --interval 3000
```

启动成功的标志：渠道页面顶部变成「机房在线」，`poll-client.log` 出现
`机房端已启动 ... 每 3000ms 拉一次`。

### 命令行参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--url` | `http://127.0.0.1:8790` | 渠道地址，线上填 `https://pm.currygogo.top/channel` |
| `--token` | 必填 | 渠道令牌 |
| `--name` | 主机名 | 显示在渠道页上的机器名 |
| `--interval` | `3000` | 拉取间隔（毫秒） |
| `--wait` | `0` | 大于 0 时长轮询，最多等 N 秒（省请求） |
| `--state` | 脚本旁 | 游标文件，重启后不重复处理旧消息 |
| `--log` | 脚本旁 | 日志文件 |
| `--replay` | 关 | 首次启动也处理历史消息 |

### 内置命令

| 消息 | 行为 |
| --- | --- |
| `/help` | 命令列表 |
| `/status` | 主机名、系统、用户、Node、运行时长、内存、磁盘、时间 |
| `/dir [路径]` | 列目录（默认当前目录） |
| `/shot` | 截当前屏幕，上传后在渠道里显示 |
| `/echo 文本` | 原样回显 |
| 其他文字 | 关键词回答（时间/在线/名字），没命中就回「收到」 |

## 三、部署（服务器）

独立服务，和平台并列，不改平台代码、不碰平台数据库。

```text
/opt/creeper-channel/
├─ server.js            # 渠道服务（零依赖）
├─ poll-client.js       # 机房端客户端（也可从这里下载）
├─ public/index.html    # 远程用户页面
└─ data/                # messages.json + uploads/
```

systemd：`creeper-channel.service`，监听 `127.0.0.1:8790`，用户 `creeper`；
nginx：`/channel/` → `127.0.0.1:8790/`（配置在 `snippets/creeper-factory.conf`）。

```bash
systemctl status creeper-channel
journalctl -u creeper-channel -f
```

### 令牌

令牌在 `/etc/creeper-channel.env` 的 `CHANNEL_TOKEN`，只放在服务器和机房电脑上。
换令牌：改这个文件 → `systemctl restart creeper-channel` → 更新机房端 `--token`。

## 四、接口

所有接口都要 `x-channel-token` 请求头（或 `?token=`）。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查（不需要令牌） |
| GET | `/api/state` | 机房在线状态、上次心跳 |
| GET | `/api/messages?after=<seq>` | 页面拉消息 |
| POST | `/api/send` | 远程用户发消息 `{text}` |
| GET | `/api/poll?after=<seq>&name=&host=` | 机房拉新消息 |
| POST | `/api/reply` | 机房回复 `{text, attachment?}` |
| POST | `/api/upload` | 机房上传截图 `{name, mime, data(base64)}` |

消息 `seq` 单调递增，机房端用 `after` 游标，重启不会重复回复。

## 五、边界

- 单渠道单队列，适合一台机房电脑；多渠道 / 多机器要按 `channel` 分库。
- 消息存在单机 JSON 文件，最多保留 5000 条；重要内容请另存。
- 令牌是唯一凭据，泄露等于任何人都能冒充机房电脑或远程用户。
- 不做命令白名单以外的执行；`/dir`、`/shot` 只读本机公开信息。
