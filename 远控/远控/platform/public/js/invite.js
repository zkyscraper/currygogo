(() => {
  const token = location.pathname.split('/').filter(Boolean).pop() || '';
  const projectEl = document.getElementById('inviteProject');
  const metaEl = document.getElementById('inviteMeta');
  const errorEl = document.getElementById('inviteError');
  const loggedInEl = document.getElementById('inviteLoggedIn');
  const formEl = document.getElementById('inviteForm');
  const userEl = document.getElementById('inviteUser');
  const joinBtn = document.getElementById('inviteJoin');
  const enterLink = document.getElementById('inviteEnter');
  const submitBtn = document.getElementById('inviteSubmit');

  let invite = null;

  function showError(message) {
    errorEl.hidden = false;
    errorEl.textContent = message;
  }

  function clearError() {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }

  async function load() {
    if (!token) {
      showError('邀请链接不完整');
      projectEl.textContent = '邀请链接无效';
      return;
    }
    try {
      const response = await fetch(`/api/invites/${encodeURIComponent(token)}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '邀请链接无效或已过期');
      invite = data;
      projectEl.textContent = data.project.name;
      metaEl.textContent = [
        data.project.description || '',
        data.inviter ? `邀请人：${data.inviter.name}` : '',
        `有效期至：${new Date(data.expiresAt).toLocaleString()}`,
      ]
        .filter(Boolean)
        .join(' · ');
      if (data.user) {
        loggedInEl.hidden = false;
        userEl.textContent = `当前登录：${data.user.name}（@${data.user.username}）`;
        if (data.alreadyMember) {
          joinBtn.hidden = true;
          enterLink.hidden = false;
        } else {
          joinBtn.hidden = false;
          enterLink.hidden = true;
        }
      } else {
        formEl.hidden = false;
      }
    } catch (err) {
      projectEl.textContent = '邀请不可用';
      showError(err.message);
    }
  }

  async function join(body) {
    clearError();
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '正在加入…';
    }
    if (joinBtn) joinBtn.disabled = true;
    try {
      const response = await fetch(`/api/invites/${encodeURIComponent(token)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '加入失败');
      location.href = '/';
    } catch (err) {
      showError(err.message);
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '加入项目';
      }
      if (joinBtn) joinBtn.disabled = false;
    }
  }

  joinBtn.addEventListener('click', () => join({}));

  formEl.addEventListener('submit', (event) => {
    event.preventDefault();
    join({
      name: document.getElementById('inviteName').value.trim(),
      username: document.getElementById('inviteUsername').value.trim(),
      password: document.getElementById('invitePassword').value,
    });
  });

  load();
})();
