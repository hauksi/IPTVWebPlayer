'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-integration';

const request = require('supertest');
const { setupTestDb, teardownTestDb } = require('./helpers/testDb');

let app;

beforeAll(() => {
  setupTestDb();
  app = require('../server');
});

afterAll(() => {
  teardownTestDb();
});

// ── Health check ───────────────────────────────────────────────────────────────

describe('GET /healthz', () => {
  test('returns 200 with status ok', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.uptime).toBe('number');
  });
});

// ── Auth helpers ───────────────────────────────────────────────────────────────

async function loginAdmin(username = 'admin', password = 'admin123') {
  const res = await request(app)
    .post('/api/admin/login')
    .send({ username, password });
  return res.body.token;
}

// Signs an admin token directly (bypassing the rate-limited /login route)
// for test setup that isn't itself testing the login flow. Using the real
// endpoint in every beforeAll would exhaust the 10-attempts/15min limiter
// shared across this whole test file.
function adminTokenFor(username = 'admin') {
  const { signToken } = require('../src/middleware/auth');
  return signToken({ id: 1, username, isAdmin: true });
}

// Signs a non-admin (regular) token directly, same rationale as above.
function userTokenFor(id, username) {
  const { signToken } = require('../src/middleware/auth');
  return signToken({ id, username, isAdmin: false });
}

// ── Admin: login ───────────────────────────────────────────────────────────────

describe('POST /api/admin/login', () => {
  test('returns JWT on valid credentials', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'admin123' });
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.username).toBe('admin');
  });

  test('returns 401 on wrong password', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'wrongpassword' });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/invalid credentials/i);
  });

  test('returns 401 on unknown username', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'nobody', password: 'anything' });
    expect(res.status).toBe(401);
  });

  test('returns 400 when fields are missing', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/required/i);
  });
});

// ── Admin: protected routes require auth ───────────────────────────────────────

describe('Protected routes without token', () => {
  test('GET /api/admin/sources returns 401', async () => {
    const res = await request(app).get('/api/admin/sources');
    expect(res.status).toBe(401);
  });

  test('GET /api/admin/channels returns 401', async () => {
    const res = await request(app).get('/api/admin/channels');
    expect(res.status).toBe(401);
  });
});

// ── Admin: sources CRUD ────────────────────────────────────────────────────────

describe('Sources CRUD', () => {
  let token;
  let createdSourceId;

  beforeAll(async () => {
    token = adminTokenFor();
  });

  test('GET /api/admin/sources returns empty array initially', async () => {
    const res = await request(app)
      .get('/api/admin/sources')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  test('POST /api/admin/sources/url creates a source', async () => {
    const res = await request(app)
      .post('/api/admin/sources/url')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Test Source', url: 'http://example.com/playlist.m3u' });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Test Source');
    createdSourceId = res.body.id;
  });

  test('POST /api/admin/sources/url rejects invalid URL', async () => {
    const res = await request(app)
      .post('/api/admin/sources/url')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Bad', url: 'not-a-url' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invalid url/i);
  });

  test('POST /api/admin/sources/url requires name and url', async () => {
    const res = await request(app)
      .post('/api/admin/sources/url')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Missing URL' });
    expect(res.status).toBe(400);
  });

  test('DELETE /api/admin/sources/:id removes source', async () => {
    const res = await request(app)
      .delete(`/api/admin/sources/${createdSourceId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/deleted/i);
  });

  test('DELETE /api/admin/sources/:id returns 404 for unknown id', async () => {
    const res = await request(app)
      .delete('/api/admin/sources/99999')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });
});

// ── Admin: channel toggles ─────────────────────────────────────────────────────

describe('Channel enable/disable', () => {
  let token;
  let channelId;

  beforeAll(async () => {
    token = adminTokenFor();

    // Create a source then insert a channel directly via the DB
    const srcRes = await request(app)
      .post('/api/admin/sources/url')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Channel Test Source', url: 'http://example.com/test.m3u' });

    const db = require('../src/db');
    db.upsertChannel(srcRes.body.id, {
      tvgId: 'TEST1', tvgName: 'Test 1', name: 'Test Channel 1',
      logo: '', groupTitle: 'Tests', streamUrl: 'http://stream.example.com/1',
    });

    const channels = db.getChannels({ sourceId: srcRes.body.id });
    channelId = channels[0].id;
  });

  test('PUT /api/admin/channels/:id/enabled toggles channel', async () => {
    const res = await request(app)
      .put(`/api/admin/channels/${channelId}/enabled`)
      .set('Authorization', `Bearer ${token}`)
      .send({ enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
  });

  test('PUT /api/admin/channels/:id/enabled returns 404 for unknown id', async () => {
    const res = await request(app)
      .put('/api/admin/channels/99999/enabled')
      .set('Authorization', `Bearer ${token}`)
      .send({ enabled: true });
    expect(res.status).toBe(404);
  });

  test('PUT /api/admin/channels/:id/tvg-id-override sets override', async () => {
    const res = await request(app)
      .put(`/api/admin/channels/${channelId}/tvg-id-override`)
      .set('Authorization', `Bearer ${token}`)
      .send({ tvgIdOverride: 'OVERRIDE1' });
    expect(res.status).toBe(200);
    expect(res.body.tvgIdOverride).toBe('OVERRIDE1');
  });
});

// ── User management & user login ────────────────────────────────────────────────

describe('User management', () => {
  let adminToken;

  beforeAll(async () => {
    adminToken = adminTokenFor();
  });

  test('POST /api/admin/users creates a new user', async () => {
    const res = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'testuser1', password: 'password123' });
    expect(res.status).toBe(201);
    expect(res.body.username).toBe('testuser1');
    expect(res.body.id).toBeDefined();
    expect(res.body.isAdmin).toBe(false);
  });

  test('POST /api/admin/users can create an admin user', async () => {
    const res = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'testadmin1', password: 'password123', isAdmin: true });
    expect(res.status).toBe(201);
    expect(res.body.isAdmin).toBe(true);
  });

  test('POST /api/admin/users rejects duplicate username', async () => {
    const res = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'testuser1', password: 'password123' });
    expect(res.status).toBe(400);
  });

  test('POST /api/admin/users rejects short password', async () => {
    const res = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'shortpw', password: '123' });
    expect(res.status).toBe(400);
  });

  test('GET /api/admin/users requires admin auth', async () => {
    const res = await request(app).get('/api/admin/users');
    expect(res.status).toBe(401);
  });

  test('GET /api/admin/users lists created users with their isAdmin flag', async () => {
    const res = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const testuser1 = res.body.find((u) => u.username === 'testuser1');
    expect(testuser1).toBeDefined();
    expect(testuser1.isAdmin).toBe(false);
    const testadmin1 = res.body.find((u) => u.username === 'testadmin1');
    expect(testadmin1.isAdmin).toBe(true);
  });

  test('the single POST /api/admin/login works for a non-admin user and reports isAdmin: false', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'testuser1', password: 'password123' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
    expect(res.body.isAdmin).toBe(false);
  });

  test('POST /api/admin/login fails with wrong password', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'testuser1', password: 'wrongpassword' });
    expect(res.status).toBe(401);
  });

  test('DELETE /api/admin/users/:id removes the user', async () => {
    const createRes = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'todelete', password: 'password123' });
    const userId = createRes.body.id;

    const delRes = await request(app)
      .delete(`/api/admin/users/${userId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);

    const listRes = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.body.some((u) => u.id === userId)).toBe(false);
  });

  test('DELETE /api/admin/users/:id returns 404 for unknown id', async () => {
    const res = await request(app)
      .delete('/api/admin/users/999999')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(404);
  });

  test('DELETE /api/admin/users/:id refuses to delete the last remaining admin', async () => {
    // The seeded 'admin' user (id 1) plus 'testadmin1' both exist at this
    // point in the suite, so demote/delete testadmin1 first to get down to
    // exactly one admin, then verify that one can't be deleted.
    const db = require('../src/db');
    const testadmin = db.getUserByUsername('testadmin1');
    await request(app)
      .delete(`/api/admin/users/${testadmin.id}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(db.countAdmins()).toBe(1);

    const res = await request(app)
      .delete('/api/admin/users/1')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/last remaining admin/i);
  });

  test('PUT /api/admin/users/:id/password sets a new password an admin defines', async () => {
    const createRes = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'resetpw', password: 'original123' });
    const userId = createRes.body.id;

    const res = await request(app)
      .put(`/api/admin/users/${userId}/password`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ password: 'brandnewpass' });
    expect(res.status).toBe(200);

    // Verify the new hash actually validates against the new password and
    // not the old one, without going through the rate-limited login route.
    const db = require('../src/db');
    const bcrypt = require('bcryptjs');
    const user = db.getUserById(userId);
    expect(await bcrypt.compare('brandnewpass', user.password_hash)).toBe(true);
    expect(await bcrypt.compare('original123', user.password_hash)).toBe(false);
  });

  test('PUT /api/admin/users/:id/password rejects short passwords', async () => {
    const createRes = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'shortreset', password: 'original123' });
    const userId = createRes.body.id;

    const res = await request(app)
      .put(`/api/admin/users/${userId}/password`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ password: '123' });
    expect(res.status).toBe(400);
  });

  test('PUT /api/admin/users/:id/password returns 404 for unknown user', async () => {
    const res = await request(app)
      .put('/api/admin/users/999999/password')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ password: 'validpassword' });
    expect(res.status).toBe(404);
  });

  test('PUT /api/admin/users/:id/password requires admin auth', async () => {
    const res = await request(app)
      .put('/api/admin/users/1/password')
      .send({ password: 'validpassword' });
    expect(res.status).toBe(401);
  });

  test('PUT /api/admin/users/:id/admin grants admin access to an existing user', async () => {
    const createRes = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ username: 'promoteme', password: 'password123' });
    const userId = createRes.body.id;

    const res = await request(app)
      .put(`/api/admin/users/${userId}/admin`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAdmin: true });
    expect(res.status).toBe(200);
    expect(res.body.isAdmin).toBe(true);

    // The promoted user's own token should now pass requireAdmin
    const loginRes = await request(app)
      .post('/api/admin/login')
      .send({ username: 'promoteme', password: 'password123' });
    expect(loginRes.body.isAdmin).toBe(true);

    const adminCheck = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${loginRes.body.token}`);
    expect(adminCheck.status).toBe(200);
  });

  test('PUT /api/admin/users/:id/admin refuses to demote the last remaining admin', async () => {
    const db = require('../src/db');
    expect(db.countAdmins()).toBeGreaterThanOrEqual(1);

    // Demote every admin except one to get down to exactly 1, then verify
    // that last one can't be demoted.
    const admins = db.getAllUsers().filter((u) => u.is_admin);
    for (const a of admins.slice(1)) {
      db.setUserIsAdmin(a.id, false);
    }
    expect(db.countAdmins()).toBe(1);
    const lastAdmin = db.getAllUsers().find((u) => u.is_admin);

    const res = await request(app)
      .put(`/api/admin/users/${lastAdmin.id}/admin`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAdmin: false });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/last remaining admin/i);
  });

  test('a non-admin token cannot access admin-only routes (role separation)', async () => {
    const nonAdminToken = userTokenFor(999, 'roletest');

    const res = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${nonAdminToken}`);
    expect(res.status).toBe(403);
  });

  test('a non-admin token CAN access the shared viewer routes (requireAuth, not requireAdmin)', async () => {
    const nonAdminToken = userTokenFor(999, 'roletest');

    const res = await request(app)
      .get('/api/channels')
      .set('Authorization', `Bearer ${nonAdminToken}`);
    expect(res.status).toBe(200);
  });
});

// ── EPG channel picker (manual mapping support) ─────────────────────────────────

describe('EPG channels picker', () => {
  let adminToken;
  const db = require('../src/db');

  beforeAll(async () => {
    adminToken = adminTokenFor();
  });

  test('GET /api/admin/epg/channels requires admin auth', async () => {
    const res = await request(app).get('/api/admin/epg/channels');
    expect(res.status).toBe(401);
  });

  test('replaceEpgChannels stores entries queryable via GET /api/admin/epg/channels', async () => {
    const epgSrcId = db.createEpgSource('Picker EPG', 'http://example.com/picker.xml');
    db.replaceEpgChannels(epgSrcId, [
      { id: 'sport1.uk', displayName: 'Sport One', icon: 'http://logo/sport1.png' },
      { id: 'news1.uk', displayName: 'News One', icon: '' },
    ]);

    const res = await request(app)
      .get('/api/admin/epg/channels')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const ids = res.body.map((c) => c.tvg_id);
    expect(ids).toContain('sport1.uk');
    expect(ids).toContain('news1.uk');
  });

  test('search filters by tvg_id or display_name', async () => {
    const res = await request(app)
      .get('/api/admin/epg/channels?search=sport')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.some((c) => c.tvg_id === 'sport1.uk')).toBe(true);
    expect(res.body.some((c) => c.tvg_id === 'news1.uk')).toBe(false);
  });

  test('replaceEpgChannels is idempotent — re-syncing replaces rather than duplicating', async () => {
    const epgSrcId = db.createEpgSource('Idempotent EPG', 'http://example.com/idem.xml');
    db.replaceEpgChannels(epgSrcId, [{ id: 'a.id', displayName: 'A', icon: '' }]);
    db.replaceEpgChannels(epgSrcId, [{ id: 'a.id', displayName: 'A Updated', icon: '' }]);

    const all = db.getEpgChannels('A Updated');
    const matches = all.filter((c) => c.tvg_id === 'a.id' && c.epg_source_id === epgSrcId);
    expect(matches.length).toBe(1);
    expect(matches[0].display_name).toBe('A Updated');
  });
});
