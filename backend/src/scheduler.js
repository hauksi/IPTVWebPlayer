'use strict';

const db = require('./db');
const { parseXmltv } = require('./xmltvParser');
const { fetchText } = require('./utils/fetch');

// How often to auto-sync all EPG sources (hours). Override with EPG_SYNC_INTERVAL_HOURS.
const INTERVAL_HOURS = Math.max(1, parseInt(process.env.EPG_SYNC_INTERVAL_HOURS) || 12);
const INTERVAL_MS    = INTERVAL_HOURS * 60 * 60 * 1000;

let nextSyncAt  = null;
let lastSyncAt  = null;
let syncing     = false;
let _timer      = null;

/**
 * Sync every configured EPG source. Safe to call concurrently — subsequent
 * calls while a sync is already running are silently ignored.
 */
async function syncAll() {
  if (syncing) {
    console.log('[EPG Scheduler] Sync already in progress, skipping');
    return;
  }

  syncing = true;
  lastSyncAt = new Date().toISOString();

  const sources = db.getEpgSources();
  if (sources.length === 0) {
    console.log('[EPG Scheduler] No EPG sources configured');
    syncing = false;
    return;
  }

  console.log(`[EPG Scheduler] Auto-syncing ${sources.length} EPG source(s)…`);
  for (const source of sources) {
    try {
      const content = await fetchText(source.url);
      const { channels, programmes } = parseXmltv(content);
      db.replaceProgrammes(source.id, programmes);
      db.replaceEpgChannels(source.id, channels);
      db.updateEpgSourceSynced(source.id, programmes.length);
      console.log(`[EPG Scheduler] ✓ "${source.name}" — ${programmes.length} programmes, ${channels.length} channels`);
    } catch (err) {
      console.error(`[EPG Scheduler] ✗ "${source.name}" — ${err.message}`);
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

/**
 * Start the auto-sync scheduler. Call once after the DB is initialised.
 */
function start() {
  _scheduleNext();
  console.log(`[EPG Scheduler] Auto-sync every ${INTERVAL_HOURS}h — next: ${nextSyncAt}`);
}

/**
 * Return scheduler status for the admin API.
 */
function getInfo() {
  return {
    intervalHours: INTERVAL_HOURS,
    nextSyncAt,
    lastSyncAt,
    syncing,
  };
}

module.exports = { start, syncAll, getInfo };
