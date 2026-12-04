# -*- coding: utf-8 -*-
"""Poll the QQ mailbox for replies / instructions tagged 「苦力怕工厂」.

Reads the last 7 days of INBOX, decodes headers and text bodies, and reports:
1. replies that reference the last sent Message-ID;
2. any message containing the 苦力怕工厂 marker (future instruction channel).

Never prints the SMTP/IMAP authorization code.
"""
import email
import imaplib
import json
import os
import re
import sys
from datetime import datetime, timedelta
from email.header import decode_header, make_header

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

CFG = r"G:\周老师2\VR GAME\VR GAME\_tools\report\.smtp.json"
MAIL_DIR = r"G:\周老师2\远控\mail"
SENT_RECORD = os.path.join(MAIL_DIR, "sent_report.json")
SENT_REPLIES = os.path.join(MAIL_DIR, "sent_replies.json")
PROCESSED_RECORD = os.path.join(MAIL_DIR, "processed_uids.json")
INBOX_DIR = os.path.join(MAIL_DIR, "inbox")
MARKER = "苦力怕工厂"


def load_json(path, default):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return default


def decode(value):
    try:
        return str(make_header(decode_header(value or "")))
    except Exception:
        return value or ""


def body_text(msg):
    parts = []
    if msg.is_multipart():
        for part in msg.walk():
            if part.get_content_type() in ("text/plain", "text/html"):
                try:
                    parts.append(part.get_content())
                except Exception:
                    pass
    else:
        try:
            parts.append(msg.get_content())
        except Exception:
            pass
    text = "\n".join(str(p) for p in parts)
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def main():
    cfg = load_json(CFG, None)
    sent = load_json(SENT_RECORD, {})
    if not cfg:
        print("NO_CONFIG")
        return 2

    since = (datetime.now() - timedelta(days=7)).strftime("%d-%b-%Y")
    imap = imaplib.IMAP4_SSL("imap.qq.com", 993)
    imap.login(cfg["user"], cfg["pass"])
    imap.select("INBOX", readonly=True)
    typ, data = imap.uid("search", None, "SINCE", since)
    uids = data[0].split() if typ == "OK" and data and data[0] else []
    uids = uids[-80:]
    print("SCAN_SINCE=%s UIDS=%d" % (since, len(uids)))

    sent_mid = sent.get("message_id", "")
    sent_time = sent.get("time", "")
    sent_replies = load_json(SENT_REPLIES, [])
    sent_ids = {
        str(r.get("message_id", "")).strip("<>")
        for r in sent_replies
        if isinstance(r, dict) and r.get("message_id")
    }
    sent_subjects = {
        str(r.get("subject", ""))
        for r in sent_replies
        if isinstance(r, dict) and r.get("subject")
    }
    if sent.get("message_id"):
        sent_ids.add(sent["message_id"].strip("<>"))
    if sent.get("subject"):
        sent_subjects.add(sent["subject"])
    processed = set(load_json(PROCESSED_RECORD, {"seen": []}).get("seen", []))
    hits = []
    for uid in uids:
        typ, items = imap.uid("fetch", uid, "(BODY.PEEK[])")
        if typ != "OK":
            continue
        raw = None
        for item in items:
            if isinstance(item, tuple):
                raw = item[1]
                break
        if not raw:
            continue
        msg = email.message_from_bytes(raw)
        subject = decode(msg.get("Subject"))
        sender = decode(msg.get("From"))
        to = decode(msg.get("To"))
        date = decode(msg.get("Date"))
        refs = " ".join(
            [
                decode(msg.get("In-Reply-To")),
                decode(msg.get("References")),
            ]
        )
        message_id = decode(msg.get("Message-ID"))
        uid_text = uid.decode() if isinstance(uid, bytes) else str(uid)
        if uid_text in processed:
            continue
        text = body_text(msg)
        has_marker = MARKER in subject or MARKER in text
        reply_subject = bool(re.match(r"^\s*(re|回复|答复)\s*[:：]", subject, re.I))
        same_thread = bool(sent_mid and sent_mid.strip("<>") in refs)
        is_reply = same_thread or (reply_subject and has_marker)
        is_sent_copy = bool(
            message_id.strip("<>") in sent_ids
            or (cfg["user"] in sender and subject in sent_subjects)
        )
        if (has_marker and not is_sent_copy) or is_reply:
            hit = {
                "uid": uid_text,
                "from": sender,
                "to": to,
                "subject": subject,
                "date": date,
                "is_reply": is_reply,
                "is_sent_copy": is_sent_copy,
                "snippet": text[:500],
            }
            hits.append(hit)
            if not is_sent_copy:
                folder = os.path.join(INBOX_DIR, "uid_" + uid_text)
                os.makedirs(folder, exist_ok=True)
                with open(os.path.join(folder, "body.txt"), "w", encoding="utf-8") as f:
                    f.write(text)
                with open(os.path.join(folder, "meta.json"), "w", encoding="utf-8") as f:
                    json.dump(hit, f, ensure_ascii=False, indent=2)
                with open(os.path.join(folder, "message.eml"), "wb") as f:
                    f.write(raw)

    imap.logout()
    result = {
        "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "sent_at": sent_time,
        "sent_message_id": sent_mid,
        "hits": hits,
    }
    os.makedirs(MAIL_DIR, exist_ok=True)
    with open(os.path.join(MAIL_DIR, "last_check.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    real = [h for h in hits if not h["is_sent_copy"]]
    print("HITS=%d REAL=%d" % (len(hits), len(real)))
    for hit in real:
        print("---")
        print("UID=%s" % hit["uid"])
        print("FROM=%s" % hit["from"])
        print("SUBJECT=%s" % hit["subject"])
        print("DATE=%s" % hit["date"])
        print("IS_REPLY=%s" % hit["is_reply"])
        print("SNIPPET=%s" % hit["snippet"][:300])
    if not real:
        print("NO_REPLY")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
