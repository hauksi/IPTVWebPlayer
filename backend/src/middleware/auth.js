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
 * Single login covers every account. A token's payload carries
 * { id, username, isAdmin } — isAdmin only controls access to the /admin
 * workspace (requireAdmin below); it does NOT gate the player/guide, which
 * every logged-in account (admin or not) can use (see requireAuth).
 */
function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: process.env.TOKEN_EXPIRY || '24h',
  });
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

/**
 * Express middleware that verifies the Authorization: Bearer *** header.
 * Gates the player/guide-facing APIs — any signed-in account passes,
 * admin or not. Attaches `req.user` with the token payload on success.
 *
 * Deliberately NOT applied to device-facing endpoints consumed by Plex,
 * VLC, HDHomeRun clients, etc. (M3U/XMLTV export, HDHomeRun discovery,
 * the raw stream/proxy routes) since those can't do an interactive login
 * and are expected to be reachable by URL alone on the local network.
 */
function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice(7);
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

/**
 * Express middleware for the /api/admin/* management routes (sources,
 * channels, EPG config, user management). Requires a valid token AND
 * isAdmin: true in its payload. Attaches `req.admin` (same payload as
 * req.user, kept under both names for readability at call sites).
 */
function requireAdmin(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice(7);
  try {
    const payload = verifyToken(token);
    if (!payload.isAdmin) {
      return res.status(403).json({ error: 'Admin access required' });
    }
    req.user = payload;
    req.admin = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = { signToken, verifyToken, requireAuth, requireAdmin };
