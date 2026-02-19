'use strict';

// ── State ──────────────────────────────────────────────────────────────────────
let allChannels = [];
let currentChannelId = null;
let hlsInstance = null;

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
function playChannel(ch) {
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

  destroyHls();

  if (Hls.isSupported()) {
    hlsInstance = new Hls({
      xhrSetup: (xhr) => {
        // No extra headers needed; the backend handles auth
      },
    });

    hlsInstance.loadSource(streamUrl);
    hlsInstance.attachMedia(videoEl);

    hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
      loadingOverlayEl.classList.add('hidden');
      videoEl.play().catch(() => {});
    });

    hlsInstance.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) {
        // Try native playback on fatal HLS error (might be a direct stream)
        destroyHls();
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

function destroyHls() {
  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
  videoEl.removeAttribute('src');
  videoEl.load();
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
