'use strict';

(() => {
  const $ = (id) => document.getElementById(id);

  const form = $('connectForm');
  const deviceInput = $('deviceId');
  const passwordInput = $('password');
  const rememberInput = $('remember');
  const submitBtn = $('connectSubmit');
  const formError = $('formError');
  const togglePw = $('togglePw');
  const pasteBtn = $('pasteBtn');
  const recentWrap = $('recentWrap');
  const recentList = $('recentList');
  const serverPill = $('serverPill');
  const serverText = $('serverText');
  const card = document.querySelector('.connect-card');
  const toast = $('toast');
  const toastText = $('toastText');

  const RECENT_KEY = 'yaoyang.recent.v1';
  const PENDING_KEY = 'yaoyang.pending.v1';
  const MAX_RECENT = 5;

  let toastTimer = null;

  function showToast(message, type = 'info') {
    toastText.textContent = message;
    toast.className = `toast show ${type}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.className = 'toast';
    }, 4200);
  }

  function digits(value) {
    return String(value || '').replace(/\D/g, '').slice(0, 9);
  }

  function formatId(value) {
    const d = digits(value);
    if (d.length <= 3) return d;
    if (d.length <= 6) return `${d.slice(0, 3)} ${d.slice(3)}`;
    return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  }

  function loadRecent() {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((x) => x && /^\d{9}$/.test(x.id)) : [];
    } catch (_) {
      return [];
    }
  }

  function saveRecent(list) {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
    } catch (_) {
      // 隐私模式下可能不可写，忽略即可
    }
  }

  function upsertRecent(device) {
    if (!rememberInput.checked) {
      removeRecent(device.id);
      return;
    }
    const list = loadRecent().filter((x) => x.id !== device.id);
    list.unshift({
      id: device.id,
      name: device.name || 'Windows 设备',
      at: Date.now(),
    });
    saveRecent(list);
  }

  function removeRecent(id) {
    const list = loadRecent().filter((x) => x.id !== id);
    saveRecent(list);
  }

  function renderRecent() {
    const list = loadRecent();
    if (!list.length) {
      recentWrap.hidden = true;
      return;
    }
    recentWrap.hidden = false;
    recentList.replaceChildren();
    for (const item of list) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'recent-chip';
      button.title = `填入 ${item.name}`;
      const strong = document.createElement('strong');
      strong.textContent = formatId(item.id);
      const span = document.createElement('span');
      span.textContent = item.name;
      button.append(strong, span);
      button.addEventListener('click', () => {
        deviceInput.value = formatId(item.id);
        deviceInput.dispatchEvent(new Event('input'));
        passwordInput.focus();
        showToast('已填入设备号，请输入访问密码');
      });
      recentList.append(button);
    }
  }

  function setError(message) {
    formError.textContent = message || '';
    if (message) {
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
    }
  }

  function setLoading(loading) {
    submitBtn.disabled = loading;
    submitBtn.classList.toggle('loading', loading);
    const label = submitBtn.querySelector('.submit-label');
    if (label) label.textContent = loading ? '正在建立会话…' : '连接远程桌面';
  }

  deviceInput.addEventListener('input', () => {
    const cursor = deviceInput.selectionStart;
    const before = deviceInput.value.length;
    deviceInput.value = formatId(deviceInput.value);
    const after = deviceInput.value.length;
    if (cursor !== null) {
      const next = Math.max(0, cursor + (after - before));
      try {
        deviceInput.setSelectionRange(next, next);
      } catch (_) {}
    }
    setError('');
  });

  deviceInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      passwordInput.focus();
    }
  });

  passwordInput.addEventListener('input', () => {
    const cleaned = passwordInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 64);
    if (cleaned !== passwordInput.value) passwordInput.value = cleaned;
    setError('');
  });

  passwordInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  togglePw.addEventListener('click', () => {
    const showing = passwordInput.type === 'text';
    passwordInput.type = showing ? 'password' : 'text';
    togglePw.textContent = showing ? '显示' : '隐藏';
    togglePw.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
    passwordInput.focus();
  });

  pasteBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      const d = digits(text);
      if (!d) {
        showToast('剪贴板里没有可用的设备号', 'error');
        return;
      }
      deviceInput.value = formatId(d);
      deviceInput.dispatchEvent(new Event('input'));
      if (passwordInput.value) passwordInput.focus();
    } catch (_) {
      showToast('浏览器不允许读取剪贴板，请手动输入', 'error');
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitBtn.disabled) return;

    const deviceId = digits(deviceInput.value);
    const password = passwordInput.value.trim().toUpperCase();

    if (deviceId.length !== 9) {
      setError('设备号应为 9 位数字');
      deviceInput.focus();
      return;
    }
    if (password.length < 6) {
      setError('请输入主机端上显示的访问密码');
      passwordInput.focus();
      return;
    }

    setError('');
    setLoading(true);
    try {
      const response = await fetch('/api/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, password }),
      });
      let payload = {};
      try {
        payload = await response.json();
      } catch (_) {}
      if (!response.ok) {
        if (payload.code === 'offline') {
          setError('主机端当前离线。请确认被控电脑已运行主机端，并保持窗口开启。');
        } else if (payload.code === 'busy') {
          setError('这台设备正在被其他会话控制，请稍后再试。');
        } else if (payload.code === 'rate-limited') {
          setError(payload.error || '尝试次数过多，请稍后再试。');
        } else {
          setError(payload.error || '连接失败，请检查设备号和密码。');
        }
        setLoading(false);
        return;
      }

      const device = payload.device || { id: deviceId, name: 'Windows 设备' };
      upsertRecent(device);
      sessionStorage.setItem(
        PENDING_KEY,
        JSON.stringify({
          ticket: payload.ticket,
          device,
          createdAt: Date.now(),
        })
      );
      setLoading(false);
      showToast('身份校验通过，正在打开远程桌面…', 'success');
      setTimeout(() => {
        window.location.href = '/session.html';
      }, 240);
    } catch (err) {
      setError('无法连接服务器，请确认服务正在运行。');
      setLoading(false);
    }
  });

  async function checkHealth() {
    try {
      const response = await fetch('/api/health', { cache: 'no-store' });
      if (!response.ok) throw new Error('bad status');
      const data = await response.json();
      serverPill.classList.add('online');
      serverPill.classList.remove('offline');
      serverText.textContent = data.online > 0 ? `服务正常 · ${data.online} 台在线` : '服务正常';
    } catch (_) {
      serverPill.classList.add('offline');
      serverPill.classList.remove('online');
      serverText.textContent = '服务不可用';
    }
  }

  const header = $('siteHeader');
  function onScroll() {
    if (window.scrollY > 10) header.classList.add('scrolled');
    else header.classList.remove('scrolled');
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  const params = new URLSearchParams(window.location.search);
  const initialId = digits(params.get('id'));
  if (initialId.length === 9) {
    deviceInput.value = formatId(initialId);
    passwordInput.focus();
  } else {
    const recent = loadRecent();
    if (recent.length === 1) deviceInput.value = formatId(recent[0].id);
  }

  renderRecent();
  if (loadRecent().length) rememberInput.checked = true;
  checkHealth();
  setInterval(checkHealth, 20000);

  const downloadLink = $('downloadAgent');
  if (downloadLink) {
    downloadLink.addEventListener('click', async (event) => {
      event.preventDefault();
      try {
        const response = await fetch('/download/agent.exe', { method: 'HEAD' });
        if (response.ok) {
          window.location.href = '/download/agent.exe';
        } else {
          showToast('主机端尚未编译：请先在项目目录运行 npm run build:agent', 'error');
        }
      } catch (_) {
        showToast('无法下载主机端，请确认服务器正在运行', 'error');
      }
    });
  }
})();
