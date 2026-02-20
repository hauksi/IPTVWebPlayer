'use strict';

// ── Config ─────────────────────────────────────────────────────────────────────
const SLOT_MINS   = 30;     // width of one time slot
const SLOT_PX     = 180;    // pixels per slot
const CHAN_PX     = 160;    // channel column width (must match CSS)
const HEADER_PX   = 36;     // header row height (approx)

// ── State ──────────────────────────────────────────────────────────────────────
let channels   = [];
let schedule   = {};
let windowFrom = null;
let windowTo   = null;
let clockTimer = null;
let nowLineTimer = null;

// ── Elements ───────────────────────────────────────────────────────────────────
const gridWrap    = document.getElementById('guide-grid-wrap');
const statusEl    = document.getElementById('guide-status');
const nowBtn      = document.getElementById('guide-now-btn');
const hoursSelect = document.getElementById('guide-hours');
const dateEl      = document.getElementById('guide-date');
const clockEl     = document.getElementById('guide-clock');
const popup       = document.getElementById('guide-popup');

// ── Init ───────────────────────────────────────────────────────────────────────
async function init() {
  updateClock();
  clockTimer = setInterval(updateClock, 1000);

  nowBtn.addEventListener('click', scrollToNow);
  hoursSelect.addEventListener('change', loadGuide);

  await loadGuide();
}

function updateClock() {
  const now = new Date();
  clockEl.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  dateEl.textContent  = now.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).toUpperCase();
}

// ── Load data ──────────────────────────────────────────────────────────────────
async function loadGuide() {
  const hours = Number(hoursSelect.value);
  statusEl && (statusEl.textContent = 'LOADING SCHEDULE…');
  gridWrap.innerHTML = '<div class="guide-no-data" id="guide-status">LOADING SCHEDULE…</div>';

  try {
    const [chRes, schRes] = await Promise.all([
      fetch('/api/channels'),
      fetch(`/api/epg/schedule?hours=${hours}`),
    ]);
    if (!chRes.ok)  throw new Error('Failed to load channels');
    if (!schRes.ok) throw new Error('Failed to load schedule');

    channels   = await chRes.json();
    const data = await schRes.json();
    schedule   = data.schedule || {};
    windowFrom = new Date(data.from);
    windowTo   = new Date(data.to);

    // Only keep channels that have EPG data
    const withEpg = channels.filter((ch) => ch.tvg_id && schedule[ch.tvg_id]);

    if (withEpg.length === 0) {
      gridWrap.innerHTML = '<div class="guide-no-data">NO EPG DATA AVAILABLE.<br>ADD AN XMLTV SOURCE IN ADMIN.</div>';
      return;
    }

    renderGrid(withEpg, hours);
  } catch (err) {
    gridWrap.innerHTML = `<div class="guide-no-data">ERROR: ${esc(err.message)}</div>`;
  }
}

// ── Render grid ────────────────────────────────────────────────────────────────
function renderGrid(chList, hours) {
  // Calculate time slots
  const slotCount = (hours * 60) / SLOT_MINS;
  // Round window start down to nearest half-hour
  const gridStart = roundDownHalfHour(new Date(Date.now() - 6 * 3600 * 1000));
  const gridEnd   = new Date(gridStart.getTime() + (hours + 6) * 3600 * 1000);
  const totalSlots = Math.ceil((gridEnd - gridStart) / (SLOT_MINS * 60 * 1000));
  const totalPx = totalSlots * SLOT_PX;

  // Build the grid HTML
  const gridEl = document.createElement('div');
  gridEl.className = 'guide-grid';
  gridEl.style.gridTemplateColumns = `${CHAN_PX}px repeat(${totalSlots}, ${SLOT_PX}px)`;
  gridEl.style.gridTemplateRows = `${HEADER_PX}px repeat(${chList.length}, 52px)`;
  gridEl.style.width = `${CHAN_PX + totalPx}px`;

  // Corner cell
  const corner = document.createElement('div');
  corner.className = 'guide-corner';
  corner.textContent = 'CH';
  gridEl.appendChild(corner);

  // Time header cells
  for (let i = 0; i < totalSlots; i++) {
    const slotTime = new Date(gridStart.getTime() + i * SLOT_MINS * 60 * 1000);
    const th = document.createElement('div');
    th.className = 'guide-time-header';
    th.textContent = slotTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    gridEl.appendChild(th);
  }

  // Channel rows
  chList.forEach((ch, rowIdx) => {
    const progs = schedule[ch.tvg_id] || [];

    // Channel info cell
    const chanCell = document.createElement('div');
    chanCell.className = 'guide-channel-cell';
    chanCell.title = `Watch ${ch.name}`;
    chanCell.innerHTML = ch.logo
      ? `<img class="guide-channel-logo" src="${esc(ch.logo)}" alt="" onerror="this.style.display='none'">`
      : `<div class="guide-channel-logo-placeholder">${esc(ch.name.charAt(0).toUpperCase())}</div>`;
    chanCell.innerHTML += `<span class="guide-channel-num">${String(rowIdx + 1).padStart(2, '0')}</span>
                           <span class="guide-channel-name">${esc(ch.name)}</span>`;
    chanCell.addEventListener('click', () => {
      window.location.href = '/?ch=' + ch.id;
    });
    gridEl.appendChild(chanCell);

    // Programme cells — each spans N columns proportionally
    // We fill the row using absolutely-positioned elements inside a single spanning cell
    const rowWrap = document.createElement('div');
    rowWrap.style.cssText = `grid-column: 2 / ${totalSlots + 2}; position: relative; height: 52px; overflow: hidden;`;

    progs.forEach((prog) => {
      const pStart = new Date(prog.start_time);
      const pEnd   = new Date(prog.end_time);

      // Clamp to grid window
      const clampedStart = Math.max(pStart, gridStart);
      const clampedEnd   = Math.min(pEnd, gridEnd);
      if (clampedEnd <= clampedStart) return;

      const offsetPx = ((clampedStart - gridStart) / (SLOT_MINS * 60 * 1000)) * SLOT_PX;
      const widthPx  = Math.max(4, ((clampedEnd - clampedStart) / (SLOT_MINS * 60 * 1000)) * SLOT_PX - 1);

      const now = Date.now();
      const isCurrent = pStart <= now && pEnd > now;

      const cell = document.createElement('div');
      cell.className = 'guide-programme-cell' + (isCurrent ? ' is-current' : '');
      cell.style.cssText = `position:absolute; top:0; left:${offsetPx}px; width:${widthPx}px; height:100%; box-sizing:border-box;`;

      if (widthPx > 40) {
        cell.innerHTML = `
          <div class="guide-prog-title">${esc(prog.title)}</div>
          ${widthPx > 80 ? `<div class="guide-prog-time">${fmtTime(pStart)}–${fmtTime(pEnd)}</div>` : ''}
          ${prog.category && widthPx > 120 ? `<div class="guide-prog-cat">${esc(prog.category)}</div>` : ''}
        `;
      }

      cell.addEventListener('mouseenter', (e) => showPopup(e, prog, ch));
      cell.addEventListener('mouseleave', hidePopup);
      cell.addEventListener('click', () => { window.location.href = '/?ch=' + ch.id; });
      rowWrap.appendChild(cell);
    });

    gridEl.appendChild(rowWrap);
  });

  // Now-line overlay (absolutely positioned relative to the first data column area)
  const nowOffsetPx = ((Date.now() - gridStart) / (SLOT_MINS * 60 * 1000)) * SLOT_PX;
  if (nowOffsetPx >= 0 && nowOffsetPx <= totalPx) {
    const nowLine = document.createElement('div');
    nowLine.id = 'guide-now-line';
    nowLine.className = 'guide-now-line';
    nowLine.style.cssText = `left:${CHAN_PX + nowOffsetPx}px; top:${HEADER_PX}px;`;
    gridEl.style.position = 'relative';
    gridEl.appendChild(nowLine);

    // Update now-line every minute
    if (nowLineTimer) clearInterval(nowLineTimer);
    nowLineTimer = setInterval(() => {
      const line = document.getElementById('guide-now-line');
      if (line) {
        const x = ((Date.now() - gridStart) / (SLOT_MINS * 60 * 1000)) * SLOT_PX;
        line.style.left = `${CHAN_PX + x}px`;
      }
    }, 60_000);
  }

  gridWrap.innerHTML = '';
  gridWrap.appendChild(gridEl);

  // Scroll to current time after render
  requestAnimationFrame(scrollToNow);
}

// ── Scroll to now ──────────────────────────────────────────────────────────────
function scrollToNow() {
  const line = document.getElementById('guide-now-line');
  if (!line) return;
  const wrapRect = gridWrap.getBoundingClientRect();
  const lineLeft = parseInt(line.style.left);
  // Center it in the viewport, minus the channel column
  gridWrap.scrollLeft = lineLeft - CHAN_PX - (wrapRect.width - CHAN_PX) / 2;
}

// ── Popup ──────────────────────────────────────────────────────────────────────
function showPopup(e, prog, ch) {
  document.getElementById('popup-title').textContent = prog.title.toUpperCase();
  document.getElementById('popup-time').textContent =
    `${ch.name.toUpperCase()}  ·  ${fmtTime(new Date(prog.start_time))} – ${fmtTime(new Date(prog.end_time))}`;
  document.getElementById('popup-desc').textContent = prog.description || '';
  document.getElementById('popup-cat').textContent  = prog.category ? prog.category.toUpperCase() : '';

  popup.classList.remove('hidden');
  positionPopup(e);
}

function hidePopup() {
  popup.classList.add('hidden');
}

function positionPopup(e) {
  const pw = popup.offsetWidth  || 280;
  const ph = popup.offsetHeight || 120;
  let x = e.clientX + 14;
  let y = e.clientY + 14;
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
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Start ──────────────────────────────────────────────────────────────────────
init();
