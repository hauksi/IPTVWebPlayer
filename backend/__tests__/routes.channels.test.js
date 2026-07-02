'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-channels';

const request = require('supertest');
const { setupTestDb, teardownTestDb } = require('./helpers/testDb');

let app;

beforeAll(() => {
  setupTestDb();
  app = require('../server');

  // Seed: create a source and two channels (one enabled, one disabled)
  const db = require('../src/db');
  const srcId = db.createSource('Seed Source', 'url', 'http://example.com/seed.m3u', null);
  const ch1Id = db.upsertChannel(srcId, {
    tvgId: 'CH1', tvgName: 'Channel One', name: 'Channel One',
    logo: 'http://logo.com/1.png', groupTitle: 'News',
    streamUrl: 'http://stream.example.com/1',
  });
  const ch2Id = db.upsertChannel(srcId, {
    tvgId: 'CH2', tvgName: 'Channel Two', name: 'Channel Two',
    logo: '', groupTitle: 'Sports',
    streamUrl: 'http://stream.example.com/2',
  });
  db.setChannelEnabled(ch1Id, true);
  // ch2 stays disabled
});

afterAll(() => {
  teardownTestDb();
});

describe('GET /api/channels', () => {
  test('returns only enabled channels', async () => {
    const res = await request(app).get('/api/channels');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Channel One');
  });

  test('does not expose stream_url in public response', async () => {
    const res = await request(app).get('/api/channels');
    for (const ch of res.body) {
      expect(ch).not.toHaveProperty('stream_url');
    }
  });

  test('response shape includes id, name, logo, group, tvgId, tvgName', async () => {
    const res = await request(app).get('/api/channels');
    const ch = res.body[0];
    expect(ch).toHaveProperty('id');
    expect(ch).toHaveProperty('name');
    expect(ch).toHaveProperty('logo');
    expect(ch).toHaveProperty('group');
    expect(ch).toHaveProperty('tvgId');
    expect(ch).toHaveProperty('tvgName');
  });
});

describe('GET /api/channels/groups', () => {
  test('returns only groups of enabled channels', async () => {
    const res = await request(app).get('/api/channels/groups');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toContain('News');
    expect(res.body).not.toContain('Sports'); // disabled channel
  });
});

describe('GET /api/channels/m3u', () => {
  test('returns M3U content-type', async () => {
    const res = await request(app).get('/api/channels/m3u');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/mpegurl/i);
  });

  test('includes #EXTM3U header', async () => {
    const res = await request(app).get('/api/channels/m3u');
    expect(res.text).toMatch(/^#EXTM3U/);
  });

  test('contains only enabled channels', async () => {
    const res = await request(app).get('/api/channels/m3u');
    expect(res.text).toContain('Channel One');
    expect(res.text).not.toContain('Channel Two');
  });
});
