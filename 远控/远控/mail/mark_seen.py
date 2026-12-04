# -*- coding: utf-8 -*-
"""Mark QQ INBOX UIDs as processed so the 30-minute poller does not repeat them."""
import json
import os
import sys

PATH = r"G:\周老师2\远控\mail\processed_uids.json"

seen = []
if os.path.exists(PATH):
    try:
        with open(PATH, encoding="utf-8") as f:
            seen = list(json.load(f).get("seen", []))
    except Exception:
        seen = []

for uid in sys.argv[1:]:
    uid = str(uid).strip()
    if uid and uid not in seen:
        seen.append(uid)

with open(PATH, "w", encoding="utf-8") as f:
    json.dump({"seen": seen}, f, ensure_ascii=False, indent=2)
print("MARKED=%s TOTAL=%d" % (",".join(sys.argv[1:]), len(seen)))
