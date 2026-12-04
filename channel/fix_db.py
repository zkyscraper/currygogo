# -*- coding: utf-8 -*-
"""修复我创建的那个项目名/描述/首条消息的乱码（PowerShell 5.1 按 ASCII 发送导致）。"""

import datetime
import json
import shutil

DB = '/opt/creeper-factory/data/db.json'
PROJECT_ID = 'proj_mx1avlox_5f5ae4'
ROOM_ID = 'room_mx1avlox_ff6a7f'
NAME = '机房渠道联调'
DESC = '远程用户 ↔ 机房电脑轮询消息渠道联调'

stamp = datetime.datetime.now().strftime('%Y%m%d%H%M%S')
shutil.copy(DB, f'{DB}.bak.fixnames-{stamp}')

with open(DB, encoding='utf-8') as handle:
    db = json.load(handle)

for project in db.get('projects', []):
    if project.get('id') == PROJECT_ID:
        project['name'] = NAME
        project['description'] = DESC

for room in db.get('rooms', []):
    if room.get('id') == ROOM_ID:
        room['name'] = NAME

kept = []
removed = 0
for message in db.get('messages', []):
    if message.get('roomId') != ROOM_ID:
        kept.append(message)
        continue
    text = message.get('text', '')
    created = message.get('createdAt', '')
    if message.get('senderType') == 'system' and '已创建' in text:
        message['text'] = f'项目「{NAME}」已创建。这是一个独立的群聊线，可以在这里 @数字人 下发任务、传参考图/视频。'
        kept.append(message)
        continue
    if message.get('senderType') == 'user' and text.startswith('??,'):
        removed += 1
        continue
    if message.get('senderType') == 'digital' and created.startswith('2026-11-29T03:49:35'):
        removed += 1
        continue
    kept.append(message)

db['messages'] = kept

with open(DB, 'w', encoding='utf-8') as handle:
    json.dump(db, handle, ensure_ascii=False, indent=2)

print(f'OK removed={removed} backup={DB}.bak.fixnames-{stamp}')
