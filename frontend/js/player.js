'use strict';

// ── State ──────────────────────────────────────────────────────────────────────
let allChannels = [];
let currentChannelId = null;
let hlsInstance = null;
let mpegtsPlayer = null;
let epgTimer = null;       // interval that refreshes the EPG progress bar
let epgRefreshTimer = null; // timeout to re-fetch EPG when current programme ends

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

// ── Init ───────────────────────────────────────────────────────────────────────
async function init() {
  await loadChannels();
  channelSearchEl.addEventListener('input', renderChannelList);
  groupFilterEl.addEventListener('change', renderChannelList);

  // Keyboard shortcuts
  document.addEventListener('keydown', onKeyDown);
}

function onKeyDown(e) {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === ' ') {
    e.preventDefault();
    if (videoEl.paused) videoEl.play().catch(() => {});
    else videoEl.pause();
  }
  if (e.key === 'ArrowUp')   { e.preventDefault(); navigateChannel(-1); }
  if (e.key === 'ArrowDown') { e.preventDefault(); navigateChannel(+1); }
  if (e.key === 'f' || e.key === 'F') { toggleFullscreen(); }
}

function navigateChannel(delta) {
  const visible = getFilteredChannels();
  if (visible.length === 0) return;
  const idx = visible.findIndex((c) => c.id === currentChannelId);
  const next = visible[(idx + delta + visible.length) % visible.length];
  playChannel(next);
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    videoEl.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen();
  }
}

// ── Fetch channels from API ────────────────────────────────────────────────────
async function loadChannels() {
  try {
    const res = await fetch('/api/channels');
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

  // Build a global channel number map (stable across filters)
  const numMap = {};
  allChannels.forEach((ch, i) => { numMap[ch.id] = i + 1; });

  // Group channels by category
  const grouped = {};
  filtered.forEach((ch) => {
    const g = ch.group || 'Uncategorized';
    if (!grouped[g]) grouped[g] = [];
    grouped[g].push(ch);
  });

  const html = Object.entries(grouped)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([groupName, channels]) => {
      const items = channels.map((ch) => channelItemHtml(ch, numMap[ch.id])).join('');
      return `<div class="channel-group-header">${esc(groupName.toUpperCase())}</div>${items}`;
    })
    .join('');

  channelListEl.innerHTML = html;

  channelListEl.querySelectorAll('.channel-item').forEach((el) => {
    el.addEventListener('click', () => {
      const id = Number(el.dataset.id);
      const ch = allChannels.find((c) => c.id === id);
      if (ch) playChannel(ch);
    });
  });

  if (currentChannelId) {
    const active = channelListEl.querySelector(`[data-id="${currentChannelId}"]`);
    if (active) {
      active.classList.add('active');
      active.scrollIntoView({ block: 'nearest' });
    }
  }
}

function channelItemHtml(ch, num) {
  const logoHtml = ch.logo
    ? `<img class="channel-logo" src="${esc(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
    : '';
  const initial = ch.name.charAt(0).toUpperCase();
  const placeholderStyle = ch.logo ? 'style="display:none"' : '';
  const numStr = String(num).padStart(2, '0');

  return `
    <div class="channel-item${currentChannelId === ch.id ? ' active' : ''}" data-id="${ch.id}">
      <span class="channel-number">${numStr}</span>
      ${logoHtml}
      <div class="channel-logo-placeholder" ${placeholderStyle}>${esc(initial)}</div>
      <div class="channel-info">
        <div class="channel-name truncate">${esc(ch.name)}</div>
      </div>
    </div>`;
}

// ── Playback ───────────────────────────────────────────────────────────────────
async function playChannel(ch) {
  currentChannelId = ch.id;
  renderChannelList();

  const streamUrl = `/api/stream/${ch.id}`;

  playerOverlayEl.classList.add('hidden');
  loadingOverlayEl.classList.remove('hidden');

  nowPlayingName.textContent = ch.name.toUpperCase();
  nowPlayingName.classList.remove('text-muted');
  nowPlayingGroup.textContent = ch.group ? ch.group.toUpperCase() : '';
  if (ch.logo) {
    nowPlayingLogo.src = ch.logo;
    nowPlayingLogo.classList.remove('hidden');
  } else {
    nowPlayingLogo.classList.add('hidden');
  }
  liveBadge.classList.remove('hidden');

  clearEpg();
  loadEpg(ch.id);

  destroyPlayer();

  let streamType = 'mpegts';
  try {
    const typeRes = await fetch(`/api/stream/${ch.id}/type`);
    if (typeRes.ok) {
      const data = await typeRes.json();
      streamType = data.streamType;
    }
  } catch {
    // Default to mpegts if probe fails
  }

  if (streamType === 'hls') {
    playHls(streamUrl);
  } else {
    playMpegTs(streamUrl);
  }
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

    hlsInstance.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) {
        destroyPlayer();
        tryNativePlayback(streamUrl);
      }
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

    mpegtsPlayer.on(mpegts.Events.ERROR, () => {
      destroyPlayer();
      tryNativePlayback(streamUrl);
    });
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

function destroyPlayer() {
  if (hlsInstance) { hlsInstance.destroy(); hlsInstance = null; }
  if (mpegtsPlayer) { mpegtsPlayer.destroy(); mpegtsPlayer = null; }
  videoEl.removeAttribute('src');
  videoEl.load();
}

// ── EPG ────────────────────────────────────────────────────────────────────────

async function loadEpg(channelId) {
  try {
    const res = await fetch(`/api/epg/${channelId}`);
    if (!res.ok) return;
    const { current, next } = await res.json();
    displayEpg(current, next, channelId);
  } catch {
    // EPG is optional — silently ignore
  }
}

function displayEpg(current, next, channelId) {
  clearEpgTimers();

  if (!current && !next) {
    epgBar.style.display = 'none';
    return;
  }

  epgBar.style.display = 'flex';

  if (current) {
    const start = new Date(current.start_time);
    const end   = new Date(current.end_time);

    epgCurrentTitle.textContent = current.title.toUpperCase();
    epgCurrentTime.textContent  = `${fmtTime(start)}–${fmtTime(end)}`;

    if (current.category) {
      epgCurrentCat.textContent = current.category.toUpperCase();
      epgCurrentCat.style.display = '';
    } else {
      epgCurrentCat.style.display = 'none';
    }

    if (current.description) {
      epgCurrentDesc.textContent = current.description;
      epgDescRow.style.display = 'flex';
    } else {
      epgDescRow.style.display = 'none';
    }

    const updateProgress = () => {
      const now     = Date.now();
      const total   = end - start;
      const elapsed = Math.max(0, now - start);
      epgProgress.style.width = Math.min(100, (elapsed / total) * 100) + '%';
    };
    updateProgress();
    epgTimer = setInterval(updateProgress, 30_000);

    const msUntilEnd = end - Date.now();
    if (msUntilEnd > 0) {
      epgRefreshTimer = setTimeout(() => loadEpg(channelId), msUntilEnd + 5_000);
    }
  } else {
    epgCurrentTitle.textContent = '';
    epgCurrentTime.textContent  = '';
    epgCurrentCat.style.display = 'none';
    epgDescRow.style.display    = 'none';
    epgProgress.style.width     = '0%';
  }

  if (next) {
    epgNextTitle.textContent = next.title.toUpperCase();
    epgNextTime.textContent  = fmtTime(new Date(next.start_time));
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

// ── Start ──────────────────────────────────────────────────────────────────────
init();
