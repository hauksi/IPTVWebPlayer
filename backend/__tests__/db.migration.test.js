'use strict';

// Tests for the one-time "admins table -> users.is_admin" migration in
// db.js's initDb(). Uses its own isolated in-memory DB (not the shared
// testDb helper) since it needs to seed a *pre-migration* schema by hand.

process.env.NODE_ENV = 'test';

const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

describe('initDb admins -> users migration', () => {
  let db;

  afterEach(() => {
    if (db) db.close();
    jest.resetModules();
  });

  test('folds an existing admins table into users with is_admin=1 and drops admins', () => {
    // Simulate a pre-migration database: only the legacy `admins` table,
    // a `users` table without is_admin, and no data in either yet.
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    const realHash = bcrypt.hashSync('my-real-existing-password', 4);
    db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run('admin', realHash);

    const dbModule = require('../src/db');
    dbModule.__setTestDb(db);
    dbModule.initDb();

    // admins table should be gone
    const adminsTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='admins'").get();
    expect(adminsTable).toBeUndefined();

    // the admin account should now live in users, is_admin=1, with its
    // ORIGINAL password hash preserved (not reset to the default)
    const migratedAdmin = dbModule.getUserByUsername('admin');
    expect(migratedAdmin).toBeDefined();
    expect(migratedAdmin.is_admin).toBe(1);
    expect(migratedAdmin.password_hash).toBe(realHash);
    expect(bcrypt.compareSync('my-real-existing-password', migratedAdmin.password_hash)).toBe(true);

    // no duplicate default-password admin should have been created
    expect(dbModule.countAdmins()).toBe(1);
  });

  test('a fresh install with neither admins nor users data gets a default admin', () => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');

    const dbModule = require('../src/db');
    dbModule.__setTestDb(db);
    dbModule.initDb();

    const admin = dbModule.getUserByUsername('admin');
    expect(admin).toBeDefined();
    expect(admin.is_admin).toBe(1);
    expect(bcrypt.compareSync('admin123', admin.password_hash)).toBe(true);
  });

  test('an existing users table missing is_admin gets the column added via migration', () => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run('someuser', bcrypt.hashSync('x', 4));

    const dbModule = require('../src/db');
    dbModule.__setTestDb(db);
    dbModule.initDb();

    const cols = db.pragma('table_info(users)').map((c) => c.name);
    expect(cols).toContain('is_admin');

    // pre-existing regular user should default to is_admin=0, not be
    // silently promoted by the migration
    const someuser = dbModule.getUserByUsername('someuser');
    expect(someuser.is_admin).toBe(0);

    // and since no admin existed, a default one should have been created
    expect(dbModule.countAdmins()).toBe(1);
    expect(dbModule.getUserByUsername('admin')).toBeDefined();
  });
});
