'use strict';

// ── Auth token ─────────────────────────────────────────────────────────────────
let authToken = localStorage.getItem('iptv_admin_token') || null;

// ── State ──────────────────────────────────────────────────────────────────────
let allSources = [];
let allChannels = [];
let filteredChannels = [];
let currentPage = 1;
const PAGE_SIZE = 50;
let epgChannelPickerLoaded = false; // lazy-load the (possibly large) EPG id list once

// ── Elements ───────────────────────────────────────────────────────────────────
const loginScreen  = document.getElementById('login-screen');
const adminApp     = document.getElementById('admin-app');
const loginForm    = document.getElementById('login-form');
const loginError   = document.getElementById('login-error');
const loginBtn     = document.getElementById('login-btn');

// ── Boot ───────────────────────────────────────────────────────────────────────
async function boot() {
  if (authToken) {
    // Verify token is still valid
    try {
      await api('/admin/sources');
      showApp();
    } catch {
      authToken = null;
      localStorage.removeItem('iptv_admin_token');
      showLogin();
    }
  } else {
    showLogin();
  }
}

function showLogin() {
  loginScreen.classList.remove('hidden');
  adminApp.classList.add('hidden');
}

function showApp() {
  loginScreen.classList.add('hidden');
  adminApp.classList.remove('hidden');
  loadSources();
  loadAdminChannels();
  loadEpgSources();
  loadEpgAutoSync();
  loadM3uAutoSync(); // #16
  loadEpgChannelPicker();
  loadUsers();
  populateXmltvUrl();
  renderThemeSelector();
}

function populateXmltvUrl() {
  const el = document.getElementById('xmltv-export-url');
  if (el) el.textContent = `${location.origin}/xmltv.xml`;
}

function copyXmltvUrl() {
  const url = `${location.origin}/xmltv.xml`;
  navigator.clipboard.writeText(url).then(() => toast('success', 'XMLTV URL copied'));
}

// ── Login ──────────────────────────────────────────────────────────────────────
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.classList.add('hidden');
  loginBtn.disabled = true;
  loginBtn.textContent = 'Signing in…';

  const username = document.getElementById('login-username').value;
  const password = document.getElementById('login-password').value;

  try {
    const data = await api('/admin/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
      noAuth: true,
    });
    authToken = data.token;
    localStorage.setItem('iptv_admin_token', authToken);
    showApp();
  } catch (err) {
    loginError.textContent = err.message || 'Login failed';
    loginError.classList.remove('hidden');
  } finally {
    loginBtn.disabled = false;
    loginBtn.textContent = 'Sign in';
  }
});

document.getElementById('logout-btn').addEventListener('click', () => {
  authToken = null;
  localStorage.removeItem('iptv_admin_token');
  showLogin();
});

// ── Navigation ─────────────────────────────────────────────────────────────────
document.querySelectorAll('.nav-item[data-section]').forEach((item) => {
  item.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((i) => i.classList.remove('active'));
    document.querySelectorAll('.admin-section').forEach((s) => s.classList.remove('active'));
    item.classList.add('active');
    document.getElementById('section-' + item.dataset.section).classList.add('active');
  });
});

// ── Sources ────────────────────────────────────────────────────────────────────
async function loadSources() {
  try {
    allSources = await api('/admin/sources');
    renderSources();
    populateSourceFilter();
  } catch (err) {
    toast('error', 'Failed to load sources: ' + err.message);
  }
}

function renderSources() {
  const list = document.getElementById('sources-list');
  if (allSources.length === 0) {
    list.innerHTML = '<div style="color:var(--text-faint); padding:8px;">No sources yet. Add one above.</div>';
    return;
  }

  list.innerHTML = allSources.map((s) => `
    <div class="source-card">
      <div class="source-card-header">
        <div>
          <div class="source-card-title">${esc(s.name)}</div>
          <div class="source-card-url">${esc(s.type === 'url' ? s.url : 'Uploaded file')}</div>
        </div>
        <div class="source-card-actions">
          <button class="btn btn-secondary btn-sm" data-action="sync-source" data-id="${s.id}">↻ Sync</button>
          <button class="btn btn-danger btn-sm" data-action="delete-source" data-id="${s.id}">Delete</button>
        </div>
      </div>
      <div class="source-card-meta">
        <span class="badge badge-blue">${s.channel_count || 0} channels</span>
        &nbsp;
        ${s.last_synced ? `Last synced: ${formatDate(s.last_synced)}` : 'Never synced'}
      </div>
    </div>
  `).join('');

  list.querySelectorAll('[data-action="sync-source"]').forEach((btn) => {
    btn.addEventListener('click', () => syncSource(Number(btn.dataset.id), btn));
  });
  list.querySelectorAll('[data-action="delete-source"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const source = allSources.find((s) => String(s.id) === btn.dataset.id);
      if (source) confirmDeleteSource(source.id, source.name);
    });
  });
}

async function syncSource(id, btn) {
  setBtnLoading(btn, true, 'SYNCING…');
  try {
    const data = await api(`/admin/sources/${id}/sync`, { method: 'POST' });
    toast('success', `Synced ${data.count} channels`);
    await loadSources();
    await loadAdminChannels();
  } catch (err) {
    toast('error', 'Sync failed: ' + err.message);
  } finally {
    setBtnLoading(btn, false, '↻ Sync');
  }
}

function confirmDeleteSource(id, name) {
  showConfirm(
    'Delete Source',
    `Delete "${name}" and all its channels? This cannot be undone.`,
    async () => {
      try {
        await api(`/admin/sources/${id}`, { method: 'DELETE' });
        toast('success', 'Source deleted');
        await loadSources();
        await loadAdminChannels();
      } catch (err) {
        toast('error', 'Delete failed: ' + err.message);
      }
    }
  );
}

// Add URL source
document.getElementById('add-url-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('url-source-name').value.trim();
  const url  = document.getElementById('url-source-url').value.trim();
  const btn  = e.target.querySelector('button[type=submit]');

  setBtnLoading(btn, true, 'ADDING…');

  try {
    const source = await api('/admin/sources/url', {
      method: 'POST',
      body: JSON.stringify({ name, url }),
    });
    toast('info', 'Source added — syncing…');
    e.target.reset();
    await syncSource(source.id, { disabled: false, classList: null });
  } catch (err) {
    toast('error', err.message);
  } finally {
    setBtnLoading(btn, false, 'Add &amp; Sync');
  }
});

// Upload file source
document.getElementById('add-file-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('file-source-name').value.trim();
  const file = document.getElementById('file-source-file').files[0];
  const btn  = e.target.querySelector('button[type=submit]');

  if (!file) return toast('error', 'Please select a file');

  setBtnLoading(btn, true, 'UPLOADING…');

  try {
    const formData = new FormData();
    formData.append('name', name);
    formData.append('file', file);

    const source = await apiFetch('/api/admin/sources/file', {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
      body: formData,
    });
    toast('info', 'File uploaded — syncing…');
    e.target.reset();
    await syncSource(source.id, { disabled: false, classList: null });
  } catch (err) {
    toast('error', err.message);
  } finally {
    setBtnLoading(btn, false, 'Upload &amp; Sync');
  }
});

// ── Channels ───────────────────────────────────────────────────────────────────
async function loadAdminChannels() {
  try {
    allChannels = await api('/admin/channels');
    filteredChannels = [...allChannels];
    currentPage = 1;
    renderChannelsTable();
  } catch (err) {
    toast('error', 'Failed to load channels: ' + err.message);
  }
}

function populateSourceFilter() {
  const sel = document.getElementById('ch-source-filter');
  const current = sel.value;
  sel.innerHTML = '<option value="">All sources</option>';
  allSources.forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.name;
    sel.appendChild(opt);
  });
  sel.value = current;
  updateGroupFilter();
}

function updateGroupFilter() {
  const sourceId = document.getElementById('ch-source-filter').value;
  const sel = document.getElementById('ch-group-filter');
  const current = sel.value;

  let src = allChannels;
  if (sourceId) src = src.filter((c) => String(c.source_id) === sourceId);
  const groups = [...new Set(src.map((c) => c.group_title).filter(Boolean))].sort();

  sel.innerHTML = '<option value="">All groups</option>';
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    opt.textContent = g;
    sel.appendChild(opt);
  });
  if (groups.includes(current)) sel.value = current;

  applyChannelFilters();
}

function applyChannelFilters() {
  const query    = document.getElementById('ch-search').value.trim().toLowerCase();
  const sourceId = document.getElementById('ch-source-filter').value;
  const group    = document.getElementById('ch-group-filter').value;

  filteredChannels = allChannels.filter((c) => {
    if (sourceId && String(c.source_id) !== sourceId) return false;
    if (group && c.group_title !== group) return false;
    if (query && !c.name.toLowerCase().includes(query)) return false;
    return true;
  });

  currentPage = 1;
  renderChannelsTable();
}

function renderChannelsTable() {
  const tbody  = document.getElementById('channels-tbody');
  const countEl = document.getElementById('ch-count');

  const total = filteredChannels.length;
  const totalEnabled = filteredChannels.filter((c) => c.enabled).length;
  countEl.textContent = `${totalEnabled} / ${total} enabled`;

  const sharedTvgIds = computeSharedTvgIds();

  const start = (currentPage - 1) * PAGE_SIZE;
  const page  = filteredChannels.slice(start, start + PAGE_SIZE);

  if (page.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="padding:32px; text-align:center; color:var(--text-faint);">No channels found</td></tr>';
  } else {
    tbody.innerHTML = page.map((ch) => channelRowHtml(ch, sharedTvgIds)).join('');

    // Bind toggle events
    tbody.querySelectorAll('.ch-toggle').forEach((toggle) => {
      toggle.addEventListener('change', async (e) => {
        const id = toggle.dataset.id;
        const enabled = e.target.checked;
        try {
          await api(`/admin/channels/${id}/enabled`, {
            method: 'PUT',
            body: JSON.stringify({ enabled }),
          });
          // Update in-memory state
          const ch = allChannels.find((c) => String(c.id) === id);
          if (ch) ch.enabled = enabled ? 1 : 0;
          const fCh = filteredChannels.find((c) => String(c.id) === id);
          if (fCh) fCh.enabled = enabled ? 1 : 0;
          // Update count
          const totalEn = filteredChannels.filter((c) => c.enabled).length;
          countEl.textContent = `${totalEn} / ${filteredChannels.length} enabled`;
        } catch (err) {
          toggle.checked = !enabled; // revert
          toast('error', 'Failed to update: ' + err.message);
        }
      });
    });

    // #17 — tvg-id override inline edit
    tbody.querySelectorAll('.tvg-id-input').forEach((input) => {
      const saveBtn = input.closest('.tvg-id-wrap').querySelector('.tvg-id-save');
      input.addEventListener('input', () => {
        saveBtn.style.display = input.value !== input.dataset.orig ? '' : 'none';
      });
      saveBtn.addEventListener('click', async () => {
        const id  = input.dataset.id;
        const val = input.value.trim();
        try {
          await api(`/admin/channels/${id}/tvg-id-override`, {
            method: 'PUT',
            body: JSON.stringify({ tvgIdOverride: val }),
          });
          // Update in-memory state
          const ch = allChannels.find((c) => String(c.id) === id);
          if (ch) ch.tvg_id_override = val;
          const fCh = filteredChannels.find((c) => String(c.id) === id);
          if (fCh) fCh.tvg_id_override = val;
          toast('success', val ? `EPG ID set to "${val}"` : 'EPG ID override cleared');
          // Re-render so the SHARED badge / dummy-id preview reflects the
          // new mapping across every row that shares this EPG id, not just
          // the row that was just edited.
          renderChannelsTable();
        } catch (err) {
          toast('error', 'Failed to save: ' + err.message);
        }
      });
    });
  }

  renderPagination(total);
}

function channelRowHtml(ch, sharedTvgIds) {
  const logo = ch.logo
    ? `<img class="ch-logo" src="${esc(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
    : '';
  const initial = ch.name.charAt(0).toUpperCase();
  const placeholderStyle = ch.logo ? 'style="display:none"' : '';
  const effectiveTvgId = ch.tvg_id_override || ch.tvg_id || '';
  const hasOverride = !!ch.tvg_id_override;
  const isShared = effectiveTvgId && sharedTvgIds && sharedTvgIds.has(effectiveTvgId);
  const dummyOutputId = isShared ? `${effectiveTvgId}__ch${ch.id}` : effectiveTvgId;

  return `
    <tr>
      <td>
        ${logo}
        <div class="ch-logo-placeholder" ${placeholderStyle}>${esc(initial)}</div>
      </td>
      <td>
        <div style="font-weight:500;">${esc(ch.name)}</div>
        ${ch.tvg_name && ch.tvg_name !== ch.name ? `<div class="text-sm text-faint">${esc(ch.tvg_name)}</div>` : ''}
      </td>
      <td><span class="badge badge-gray">${esc(ch.group_title || '—')}</span></td>
      <td class="text-muted text-sm">${esc(getSourceName(ch.source_id))}</td>
      <td>
        <div class="tvg-id-wrap">
          <input class="tvg-id-input" list="epg-channel-options" data-id="${ch.id}" data-orig="${esc(effectiveTvgId)}"
            value="${esc(effectiveTvgId)}" placeholder="${esc(ch.tvg_id || 'none')}"
            title="EPG ID (tvg-id). Pick from a synced EPG feed or type your own to override the M3U value."
            style="${hasOverride ? 'border-color:var(--accent);' : ''}">
          <button class="btn btn-secondary btn-sm tvg-id-save" data-id="${ch.id}" style="display:none;">✓</button>
        </div>
        ${isShared ? `
          <div class="text-sm text-faint" style="margin-top:4px;" title="Multiple channels map to this EPG id — each gets a unique synthetic id in the exported guide so Plex treats them as separate channels.">
            <span class="badge badge-blue" style="font-size:10px;">SHARED</span>
            → outputs as <code style="background:var(--surface3);padding:0 4px;border-radius:3px;">${esc(dummyOutputId)}</code>
          </div>` : ''}
      </td>
      <td style="text-align:center;">
        <label class="toggle">
          <input type="checkbox" class="ch-toggle" data-id="${ch.id}" ${ch.enabled ? 'checked' : ''}>
          <span class="toggle-slider"></span>
        </label>
      </td>
    </tr>`;
}

function renderPagination(total) {
  const pag = document.getElementById('channels-pagination');
  const totalPages = Math.ceil(total / PAGE_SIZE);
  if (totalPages <= 1) { pag.innerHTML = ''; return; }

  const start = (currentPage - 1) * PAGE_SIZE + 1;
  const end   = Math.min(currentPage * PAGE_SIZE, total);

  let btns = '';
  const maxBtns = 7;
  let startPage = Math.max(1, currentPage - 3);
  let endPage   = Math.min(totalPages, startPage + maxBtns - 1);
  if (endPage - startPage < maxBtns - 1) startPage = Math.max(1, endPage - maxBtns + 1);

  for (let i = startPage; i <= endPage; i++) {
    btns += `<button class="${i === currentPage ? 'active' : ''}" onclick="goToPage(${i})">${i}</button>`;
  }

  pag.innerHTML = `
    <span>${start}–${end} of ${total}</span>
    <div class="pagination-btns">
      <button ${currentPage === 1 ? 'disabled' : ''} onclick="goToPage(${currentPage - 1})">‹</button>
      ${btns}
      <button ${currentPage === totalPages ? 'disabled' : ''} onclick="goToPage(${currentPage + 1})">›</button>
    </div>`;
}

window.goToPage = (page) => {
  currentPage = page;
  renderChannelsTable();
};

// Bulk actions
document.getElementById('ch-enable-all-btn').addEventListener('click', () => bulkToggleGroup(true));
document.getElementById('ch-disable-all-btn').addEventListener('click', () => bulkToggleGroup(false));

async function bulkToggleGroup(enabled) {
  const sourceId = document.getElementById('ch-source-filter').value;
  const group    = document.getElementById('ch-group-filter').value;

  if (!sourceId || !group) {
    toast('error', 'Select a specific source and group first');
    return;
  }

  try {
    await api('/admin/channels/bulk/group', {
      method: 'PUT',
      body: JSON.stringify({ sourceId: Number(sourceId), group, enabled }),
    });
    toast('success', `${enabled ? 'Enabled' : 'Disabled'} all channels in "${group}"`);
    await loadAdminChannels();
  } catch (err) {
    toast('error', err.message);
  }
}

// ── M3U auto-sync (#16) ────────────────────────────────────────────────────────
async function loadM3uAutoSync() {
  const el = document.getElementById('m3u-auto-sync-info');
  if (!el) return;
  try {
    const info = await api('/admin/sources/auto-sync');
    const parts = [`Every ${info.intervalHours}h (URL sources only)`];
    if (info.lastSyncAt) parts.push(`· Last: ${formatDate(info.lastSyncAt)}`);
    if (info.nextSyncAt) parts.push(`· Next: ${formatDate(info.nextSyncAt)}`);
    if (info.syncing)    parts.push('· SYNCING…');
    el.textContent = parts.join(' ');
  } catch {
    el.textContent = 'Unavailable';
  }
}

async function syncAllM3u(btn) {
  setBtnLoading(btn, true, 'SYNCING…');
  try {
    await api('/admin/sources/sync-all', { method: 'POST' });
    toast('info', 'M3U sync started for all URL sources…');
    setTimeout(async () => {
      await loadSources();
      await loadAdminChannels();
      await loadM3uAutoSync();
    }, 3000);
  } catch (err) {
    toast('error', 'Sync All failed: ' + err.message);
  } finally {
    setBtnLoading(btn, false, '↻ Sync All Now');
  }
}

// ── EPG Sources ────────────────────────────────────────────────────────────────
let allEpgSources = [];
let epgChannelOptions = []; // known {tvg_id, display_name, source_name} from synced feeds

async function loadEpgSources() {
  try {
    allEpgSources = await api('/admin/epg/sources');
    renderEpgSources();
  } catch (err) {
    toast('error', 'Failed to load EPG sources: ' + err.message);
  }
}

// Loads the list of known EPG ids across all synced feeds, used to power
// the searchable channel-mapping datalist instead of a blind free-text box.
async function loadEpgChannelPicker() {
  try {
    epgChannelOptions = await api('/admin/epg/channels');
    renderEpgChannelDatalist();
    epgChannelPickerLoaded = true;
  } catch (err) {
    // Non-fatal — the tvg-id input still works as free-text without this.
    console.warn('Failed to load EPG channel picker:', err.message);
  }
}

function renderEpgChannelDatalist() {
  let datalist = document.getElementById('epg-channel-options');
  if (!datalist) {
    datalist = document.createElement('datalist');
    datalist.id = 'epg-channel-options';
    document.body.appendChild(datalist);
  }
  datalist.innerHTML = epgChannelOptions
    .map((c) => `<option value="${esc(c.tvg_id)}">${esc(c.display_name || c.tvg_id)} — ${esc(c.source_name)}</option>`)
    .join('');
}

/**
 * Computes which effective tvg-ids are currently used by more than one
 * enabled channel, so the table can flag them as "shared" and show the
 * dummy id that will actually be exported (see backend/src/epgIdMapper.js
 * for the matching export-time logic).
 */
function computeSharedTvgIds() {
  const counts = new Map();
  for (const ch of allChannels) {
    if (!ch.enabled) continue;
    const effective = (ch.tvg_id_override && ch.tvg_id_override.trim()) ? ch.tvg_id_override.trim() : (ch.tvg_id || '');
    if (!effective) continue;
    counts.set(effective, (counts.get(effective) || 0) + 1);
  }
  const shared = new Set();
  for (const [id, count] of counts) if (count > 1) shared.add(id);
  return shared;
}

async function loadEpgAutoSync() {
  const el = document.getElementById('epg-auto-sync-info');
  if (!el) return;
  try {
    const info = await api('/admin/epg/auto-sync');
    const parts = [`Every ${info.intervalHours}h`];
    if (info.lastSyncAt) parts.push(`· Last: ${formatDate(info.lastSyncAt)}`);
    if (info.nextSyncAt) parts.push(`· Next: ${formatDate(info.nextSyncAt)}`);
    if (info.syncing)    parts.push('· SYNCING…');
    el.textContent = parts.join(' ');
  } catch {
    el.textContent = 'Unavailable';
  }
}

async function syncAllEpg(btn) {
  setBtnLoading(btn, true, 'SYNCING…');
  try {
    await api('/admin/epg/sources/sync-all', { method: 'POST' });
    toast('info', 'Syncing all EPG sources in background…');
    // Reload sources after a short delay to pick up updated counts
    setTimeout(async () => {
      await loadEpgSources();
      await loadEpgAutoSync();
      await loadEpgChannelPicker();
    }, 3000);
  } catch (err) {
    toast('error', 'Sync All failed: ' + err.message);
  } finally {
    setBtnLoading(btn, false, '↻ Sync All Now');
  }
}

function renderEpgSources() {
  const list = document.getElementById('epg-sources-list');
  if (!list) return;

  if (allEpgSources.length === 0) {
    list.innerHTML = '<div style="color:var(--text-faint); padding:8px;">No EPG sources yet. Add one above.</div>';
    return;
  }

  list.innerHTML = allEpgSources.map((s) => `
    <div class="source-card">
      <div class="source-card-header">
        <div>
          <div class="source-card-title">${esc(s.name)}</div>
          <div class="source-card-url">${esc(s.url)}</div>
        </div>
        <div class="source-card-actions">
          <button class="btn btn-secondary btn-sm" data-action="sync-epg-source" data-id="${s.id}">↻ Sync</button>
          <button class="btn btn-danger btn-sm" data-action="delete-epg-source" data-id="${s.id}">Delete</button>
        </div>
      </div>
      <div class="source-card-meta">
        <span class="badge badge-blue">${(s.programme_count || 0).toLocaleString()} programmes</span>
        &nbsp;
        ${s.last_synced ? `Last synced: ${formatDate(s.last_synced)}` : 'Never synced'}
      </div>
    </div>
  `).join('');

  list.querySelectorAll('[data-action="sync-epg-source"]').forEach((btn) => {
    btn.addEventListener('click', () => syncEpgSource(Number(btn.dataset.id), btn));
  });
  list.querySelectorAll('[data-action="delete-epg-source"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const source = allEpgSources.find((s) => String(s.id) === btn.dataset.id);
      if (source) confirmDeleteEpgSource(source.id, source.name);
    });
  });
}

async function syncEpgSource(id, btn) {
  setBtnLoading(btn, true, 'SYNCING…');
  try {
    const data = await api(`/admin/epg/sources/${id}/sync`, { method: 'POST' });
    toast('success', `Synced ${(data.count || 0).toLocaleString()} programmes`);
    await loadEpgSources();
    await loadEpgChannelPicker();
  } catch (err) {
    toast('error', 'EPG sync failed: ' + err.message);
  } finally {
    setBtnLoading(btn, false, '↻ Sync');
  }
}

function confirmDeleteEpgSource(id, name) {
  showConfirm(
    'Delete EPG Source',
    `Delete "${name}" and all its programme data? This cannot be undone.`,
    async () => {
      try {
        await api(`/admin/epg/sources/${id}`, { method: 'DELETE' });
        toast('success', 'EPG source deleted');
        await loadEpgSources();
      } catch (err) {
        toast('error', 'Delete failed: ' + err.message);
      }
    }
  );
}

// Add EPG source form
document.getElementById('add-epg-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('epg-source-name').value.trim();
  const url  = document.getElementById('epg-source-url').value.trim();
  const btn  = e.target.querySelector('button[type=submit]');

  setBtnLoading(btn, true, 'ADDING…');

  try {
    const source = await api('/admin/epg/sources', {
      method: 'POST',
      body: JSON.stringify({ name, url }),
    });
    toast('info', 'EPG source added — syncing…');
    e.target.reset();
    await syncEpgSource(source.id, { disabled: false, classList: null });
  } catch (err) {
    toast('error', err.message);
  } finally {
    setBtnLoading(btn, false, 'Add &amp; Sync');
  }
});

// Filter events
document.getElementById('ch-search').addEventListener('input', applyChannelFilters);
document.getElementById('ch-source-filter').addEventListener('change', updateGroupFilter);
document.getElementById('ch-group-filter').addEventListener('change', applyChannelFilters);

// ── Users ──────────────────────────────────────────────────────────────────────
let allUsers = [];

async function loadUsers() {
  try {
    allUsers = await api('/admin/users');
    renderUsersTable();
  } catch (err) {
    toast('error', 'Failed to load users: ' + err.message);
  }
}

function renderUsersTable() {
  const tbody = document.getElementById('users-tbody');
  if (!tbody) return;

  if (allUsers.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" style="padding:32px; text-align:center; color:var(--text-faint);">No users yet. Create one above.</td></tr>';
    return;
  }

  tbody.innerHTML = allUsers.map((u) => `
    <tr>
      <td style="font-weight:500;">${esc(u.username)}</td>
      <td class="text-muted text-sm">${esc(formatDate(u.created_at))}</td>
      <td style="text-align:right;">
        <button class="btn btn-secondary btn-sm" data-action="set-user-password" data-id="${u.id}" data-username="${esc(u.username)}">Set Password</button>
        <button class="btn btn-danger btn-sm" data-action="delete-user" data-id="${u.id}" data-username="${esc(u.username)}">Delete</button>
      </td>
    </tr>`).join('');

  tbody.querySelectorAll('[data-action="set-user-password"]').forEach((btn) => {
    btn.addEventListener('click', () => openSetPasswordModal(btn.dataset.id, btn.dataset.username));
  });
  tbody.querySelectorAll('[data-action="delete-user"]').forEach((btn) => {
    btn.addEventListener('click', () => confirmDeleteUser(btn.dataset.id, btn.dataset.username));
  });
}

document.getElementById('add-user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('new-user-username').value.trim();
  const password = document.getElementById('new-user-password').value;
  const btn = e.target.querySelector('button[type=submit]');

  setBtnLoading(btn, true, 'CREATING…');
  try {
    await api('/admin/users', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    toast('success', `User "${username}" created`);
    e.target.reset();
    await loadUsers();
  } catch (err) {
    toast('error', err.message);
  } finally {
    setBtnLoading(btn, false, 'Create User');
  }
});

function confirmDeleteUser(id, username) {
  showConfirm(
    'Delete User',
    `Delete user "${username}"? They will no longer be able to sign in.`,
    async () => {
      try {
        await api(`/admin/users/${id}`, { method: 'DELETE' });
        toast('success', 'User deleted');
        await loadUsers();
      } catch (err) {
        toast('error', 'Delete failed: ' + err.message);
      }
    }
  );
}

// ── Set password modal ────────────────────────────────────────────────────────
let setPasswordUserId = null;

function openSetPasswordModal(id, username) {
  setPasswordUserId = id;
  document.getElementById('set-password-username').textContent = username;
  document.getElementById('set-password-value').value = '';
  document.getElementById('set-password-modal').classList.remove('hidden');
}

function closeSetPasswordModal() {
  document.getElementById('set-password-modal').classList.add('hidden');
  setPasswordUserId = null;
}

document.getElementById('set-password-close').addEventListener('click', closeSetPasswordModal);
document.getElementById('set-password-cancel').addEventListener('click', closeSetPasswordModal);

document.getElementById('set-password-confirm').addEventListener('click', async () => {
  const newPassword = document.getElementById('set-password-value').value;
  if (!newPassword || newPassword.length < 6) {
    return toast('error', 'Password must be at least 6 characters');
  }
  try {
    await api(`/admin/users/${setPasswordUserId}/password`, {
      method: 'PUT',
      body: JSON.stringify({ password: newPassword }),
    });
    toast('success', 'Password updated');
    closeSetPasswordModal();
  } catch (err) {
    toast('error', err.message);
  }
});

// Allow Enter key inside the set-password form to submit without a page reload
document.getElementById('set-password-form').addEventListener('submit', (e) => {
  e.preventDefault();
  document.getElementById('set-password-confirm').click();
});

// ── Settings ───────────────────────────────────────────────────────────────────
document.getElementById('change-pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const current = document.getElementById('pw-current').value;
  const newPw   = document.getElementById('pw-new').value;
  const confirm = document.getElementById('pw-confirm').value;

  if (newPw !== confirm) {
    return toast('error', 'New passwords do not match');
  }

  try {
    await api('/admin/password', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword: current, newPassword: newPw }),
    });
    toast('success', 'Password updated successfully');
    e.target.reset();
  } catch (err) {
    toast('error', err.message);
  }
});

// ── Confirm modal ──────────────────────────────────────────────────────────────
let confirmCallback = null;

function showConfirm(title, message, onConfirm) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  document.getElementById('confirm-modal').classList.remove('hidden');
  confirmCallback = onConfirm;
}

document.getElementById('confirm-ok').addEventListener('click', () => {
  document.getElementById('confirm-modal').classList.add('hidden');
  if (confirmCallback) confirmCallback();
  confirmCallback = null;
});

['confirm-cancel', 'confirm-close'].forEach((id) => {
  document.getElementById(id).addEventListener('click', () => {
    document.getElementById('confirm-modal').classList.add('hidden');
    confirmCallback = null;
  });
});

// ── API helpers ────────────────────────────────────────────────────────────────
async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (!options.noAuth && authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  return apiFetch('/api' + path, { ...options, headers: { ...headers, ...(options.headers || {}) } });
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, options);
  let data;
  try { data = await res.json(); } catch { data = {}; }

  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

// ── Toast ──────────────────────────────────────────────────────────────────────
function toast(type, message, duration = 5000) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// ── Button loading state ───────────────────────────────────────────────────────
function setBtnLoading(btn, loading, loadingText) {
  if (!btn || !btn.classList) {
    // Fake button object passed from form handlers — just toggle disabled
    if (btn) btn.disabled = loading;
    return;
  }
  if (loading) {
    btn._origHTML = btn.innerHTML;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.innerHTML = `<span class="btn-spinner"></span>${loadingText}`;
  } else {
    btn.disabled = false;
    btn.classList.remove('is-loading');
    btn.innerHTML = btn._origHTML || loadingText;
  }
}

// ── Utilities ──────────────────────────────────────────────────────────────────
function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getSourceName(sourceId) {
  const s = allSources.find((s) => s.id === sourceId);
  return s ? s.name : '—';
}

function formatDate(ts) {
  if (!ts) return 'Never';
  try {
    return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts));
  } catch {
    return ts;
  }
}

// ── Theme switcher ────────────────────────────────────────────────────────────

const THEME_DEFS = [
  {
    id: 'retro',
    name: 'Retro',
    desc: 'Cyberpunk 80s terminal',
    swatches: ['#030409', '#07080f', '#00e8d0', '#ff3366'],
  },
  {
    id: 'winxp',
    name: 'Windows XP',
    desc: 'Classic Luna interface',
    swatches: ['#ece9d8', '#ffffff', '#0054e3', '#3cb100'],
  },
  {
    id: 'modern',
    name: 'Modern',
    desc: 'Purple dark mode',
    swatches: ['#09090b', '#18181b', '#a855f7', '#ec4899'],
  },
];

function renderThemeSelector() {
  const el = document.getElementById('theme-selector');
  if (!el) return;
  const current = window.themeManager ? window.themeManager.getTheme() : 'retro';
  el.innerHTML = THEME_DEFS.map((t) => `
    <div class="theme-card${t.id === current ? ' is-active' : ''}" onclick="setTheme('${t.id}')">
      <div class="theme-swatches">
        ${t.swatches.map((c) => `<span style="background:${c}"></span>`).join('')}
      </div>
      <div class="theme-card-name">${esc(t.name)}</div>
      <div class="theme-card-desc">${esc(t.desc)}</div>
      ${t.id === current ? '<div class="theme-card-active-label">&#9679; Active</div>' : ''}
    </div>
  `).join('');
}

function setTheme(id) {
  if (window.themeManager) window.themeManager.applyTheme(id);
  renderThemeSelector();
  toast('success', 'Theme changed');
}

// ── Expose globals needed by inline onclick handlers ───────────────────────────
window.syncSource             = syncSource;
window.confirmDeleteSource    = confirmDeleteSource;
window.syncEpgSource          = syncEpgSource;
window.confirmDeleteEpgSource = confirmDeleteEpgSource;
window.syncAllEpg             = syncAllEpg;
window.syncAllM3u             = syncAllM3u; // #16
window.copyXmltvUrl           = copyXmltvUrl;
window.setTheme               = setTheme;

// ── Start ──────────────────────────────────────────────────────────────────────
boot();
