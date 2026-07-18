'use strict';

// Tests for the auth middleware — isolated from the DB / server
// We set NODE_ENV to 'test' (not 'production') so the fallback-secret guard doesn't throw.

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-auth-tests';

const { requireAuth, signToken } = require('../src/middleware/auth');

function makeReqRes(token) {
  const req = {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  };
  const res = {
    _status: null,
    _body: null,
    status(code) { this._status = code; return this; },
    json(body) { this._body = body; return this; },
  };
  return { req, res };
}

describe('signToken', () => {
  test('returns a non-empty JWT string', () => {
    const token = signToken({ id: 1, username: 'admin' });
    expect(typeof token).toBe('string');
    expect(token.split('.')).toHaveLength(3);
  });
});

describe('requireAuth middleware', () => {
  test('calls next() with a valid token', () => {
    const token = signToken({ id: 1, username: 'admin' });
    const { req, res } = makeReqRes(token);
    const next = jest.fn();

    requireAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.admin).toMatchObject({ id: 1, username: 'admin', role: 'admin' });
  });

  test('rejects a regular-user token with 403 (role separation)', () => {
    const { signUserToken } = require('../src/middleware/user-auth');
    const token = signUserToken({ id: 2, username: 'jane' });
    const { req, res } = makeReqRes(token);
    const next = jest.fn();

    requireAuth(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(403);
  });

  test('returns 401 when Authorization header is missing', () => {
    const { req, res } = makeReqRes(null);
    const next = jest.fn();

    requireAuth(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(401);
    expect(res._body.error).toMatch(/authentication required/i);
  });

  test('returns 401 when token is invalid', () => {
    const { req, res } = makeReqRes('not.a.valid.token');
    const next = jest.fn();

    requireAuth(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(401);
    expect(res._body.error).toMatch(/invalid or expired/i);
  });

  test('returns 401 when Authorization header lacks Bearer prefix', () => {
    const req = { headers: { authorization: 'Token something' } };
    const res = {
      _status: null, _body: null,
      status(c) { this._status = c; return this; },
      json(b) { this._body = b; return this; },
    };
    const next = jest.fn();

    requireAuth(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(401);
  });
});
