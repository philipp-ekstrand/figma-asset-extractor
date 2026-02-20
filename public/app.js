// ─── State ────────────────────────────────────────────────────────────────────

const state = {
  phase: 'idle',       // idle | scanning | previewing | downloading
  fileKey: null,
  fileName: null,
  nodes: [],           // all discovered nodes
  selected: new Set(), // node ids that are checked
  token: null,         // client-side override (from localStorage)
};

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  state.token = localStorage.getItem('figma_token') || null;

  // Bind events FIRST — UI must always be interactive regardless of server state
  bindEvents();

  try {
    const { hasToken } = await fetch('/api/token-status').then(r => r.json());
    updateTokenBadge(hasToken || !!state.token);
    if (!hasToken && !state.token) openTokenModal();
  } catch {
    updateTokenBadge(!!state.token);
    if (!state.token) openTokenModal();
  }
}

// ─── Events ───────────────────────────────────────────────────────────────────

function bindEvents() {
  $('#scan-btn').addEventListener('click', scan);
  $('#url-input').addEventListener('keydown', e => e.key === 'Enter' && scan());
  $('#url-input').addEventListener('input', () => {
    $('#url-clear').classList.toggle('hidden', !$('#url-input').value);
  });
  $('#url-clear').addEventListener('click', () => {
    $('#url-input').value = '';
    $('#url-clear').classList.add('hidden');
    $('#url-input').focus();
    resetResults();
  });

  $('#select-all').addEventListener('click', () => {
    state.nodes.forEach(n => state.selected.add(n.id));
    renderSelectionState();
  });
  $('#select-none').addEventListener('click', () => {
    state.selected.clear();
    renderSelectionState();
  });

  $('#download-btn').addEventListener('click', download);

  // Token modal
  $('#token-badge').addEventListener('click', openTokenModal);
  $('#token-cancel').addEventListener('click', closeTokenModal);
  $('#token-save').addEventListener('click', saveToken);
  $('#token-input').addEventListener('keydown', e => e.key === 'Enter' && saveToken());
  $('#token-modal').addEventListener('click', e => e.target === $('#token-modal') && closeTokenModal());
}

// ─── Token modal ──────────────────────────────────────────────────────────────

function openTokenModal() {
  $('#token-input').value = state.token || '';
  $('#token-modal').classList.remove('hidden');
  setTimeout(() => $('#token-input').focus(), 50);
}

function closeTokenModal() {
  $('#token-modal').classList.add('hidden');
}

function saveToken() {
  const val = $('#token-input').value.trim();
  if (val) {
    state.token = val;
    localStorage.setItem('figma_token', val);
    updateTokenBadge(true);
  } else {
    state.token = null;
    localStorage.removeItem('figma_token');
    updateTokenBadge(false);
  }
  closeTokenModal();
}

function updateTokenBadge(active) {
  $('#token-badge').classList.toggle('active', active);
  $('#token-label').textContent = active ? 'Token set' : 'No token';
}

// ─── Scan ─────────────────────────────────────────────────────────────────────

async function scan() {
  const url = $('#url-input').value.trim();
  if (!url) { shake('#url-input'); return; }

  setPhase('scanning');
  showError(null);

  try {
    const body = { figmaUrl: url };
    if (state.token) body.token = state.token;

    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Scan failed');

    state.fileKey = data.fileKey;
    state.fileName = data.fileName;
    state.nodes = data.nodes || [];
    state.selected = new Set(state.nodes.map(n => n.id));

    renderResults(data);
    setPhase('previewing');
  } catch (err) {
    const msg = err.message === 'Failed to fetch'
      ? 'Cannot reach the server. Make sure it is running with: npm start'
      : err.message;
    showError(msg);
    setPhase('idle');
  }
}

// ─── Render ───────────────────────────────────────────────────────────────────

function renderResults(data) {
  const photos = data.nodes.filter(n => n.type === 'photo');
  const svgs = data.nodes.filter(n => n.type === 'svg');

  $('#file-name').textContent = data.fileName;
  $('#stats-text').textContent = `${photos.length} photo${photos.length !== 1 ? 's' : ''} · ${svgs.length} icon${svgs.length !== 1 ? 's' : ''}`;

  // Photos
  if (photos.length) {
    $('#photos-count').textContent = photos.length;
    $('#photos-grid').innerHTML = photos.map(n => cardHTML(n)).join('');
    $('#photos-section').classList.remove('hidden');
  } else {
    $('#photos-section').classList.add('hidden');
  }

  // SVGs
  if (svgs.length) {
    $('#svgs-count').textContent = svgs.length;
    $('#svgs-grid').innerHTML = svgs.map(n => cardHTML(n)).join('');
    $('#svgs-section').classList.remove('hidden');
  } else {
    $('#svgs-section').classList.add('hidden');
  }

  // Bind card checkboxes
  document.querySelectorAll('.asset-card').forEach(card => {
    card.addEventListener('click', () => toggleCard(card.dataset.id));
  });

  $('#results').classList.remove('hidden');
  $('#empty-state').classList.add('hidden');
  renderSelectionState();
}

function cardHTML(node) {
  const badge = node.type === 'svg' ? 'SVG' : 'WebP';
  const badgeClass = node.type === 'svg' ? 'badge-svg' : 'badge-webp';
  const dims = node.width && node.height ? `${node.width}×${node.height}` : '';

  const thumb = node.thumbnailUrl
    ? `<img class="card-thumb" src="${node.thumbnailUrl}" alt="${node.name}" loading="lazy" />`
    : `<div class="card-thumb card-thumb-placeholder"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg></div>`;

  return `
    <div class="asset-card checked" data-id="${node.id}">
      <div class="card-check">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>
      </div>
      <div class="card-thumb-wrap">${thumb}</div>
      <div class="card-info">
        <span class="card-name" title="${node.name}">${node.name}</span>
        <div class="card-meta">
          <span class="badge ${badgeClass}">${badge}</span>
          ${dims ? `<span class="card-dims">${dims}</span>` : ''}
        </div>
      </div>
    </div>`;
}

function toggleCard(id) {
  if (state.selected.has(id)) {
    state.selected.delete(id);
  } else {
    state.selected.add(id);
  }
  renderSelectionState();
}

function renderSelectionState() {
  document.querySelectorAll('.asset-card').forEach(card => {
    const checked = state.selected.has(card.dataset.id);
    card.classList.toggle('checked', checked);
    card.classList.toggle('unchecked', !checked);
  });

  const count = state.selected.size;
  $('#selected-count').textContent = `${count} asset${count !== 1 ? 's' : ''} selected`;
  $('#download-label').textContent = `Download ZIP (${count})`;
  $('#download-btn').disabled = count === 0;
  $('#download-bar').classList.toggle('hidden', state.nodes.length === 0);
}

function resetResults() {
  state.nodes = [];
  state.selected.clear();
  state.fileKey = null;
  state.fileName = null;
  $('#results').classList.add('hidden');
  $('#photos-section').classList.add('hidden');
  $('#svgs-section').classList.add('hidden');
  $('#download-bar').classList.add('hidden');
  $('#empty-state').classList.remove('hidden');
}

// ─── Download ─────────────────────────────────────────────────────────────────

async function download() {
  if (state.selected.size === 0) return;
  setPhase('downloading');

  try {
    const selectedNodes = state.nodes.filter(n => state.selected.has(n.id));
    const body = { fileKey: state.fileKey, nodes: selectedNodes };
    if (state.token) body.token = state.token;

    const res = await fetch('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Download failed');
    }

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(state.fileName || 'figma-assets').toLowerCase().replace(/\s+/g, '-')}-assets.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    setPhase('previewing');
  } catch (err) {
    showError(err.message);
    setPhase('previewing');
  }
}

// ─── Phase / UI helpers ───────────────────────────────────────────────────────

function setPhase(phase) {
  state.phase = phase;

  const scanning = phase === 'scanning';
  const downloading = phase === 'downloading';

  // Scan button
  $('#scan-btn').disabled = scanning || downloading;
  $('#scan-btn .btn-text').classList.toggle('hidden', scanning);
  $('#scan-btn .btn-spinner').classList.toggle('hidden', !scanning);

  // Download button
  $('#download-btn').disabled = downloading || state.selected.size === 0;
  $('#download-label').classList.toggle('hidden', downloading);
  $('#dl-spinner').classList.toggle('hidden', !downloading);
}

function showError(msg) {
  if (msg) {
    $('#error-msg').textContent = msg;
    $('#error-state').classList.remove('hidden');
    $('#empty-state').classList.add('hidden');
  } else {
    $('#error-state').classList.add('hidden');
  }
}

function shake(selector) {
  const el = $(selector);
  el.classList.add('shake');
  el.addEventListener('animationend', () => el.classList.remove('shake'), { once: true });
}

function $(sel) { return document.querySelector(sel); }

// ─── Boot ─────────────────────────────────────────────────────────────────────

init();
