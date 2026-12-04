# -*- coding: utf-8 -*-
"""Lightweight IMAP probe: print the newest INBOX UIDs without downloading mail.

Used by the 30-minute poller to avoid a full body fetch when nothing changed.
"""
import imaplib
import json
import sys

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

CFG = r"G:\周老师2\VR GAME\VR GAME\_tools\report\.smtp.json"

with open(CFG, encoding="utf-8-sig") as f:
    cfg = json.load(f)

imap = imaplib.IMAP4_SSL("imap.qq.com", 993)
imap.login(cfg["user"], cfg["pass"])
imap.select("INBOX", readonly=True)
typ, data = imap.uid("search", None, "ALL")
uids = [int(x) for x in data[0].split()] if typ == "OK" and data and data[0] else []
imap.logout()
print("COUNT=%d MAX_UID=%s LAST=%s" % (
    len(uids), max(uids) if uids else 0, ",".join(str(u) for u in uids[-5:])
))
