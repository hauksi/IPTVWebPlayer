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
 * Attaches `req.user` with the token payload on success.
 */
function requireUserAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice(7);
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function signUserToken(payload) {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: process.env.USER_TOKEN_EXPIRY || '24h',
  });
}

module.exports = { requireUserAuth, signUserToken };