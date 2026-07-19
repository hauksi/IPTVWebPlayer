'use strict';

// ── State ──────────────────────────────────────────────────────────────────────
let allChannels = [];
let currentChannelId = null;
let hlsInstance = null;
let mpegtsPlayer = null;
let epgTimer = null;
let epgRefreshTimer = null;
let favorites = new Set(JSON.parse(localStorage.getItem('iptv-favorites') || '[]'));
// #14 — viewer counts per channel id, refreshed periodically
let viewerCounts = {};

// Session tracking to identify this unique player tab & send heartbeats
const MY_SESSION_ID = (() => {
  let id = sessionStorage.getItem('iptv-session-id');
  if (!id) {
    id = 'sess-' + Math.random().toString(36).substr(2, 9) + '-' + Date.now().toString(36);
    sessionStorage.setItem('iptv-session-id', id);
  }
  return id;
})();
let heartbeatInterval = null;

// ── Elements ───────────────────────────────────────────────────────────────────
const videoEl          = document.getElementById('video-player');
const channelListEl    = document.getElementById('channel-list');
const channelSearchEl  = document.getElementById('channel-search');
const groupFilterEl    = document.getElementById('group-filter');
const playerOverlayEl  = document.getElementById('player-overlay');
const loadingOverlayEl = document.getElementById('loading-overlay');
const nowPlayingName   = document.getElementById('now-playing-name');
const nowPlayingGroup  = document.getElementById('now-playing-group');
const nowPlayingLogo   = document.getElementById('now-playing-logo');
const liveBadge        = document.getElementById('live-badge');
const epgBar           = document.getElementById('epg-bar');
const epgCurrentTitle  = document.getElementById('epg-current-title');
const epgCurrentTime   = document.getElementById('epg-current-time');
const epgCurrentCat    = document.getElementById('epg-current-cat');
const epgCurrentDesc   = document.getElementById('epg-current-desc');
const epgDescRow       = document.getElementById('epg-desc-row');
const epgProgress      = document.getElementById('epg-progress');
const epgNextWrap      = document.getElementById('epg-next-wrap');
const epgNextTitle     = document.getElementById('epg-next-title');
const epgNextTime      = document.getElementById('epg-next-time');
const mobileChName     = document.getElementById('mobile-ch-name');

// ── Init ───────────────────────────────────────────────────────────────────────
async function init() {
  initMobileSidebar();
  await loadChannels();
  channelSearchEl.addEventListener('input', renderChannelList);
  groupFilterEl.addEventListener('change', renderChannelList);
  document.addEventListener('keydown', onKeyDown);

  // #14 — Load viewer counts and refresh every 15s
  await refreshViewerCounts();
  setInterval(refreshViewerCounts, 15000);

  // Auto-play channel from ?ch= URL param (navigation from guide page)
  const params = new URLSearchParams(location.search);
  const chParam = params.get('ch');
  if (chParam) {
    const ch = allChannels.find((c) => String(c.id) === chParam);
    if (ch) playChannel(ch);
  }
}

// #14 — Fetch viewer counts in one bulk request and re-render
async function refreshViewerCounts() {
  try {
    const ids = allChannels.map((c) => c.id);
    if (ids.length === 0) {
      viewerCounts = {};
      return;
    }
    const res = await viewerFetch(
      `/api/stream/viewers?ids=${ids.join(',')}&excludeSessionId=${encodeURIComponent(MY_SESSION_ID)}`
    );
    if (!res.ok) return;
    const data = await res.json();
    viewerCounts = data.counts || {};
    renderChannelList();
  } catch { /* best-effort */ }
}

// ── Mobile sidebar ─────────────────────────────────────────────────────────────
function initMobileSidebar() {
  const toggle   = document.getElementById('sidebar-toggle');
  const backdrop = document.getElementById('sidebar-backdrop');
  const sidebar  = document.querySelector('.sidebar');

  if (!toggle || !backdrop || !sidebar) return;

  toggle.addEventListener('click', () => {
    sidebar.classList.toggle('open');
    backdrop.classList.toggle('hidden');
  });

  backdrop.addEventListener('click', () => {
    sidebar.classList.remove('open');
    backdrop.classList.add('hidden');
  });
}

function closeSidebarOnMobile() {
  if (window.innerWidth > 768) return;
  const sidebar  = document.querySelector('.sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  sidebar.classList.remove('open');
  backdrop.classList.add('hidden');
}

// ── Favorites ──────────────────────────────────────────────────────────────────
function saveFavorites() {
  localStorage.setItem('iptv-favorites', JSON.stringify([...favorites]));
}

function toggleFavorite(id) {
  if (favorites.has(id)) favorites.delete(id);
  else favorites.add(id);
  saveFavorites();
  renderChannelList();
}

// ── Keyboard shortcuts ─────────────────────────────────────────────────────────
function onKeyDown(e) {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === ' ') {
    e.preventDefault();
    if (videoEl.paused) videoEl.play().catch(() => {});
    else videoEl.pause();
  }
  if (e.key === 'ArrowUp')   { e.preventDefault(); navigateChannel(-1); }
  if (e.key === 'ArrowDown') { e.preventDefault(); navigateChannel(+1); }
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  if (e.key === 'p' || e.key === 'P') togglePiP(); // #12
}

function navigateChannel(delta) {
  const visible = getFilteredChannels();
  if (visible.length === 0) return;
  const idx = visible.findIndex((c) => c.id === currentChannelId);
  const next = visible[(idx + delta + visible.length) % visible.length];
  playChannel(next);
}

function toggleFullscreen() {
  if (!document.fullscreenElement) videoEl.requestFullscreen().catch(() => {});
  else document.exitFullscreen();
}

// #12 — Picture-in-Picture
async function togglePiP() {
  if (!document.pictureInPictureEnabled) return;
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else if (currentChannelId) {
      await videoEl.requestPictureInPicture();
    }
  } catch { /* PiP not available for this video */ }
}

// ── Fetch channels from API ────────────────────────────────────────────────────
async function loadChannels() {
  try {
    const res = await viewerFetch('/api/channels');
    if (!res.ok) throw new Error('Failed to load channels');
    allChannels = await res.json();
    populateGroupFilter();
    renderChannelList();
  } catch (err) {
    channelListEl.innerHTML = `
      <div style="padding:24px; text-align:center; color:var(--text-muted);">
        <p>COULD NOT LOAD CHANNELS.<br>IS THE SERVER RUNNING?</p>
      </div>`;
    toast('error', 'Failed to load channels: ' + err.message);
  }
}

function populateGroupFilter() {
  const groups = [...new Set(allChannels.map((c) => c.group).filter(Boolean))].sort();
  groupFilterEl.innerHTML = '<option value="">ALL CATEGORIES</option>';
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    opt.textContent = g.toUpperCase();
    groupFilterEl.appendChild(opt);
  });
}

function getFilteredChannels() {
  const query = channelSearchEl.value.trim().toLowerCase();
  const group = groupFilterEl.value;
  let filtered = allChannels;
  if (group) filtered = filtered.filter((c) => c.group === group);
  if (query) filtered = filtered.filter((c) => c.name.toLowerCase().includes(query));
  return filtered;
}

// ── Render ─────────────────────────────────────────────────────────────────────
function renderChannelList() {
  const filtered = getFilteredChannels();

  if (filtered.length === 0) {
    channelListEl.innerHTML = `
      <div style="padding:32px 16px; text-align:center; color:var(--text-faint); font-size:12px; letter-spacing:0.08em;">
        NO CHANNELS FOUND
      </div>`;
    return;
  }

  // Global channel number map (stable, based on full list order)
  const numMap = {};
  allChannels.forEach((ch, i) => { numMap[ch.id] = i + 1; });

  const sections = [];

  // Favorites section first (only channels that pass current filter)
  const favInView = filtered.filter((ch) => favorites.has(ch.id));
  if (favInView.length > 0) {
    sections.push({
      header: '★ FAVORITES',
      headerClass: 'fav-header',
      channels: favInView,
    });
  }

  // Remaining channels grouped by category
  const grouped = {};
  filtered.forEach((ch) => {
    const g = ch.group || 'Uncategorized';
    if (!grouped[g]) grouped[g] = [];
    grouped[g].push(ch);
  });

  Object.entries(grouped)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([groupName, channels]) => {
      sections.push({ header: groupName.toUpperCase(), headerClass: '', channels });
    });

  const html = sections
    .map(({ header, headerClass, channels }) => {
      const items = channels.map((ch) => channelItemHtml(ch, numMap[ch.id])).join('');
      return `<div class="channel-group-header ${headerClass}">${esc(header)}</div>${items}`;
    })
    .join('');

  channelListEl.innerHTML = html;

  // Click to play
  channelListEl.querySelectorAll('.channel-item').forEach((el) => {
    el.addEventListener('click', () => {
      const id = Number(el.dataset.id);
      const ch = allChannels.find((c) => c.id === id);
      if (ch) { playChannel(ch); closeSidebarOnMobile(); }
    });
  });

  // Star button — toggle favorite, don't start playback
  channelListEl.querySelectorAll('.ch-fav-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFavorite(Number(btn.dataset.fav));
    });
  });

  // Restore active highlight and scroll into view
  if (currentChannelId) {
    // Mark only first occurrence (the one in favorites row or normal row)
    const actives = channelListEl.querySelectorAll(`[data-id="${currentChannelId}"]`);
    actives.forEach((el) => el.classList.add('active'));
    actives[0]?.scrollIntoView({ block: 'nearest' });
  }
}

function channelItemHtml(ch, num) {
  const logoHtml = ch.logo
    ? `<img class="channel-logo" src="${esc(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
    : '';
  const initial = ch.name.charAt(0).toUpperCase();
  const placeholderStyle = ch.logo ? 'style="display:none"' : '';
  const numStr = String(num).padStart(2, '0');
  const isFav = favorites.has(ch.id);
  // #14 — viewer badge (show only when others are watching, not counting self)
  const viewers = viewerCounts[ch.id] || 0;
  const viewerBadge = viewers > 0
    ? `<span class="ch-viewer-badge" title="${viewers} viewer${viewers !== 1 ? 's' : ''} watching">&#128065; ${viewers}</span>`
    : '';

  return `
    <div class="channel-item${currentChannelId === ch.id ? ' active' : ''}" data-id="${ch.id}">
      <span class="channel-number">${numStr}</span>
      ${logoHtml}
      <div class="channel-logo-placeholder" ${placeholderStyle}>${esc(initial)}</div>
      <div class="channel-info">
        <div class="channel-name truncate">${esc(ch.name)}</div>
      </div>
      ${viewerBadge}
      <button class="ch-fav-btn${isFav ? ' active' : ''}" data-fav="${ch.id}" title="${isFav ? 'Remove from favorites' : 'Add to favorites'}">&#9733;</button>
    </div>`;
}

// ── Join-stream dialog ─────────────────────────────────────────────────────────
function showJoinDialog(channelName, count) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('join-overlay');
    const body    = document.getElementById('join-dialog-body');
    const btnYes  = document.getElementById('join-btn-yes');
    const btnNo   = document.getElementById('join-btn-no');

    const plural = count === 1 ? '1 viewer is' : `${count} viewers are`;
    body.textContent = `${plural} already watching ${channelName.toUpperCase()}. Would you like to join their stream?`;
    overlay.classList.remove('hidden');

    function finish(result) {
      overlay.classList.add('hidden');
      btnYes.removeEventListener('click', onYes);
      btnNo.removeEventListener('click', onNo);
      resolve(result);
    }
    function onYes() { finish(true); }
    function onNo()  { finish(false); }
    btnYes.addEventListener('click', onYes);
    btnNo.addEventListener('click', onNo);
  });
}

// ── Playback ───────────────────────────────────────────────────────────────────
function sendHeartbeat(channelId) {
  viewerFetch(`/api/stream/${channelId}/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: MY_SESSION_ID })
  }).catch(() => {});
}

function startHeartbeat(channelId) {
  stopHeartbeat(channelId);
  sendHeartbeat(channelId);
  heartbeatInterval = setInterval(() => sendHeartbeat(channelId), 10000); // Heartbeat every 10s
}

function stopHeartbeat(channelId) {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
  if (channelId) {
    navigator.sendBeacon(`/api/stream/${channelId}/heartbeat?sessionId=${MY_SESSION_ID}&_method=DELETE`);
    viewerFetch(`/api/stream/${channelId}/heartbeat`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: MY_SESSION_ID })
    }).catch(() => {});
  }
}

async function playChannel(ch) {
  const oldChannelId = currentChannelId;
  currentChannelId = ch.id;
  renderChannelList();

  // Manage heartbeat transition
  if (oldChannelId && oldChannelId !== currentChannelId) {
    stopHeartbeat(oldChannelId);
  }

  const streamUrl = `/api/stream/${ch.id}?sessionId=${MY_SESSION_ID}`;

  playerOverlayEl.classList.add('hidden');
  loadingOverlayEl.classList.remove('hidden');

  // #12 — show PiP button if supported
  const pipBtn = document.getElementById('pip-btn');
  if (pipBtn && document.pictureInPictureEnabled) pipBtn.classList.remove('hidden');

  const displayName = ch.name.toUpperCase();
  nowPlayingName.textContent = displayName;
  nowPlayingName.classList.remove('text-muted');
  nowPlayingGroup.textContent = ch.group ? ch.group.toUpperCase() : '';
  if (mobileChName) mobileChName.textContent = displayName;

  if (ch.logo) {
    nowPlayingLogo.src = ch.logo;
    nowPlayingLogo.classList.remove('hidden');
  } else {
    nowPlayingLogo.classList.add('hidden');
  }
  liveBadge.classList.remove('hidden');

  clearEpg();
  loadEpg(ch.id);
  destroyPlayer({ stopHeartbeat: false });
  startHeartbeat(currentChannelId);

  let streamType = 'mpegts';
  try {
    const typeRes = await viewerFetch(`/api/stream/${ch.id}/type`);
    if (typeRes.ok) {
      const data = await typeRes.json();
      streamType = data.streamType;
    }
  } catch { /* default to mpegts */ }

  if (streamType === 'hls') playHls(streamUrl);
  else playMpegTs(streamUrl);
}

function playHls(streamUrl) {
  if (Hls.isSupported()) {
    hlsInstance = new Hls();
    hlsInstance.loadSource(streamUrl);
    hlsInstance.attachMedia(videoEl);
    hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
      loadingOverlayEl.classList.add('hidden');
      videoEl.play().catch(() => {});
    });
    hlsInstance.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) { destroyPlayer(); tryNativePlayback(streamUrl); }
    });
  } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
    videoEl.src = streamUrl;
    videoEl.addEventListener('loadedmetadata', () => {
      loadingOverlayEl.classList.add('hidden');
      videoEl.play().catch(() => {});
    }, { once: true });
  } else {
    tryNativePlayback(streamUrl);
  }
}

function playMpegTs(streamUrl) {
  if (typeof mpegts !== 'undefined' && mpegts.isSupported()) {
    mpegtsPlayer = mpegts.createPlayer({ type: 'mpegts', url: streamUrl, isLive: true });
    mpegtsPlayer.attachMediaElement(videoEl);
    mpegtsPlayer.load();
    mpegtsPlayer.play()
      .then(() => { loadingOverlayEl.classList.add('hidden'); })
      .catch(() => { destroyPlayer(); tryNativePlayback(streamUrl); });
    mpegtsPlayer.on(mpegts.Events.ERROR, () => { destroyPlayer(); tryNativePlayback(streamUrl); });
  } else {
    tryNativePlayback(streamUrl);
  }
}

function tryNativePlayback(url) {
  videoEl.src = url;
  videoEl.load();
  videoEl.play()
    .then(() => { loadingOverlayEl.classList.add('hidden'); })
    .catch(() => {
      loadingOverlayEl.classList.add('hidden');
      toast('error', 'COULD NOT PLAY THIS STREAM');
    });
}

function destroyPlayer({ stopHeartbeat: shouldStopHeartbeat = true } = {}) {
  if (hlsInstance)  { hlsInstance.destroy();  hlsInstance = null; }
  if (mpegtsPlayer) { mpegtsPlayer.destroy(); mpegtsPlayer = null; }
  videoEl.removeAttribute('src');
  videoEl.load();
  if (shouldStopHeartbeat && currentChannelId) {
    stopHeartbeat(currentChannelId);
  }
}

// Keep a handler for page unload, to clean up heartbeats immediately on tab close
window.addEventListener('beforeunload', () => {
  if (currentChannelId) {
    stopHeartbeat(currentChannelId);
  }
});

// ── EPG ────────────────────────────────────────────────────────────────────────
async function loadEpg(channelId) {
  try {
    const res = await viewerFetch(`/api/epg/${channelId}`);
    if (!res.ok) return;
    const { current, next } = await res.json();
    displayEpg(current, next, channelId);
  } catch { /* EPG is optional */ }
}

function displayEpg(current, next, channelId) {
  clearEpgTimers();
  if (!current && !next) { epgBar.style.display = 'none'; return; }

  epgBar.style.display = 'flex';

  if (current) {
    const start = new Date(current.start_time);
    const end   = new Date(current.end_time);
    epgCurrentTitle.textContent = current.title.toUpperCase();
    epgCurrentTime.textContent  = `${fmtTime(start)}–${fmtTime(end)}`;

    if (current.category) {
      epgCurrentCat.textContent   = current.category.toUpperCase();
      epgCurrentCat.style.display = '';
    } else {
      epgCurrentCat.style.display = 'none';
    }

    if (current.description) {
      epgCurrentDesc.textContent = current.description;
      epgDescRow.style.display   = 'flex';
    } else {
      epgDescRow.style.display = 'none';
    }

    const updateProgress = () => {
      const pct = Math.min(100, (Math.max(0, Date.now() - start) / (end - start)) * 100);
      epgProgress.style.width = pct + '%';
    };
    updateProgress();
    epgTimer = setInterval(updateProgress, 30_000);

    const msUntilEnd = end - Date.now();
    if (msUntilEnd > 0) epgRefreshTimer = setTimeout(() => loadEpg(channelId), msUntilEnd + 5_000);
  } else {
    epgCurrentTitle.textContent = '';
    epgCurrentTime.textContent  = '';
    epgCurrentCat.style.display = 'none';
    epgDescRow.style.display    = 'none';
    epgProgress.style.width     = '0%';
  }

  if (next) {
    epgNextTitle.textContent  = next.title.toUpperCase();
    epgNextTime.textContent   = fmtTime(new Date(next.start_time));
    epgNextWrap.style.display = 'flex';
  } else {
    epgNextWrap.style.display = 'none';
  }
}

function clearEpg() {
  clearEpgTimers();
  epgBar.style.display        = 'none';
  epgCurrentTitle.textContent = '';
  epgCurrentTime.textContent  = '';
  epgCurrentCat.style.display = 'none';
  epgDescRow.style.display    = 'none';
  epgProgress.style.width     = '0%';
  epgNextWrap.style.display   = 'none';
}

function clearEpgTimers() {
  if (epgTimer)        { clearInterval(epgTimer);      epgTimer = null; }
  if (epgRefreshTimer) { clearTimeout(epgRefreshTimer); epgRefreshTimer = null; }
}

function fmtTime(date) {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ── Video events ───────────────────────────────────────────────────────────────
videoEl.addEventListener('waiting', () => { loadingOverlayEl.classList.remove('hidden'); });
videoEl.addEventListener('playing', () => { loadingOverlayEl.classList.add('hidden'); });
videoEl.addEventListener('error',   () => {
  loadingOverlayEl.classList.add('hidden');
  toast('error', 'STREAM ERROR — CHANNEL MAY BE UNAVAILABLE');
});

// ── Toast ──────────────────────────────────────────────────────────────────────
function toast(type, message, duration = 4000) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// ── Helpers ────────────────────────────────────────────────────────────────────
function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── User Authentication ────────────────────────────────────────────────────────────────────────

let currentUser = null;
let userToken = null;

function checkUserAuth() {
  // Reaching this page at all means the auth gate already found a valid
  // token (admin or regular user) — this just drives the "logged in as X /
  // logout" UI, so it works whichever kind of account is signed in.
  const username = getViewerUsername();

  if (username) {
    currentUser = username;
    userToken = getViewerToken();

    const userInfo = document.getElementById('user-info');
    const currentUsername = document.getElementById('current-username');
    const logoutBtn = document.getElementById('logout-user');
    const userLoginLink = document.querySelector('a[href="/user-login"]');

    if (userInfo) userInfo.classList.remove('hidden');
    if (currentUsername) currentUsername.textContent = username;
    if (logoutBtn) logoutBtn.classList.remove('hidden');
    if (userLoginLink) userLoginLink.classList.add('hidden');
  }
}

function logoutUser() {
  localStorage.removeItem('userToken');
  localStorage.removeItem('currentUser');
  localStorage.removeItem('iptv_admin_token'); // also clear an admin session if present
  currentUser = null;
  userToken = null;

  // Login is now mandatory to view the player/guide at all, so always
  // send the user to the login page rather than just hiding the UI badge.
  window.location.href = '/user-login';
}

// ── Event Listeners ────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', function() {
  // Check for existing user authentication
  checkUserAuth();
  
  // Setup logout event listener
  const logoutBtn = document.getElementById('logout-user');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', logoutUser);
  }
});

// ── Start ──────────────────────────────────────────────────────────────────────
window.togglePiP = togglePiP; // expose for inline onclick in HTML
init();
