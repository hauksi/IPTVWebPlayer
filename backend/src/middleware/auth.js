'use strict';

const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret-change-me';

// Blow up early in production if the secret was never changed
if (process.env.NODE_ENV === 'production' && JWT_SECRET === 'fallback-secret-change-me') {
  throw new Error(
    '[auth] JWT_SECRET is set to the insecure default. ' +
    'Set a strong JWT_SECRET environment variable before running in production.'
  );
}

/**
 * Express middleware that verifies the Authorization: Bearer *** header.
 * Requires the token to carry role: 'admin' — tokens issued to regular
 * (non-admin) users are signed with the same secret but a different role
 * claim, so they must NOT be accepted here. Attaches `req.admin` with the
 * token payload on success.
 */
function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    req.admin = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function signToken(payload) {
  return jwt.sign({ ...payload, role: 'admin' }, JWT_SECRET, {
    expiresIn: process.env.ADMIN_TOKEN_EXPIRY || '24h',
  });
}

module.exports = { requireAuth, signToken };
