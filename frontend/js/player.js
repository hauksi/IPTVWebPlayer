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
const epgBar           = document.getElementById('epg-bar');
const epgCurrentTitle  = document.getElementById('epg-current-title');
const epgCurrentTime   = document.getElementById('epg-current-time');
const epgProgress      = document.getElementById('epg-progress');
const epgNextWrap      = document.getElementById('epg-next-wrap');
const epgNextTitle     = document.getElementById('epg-next-title');

// ── Init ───────────────────────────────────────────────────────────────────────
async function init() {
  await loadChannels();
  channelSearchEl.addEventListener('input', renderChannelList);
  groupFilterEl.addEventListener('change', renderChannelList);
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
        <p>Could not load channels.<br>Is the server running?</p>
      </div>`;
    toast('error', 'Failed to load channels: ' + err.message);
  }
}

function populateGroupFilter() {
  const groups = [...new Set(allChannels.map((c) => c.group).filter(Boolean))].sort();
  groupFilterEl.innerHTML = '<option value="">All categories</option>';
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    opt.textContent = g;
    groupFilterEl.appendChild(opt);
  });
}

// ── Render ─────────────────────────────────────────────────────────────────────
function renderChannelList() {
  const query = channelSearchEl.value.trim().toLowerCase();
  const group = groupFilterEl.value;

  let filtered = allChannels;
  if (group) filtered = filtered.filter((c) => c.group === group);
  if (query) filtered = filtered.filter((c) => c.name.toLowerCase().includes(query));

  if (filtered.length === 0) {
    channelListEl.innerHTML = `
      <div style="padding:32px 16px; text-align:center; color:var(--text-faint);">
        No channels found
      </div>`;
    return;
  }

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
      const items = channels.map((ch) => channelItemHtml(ch)).join('');
      return `
        <div class="channel-group-header">${esc(groupName)}</div>
        ${items}`;
    })
    .join('');

  channelListEl.innerHTML = html;

  // Bind click events
  channelListEl.querySelectorAll('.channel-item').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.id;
      const ch = allChannels.find((c) => String(c.id) === id);
      if (ch) playChannel(ch);
    });
  });

  // Restore active state
  if (currentChannelId) {
    const active = channelListEl.querySelector(`[data-id="${currentChannelId}"]`);
    if (active) active.classList.add('active');
  }
}

function channelItemHtml(ch) {
  const logoHtml = ch.logo
    ? `<img class="channel-logo" src="${esc(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
    : '';
  const initial = ch.name.charAt(0).toUpperCase();
  const placeholderStyle = ch.logo ? 'style="display:none"' : '';

  return `
    <div class="channel-item${currentChannelId === ch.id ? ' active' : ''}" data-id="${ch.id}">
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
  renderChannelList(); // re-render to update active state

  const streamUrl = `/api/stream/${ch.id}`;

  playerOverlayEl.classList.add('hidden');
  loadingOverlayEl.classList.remove('hidden');

  // Update now-playing bar
  nowPlayingName.textContent = ch.name;
  nowPlayingName.classList.remove('text-muted');
  nowPlayingGroup.textContent = ch.group || '';
  if (ch.logo) {
    nowPlayingLogo.src = ch.logo;
    nowPlayingLogo.classList.remove('hidden');
  } else {
    nowPlayingLogo.classList.add('hidden');
  }

  clearEpg();
  loadEpg(ch.id);

  destroyPlayer();

  // Probe the stream type before deciding how to play it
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
    // Safari native HLS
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
    mpegtsPlayer = mpegts.createPlayer({
      type: 'mpegts',
      url: streamUrl,
      isLive: true,
    });
    mpegtsPlayer.attachMediaElement(videoEl);
    mpegtsPlayer.load();
    mpegtsPlayer.play()
      .then(() => { loadingOverlayEl.classList.add('hidden'); })
      .catch(() => {
        destroyPlayer();
        tryNativePlayback(streamUrl);
      });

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
      toast('error', 'Could not play this stream');
    });
}

function destroyPlayer() {
  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
  if (mpegtsPlayer) {
    mpegtsPlayer.destroy();
    mpegtsPlayer = null;
  }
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
    // EPG is optional — silently ignore fetch errors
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

    epgCurrentTitle.textContent = current.title;
    epgCurrentTime.textContent  = `${fmtTime(start)} – ${fmtTime(end)}`;

    // Progress bar (updated every 30 s)
    const updateProgress = () => {
      const now      = Date.now();
      const total    = end - start;
      const elapsed  = Math.max(0, now - start);
      const pct      = Math.min(100, (elapsed / total) * 100);
      epgProgress.style.width = pct + '%';
    };
    updateProgress();
    epgTimer = setInterval(updateProgress, 30_000);

    // Refresh EPG when current programme ends
    const msUntilEnd = end - Date.now();
    if (msUntilEnd > 0) {
      epgRefreshTimer = setTimeout(() => loadEpg(channelId), msUntilEnd + 5_000);
    }
  } else {
    epgCurrentTitle.textContent = '';
    epgCurrentTime.textContent  = '';
    epgProgress.style.width     = '0%';
  }

  if (next) {
    epgNextTitle.textContent = next.title;
    epgNextWrap.style.display = 'flex';
  } else {
    epgNextWrap.style.display = 'none';
  }
}

function clearEpg() {
  clearEpgTimers();
  epgBar.style.display = 'none';
  epgCurrentTitle.textContent = '';
  epgCurrentTime.textContent  = '';
  epgProgress.style.width     = '0%';
  epgNextWrap.style.display   = 'none';
}

function clearEpgTimers() {
  if (epgTimer)        { clearInterval(epgTimer);  epgTimer = null; }
  if (epgRefreshTimer) { clearTimeout(epgRefreshTimer); epgRefreshTimer = null; }
}

function fmtTime(date) {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ── Video events ───────────────────────────────────────────────────────────────
videoEl.addEventListener('waiting', () => {
  loadingOverlayEl.classList.remove('hidden');
});

videoEl.addEventListener('playing', () => {
  loadingOverlayEl.classList.add('hidden');
});

videoEl.addEventListener('error', () => {
  loadingOverlayEl.classList.add('hidden');
  toast('error', 'Stream error — the channel may be unavailable');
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
