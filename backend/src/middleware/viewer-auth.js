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
 * Express middleware that gates the player/guide-facing APIs. Accepts a
 * valid token with role: 'admin' OR role: 'user' — anyone who can sign in
 * at all (admin account or a regular user account) is allowed to browse
 * channels / watch streams / view the guide.
 *
 * Deliberately NOT applied to device-facing endpoints consumed by Plex,
 * VLC, HDHomeRun clients, etc. (M3U/XMLTV export, HDHomeRun discovery,
 * the raw stream/proxy routes) since those can't do an interactive login
 * and are expected to be reachable by URL alone on the local network.
 *
 * Attaches `req.viewer` with the token payload ({ id, username, role }).
 */
function requireViewerAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== 'admin' && payload.role !== 'user') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.viewer = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = { requireViewerAuth };
