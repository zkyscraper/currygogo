# 访问方式与部署建议

## 当前线上部署（2026-11-26 起）

- 入口：`https://pm.currygogo.top/`
- 主机：Ubuntu 22.04，`182.92.10.98`
- 应用：`/opt/creeper-factory`，systemd 服务名 `creeper-factory`，只监听 `127.0.0.1:8687`
- 数据：`/opt/creeper-factory/data/db.json` + `uploads/`（全新数据库，未迁移本机演示数据）
- 环境变量：`/etc/creeper-factory.env`（仅 root 可读；含 `CF_JOIN_KEY`、`CF_ADMIN_PASSWORD`、`CF_MEMBER_PASSWORD`、`DEEPSEEK_API_KEY`）
- 模型网关：`DEEPSEEK_API_KEY` 是真 DeepSeek Key，只放服务器；机房桥用节点令牌访问 `/llm/anthropic`，不接触真 Key
- 反向代理：`/etc/nginx/conf.d/pm.currygogo.top.conf` + `/etc/nginx/snippets/creeper-factory.conf`
- Agent 接入：`wss://pm.currygogo.top/ws/agent`（Agent 的 `--server` 填 `https://pm.currygogo.top`，程序会自动换成 wss）
- 旧「彭州设计取景工具」的 `/api`、`/combu`、`/sync` 已在该域名下线；原 vhost 备份在 `/etc/nginx/conf.d/pm.currygogo.top.conf.bak.creeper.*`

反向代理相关环境变量：

- `CF_TRUST_PROXY=1`：信任 nginx 传来的 `X-Real-IP`，并据此设置 Secure Cookie、登录限流按真实 IP 计算。
- `CF_MEMBER_PASSWORD`：只在首次创建 `db.json` 时用于生成默认 `member` 账号；之后改环境变量不会覆盖已有密码。

常用运维命令：

```bash
systemctl status creeper-factory
journalctl -u creeper-factory -f
sudo grep CF_JOIN_KEY /etc/creeper-factory.env
sudo systemctl restart creeper-factory
```

> 管理员密码只在首次创建 `db.json` 时由 `CF_ADMIN_PASSWORD` 写入；之后修改环境变量不会覆盖已有密码，请在页面「管理 → 修改我的密码」里改。

### 机房 DSH 桥（每台工作站）

机房电脑继续跑 DeepSeek Harness，平台只做沟通层，不需要机房 EXE，也不需要每台输入模型 Key：

- **平台服务器**配一次真 Key：`/etc/creeper-factory.env` 里的 `DEEPSEEK_API_KEY`；
- **机房桥**只配 `server` / `joinKey` / `nodeId` / `dsh` 等，默认走 `https://pm.currygogo.top/llm/anthropic` 网关；
- 网关校验节点令牌，再替换成真 Key 转发到 DeepSeek；真 Key 不出服务器。

```powershell
node platform\dsh-bridge.js --config platform\dsh\bridge.config.json
```

- 每台机器用不同的 `nodeId` / `digitalName`；
- `joinKey` 用平台的 `CF_JOIN_KEY`；
- 配置与常见问题见 [dsh/README.md](dsh/README.md)。

## 先回答：现在需要买服务器吗？

**不需要。** 先用这台电脑把一台真实工作站跑通：

- 同一台电脑：`http://127.0.0.1:8687`
- 同一局域网：`http://192.168.0.109:8687`（IP 可能变化，以启动日志为准）
- 默认账号：`admin / admin123`，成员 `member / member123`

如果周老师不在同一局域网，再选下面的方式。

---

## 方式 A：内网穿透（临时试用，最快）

### Cloudflare 临时隧道（免注册）

1. 下载 Windows 版 `cloudflared.exe`：
   `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe`
2. 放到 `platform\tools\cloudflared.exe`。
3. 运行：

```powershell
cd G:\周老师2\远控
.\platform\tools\cloudflared.exe tunnel --url http://127.0.0.1:8687
```

4. 终端会输出一个 `https://xxxx.trycloudflare.com` 地址，把它发给周老师即可。
5. 隧道是临时的，关掉窗口就失效；地址每次可能变化。

> 公网暴露前必须：
> - 在“管理 → 修改我的密码”改掉默认密码；
> - 修改 `CF_JOIN_KEY` 后再启动平台；
> - 不要把 8687 直接映射到公网。

### Tailscale / ZeroTier（私有网络，较稳）

两台电脑都安装 Tailscale 并登录同一账号，周老师访问这台机器的 Tailscale IP：

```text
http://100.x.x.x:8687
```

不需要公网 IP，也不需要开放端口；适合长期小团队使用。

---

## 方式 B：正式服务器（长期）

建议一台 1 核 2G 的云服务器即可（阿里云/腾讯云/轻量应用服务器）：

1. 安装 Node.js 18+，把项目复制到服务器。
2. 启动：

```bash
cd /opt/creeper-factory
npm install
CF_JOIN_KEY='换成随机长字符串' CF_ADMIN_PASSWORD='换成强密码' \
  PLATFORM_PORT=8687 node platform/server.js
```

3. 用 Caddy 反代并自动 HTTPS：

```caddyfile
factory.example.com {
    reverse_proxy 127.0.0.1:8687
}
```

4. 浏览器访问 `https://factory.example.com`；机房 Agent 的 `--server` 改为：

```text
wss://factory.example.com/ws/agent
```

Agent 主动外连，机房不需要公网 IP，也不需要端口映射。

### 数据与备份

```text
platform/data/db.json      # 用户、会话、节点、任务
platform/data/uploads/     # 成果文件
```

定期备份整个 `platform/data/`。当前是本机磁盘存储，后续可替换 NAS/MinIO/S3。

---

## 防火墙

局域网访问需要放行 TCP 8687（管理员 PowerShell）：

```powershell
New-NetFirewallRule -DisplayName "CreeperFactory 8687" `
  -Direction Inbound -Protocol TCP -LocalPort 8687 -Action Allow
```

正式部署只对公网开放 443（Caddy），8687 只监听 `127.0.0.1`。

---

## 安全清单

- [ ] 修改默认管理员密码
- [ ] 修改 `CF_JOIN_KEY`，不要用 `creeper-dev`
- [ ] 公网入口使用 HTTPS/WSS，不直接暴露 8687
- [ ] 定期备份 `platform/data/`
- [ ] 只给可信成员创建账号
- [ ] Agent 只配置固定命令/包装脚本，不接受任务正文里的任意命令
