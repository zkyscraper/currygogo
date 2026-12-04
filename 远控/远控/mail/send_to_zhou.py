# -*- coding: utf-8 -*-
"""Send the YaoYang Remote completion report to 周老师 via QQ SMTP.

The QQ SMTP authorization code is read from the existing shared config under
the VR GAME workspace and is never printed. All outgoing mail from this
assistant uses the display name 「苦力怕工厂」 and includes the name in the
subject, so future mailbox polling can recognize it as our channel.
"""
import json
import os
import smtplib
import ssl
import sys
import time
from email import policy
from email.message import EmailMessage
from email.utils import formataddr, make_msgid

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

CFG = r"G:\周老师2\VR GAME\VR GAME\_tools\report\.smtp.json"
OUTDIR = r"G:\周老师2\远控\mail"
TO = "33777220@qq.com"  # 周老师
FROM_NAME = "苦力怕工厂"
SUBJECT = "[苦力怕工厂] 曜阳远控已完成，30 项验收全部通过"

BODY = """周老师：

您好。向您汇报一下「曜阳远控」的完成情况。

这是一套可自托管的网页远程桌面：被控电脑运行一个约 50 KB 的 Windows 主机端，控制端只需要浏览器，不需要安装插件。

目前可用：
- 浏览器实时画面 + 键鼠控制，支持多显示器、四档画质、全屏
- 中文文字直接输入，双向剪贴板
- 共享文件夹内文件上传/下载，带进度
- 主机端断线后 60 秒内自动恢复
- 设备号 + 访问密码；密码哈希存储、一次性连接票据、失败限流、审计日志

验收情况：
- 30 项自动化验收全部通过，覆盖 HTTP/安全、会话协议、输入、剪贴板、文件、断线恢复，以及桌面和手机浏览器 UI
- 测试机环境：Windows 10，1920×1080，主机端与浏览器均实际运行

使用方式：
1. 在被控电脑运行 YaoyangAgent.exe，窗口会显示设备号和访问密码；
2. 浏览器打开服务地址，输入这两项即可连接。

详细说明在项目 README 中。您试用后如有修改意见，直接回复这封邮件即可；主题里的「苦力怕工厂」请保留。

—— 苦力怕工厂
2026-11-25
"""


def load_config():
    with open(CFG, encoding="utf-8-sig") as f:
        return json.load(f)


def build_message(cfg):
    msg = EmailMessage(policy=policy.SMTP)
    msg["From"] = formataddr((FROM_NAME, cfg["from"]), charset="utf-8")
    msg["To"] = TO
    msg["Subject"] = SUBJECT
    msg["Date"] = time.strftime("%a, %d %b %Y %H:%M:%S +0800", time.localtime())
    msg["Message-ID"] = make_msgid(domain="qq.com")
    msg.set_content(BODY, charset="utf-8")
    return msg


def main():
    dry = "--dry-run" in sys.argv
    cfg = load_config()
    msg = build_message(cfg)
    raw = msg.as_bytes()
    print("FROM_NAME=%s" % FROM_NAME)
    print("FROM=%s" % cfg["from"])
    print("TO=%s" % TO)
    print("SUBJECT=%s" % SUBJECT)
    print("MESSAGE_ID=%s" % msg["Message-ID"])
    print("SIZE=%d" % len(raw))
    if dry:
        print("DRY_RUN_OK")
        return 0

    host, port = cfg["host"], int(cfg["port"])
    print("SMTP %s:%s user=%s" % (host, port, cfg["user"]))
    try:
        if port == 465:
            smtp = smtplib.SMTP_SSL(host, port, timeout=60, context=ssl.create_default_context())
        else:
            smtp = smtplib.SMTP(host, port, timeout=60)
            smtp.ehlo()
            smtp.starttls(context=ssl.create_default_context())
            smtp.ehlo()
        smtp.login(cfg["user"], cfg["pass"])
        refused = smtp.send_message(msg)
        smtp.quit()
    except Exception as exc:
        print("MAIL_FAILED %r" % (exc,))
        return 2

    os.makedirs(OUTDIR, exist_ok=True)
    record = {
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "from_name": FROM_NAME,
        "from": cfg["from"],
        "to": TO,
        "subject": SUBJECT,
        "message_id": msg["Message-ID"],
        "refused": {k: v for k, v in (refused or {}).items()},
    }
    path = os.path.join(OUTDIR, "sent_report.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)
    print("MAIL_SENT")
    print("RECORD=%s" % path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
