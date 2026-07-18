'use strict';

// ── Config ─────────────────────────────────────────────────────────────────────
const SLOT_MINS = 30;   // minutes per time column
const SLOT_PX   = 180;  // pixels per slot
const CHAN_PX   = 160;  // channel column width (matches CSS min-width)
const HEADER_PX = 36;   // header row height

// ── State ──────────────────────────────────────────────────────────────────────
let channels    = [];
let schedule    = {};
let allWithEpg  = [];   // full list of channels with EPG, before filtering
let gridStart   = null; // Date: left edge of rendered grid
let clockTimer  = null;
let nowLineTimer = null;
// #18 — day offset: 0 = today, -1 = yesterday, +1 = tomorrow, etc.
let dayOffset   = 0;

// ── Elements ───────────────────────────────────────────────────────────────────
const gridWrap       = document.getElementById('guide-grid-wrap');
const nowBtn         = document.getElementById('guide-now-btn');
const hoursSelect    = document.getElementById('guide-hours');
const dateEl         = document.getElementById('guide-date');
const clockEl        = document.getElementById('guide-clock');
const popup          = document.getElementById('guide-popup');
const searchInput    = document.getElementById('guide-search');
const catFilter      = document.getElementById('guide-cat-filter');
const filterCountEl  = document.getElementById('guide-filter-count');
// #18 day nav elements
const prevDayBtn     = document.getElementById('guide-prev-day');
const nextDayBtn     = document.getElementById('guide-next-day');
const dayLabelEl     = document.getElementById('guide-day-label');

// ── Init ───────────────────────────────────────────────────────────────────────
async function init() {
  updateClock();
  clockTimer = setInterval(updateClock, 1000);

  nowBtn.addEventListener('click', () => { dayOffset = 0; updateDayLabel(); loadGuide(); });
  hoursSelect.addEventListener('change', loadGuide);
  searchInput.addEventListener('input', reRenderGrid);
  catFilter.addEventListener('change', reRenderGrid);

  // #18 — day navigation
  prevDayBtn.addEventListener('click', () => { dayOffset--; updateDayLabel(); loadGuide(); });
  nextDayBtn.addEventListener('click', () => { dayOffset++; updateDayLabel(); loadGuide(); });
  updateDayLabel();

  await loadGuide();
}

// #18 — update the day label between the nav buttons
function updateDayLabel() {
  if (dayOffset === 0) { dayLabelEl.textContent = 'TODAY'; return; }
  if (dayOffset === 1) { dayLabelEl.textContent = 'TOMORROW'; return; }
  if (dayOffset === -1) { dayLabelEl.textContent = 'YESTERDAY'; return; }
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  dayLabelEl.textContent = d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }).toUpperCase();
}

function updateClock() {
  const now = new Date();
  clockEl.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  dateEl.textContent  = now.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).toUpperCase();
}

// ── Load data ──────────────────────────────────────────────────────────────────
async function loadGuide() {
  const hours = Number(hoursSelect.value);
  gridWrap.innerHTML = '<div class="guide-no-data">LOADING SCHEDULE…</div>';

  try {
    const [chRes, schRes] = await Promise.all([
      viewerFetch('/api/channels'),
      // #18 pass dayOffset so the backend fetches the right window
      viewerFetch(`/api/epg/schedule?hours=${hours}&dayOffset=${dayOffset}`),
    ]);
    if (!chRes.ok)  throw new Error('Failed to load channels');
    if (!schRes.ok) throw new Error('Failed to load schedule');

    channels  = await chRes.json();
    const data = await schRes.json();
    schedule  = data.schedule || {};

    // Only channels that have EPG data (API returns tvgId, not tvg_id)
    allWithEpg = channels.filter((ch) => ch.tvgId && schedule[ch.tvgId]);

    if (allWithEpg.length === 0) {
      gridWrap.innerHTML = '<div class="guide-no-data">NO EPG DATA AVAILABLE.<br>ADD AN XMLTV SOURCE IN ADMIN.</div>';
      filterCountEl.textContent = '';
      return;
    }

    populateCatFilter();
    reRenderGrid();
  } catch (err) {
    gridWrap.innerHTML = `<div class="guide-no-data">ERROR: ${esc(err.message)}</div>`;
  }
}

// ── Category filter ────────────────────────────────────────────────────────────
function populateCatFilter() {
  const current = catFilter.value;
  const groups = [...new Set(allWithEpg.map((ch) => ch.group).filter(Boolean))].sort();
  catFilter.innerHTML = '<option value="">ALL CATEGORIES</option>';
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    opt.textContent = g.toUpperCase();
    catFilter.appendChild(opt);
  });
  // Restore previous selection if still valid
  if (current && groups.includes(current)) catFilter.value = current;
}

function getFilteredChannels() {
  const query = searchInput.value.trim().toLowerCase();
  const cat   = catFilter.value;
  return allWithEpg.filter((ch) => {
    if (cat && ch.group !== cat) return false;
    if (query && !ch.name.toLowerCase().includes(query)) return false;
    return true;
  });
}

function reRenderGrid() {
  const filtered = getFilteredChannels();
  const total    = allWithEpg.length;
  filterCountEl.textContent = filtered.length < total
    ? `${filtered.length} / ${total} CHANNELS`
    : `${total} CHANNELS`;

  if (filtered.length === 0) {
    gridWrap.innerHTML = '<div class="guide-no-data">NO CHANNELS MATCH FILTER</div>';
    return;
  }
  renderGrid(filtered, Number(hoursSelect.value));
}

// ── Render grid ────────────────────────────────────────────────────────────────
function renderGrid(chList, hours) {
  // #18 — for non-today views start at midnight; for today start 6h back
  if (dayOffset === 0) {
    gridStart = roundDownHalfHour(new Date(Date.now() - 6 * 3600 * 1000));
  } else {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(0, 0, 0, 0);
    gridStart = d;
  }
  const extraHours = dayOffset === 0 ? 6 : 0;
  const gridEnd    = new Date(gridStart.getTime() + (hours + extraHours) * 3600 * 1000);
  const totalSlots = Math.ceil((gridEnd - gridStart) / (SLOT_MINS * 60 * 1000));
  const totalPx    = totalSlots * SLOT_PX;

  const gridEl = document.createElement('div');
  gridEl.className = 'guide-grid';
  gridEl.style.gridTemplateColumns = `${CHAN_PX}px repeat(${totalSlots}, ${SLOT_PX}px)`;
  gridEl.style.gridTemplateRows    = `${HEADER_PX}px repeat(${chList.length}, 52px)`;
  gridEl.style.width               = `${CHAN_PX + totalPx}px`;
  gridEl.style.position            = 'relative';

  // Corner cell
  const corner = document.createElement('div');
  corner.className = 'guide-corner';
  corner.textContent = 'CH';
  gridEl.appendChild(corner);

  // Time header
  for (let i = 0; i < totalSlots; i++) {
    const slotTime = new Date(gridStart.getTime() + i * SLOT_MINS * 60 * 1000);
    const th = document.createElement('div');
    th.className = 'guide-time-header';
    th.textContent = slotTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    gridEl.appendChild(th);
  }

  // Channel rows
  chList.forEach((ch, rowIdx) => {
    const progs = schedule[ch.tvgId] || [];

    // Channel cell (sticky left column)
    const chanCell = document.createElement('div');
    chanCell.className = 'guide-channel-cell';
    chanCell.title = `Watch ${ch.name}`;
    chanCell.innerHTML = ch.logo
      ? `<img class="guide-channel-logo" src="${esc(ch.logo)}" alt="" onerror="this.style.display='none'">`
      : `<div class="guide-channel-logo-placeholder">${esc(ch.name.charAt(0).toUpperCase())}</div>`;
    chanCell.innerHTML += `
      <span class="guide-channel-num">${String(rowIdx + 1).padStart(2, '0')}</span>
      <span class="guide-channel-name">${esc(ch.name)}</span>`;
    chanCell.addEventListener('click', () => { window.location.href = '/?ch=' + ch.id; });
    gridEl.appendChild(chanCell);

    // Programme row — absolutely positioned inside a single spanning wrapper
    const rowWrap = document.createElement('div');
    rowWrap.style.cssText = `grid-column: 2 / ${totalSlots + 2}; position: relative; height: 52px; overflow: hidden;`;

    const now = Date.now();
    progs.forEach((prog) => {
      const pStart = new Date(prog.start_time);
      const pEnd   = new Date(prog.end_time);
      const clampedStart = Math.max(+pStart, +gridStart);
      const clampedEnd   = Math.min(+pEnd,   +gridEnd);
      if (clampedEnd <= clampedStart) return;

      const offsetPx = ((clampedStart - +gridStart) / (SLOT_MINS * 60 * 1000)) * SLOT_PX;
      const widthPx  = Math.max(4, ((clampedEnd - clampedStart) / (SLOT_MINS * 60 * 1000)) * SLOT_PX - 1);
      const isCurrent = +pStart <= now && +pEnd > now;

      const cell = document.createElement('div');
      cell.className = 'guide-programme-cell' + (isCurrent ? ' is-current' : '');
      cell.style.cssText = `position:absolute;top:0;left:${offsetPx}px;width:${widthPx}px;height:100%;box-sizing:border-box;`;

      if (widthPx > 40) {
        cell.innerHTML = `<div class="guide-prog-title">${esc(prog.title)}</div>
          ${widthPx > 80  ? `<div class="guide-prog-time">${fmtTime(pStart)}–${fmtTime(pEnd)}</div>` : ''}
          ${prog.category && widthPx > 120 ? `<div class="guide-prog-cat">${esc(prog.category)}</div>` : ''}`;
      }

      cell.addEventListener('mouseenter', (e) => showPopup(e, prog, ch));
      cell.addEventListener('mouseleave', hidePopup);
      cell.addEventListener('click', () => { window.location.href = '/?ch=' + ch.id; });
      rowWrap.appendChild(cell);
    });

    gridEl.appendChild(rowWrap);
  });

  // Now-line
  const nowOffsetPx = ((Date.now() - +gridStart) / (SLOT_MINS * 60 * 1000)) * SLOT_PX;
  if (nowOffsetPx >= 0 && nowOffsetPx <= totalPx) {
    const nowLine = document.createElement('div');
    nowLine.id = 'guide-now-line';
    nowLine.className = 'guide-now-line';
    nowLine.style.cssText = `left:${CHAN_PX + nowOffsetPx}px;top:${HEADER_PX}px;`;
    gridEl.appendChild(nowLine);

    if (nowLineTimer) clearInterval(nowLineTimer);
    nowLineTimer = setInterval(() => {
      const line = document.getElementById('guide-now-line');
      if (line && gridStart) {
        const x = ((Date.now() - +gridStart) / (SLOT_MINS * 60 * 1000)) * SLOT_PX;
        line.style.left = `${CHAN_PX + x}px`;
      }
    }, 60_000);
  }

  gridWrap.innerHTML = '';
  gridWrap.appendChild(gridEl);
  requestAnimationFrame(scrollToNow);
}

// ── Scroll to now ──────────────────────────────────────────────────────────────
function scrollToNow() {
  const line = document.getElementById('guide-now-line');
  if (!line) return;
  const wrapRect  = gridWrap.getBoundingClientRect();
  const lineLeft  = parseInt(line.style.left);
  gridWrap.scrollLeft = lineLeft - CHAN_PX - (wrapRect.width - CHAN_PX) / 2;
}

// ── Popup ──────────────────────────────────────────────────────────────────────
function showPopup(e, prog, ch) {
  document.getElementById('popup-title').textContent = prog.title.toUpperCase();
  document.getElementById('popup-time').textContent  =
    `${ch.name.toUpperCase()}  ·  ${fmtTime(new Date(prog.start_time))} – ${fmtTime(new Date(prog.end_time))}`;
  document.getElementById('popup-desc').textContent = prog.description || '';
  document.getElementById('popup-cat').textContent  = prog.category ? prog.category.toUpperCase() : '';
  popup.classList.remove('hidden');
  positionPopup(e);
}
function hidePopup() { popup.classList.add('hidden'); }

function positionPopup(e) {
  const pw = popup.offsetWidth  || 280;
  const ph = popup.offsetHeight || 120;
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + pw > window.innerWidth)  x = e.clientX - pw - 8;
  if (y + ph > window.innerHeight) y = e.clientY - ph - 8;
  popup.style.left = x + 'px';
  popup.style.top  = y + 'px';
}
document.addEventListener('mousemove', (e) => {
  if (!popup.classList.contains('hidden')) positionPopup(e);
});

// ── Helpers ────────────────────────────────────────────────────────────────────
function roundDownHalfHour(date) {
  const d = new Date(date);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 0 : 30);
  return d;
}
function fmtTime(date) {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Start ──────────────────────────────────────────────────────────────────────
init();
