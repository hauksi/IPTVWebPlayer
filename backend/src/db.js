'use strict';

const Database = require('better-sqlite3');
const path = require('path');
const bcrypt = require('bcryptjs');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DATA_DIR, 'iptv.db');

let db;

/** For testing only — injects an already-open in-memory Database instance. */
function __setTestDb(testDb) {
  db = testDb;
}

function getDb() {
  if (!db) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
  }
  return db;
}

function initDb() {
  const database = getDb();

  database.exec(`
    CREATE TABLE IF NOT EXISTS sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('url', 'file')),
      url TEXT,
      filename TEXT,
      channel_count INTEGER DEFAULT 0,
      last_synced TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER REFERENCES sources(id) ON DELETE CASCADE,
      tvg_id TEXT DEFAULT '',
      tvg_name TEXT DEFAULT '',
      name TEXT NOT NULL,
      logo TEXT DEFAULT '',
      group_title TEXT DEFAULT '',
      stream_url TEXT NOT NULL,
      enabled INTEGER DEFAULT 0,
      tvg_id_override TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(source_id, stream_url)
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      is_admin INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS epg_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      programme_count INTEGER DEFAULT 0,
      last_synced TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS programmes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      epg_source_id INTEGER REFERENCES epg_sources(id) ON DELETE CASCADE,
      channel_tvg_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      category TEXT DEFAULT '',
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      UNIQUE(epg_source_id, channel_tvg_id, start_time)
    );

    CREATE INDEX IF NOT EXISTS idx_programmes_channel_time
      ON programmes(channel_tvg_id, start_time, end_time);

    -- The list of <channel> entries advertised by a synced XMLTV feed.
    -- Lets the admin UI show a searchable "what EPG ids actually exist"
    -- picker instead of a blind free-text tvg-id box.
    CREATE TABLE IF NOT EXISTS epg_channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      epg_source_id INTEGER REFERENCES epg_sources(id) ON DELETE CASCADE,
      tvg_id TEXT NOT NULL,
      display_name TEXT DEFAULT '',
      icon TEXT DEFAULT '',
      UNIQUE(epg_source_id, tvg_id)
    );

    CREATE INDEX IF NOT EXISTS idx_epg_channels_tvg_id ON epg_channels(tvg_id);
  `);

  // ── Migrations ────────────────────────────────────────────────────────────────
  // Add tvg_id_override column if it doesn't exist (migration for existing DBs)
  const cols = database.pragma('table_info(channels)').map((c) => c.name);
  if (!cols.includes('tvg_id_override')) {
    database.exec(`ALTER TABLE channels ADD COLUMN tvg_id_override TEXT DEFAULT ''`);
    console.log('[DB] Migrated: added tvg_id_override column to channels');
  }

  // Add is_admin column to users if upgrading from a version that predates it
  const userCols = database.pragma('table_info(users)').map((c) => c.name);
  if (!userCols.includes('is_admin')) {
    database.exec(`ALTER TABLE users ADD COLUMN is_admin INTEGER DEFAULT 0`);
    console.log('[DB] Migrated: added is_admin column to users');
  }

  // One-time migration: earlier versions kept a separate `admins` table.
  // Fold any existing admin accounts into `users` (preserving their real
  // password hash — do NOT reset to the default) and mark them is_admin=1,
  // then retire the old table so `users` is the single source of truth.
  const tableExists = (name) =>
    !!database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);

  if (tableExists('admins')) {
    const oldAdmins = database.prepare('SELECT username, password_hash FROM admins').all();
    const upsert = database.prepare(`
      INSERT INTO users (username, password_hash, is_admin) VALUES (?, ?, 1)
      ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash, is_admin = 1
    `);
    for (const a of oldAdmins) {
      upsert.run(a.username, a.password_hash);
    }
    database.exec('DROP TABLE admins');
    console.log(`[DB] Migrated: merged ${oldAdmins.length} admin account(s) into users, dropped admins table`);
  }

  // Create a default admin user if none exists (fresh install, or an
  // upgrade where the admins table never existed for some reason)
  const adminCount = database.prepare('SELECT COUNT(*) as count FROM users WHERE is_admin = 1').get();
  if (adminCount.count === 0) {
    const defaultPassword = 'admin123';
    const hash = bcrypt.hashSync(defaultPassword, 10);
    database.prepare('INSERT INTO users (username, password_hash, is_admin) VALUES (?, ?, 1)').run('admin', hash);
    console.log('\n' + '='.repeat(50));
    console.log('Default admin account created:');
    console.log('  Username: admin');
    console.log('  Password: admin123');
    console.log('Change the password after first login!');
    console.log('='.repeat(50) + '\n');
  }
}

// ── Source operations ──────────────────────────────────────────────────────────

function getSources() {
  return getDb().prepare('SELECT * FROM sources ORDER BY created_at DESC').all();
}

function getSource(id) {
  return getDb().prepare('SELECT * FROM sources WHERE id = ?').get(id);
}

function createSource(name, type, url, filename) {
  const result = getDb()
    .prepare('INSERT INTO sources (name, type, url, filename) VALUES (?, ?, ?, ?)')
    .run(name, type, url || null, filename || null);
  return result.lastInsertRowid;
}

function updateSourceSynced(id, channelCount) {
  getDb()
    .prepare('UPDATE sources SET last_synced = CURRENT_TIMESTAMP, channel_count = ? WHERE id = ?')
    .run(channelCount, id);
}

function deleteSource(id) {
  getDb().prepare('DELETE FROM sources WHERE id = ?').run(id);
}

// ── Channel operations ─────────────────────────────────────────────────────────

function getChannels(filters = {}) {
  let query = 'SELECT * FROM channels WHERE 1=1';
  const params = [];

  if (filters.sourceId) {
    query += ' AND source_id = ?';
    params.push(filters.sourceId);
  }
  if (filters.enabled !== undefined) {
    query += ' AND enabled = ?';
    params.push(filters.enabled ? 1 : 0);
  }
  if (filters.group) {
    query += ' AND group_title = ?';
    params.push(filters.group);
  }
  if (filters.search) {
    query += ' AND name LIKE ?';
    params.push(`%${filters.search}%`);
  }

  query += ' ORDER BY group_title, name';
  return getDb().prepare(query).all(...params);
}

function getChannel(id) {
  return getDb().prepare('SELECT * FROM channels WHERE id = ?').get(id);
}

function upsertChannel(sourceId, channel) {
  const database = getDb();
  const existing = database
    .prepare('SELECT id FROM channels WHERE source_id = ? AND stream_url = ?')
    .get(sourceId, channel.streamUrl);

  if (existing) {
    database
      .prepare(
        `UPDATE channels SET
          tvg_id = ?, tvg_name = ?, name = ?, logo = ?, group_title = ?
         WHERE id = ?`
      )
      .run(channel.tvgId, channel.tvgName, channel.name, channel.logo, channel.groupTitle, existing.id);
    return existing.id;
  } else {
    const result = database
      .prepare(
        `INSERT INTO channels (source_id, tvg_id, tvg_name, name, logo, group_title, stream_url)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(sourceId, channel.tvgId, channel.tvgName, channel.name, channel.logo, channel.groupTitle, channel.streamUrl);
    return result.lastInsertRowid;
  }
}

function setChannelEnabled(id, enabled) {
  getDb().prepare('UPDATE channels SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
}

// #6 — set/clear a manual tvg_id override for a channel
function setChannelTvgIdOverride(id, override) {
  getDb().prepare('UPDATE channels SET tvg_id_override = ? WHERE id = ?').run(override || '', id);
}

function setChannelsEnabledByGroup(sourceId, groupTitle, enabled) {
  getDb()
    .prepare('UPDATE channels SET enabled = ? WHERE source_id = ? AND group_title = ?')
    .run(enabled ? 1 : 0, sourceId, groupTitle);
}

function setAllChannelsEnabled(sourceId, enabled) {
  getDb()
    .prepare('UPDATE channels SET enabled = ? WHERE source_id = ?')
    .run(enabled ? 1 : 0, sourceId);
}

function getGroups(sourceId) {
  let query = "SELECT DISTINCT group_title FROM channels WHERE group_title IS NOT NULL AND group_title != ''";
  const params = [];
  if (sourceId) {
    query += ' AND source_id = ?';
    params.push(sourceId);
  }
  query += ' ORDER BY group_title';
  return getDb()
    .prepare(query)
    .all(...params)
    .map((r) => r.group_title);
}

// ── EPG source operations ──────────────────────────────────────────────────────

function getEpgSources() {
  return getDb().prepare('SELECT * FROM epg_sources ORDER BY created_at DESC').all();
}

function getEpgSource(id) {
  return getDb().prepare('SELECT * FROM epg_sources WHERE id = ?').get(id);
}

function createEpgSource(name, url) {
  const result = getDb()
    .prepare('INSERT INTO epg_sources (name, url) VALUES (?, ?)')
    .run(name, url);
  return result.lastInsertRowid;
}

function deleteEpgSource(id) {
  getDb().prepare('DELETE FROM epg_sources WHERE id = ?').run(id);
}

function updateEpgSourceSynced(id, programmeCount) {
  getDb()
    .prepare('UPDATE epg_sources SET last_synced = CURRENT_TIMESTAMP, programme_count = ? WHERE id = ?')
    .run(programmeCount, id);
}

// ── Programme operations ───────────────────────────────────────────────────────

/**
 * #7 Smart upsert: insert new programmes and update changed ones.
 * Stale programmes (in DB but absent from the new feed) are deleted.
 * This avoids a full delete+reinsert gap during large EPG syncs.
 */
function replaceProgrammes(epgSourceId, programmes) {
  const database = getDb();

  const upsert = database.prepare(`
    INSERT INTO programmes (epg_source_id, channel_tvg_id, title, description, category, start_time, end_time)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(epg_source_id, channel_tvg_id, start_time) DO UPDATE SET
      title       = excluded.title,
      description = excluded.description,
      category    = excluded.category,
      end_time    = excluded.end_time
  `);

  // Build a set of canonical keys from the new feed to detect stale rows
  const newKeys = new Set(programmes.map((p) => `${p.channelId}|${p.startTime}`));

  const run = database.transaction((rows) => {
    for (const p of rows) {
      upsert.run(epgSourceId, p.channelId, p.title, p.description, p.category, p.startTime, p.endTime);
    }
    // Delete programmes that no longer exist in the new feed for this source
    const existing = database
      .prepare('SELECT channel_tvg_id, start_time FROM programmes WHERE epg_source_id = ?')
      .all(epgSourceId);
    const delStmt = database.prepare(
      'DELETE FROM programmes WHERE epg_source_id = ? AND channel_tvg_id = ? AND start_time = ?'
    );
    for (const row of existing) {
      if (!newKeys.has(`${row.channel_tvg_id}|${row.start_time}`)) {
        delStmt.run(epgSourceId, row.channel_tvg_id, row.start_time);
      }
    }
  });

  run(programmes);
}

/**
 * Replace the set of EPG channel entries (<channel> elements) advertised by
 * an XMLTV feed. Used purely to power the admin "pick from known EPG ids"
 * UI — has no bearing on programme matching itself.
 */
function replaceEpgChannels(epgSourceId, channels) {
  const database = getDb();
  const run = database.transaction((rows) => {
    database.prepare('DELETE FROM epg_channels WHERE epg_source_id = ?').run(epgSourceId);
    const insert = database.prepare(
      `INSERT INTO epg_channels (epg_source_id, tvg_id, display_name, icon)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(epg_source_id, tvg_id) DO UPDATE SET
         display_name = excluded.display_name,
         icon         = excluded.icon`
    );
    for (const ch of rows) {
      if (!ch.id) continue;
      insert.run(epgSourceId, ch.id, ch.displayName || '', ch.icon || '');
    }
  });
  run(channels);
}

/**
 * List known EPG channel ids across all synced feeds, optionally filtered
 * by a search term matched against tvg_id or display_name.
 */
function getEpgChannels(search) {
  let query = 'SELECT ec.*, es.name AS source_name FROM epg_channels ec JOIN epg_sources es ON es.id = ec.epg_source_id WHERE 1=1';
  const params = [];
  if (search) {
    query += ' AND (ec.tvg_id LIKE ? OR ec.display_name LIKE ?)';
    params.push(`%${search}%`, `%${search}%`);
  }
  query += ' ORDER BY ec.display_name, ec.tvg_id LIMIT 500';
  return getDb().prepare(query).all(...params);
}

/**
 * Get current and next programme for a channel by its DB id.
 * Uses tvg_id_override if set, otherwise falls back to tvg_id. (#6)
 */
function getProgrammesForChannel(channelId) {
  const channel = getDb().prepare('SELECT tvg_id, tvg_id_override FROM channels WHERE id = ?').get(channelId);
  if (!channel) return { current: null, next: null };
  const tvgId = (channel.tvg_id_override && channel.tvg_id_override.trim())
    ? channel.tvg_id_override.trim()
    : channel.tvg_id;
  if (!tvgId) return { current: null, next: null };

  const now = new Date().toISOString();
  const rows = getDb()
    .prepare(
      `SELECT * FROM programmes
       WHERE channel_tvg_id = ?
         AND end_time > ?
       ORDER BY start_time ASC
       LIMIT 2`
    )
    .all(tvgId, now);

  const current = rows[0] && rows[0].start_time <= now ? rows[0] : null;
  const next = current ? rows[1] || null : rows[0] || null;
  return { current, next };
}

/**
 * Get current programme for every enabled channel in one query.
 * Returns a map of { tvgId → { current, next } }.
 */
function getNowPlayingMap() {
  const now = new Date().toISOString();
  // Get the upcoming 2 programmes per channel_tvg_id
  const rows = getDb()
    .prepare(
      `SELECT p.*
       FROM programmes p
       INNER JOIN (
         SELECT channel_tvg_id, MIN(start_time) AS min_start
         FROM programmes
         WHERE end_time > ?
         GROUP BY channel_tvg_id
       ) sub ON p.channel_tvg_id = sub.channel_tvg_id
           AND p.start_time >= sub.min_start
       ORDER BY p.channel_tvg_id, p.start_time
       LIMIT 5000`
    )
    .all(now);

  const map = {};
  for (const row of rows) {
    if (!map[row.channel_tvg_id]) map[row.channel_tvg_id] = [];
    if (map[row.channel_tvg_id].length < 2) map[row.channel_tvg_id].push(row);
  }

  const result = {};
  for (const [tvgId, arr] of Object.entries(map)) {
    const current = arr[0] && arr[0].start_time <= now ? arr[0] : null;
    const next    = current ? arr[1] || null : arr[0] || null;
    result[tvgId] = { current, next };
  }
  return result;
}

// ── User operations ───────────────────────────────────────────────────────────────
// Single users table for both admin and regular accounts, distinguished by
// the is_admin flag. is_admin only changes who can reach /admin — everyone
// (admin or not) can view the player/guide once logged in.

function getUserByUsername(username) {
  return getDb().prepare('SELECT * FROM users WHERE username = ?').get(username);
}

function getUserById(id) {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function createUser(username, passwordHash, isAdmin = false) {
  const result = getDb()
    .prepare('INSERT INTO users (username, password_hash, is_admin) VALUES (?, ?, ?)')
    .run(username, passwordHash, isAdmin ? 1 : 0);
  return result.lastInsertRowid;
}

function updateUserPassword(id, passwordHash) {
  getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, id);
}

function setUserIsAdmin(id, isAdmin) {
  getDb().prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, id);
}

function getAllUsers() {
  return getDb().prepare('SELECT id, username, is_admin, created_at FROM users ORDER BY created_at DESC').all();
}

function countAdmins() {
  return getDb().prepare('SELECT COUNT(*) as count FROM users WHERE is_admin = 1').get().count;
}

function deleteUser(id) {
  getDb().prepare('DELETE FROM users WHERE id = ?').run(id);
}

module.exports = {
  __setTestDb,
  initDb,
  getDb,
  getSources,
  getSource,
  createSource,
  updateSourceSynced,
  deleteSource,
  getChannels,
  getChannel,
  upsertChannel,
  setChannelEnabled,
  setChannelTvgIdOverride,
  setChannelsEnabledByGroup,
  setAllChannelsEnabled,
  getGroups,
  getUserByUsername,
  getUserById,
  createUser,
  updateUserPassword,
  setUserIsAdmin,
  getAllUsers,
  countAdmins,
  deleteUser,
  // EPG
  getEpgSources,
  getEpgSource,
  createEpgSource,
  deleteEpgSource,
  updateEpgSourceSynced,
  replaceProgrammes,
  replaceEpgChannels,
  getEpgChannels,
  getProgrammesForChannel,
  getNowPlayingMap,
};
