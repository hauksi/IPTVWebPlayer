'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-epg';

const request = require('supertest');
const { setupTestDb, teardownTestDb } = require('./helpers/testDb');

let app;
let db;

beforeAll(() => {
  setupTestDb();
  app = require('../server');
  db = require('../src/db');

  // Seed: source + enabled channel with tvg_id
  const srcId = db.createSource('EPG Source', 'url', 'http://example.com/epg.m3u', null);
  const chId = db.upsertChannel(srcId, {
    tvgId: 'EPG_CH1', tvgName: 'EPG Channel', name: 'EPG Channel',
    logo: '', groupTitle: 'Test',
    streamUrl: 'http://stream.example.com/epg1',
  });
  db.setChannelEnabled(chId, true);

  // Seed: EPG source + programmes
  const epgSrcId = db.createEpgSource('Test EPG', 'http://example.com/epg.xml');

  const now = new Date();
  const h = (n) => new Date(now.getTime() + n * 3600 * 1000).toISOString();

  db.replaceProgrammes(epgSrcId, [
    {
      channelId: 'EPG_CH1',
      title: 'Current Show',
      description: 'A current show',
      category: 'Drama',
      startTime: h(-0.5), // started 30m ago
      endTime:   h(0.5),  // ends in 30m
    },
    {
      channelId: 'EPG_CH1',
      title: 'Next Show',
      description: 'The next show',
      category: 'Comedy',
      startTime: h(0.5),
      endTime:   h(1.5),
    },
  ]);
});

afterAll(() => {
  teardownTestDb();
});

describe('GET /api/epg/now', () => {
  test('returns 200 with a map object', async () => {
    const res = await request(app).get('/api/epg/now');
    expect(res.status).toBe(200);
    expect(typeof res.body).toBe('object');
  });

  test('includes current and next programme for seeded channel', async () => {
    const res = await request(app).get('/api/epg/now');
    expect(res.body['EPG_CH1']).toBeDefined();
    expect(res.body['EPG_CH1'].current).not.toBeNull();
    expect(res.body['EPG_CH1'].current.title).toBe('Current Show');
    expect(res.body['EPG_CH1'].next.title).toBe('Next Show');
  });
});

describe('GET /api/epg/schedule', () => {
  test('returns 200 with from, to, and schedule fields', async () => {
    const res = await request(app).get('/api/epg/schedule?hours=4');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('from');
    expect(res.body).toHaveProperty('to');
    expect(res.body).toHaveProperty('schedule');
  });

  test('schedule contains programmes for seeded channel', async () => {
    const res = await request(app).get('/api/epg/schedule?hours=4');
    expect(res.body.schedule['EPG_CH1']).toBeDefined();
    expect(Array.isArray(res.body.schedule['EPG_CH1'])).toBe(true);
  });

  test('hours is capped at 24', async () => {
    const res = await request(app).get('/api/epg/schedule?hours=999');
    expect(res.status).toBe(200);
    const from = new Date(res.body.from);
    const to   = new Date(res.body.to);
    const diff = (to - from) / (3600 * 1000);
    // diff should be <= 24h + lookback (6h) = 30h
    expect(diff).toBeLessThanOrEqual(31);
  });
});

describe('GET /api/epg/:channelId', () => {
  test('returns current and next for a valid channel', async () => {
    const channels = db.getChannels({ enabled: true });
    const chId = channels[0].id;

    const res = await request(app).get(`/api/epg/${chId}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('current');
    expect(res.body).toHaveProperty('next');
  });

  test('returns 404 for unknown channel id', async () => {
    const res = await request(app).get('/api/epg/99999');
    expect(res.status).toBe(404);
  });
});

describe('GET /api/epg/xmltv', () => {
  test('returns XML content-type', async () => {
    const res = await request(app).get('/api/epg/xmltv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/xml/i);
  });

  test('contains channel and programme elements', async () => {
    const res = await request(app).get('/api/epg/xmltv');
    expect(res.text).toContain('<channel');
    expect(res.text).toContain('<programme');
  });

  test('XML-escapes channel data', async () => {
    const res = await request(app).get('/api/epg/xmltv');
    // Should not contain unescaped & (raw ampersand that isn't an entity ref)
    expect(res.text).not.toMatch(/&(?!amp;|lt;|gt;|quot;|#)/);
  });
});
