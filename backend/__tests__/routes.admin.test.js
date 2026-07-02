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
    token = await loginAdmin();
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
    token = await loginAdmin();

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
