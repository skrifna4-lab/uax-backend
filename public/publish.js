const ADMIN_TOKEN_KEY = 'uax_publish_admin_token_v1';

const loginPanel = document.getElementById('login-panel');
const consolePanel = document.getElementById('console-panel');
const loginUserInput = document.getElementById('login-user');
const loginPassInput = document.getElementById('login-pass');
const loginStatus = document.getElementById('login-status');
const loginBtn = document.getElementById('login-btn');

const statAdmin = document.getElementById('stat-admin');
const statActive = document.getElementById('stat-active');
const statDevices = document.getElementById('stat-devices');
const statUptime = document.getElementById('stat-uptime');
const diskChipsEl = document.getElementById('disk-files-chips');
const historyListEl = document.getElementById('history-list');

const refreshStatusBtn = document.getElementById('refresh-status-btn');
const logoutBtn = document.getElementById('logout-btn');

const publishForm = document.getElementById('publish-form');
const dropzone = document.getElementById('apk-dropzone');
const apkFileInput = document.getElementById('apk-file');
const apkFileMeta = document.getElementById('apk-file-meta');
const pubVersionInput = document.getElementById('pub-version');
const pubVersionCodeInput = document.getElementById('pub-version-code');
const pubPackageIdInput = document.getElementById('pub-package-id');
const pubChangelogInput = document.getElementById('pub-changelog');
const pubNotifyInput = document.getElementById('pub-notify');
const pubProgressBar = document.getElementById('pub-progress-bar');
const pubStatusEl = document.getElementById('pub-status');
const publishBtn = document.getElementById('publish-btn');

let selectedApkFile = null;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
}

function setMsg(el, text, isErr = false) {
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('is-err', Boolean(isErr));
}

function getToken() {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function setToken(token) {
  try {
    if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // noop
  }
}

function showConsole(isLoggedIn) {
  loginPanel.classList.toggle('pub-hidden', isLoggedIn);
  consolePanel.classList.toggle('pub-hidden', !isLoggedIn);
}

function bumpPatchVersion(ver) {
  const parts = String(ver || '3.6.1')
    .trim()
    .split('.')
    .map((n) => parseInt(n, 10));
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  }
  return ver || '3.6.2';
}

function renderStatus(data) {
  const m = data?.manifest || {};
  statAdmin.textContent = `Admin: ${data.adminUser || 'uaxadmin'}`;
  statActive.textContent = `Activa: v${m.version || '?'} (Build ${m.versionCode || '?'})`;
  statDevices.textContent = `Dispositivos FCM: ${data.registeredDevices ?? 0}`;
  statUptime.textContent = `Uptime: ${data.uptimeSeconds ?? 0}s`;

  if (!pubVersionInput.value) {
    pubVersionInput.value = bumpPatchVersion(m.version);
  }
  if (!pubVersionCodeInput.value) {
    pubVersionCodeInput.value = String((Number(m.versionCode) || 18) + 1);
  }
  if (m.packageId && !pubPackageIdInput.value) {
    pubPackageIdInput.value = m.packageId;
  }

  diskChipsEl.innerHTML = '';
  for (const f of data.diskFiles || []) {
    const chip = document.createElement('span');
    chip.textContent = `${f.name} · ${formatBytes(f.sizeBytes)}`;
    diskChipsEl.appendChild(chip);
  }

  historyListEl.innerHTML = '';
  const history = Array.isArray(m.history) ? m.history : [];
  for (const item of history) {
    const row = document.createElement('div');
    row.className = 'pub-history-item';

    const left = document.createElement('div');
    const isActive = Number(item.versionCode) === Number(m.versionCode);
    const title = document.createElement('strong');
    title.textContent = `v${item.version} · Build ${item.versionCode}${isActive ? ' [ACTIVA]' : ''}`;
    left.appendChild(title);

    const sub = document.createElement('small');
    const dateStr = item.releaseDate || (item.releasedAt ? new Date(item.releasedAt).toLocaleString('es-PE') : '—');
    const sizeLabel = item.sizeBytes ? formatBytes(item.sizeBytes) : (item.sizeMB ? `${item.sizeMB} MB` : '—');
    const notes = Array.isArray(item.changelog) ? item.changelog.slice(0, 2).join(' · ') : '';
    sub.textContent = `${dateStr} · ${sizeLabel}${notes ? ` — ${notes}` : ''}`;
    left.appendChild(sub);
    row.appendChild(left);

    if (!isActive) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'pub-btn-mini';
      delBtn.textContent = 'Quitar';
      delBtn.addEventListener('click', () => deleteHistoryItem(item.versionCode));
      row.appendChild(delBtn);
    }

    historyListEl.appendChild(row);
  }
}

async function fetchAdminStatus() {
  const token = getToken();
  if (!token) {
    showConsole(false);
    return;
  }
  try {
    const res = await fetch('/api/v1/releases/admin/status', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = await res.json();
    if (!res.ok || !payload?.ok) {
      if (res.status === 401) {
        setToken('');
        showConsole(false);
        setMsg(loginStatus, 'Sesión expirada. Ingresa tus credenciales nuevamente.', true);
        return;
      }
      throw new Error(payload?.error || `HTTP ${res.status}`);
    }
    showConsole(true);
    renderStatus(payload);
  } catch (err) {
    setMsg(pubStatusEl, err?.message || 'Error consultando estado del servidor', true);
  }
}

async function deleteHistoryItem(versionCode) {
  const token = getToken();
  if (!token) return;
  try {
    const res = await fetch(`/api/v1/releases/history/${encodeURIComponent(versionCode)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = await res.json();
    if (!res.ok || !payload?.ok) {
      throw new Error(payload?.error || `HTTP ${res.status}`);
    }
    setMsg(pubStatusEl, `Versión Build ${versionCode} eliminada del historial.`, false);
    await fetchAdminStatus();
  } catch (err) {
    setMsg(pubStatusEl, err?.message || 'No se pudo eliminar del historial', true);
  }
}

loginPanel?.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  setMsg(loginStatus, 'Verificando credenciales...', false);
  loginBtn.disabled = true;
  try {
    const res = await fetch('/api/v1/releases/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: loginUserInput.value.trim(),
        password: loginPassInput.value,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data?.ok || !data?.token) {
      throw new Error(data?.error || 'Credenciales inválidas');
    }
    setToken(data.token);
    loginPassInput.value = '';
    setMsg(loginStatus, '');
    await fetchAdminStatus();
  } catch (err) {
    setMsg(loginStatus, err?.message || 'Error de autenticación', true);
  } finally {
    loginBtn.disabled = false;
  }
});

logoutBtn?.addEventListener('click', () => {
  setToken('');
  showConsole(false);
  setMsg(pubStatusEl, '');
});

refreshStatusBtn?.addEventListener('click', () => {
  fetchAdminStatus();
});

function setSelectedFile(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.apk')) {
    setMsg(pubStatusEl, 'El archivo seleccionado debe tener extensión .apk', true);
    return;
  }
  selectedApkFile = file;
  apkFileMeta.textContent = `${file.name} · ${formatBytes(file.size)}`;
  setMsg(pubStatusEl, '');
}

dropzone?.addEventListener('click', () => apkFileInput?.click());
dropzone?.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    apkFileInput?.click();
  }
});
dropzone?.addEventListener('dragover', (ev) => {
  ev.preventDefault();
  dropzone.classList.add('is-dragover');
});
dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
dropzone?.addEventListener('drop', (ev) => {
  ev.preventDefault();
  dropzone.classList.remove('is-dragover');
  const file = ev.dataTransfer?.files?.[0];
  if (file) setSelectedFile(file);
});
apkFileInput?.addEventListener('change', () => {
  const file = apkFileInput.files?.[0];
  if (file) setSelectedFile(file);
});

publishForm?.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const token = getToken();
  if (!token) {
    showConsole(false);
    return;
  }
  if (!selectedApkFile) {
    setMsg(pubStatusEl, 'Selecciona primero un archivo .apk válido.', true);
    return;
  }

  const formData = new FormData();
  formData.append('apk', selectedApkFile, selectedApkFile.name);
  formData.append('version', pubVersionInput.value.trim());
  formData.append('versionCode', pubVersionCodeInput.value.trim());
  formData.append('packageId', pubPackageIdInput.value.trim() || 'uax.uax');
  formData.append('changelog', pubChangelogInput.value.trim());
  formData.append('notifyUsers', pubNotifyInput.checked ? 'true' : 'false');

  publishBtn.disabled = true;
  pubProgressBar.style.width = '0%';
  setMsg(pubStatusEl, 'Subiendo APK y validando firma ZIP...', false);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/v1/releases/publish', true);
  xhr.setRequestHeader('Authorization', `Bearer ${token}`);

  xhr.upload.onprogress = (progressEv) => {
    if (progressEv.lengthComputable && progressEv.total > 0) {
      const pct = Math.min(99, Math.round((progressEv.loaded / progressEv.total) * 100));
      pubProgressBar.style.width = `${pct}%`;
      setMsg(pubStatusEl, `Subiendo APK... ${pct}%`, false);
    }
  };

  xhr.onload = async () => {
    publishBtn.disabled = false;
    try {
      const resp = JSON.parse(xhr.responseText || '{}');
      if (xhr.status === 401) {
        setToken('');
        showConsole(false);
        setMsg(loginStatus, 'Sesión expirada. Vuelve a iniciar sesión.', true);
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300 || !resp.ok) {
        throw new Error(resp.error || `Error HTTP ${xhr.status}`);
      }
      pubProgressBar.style.width = '100%';
      const deletedCount = Array.isArray(resp.deletedOldApks) ? resp.deletedOldApks.length : 0;
      setMsg(
        pubStatusEl,
        `Publicado v${resp.manifest?.version} (Build ${resp.manifest?.versionCode}) sin reiniciar el servidor. Binarios antiguos eliminados: ${deletedCount}.`,
        false,
      );
      selectedApkFile = null;
      apkFileInput.value = '';
      apkFileMeta.textContent = 'Ningún archivo seleccionado';
      pubVersionInput.value = bumpPatchVersion(resp.manifest?.version);
      pubVersionCodeInput.value = String((Number(resp.manifest?.versionCode) || 18) + 1);
      await fetchAdminStatus();
    } catch (err) {
      pubProgressBar.style.width = '0%';
      setMsg(pubStatusEl, err?.message || 'Error al publicar el APK', true);
    }
  };

  xhr.onerror = () => {
    publishBtn.disabled = false;
    pubProgressBar.style.width = '0%';
    setMsg(pubStatusEl, 'Error de red durante la subida del APK.', true);
  };

  xhr.send(formData);
});

if (getToken()) {
  fetchAdminStatus();
} else {
  showConsole(false);
}
