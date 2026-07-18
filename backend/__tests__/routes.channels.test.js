'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-channels';

const request = require('supertest');
const { setupTestDb, teardownTestDb } = require('./helpers/testDb');
const { signToken } = require('../src/middleware/auth');

let app;
let viewerToken;

beforeAll(() => {
  setupTestDb();
  app = require('../server');
  viewerToken = signToken({ id: 1, username: 'admin' });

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
  test('requires viewer auth', async () => {
    const res = await request(app).get('/api/channels');
    expect(res.status).toBe(401);
  });

  test('returns only enabled channels', async () => {
    const res = await request(app)
      .get('/api/channels')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Channel One');
  });

  test('does not expose stream_url in public response', async () => {
    const res = await request(app)
      .get('/api/channels')
      .set('Authorization', `Bearer ${viewerToken}`);
    for (const ch of res.body) {
      expect(ch).not.toHaveProperty('stream_url');
    }
  });

  test('response shape includes id, name, logo, group, tvgId, tvgName', async () => {
    const res = await request(app)
      .get('/api/channels')
      .set('Authorization', `Bearer ${viewerToken}`);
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
  test('requires viewer auth', async () => {
    const res = await request(app).get('/api/channels/groups');
    expect(res.status).toBe(401);
  });

  test('returns only groups of enabled channels', async () => {
    const res = await request(app)
      .get('/api/channels/groups')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toContain('News');
    expect(res.body).not.toContain('Sports'); // disabled channel
  });
});

describe('GET /api/channels/m3u', () => {
  test('does NOT require auth — device-facing export URL for Plex/VLC/etc', async () => {
    const res = await request(app).get('/api/channels/m3u');
    expect(res.status).toBe(200);
  });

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

  test('tvg-id reflects tvg_id_override when set', async () => {
    const db = require('../src/db');
    const channels = db.getChannels({ enabled: true });
    const ch1 = channels.find((c) => c.name === 'Channel One');
    db.setChannelTvgIdOverride(ch1.id, 'overridden-id');

    const res = await request(app).get('/api/channels/m3u');
    expect(res.text).toContain('tvg-id="overridden-id"');

    db.setChannelTvgIdOverride(ch1.id, ''); // reset for other tests
  });
});

describe('GET /api/channels/m3u — shared EPG id dummy mapping', () => {
  let db;
  let srcId;

  beforeAll(() => {
    db = require('../src/db');
    srcId = db.createSource('Dup Source', 'url', 'http://example.com/dup.m3u', null);
    const chA = db.upsertChannel(srcId, {
      tvgId: 'shared.epg', tvgName: 'Shared A', name: 'Shared Channel A',
      logo: '', groupTitle: 'Dup', streamUrl: 'http://stream.example.com/dupA',
    });
    const chB = db.upsertChannel(srcId, {
      tvgId: 'shared.epg', tvgName: 'Shared B', name: 'Shared Channel B',
      logo: '', groupTitle: 'Dup', streamUrl: 'http://stream.example.com/dupB',
    });
    db.setChannelEnabled(chA, true);
    db.setChannelEnabled(chB, true);
  });

  test('two channels sharing a source EPG id get distinct dummy tvg-ids', async () => {
    const res = await request(app).get('/api/channels/m3u');
    const tvgIds = [...res.text.matchAll(/tvg-id="([^"]*)"/g)].map((m) => m[1]);

    const dummyIds = tvgIds.filter((id) => id.startsWith('shared.epg__ch'));
    expect(dummyIds.length).toBe(2);
    expect(new Set(dummyIds).size).toBe(2); // must be distinct
  });
});
