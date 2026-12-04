# -*- coding: utf-8 -*-
"""Extract a saved .eml body to UTF-8 text for a given IMAP UID."""
import email
import html
import re
import sys
from email import policy
from email.header import decode_header, make_header

if len(sys.argv) < 2:
    print("usage: extract_body.py <uid>")
    raise SystemExit(2)
uid = sys.argv[1]
path = rf"G:\周老师2\远控\mail\inbox\uid_{uid}\message.eml"
msg = email.message_from_bytes(open(path, "rb").read(), policy=policy.default)
texts = []
for part in msg.walk():
    if part.get_content_type() in ("text/plain", "text/html"):
        try:
            value = part.get_content()
        except Exception:
            continue
        if value:
            texts.append(value)
body = "\n\n".join(texts)
body = re.sub(r"<br\s*/?>", "\n", body, flags=re.I)
body = re.sub(r"</(div|p|li|tr)>", "\n", body, flags=re.I)
body = re.sub(r"<[^>]+>", " ", body)
body = html.unescape(body)
body = re.sub(r"[ \t]+", " ", body)
body = re.sub(r"\n{3,}", "\n\n", body).strip()
out = rf"G:\周老师2\远控\mail\inbox\uid_{uid}\body.txt"
with open(out, "w", encoding="utf-8") as f:
    f.write(body)
print("WROTE", out, len(body))
print("SUBJECT", str(make_header(decode_header(msg.get("Subject", "")))))
