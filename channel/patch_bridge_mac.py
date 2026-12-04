# -*- coding: utf-8 -*-
"""给平台下发的 dsh-bridge.js 补 macOS/Linux 的根目录枚举（原来只枚举 Windows 盘符）。"""

import datetime
import shutil

PATH = '/opt/creeper-factory/platform/public/downloads/dsh-bridge.js'
STAMP = datetime.datetime.now().strftime('%Y%m%d%H%M%S')

OLD = """        if (!target) {
          const roots = [];"""

NEW = """        if (!target) {
          if (process.platform !== 'win32') {
            const roots = ['/'];
            try {
              const home = os.homedir();
              if (home && home !== '/') roots.push(home);
            } catch (_) {}
            if (process.platform === 'darwin') roots.push('/Volumes');
            send({ type: 'fs.list.result', requestId, path: '', parent: null, dirs: roots });
            return;
          }
          const roots = [];"""

with open(PATH, encoding='utf-8') as handle:
    source = handle.read()

if "roots.push('/Volumes')" in source:
    print('ALREADY_PATCHED')
    raise SystemExit(0)

if OLD not in source:
    print('PATTERN_NOT_FOUND')
    raise SystemExit(2)

shutil.copy(PATH, f'{PATH}.bak.macfs-{STAMP}')
with open(PATH, 'w', encoding='utf-8') as handle:
    handle.write(source.replace(OLD, NEW, 1))
print(f'PATCHED backup={PATH}.bak.macfs-{STAMP}')
