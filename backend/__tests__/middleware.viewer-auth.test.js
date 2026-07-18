'use strict';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-viewer-auth-tests';

const { requireViewerAuth } = require('../src/middleware/viewer-auth');
const { signToken } = require('../src/middleware/auth');
const { signUserToken } = require('../src/middleware/user-auth');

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

describe('requireViewerAuth middleware', () => {
  test('accepts a valid admin token', () => {
    const token = signToken({ id: 1, username: 'admin' });
    const { req, res } = makeReqRes(token);
    const next = jest.fn();

    requireViewerAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.viewer).toMatchObject({ id: 1, username: 'admin', role: 'admin' });
  });

  test('accepts a valid regular user token', () => {
    const token = signUserToken({ id: 2, username: 'jane' });
    const { req, res } = makeReqRes(token);
    const next = jest.fn();

    requireViewerAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.viewer).toMatchObject({ id: 2, username: 'jane', role: 'user' });
  });

  test('returns 401 when Authorization header is missing', () => {
    const { req, res } = makeReqRes(null);
    const next = jest.fn();

    requireViewerAuth(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(401);
  });

  test('returns 401 when token is invalid', () => {
    const { req, res } = makeReqRes('not.a.valid.token');
    const next = jest.fn();

    requireViewerAuth(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(401);
  });

  test('returns 401 for a token with neither admin nor user role', () => {
    // Simulate a token signed with a role our viewer gate doesn't recognise.
    const jwt = require('jsonwebtoken');
    const token = jwt.sign({ id: 3, username: 'other', role: 'bogus' }, process.env.JWT_SECRET);
    const { req, res } = makeReqRes(token);
    const next = jest.fn();

    requireViewerAuth(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(401);
  });
});
