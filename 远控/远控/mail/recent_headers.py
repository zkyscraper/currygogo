import imaplib, json, email, sys
from email.header import decode_header, make_header
sys.stdout.reconfigure(encoding='utf-8')
cfg=json.load(open(r'G:\周老师2\VR GAME\VR GAME\_tools\report\.smtp.json',encoding='utf-8-sig'))
m=imaplib.IMAP4_SSL('imap.qq.com',993); m.login(cfg['user'],cfg['pass']); m.select('INBOX',readonly=True)
typ,data=m.uid('search',None,'ALL'); uids=[int(x) for x in data[0].split()][-12:]
for uid in reversed(uids):
    typ,items=m.uid('fetch',str(uid),'(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)])')
    raw=None
    for it in items:
        if isinstance(it,tuple): raw=it[1]; break
    if not raw: continue
    msg=email.message_from_bytes(raw)
    def dec(v):
        try: return str(make_header(decode_header(v or '')))
        except: return v or ''
    print(uid, '|', dec(msg.get('Date')), '|', dec(msg.get('From')), '|', dec(msg.get('Subject')))
m.logout()
