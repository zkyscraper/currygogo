# 苦力狗工厂 · Android App（uni-app 壳）

`https://pm.currygogo.top/` 的安卓壳：整个 App 就是一个全屏 WebView，加载平台首页（带 ☰ 菜单、项目、工作站）。

| 项 | 值 |
| --- | --- |
| 应用名称 | 苦力狗工厂 |
| AppID | `__UNI__56059CE` |
| 包名 | `com.currygogo.factory` |
| 当前版本 | 1.6.4（versionCode 164） |
| 签名 | 自有证书 `__uni__56059ce`，SHA1 `C0:68:53:E2:F0:56:CE:59:E7:A4:56:BA:87:E4:7D:88:06:91:DF:CA`，有效期到 2126-11-05 |
| 已打出的包 | `dist\苦力狗工厂-1.6.4.apk`（约 15.5 MB）；线上 `/downloads/app-latest.apk` 与 `/downloads/app-1.6.4.apk` 均已替换 |

## 打新包

```powershell
powershell -ExecutionPolicy Bypass -File "F:\周少聪\苦力怕工厂\苦力狗工厂\build-apk.ps1"
```

前提：HBuilderX 已登录 DCloud 账号（云打包必须），且已装 `launcher`、`app-safe-pack`、`amazon-corretto` 插件；当前会话先设签名密码 `$env:KLG_CERT_PASS`（密码不进仓库，脚本缺它会直接报错）。

## 改什么

- **换站点**：`pages\index\index.vue` 顶部的 `SITE`（默认 `https://pm.currygogo.top/`）。改成
  `https://pm.currygogo.top/channel/` 就是只显示消息渠道的旧形态。
- **版本号**：`manifest.json` 的 `versionName` / `versionCode`，发新版务必 +1。
- **图标**：`static\icons\*.png`（72/96/144/192），源图 `static\icon-1024.png`；1.6.4 起图案按 90% 居中、四周各留约 5% 窄边，源图备份在 `.shots\apk-icons-backup-20261203-1400`。
- **权限**：`manifest.json` → `app-plus.distribute.android.permissions`。

> 只改网页（html/css/js）不用重新打包 —— App 每次启动都从服务器加载 live 页面，改完部署到服务器就生效；只有改 `SITE`/`TOKEN`/图标/权限才需要重打包。

## 登录

平台走账号密码登录，登录态存在 WebView 的 Cookie 里，登录一次之后会一直保持。

消息渠道页（`https://pm.currygogo.top/channel/`）另有一套渠道令牌机制，那个页面支持 `?token=` 预置（`index.html` 里的 `adoptTokenFromUrl()`），读到就写进 localStorage 并从地址栏抹掉。

## 打包用的证书

| 文件 | 说明 |
| --- | --- |
| `F:\certs\klg-factory.jks` | 打包实际用的 JKS（密码不进仓库，见本地密码库；别名 `__uni__56059ce`） |
| `F:\certs\苦力狗工厂-原始PKCS12.keystore` | DCloud 下载的原始 PKCS12 备份 |
| `android\苦力狗工厂.jks` | 同一份 JKS 的项目内副本 |

> 证书和密码丢了就再也发不出能覆盖安装的更新包，务必留一份在云盘/U 盘。
