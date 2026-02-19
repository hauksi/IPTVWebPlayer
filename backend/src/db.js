'use strict';

const Database = require('better-sqlite3');
const path = require('path');
const bcrypt = require('bcryptjs');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DATA_DIR, 'iptv.db');

let db;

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
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(source_id, stream_url)
    );

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Create default admin user if none exists
  const adminCount = database.prepare('SELECT COUNT(*) as count FROM admins').get();
  if (adminCount.count === 0) {
    const defaultPassword = 'admin123';
    const hash = bcrypt.hashSync(defaultPassword, 10);
    database.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run('admin', hash);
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

// ── Admin operations ───────────────────────────────────────────────────────────

function getAdminByUsername(username) {
  return getDb().prepare('SELECT * FROM admins WHERE username = ?').get(username);
}

function updateAdminPassword(id, passwordHash) {
  getDb().prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(passwordHash, id);
}

module.exports = {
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
  setChannelsEnabledByGroup,
  setAllChannelsEnabled,
  getGroups,
  getAdminByUsername,
  updateAdminPassword,
};
