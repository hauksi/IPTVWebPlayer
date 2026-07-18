'use strict';

/**
 * Test database helper.
 * Creates an in-memory SQLite database for each test suite so tests never
 * touch the real data/iptv.db file and run in isolation.
 *
 * Usage:
 *   const { setupTestDb, teardownTestDb } = require('./helpers/testDb');
 *
 *   beforeAll(() => setupTestDb());
 *   afterAll(() => teardownTestDb());
 */

const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

// Monkey-patch the db module singleton before any route module is loaded
let _patchedDb = null;

function setupTestDb() {
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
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

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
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

  // Insert a default admin user
  const hash = bcrypt.hashSync('admin123', 4); // low cost rounds for test speed
  db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run('admin', hash);

  // Patch the db module so all routes use this in-memory DB
  const dbModule = require('../../src/db');
  _patchedDb = db;
  dbModule.__setTestDb(db);

  return db;
}

function teardownTestDb() {
  if (_patchedDb) {
    _patchedDb.close();
    _patchedDb = null;
  }
}

module.exports = { setupTestDb, teardownTestDb };
