'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-hdhr';

const request = require('supertest');
const { setupTestDb, teardownTestDb } = require('./helpers/testDb');

let app;

beforeAll(() => {
  setupTestDb();
  app = require('../server');

  // Seed one enabled channel for lineup tests
  const db = require('../src/db');
  const srcId = db.createSource('HDHR Source', 'url', 'http://example.com/hdhr.m3u', null);
  const chId = db.upsertChannel(srcId, {
    tvgId: 'HDHR1', tvgName: 'HDHR Channel 1', name: 'HDHR Channel 1',
    logo: '', groupTitle: 'General',
    streamUrl: 'http://stream.example.com/hdhr1',
  });
  db.setChannelEnabled(chId, true);
});

afterAll(() => {
  teardownTestDb();
});

describe('GET /discover.json', () => {
  test('returns 200 with required HDHomeRun fields', async () => {
    const res = await request(app).get('/discover.json');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('FriendlyName');
    expect(res.body).toHaveProperty('DeviceID');
    expect(res.body).toHaveProperty('LineupURL');
    expect(res.body.FriendlyName).toBe('IPTV Web Player');
  });
});

describe('GET /lineup_status.json', () => {
  test('returns expected scan status structure', async () => {
    const res = await request(app).get('/lineup_status.json');
    expect(res.status).toBe(200);
    expect(res.body.ScanInProgress).toBe(0);
    expect(Array.isArray(res.body.SourceList)).toBe(true);
  });
});

describe('GET /lineup.json', () => {
  test('returns array of channels with required fields', async () => {
    const res = await request(app).get('/lineup.json');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    const ch = res.body[0];
    expect(ch).toHaveProperty('GuideNumber');
    expect(ch).toHaveProperty('GuideName');
    expect(ch).toHaveProperty('URL');
    expect(ch.URL).toMatch(/\/api\/stream\//);
  });
});

describe('GET /device.xml', () => {
  test('returns XML content-type', async () => {
    const res = await request(app).get('/device.xml');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/xml/i);
  });

  test('contains UPnP device root element', async () => {
    const res = await request(app).get('/device.xml');
    expect(res.text).toContain('<root');
    expect(res.text).toContain('IPTV Web Player');
  });
});
