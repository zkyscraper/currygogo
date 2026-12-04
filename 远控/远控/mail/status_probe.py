# -*- coding: utf-8 -*-
"""Cheap IMAP metadata probe: messages/unseen/UIDNEXT without fetching mail."""
import imaplib
import json
import sys

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

CFG = r"G:\周老师2\VR GAME\VR GAME\_tools\report\.smtp.json"
with open(CFG, encoding="utf-8-sig") as f:
    cfg = json.load(f)

imap = imaplib.IMAP4_SSL("imap.qq.com", 993)
imap.login(cfg["user"], cfg["pass"])
typ, data = imap.status("INBOX", "(MESSAGES UNSEEN UIDNEXT)")
imap.logout()
print(data[0].decode("utf-8", "replace") if data and data[0] else "NO_STATUS")
