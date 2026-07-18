'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-stream-viewers';

const request = require('supertest');
const { setupTestDb, teardownTestDb } = require('./helpers/testDb');
const { signToken } = require('../src/middleware/auth');

let app;
let adminToken;

beforeAll(() => {
  setupTestDb();
  app = require('../server');
  adminToken = signToken({ id: 1, username: 'admin' });
});

afterAll(() => {
  teardownTestDb();
});

describe('stream viewer tracking', () => {
  test('returns viewer counts for multiple channels in one request and excludes the caller session', async () => {
    await request(app)
      .post('/api/stream/1/heartbeat')
      .send({ sessionId: 'self-session' })
      .expect(200);

    await request(app)
      .post('/api/stream/1/heartbeat')
      .send({ sessionId: 'other-session' })
      .expect(200);

    await request(app)
      .post('/api/stream/2/heartbeat')
      .send({ sessionId: 'channel-two-session' })
      .expect(200);

    const res = await request(app)
      .get('/api/stream/viewers?ids=1,2,3&excludeSessionId=self-session')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(res.body).toEqual({ counts: { 1: 1, 2: 1, 3: 0 } });
  });

  test('GET /api/stream/viewers requires viewer auth', async () => {
    await request(app)
      .get('/api/stream/viewers?ids=1')
      .expect(401);
  });
});
