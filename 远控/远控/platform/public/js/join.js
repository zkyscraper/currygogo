(() => {
  const params = new URLSearchParams(location.search);
  const code = (params.get('code') || '').trim();
  const codeCard = document.getElementById('codeCard');
  const noCode = document.getElementById('noCode');
  if (!code || !/^[a-zA-Z0-9]{6,64}$/.test(code)) {
    if (codeCard) codeCard.hidden = true;
    return;
  }

  codeCard.hidden = false;
  if (noCode) noCode.hidden = true;
  document.getElementById('joinCode').textContent = code;
  document.getElementById('joinExpiry').textContent = '15 分钟内有效 · 一次性';

  const base = location.origin;
  const command = `$p = Join-Path $env:TEMP 'cf-join.ps1'
iwr '${base}/join.ps1' -OutFile $p
powershell -NoProfile -ExecutionPolicy Bypass -File $p -Code '${code}' -BaseUrl '${base}'`;
  document.getElementById('joinCommand').textContent = command;

  const copyButton = document.getElementById('copyCommand');
  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(command);
      copyButton.textContent = '已复制';
      setTimeout(() => (copyButton.textContent = '复制命令'), 1800);
    } catch (_) {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('joinCommand'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copyButton.textContent = '已选中，请复制';
    }
  });
})();
