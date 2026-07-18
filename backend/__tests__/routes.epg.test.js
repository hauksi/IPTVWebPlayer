'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-epg';

const request = require('supertest');
const { setupTestDb, teardownTestDb } = require('./helpers/testDb');
const { signToken } = require('../src/middleware/auth');

let app;
let db;
let viewerToken;

beforeAll(() => {
  setupTestDb();
  app = require('../server');
  db = require('../src/db');
  viewerToken = signToken({ id: 1, username: 'admin' });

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
  test('requires viewer auth', async () => {
    const res = await request(app).get('/api/epg/now');
    expect(res.status).toBe(401);
  });

  test('returns 200 with a map object', async () => {
    const res = await request(app)
      .get('/api/epg/now')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.status).toBe(200);
    expect(typeof res.body).toBe('object');
  });

  test('includes current and next programme for seeded channel', async () => {
    const res = await request(app)
      .get('/api/epg/now')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.body['EPG_CH1']).toBeDefined();
    expect(res.body['EPG_CH1'].current).not.toBeNull();
    expect(res.body['EPG_CH1'].current.title).toBe('Current Show');
    expect(res.body['EPG_CH1'].next.title).toBe('Next Show');
  });
});

describe('GET /api/epg/schedule', () => {
  test('requires viewer auth', async () => {
    const res = await request(app).get('/api/epg/schedule?hours=4');
    expect(res.status).toBe(401);
  });

  test('returns 200 with from, to, and schedule fields', async () => {
    const res = await request(app)
      .get('/api/epg/schedule?hours=4')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('from');
    expect(res.body).toHaveProperty('to');
    expect(res.body).toHaveProperty('schedule');
  });

  test('schedule contains programmes for seeded channel', async () => {
    const res = await request(app)
      .get('/api/epg/schedule?hours=4')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.body.schedule['EPG_CH1']).toBeDefined();
    expect(Array.isArray(res.body.schedule['EPG_CH1'])).toBe(true);
  });

  test('hours is capped at 24', async () => {
    const res = await request(app)
      .get('/api/epg/schedule?hours=999')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.status).toBe(200);
    const from = new Date(res.body.from);
    const to   = new Date(res.body.to);
    const diff = (to - from) / (3600 * 1000);
    // diff should be <= 24h + lookback (6h) = 30h
    expect(diff).toBeLessThanOrEqual(31);
  });
});

describe('GET /api/epg/:channelId', () => {
  test('requires viewer auth', async () => {
    const channels = db.getChannels({ enabled: true });
    const res = await request(app).get(`/api/epg/${channels[0].id}`);
    expect(res.status).toBe(401);
  });

  test('returns current and next for a valid channel', async () => {
    const channels = db.getChannels({ enabled: true });
    const chId = channels[0].id;

    const res = await request(app)
      .get(`/api/epg/${chId}`)
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('current');
    expect(res.body).toHaveProperty('next');
  });

  test('returns 404 for unknown channel id', async () => {
    const res = await request(app)
      .get('/api/epg/99999')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(res.status).toBe(404);
  });
});

describe('GET /api/epg/xmltv', () => {
  test('does NOT require auth — device-facing export URL for Plex/Emby/etc', async () => {
    const res = await request(app).get('/api/epg/xmltv');
    expect(res.status).toBe(200);
  });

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

describe('GET /api/epg/xmltv — shared EPG id dummy mapping', () => {
  beforeAll(() => {
    // Two more channels both pointing at the same source EPG id as EPG_CH1
    // via tvg_id_override, to exercise the dummy-id path end-to-end.
    const srcId = db.createSource('Dup EPG Source', 'url', 'http://example.com/dup.m3u', null);
    const chA = db.upsertChannel(srcId, {
      tvgId: '', tvgName: 'Dup A', name: 'Dup Channel A',
      logo: '', groupTitle: 'Dup', streamUrl: 'http://stream.example.com/dupA',
    });
    const chB = db.upsertChannel(srcId, {
      tvgId: '', tvgName: 'Dup B', name: 'Dup Channel B',
      logo: '', groupTitle: 'Dup', streamUrl: 'http://stream.example.com/dupB',
    });
    db.setChannelTvgIdOverride(chA, 'EPG_CH1');
    db.setChannelTvgIdOverride(chB, 'EPG_CH1');
    db.setChannelEnabled(chA, true);
    db.setChannelEnabled(chB, true);
  });

  test('emits distinct dummy channel ids for channels sharing a source id', async () => {
    const res = await request(app).get('/api/epg/xmltv');
    const ids = [...res.text.matchAll(/<channel id="([^"]*)">/g)].map((m) => m[1]);
    const dummyIds = ids.filter((id) => id.startsWith('EPG_CH1__ch'));
    // All 3 channels now share the same source id (original EPG_CH1 + 2 dups),
    // so all 3 get distinct dummy ids — none keeps the bare "EPG_CH1" id.
    expect(dummyIds.length).toBe(3);
    expect(new Set(dummyIds).size).toBe(3);
  });

  test('each dummy channel gets its own full programme schedule', async () => {
    const res = await request(app).get('/api/epg/xmltv');
    const dummyIds = [...res.text.matchAll(/<channel id="([^"]*)">/g)]
      .map((m) => m[1])
      .filter((id) => id.startsWith('EPG_CH1__ch'));

    for (const id of dummyIds) {
      const progCount = res.text.split(`channel="${id}"`).length - 1;
      expect(progCount).toBe(2); // Current Show + Next Show, seeded in beforeAll above
    }
  });

  test('all channels sharing the source id get a dummy id — none is dropped', async () => {
    const res = await request(app).get('/api/epg/xmltv');
    const ids = [...res.text.matchAll(/<channel id="([^"]*)">/g)].map((m) => m[1]);
    const relatedIds = ids.filter((id) => id === 'EPG_CH1' || id.startsWith('EPG_CH1__ch'));
    expect(relatedIds.length).toBe(3); // original + 2 dup channels, all present with dummy ids
    expect(relatedIds).not.toContain('EPG_CH1'); // bare id no longer emitted once shared
  });
});
