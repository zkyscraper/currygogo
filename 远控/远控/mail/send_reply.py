# -*- coding: utf-8 -*-
"""Reply through QQ SMTP using the fixed 苦力怕工厂 identity.

Usage:
  python send_reply.py --subject "回复：..." --body-file body.txt
  python send_reply.py --subject "..." --body "..." --attach file.zip

Only 33777220@qq.com (周老师 / the user) is allowed as recipient. Every mail
includes the 苦力怕工厂 marker in subject and body. The authorization code is
read from the shared config and never printed.
"""
import argparse
import json
import mimetypes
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
FROM_NAME = "苦力怕工厂"
MARKER = "苦力怕工厂"
ALLOWED = {"33777220@qq.com"}


def load_json(path, default):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return default


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--to", default="33777220@qq.com")
    parser.add_argument("--subject", required=True)
    parser.add_argument("--body")
    parser.add_argument("--body-file")
    parser.add_argument("--in-reply-to", default="")
    parser.add_argument("--attach", action="append", default=[])
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if args.to not in ALLOWED:
        print("RECIPIENT_NOT_ALLOWED %s" % args.to)
        return 3

    body = args.body or ""
    if args.body_file:
        with open(args.body_file, encoding="utf-8") as f:
            body = f.read()
    if not body.strip():
        print("EMPTY_BODY")
        return 4

    subject = args.subject
    if MARKER not in subject:
        subject = "[%s] %s" % (MARKER, subject)
    if MARKER not in body:
        body = body.rstrip() + "\n\n—— 苦力怕工厂\n" + time.strftime("%Y-%m-%d")

    cfg = load_json(CFG, None)
    if not cfg:
        print("NO_CONFIG")
        return 2

    msg = EmailMessage(policy=policy.SMTP)
    msg["From"] = formataddr((FROM_NAME, cfg["from"]), charset="utf-8")
    msg["To"] = args.to
    msg["Subject"] = subject
    msg["Date"] = time.strftime("%a, %d %b %Y %H:%M:%S +0800", time.localtime())
    msg["Message-ID"] = make_msgid(domain="qq.com")
    if args.in_reply_to:
        msg["In-Reply-To"] = args.in_reply_to
        msg["References"] = args.in_reply_to
    msg.set_content(body, charset="utf-8")

    total = 0
    for path in args.attach:
        if not os.path.isfile(path):
            print("ATTACHMENT_MISSING %s" % path)
            return 5
        size = os.path.getsize(path)
        total += size
        if total > 20 * 1024 * 1024:
            print("ATTACHMENTS_TOO_LARGE")
            return 6
        ctype, encoding = mimetypes.guess_type(path)
        if ctype is None or encoding is not None:
            ctype = "application/octet-stream"
        maintype, subtype = ctype.split("/", 1)
        with open(path, "rb") as f:
            msg.add_attachment(
                f.read(),
                maintype=maintype,
                subtype=subtype,
                filename=os.path.basename(path),
            )

    print("FROM_NAME=%s TO=%s SUBJECT=%s MID=%s ATTACH_MB=%.2f" % (
        FROM_NAME, args.to, subject, msg["Message-ID"], total / 1048576
    ))
    if args.dry_run:
        print("DRY_RUN_OK")
        return 0

    host, port = cfg["host"], int(cfg["port"])
    try:
        if port == 465:
            smtp = smtplib.SMTP_SSL(host, port, timeout=120, context=ssl.create_default_context())
        else:
            smtp = smtplib.SMTP(host, port, timeout=120)
            smtp.ehlo()
            smtp.starttls(context=ssl.create_default_context())
            smtp.ehlo()
        smtp.login(cfg["user"], cfg["pass"])
        refused = smtp.send_message(msg)
        smtp.quit()
    except Exception as exc:
        print("MAIL_FAILED %r" % (exc,))
        return 2

    record = {
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "from_name": FROM_NAME,
        "to": args.to,
        "subject": subject,
        "message_id": msg["Message-ID"],
        "in_reply_to": args.in_reply_to,
        "attachments": args.attach,
        "refused": {k: v for k, v in (refused or {}).items()},
    }
    os.makedirs(OUTDIR, exist_ok=True)
    history = os.path.join(OUTDIR, "sent_replies.json")
    records = load_json(history, [])
    if not isinstance(records, list):
        records = []
    records.append(record)
    with open(history, "w", encoding="utf-8") as f:
        json.dump(records, f, ensure_ascii=False, indent=2)
    print("MAIL_SENT")
    return 0


if __name__ == "__main__":
    sys.exit(main())
