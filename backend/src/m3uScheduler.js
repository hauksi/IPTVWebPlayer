'use strict';

const fs = require('fs');
const db = require('./db');
const { parseM3u } = require('./m3uParser');
const { fetchText } = require('./utils/fetch');

// How often to auto-sync all URL-based M3U sources (hours).
// Override with M3U_SYNC_INTERVAL_HOURS env var. Defaults to 24h.
const INTERVAL_HOURS = Math.max(1, parseInt(process.env.M3U_SYNC_INTERVAL_HOURS) || 24);
const INTERVAL_MS    = INTERVAL_HOURS * 60 * 60 * 1000;

let nextSyncAt = null;
let lastSyncAt = null;
let syncing    = false;
let _timer     = null;

/**
 * Sync every URL-based M3U source. File-based sources are skipped
 * (the file doesn't change on disk — only re-synced manually).
 */
async function syncAll() {
  if (syncing) {
    console.log('[M3U Scheduler] Sync already in progress, skipping');
    return;
  }

  syncing    = true;
  lastSyncAt = new Date().toISOString();

  const sources = db.getSources().filter((s) => s.type === 'url');
  if (sources.length === 0) {
    console.log('[M3U Scheduler] No URL-based M3U sources to sync');
    syncing = false;
    return;
  }

  console.log(`[M3U Scheduler] Auto-syncing ${sources.length} M3U source(s)…`);
  for (const source of sources) {
    try {
      const content  = await fetchText(source.url);
      const channels = parseM3u(content);
      let imported   = 0;
      for (const ch of channels) {
        if (ch.streamUrl) { db.upsertChannel(source.id, ch); imported++; }
      }
      db.updateSourceSynced(source.id, imported);
      console.log(`[M3U Scheduler] ✓ "${source.name}" — ${imported} channels`);
    } catch (err) {
      console.error(`[M3U Scheduler] ✗ "${source.name}" — ${err.message}`);
    }
  }

  syncing = false;
}

function _scheduleNext() {
  if (_timer) clearTimeout(_timer);
  nextSyncAt = new Date(Date.now() + INTERVAL_MS).toISOString();
  _timer = setTimeout(async () => {
    await syncAll();
    _scheduleNext();
  }, INTERVAL_MS);
}

function start() {
  _scheduleNext();
  console.log(`[M3U Scheduler] Auto-sync every ${INTERVAL_HOURS}h — next: ${nextSyncAt}`);
}

function getInfo() {
  return { intervalHours: INTERVAL_HOURS, nextSyncAt, lastSyncAt, syncing };
}

module.exports = { start, syncAll, getInfo };
