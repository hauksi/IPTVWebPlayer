'use strict';

const express = require('express');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { URL } = require('url');

const db = require('../db');
const { requireViewerAuth } = require('../middleware/viewer-auth');

const PROXY_SECRET = process.env.PROXY_SECRET || 'fallback-proxy-secret';

// Blow up early in production if the proxy signing secret was never changed.
// Signed HLS proxy URLs are only meaningful if this value is unpredictable.
if (process.env.NODE_ENV === 'production' && PROXY_SECRET === 'fallback-proxy-secret') {
  throw new Error(
    '[stream] PROXY_SECRET is set to the insecure default. ' +
    'Set a strong PROXY_SECRET environment variable before running in production.'
  );
}

// ── HMAC signing helpers ───────────────────────────────────────────────────────

function signUrl(url) {
  return crypto.createHmac('sha256', PROXY_SECRET).update(url).digest('hex');
}

function verifyUrl(url, sig) {
  try {
    const expected = signUrl(url);
    if (sig.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

function buildProxyUrl(req, targetUrl) {
  const protocol = req.protocol;
  const host = req.get('host');
  return `${protocol}://${host}/api/proxy?url=${encodeURIComponent(targetUrl)}&sig=${signUrl(targetUrl)}`;
}

// ── M3U8 rewriter ─────────────────────────────────────────────────────────────

function rewriteM3u8(content, baseUrl, req) {
  const rewrite = (uri) => {
    let absolute;
    try { absolute = new URL(uri, baseUrl).toString(); } catch { absolute = uri; }
    return buildProxyUrl(req, absolute);
  };

  return content.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      return trimmed.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${rewrite(uri)}"`);
    }
    if (trimmed) return rewrite(trimmed);
    return line;
  }).join('\n');
}

// ── Upstream fetcher ───────────────────────────────────────────────────────────

function fetchUpstream(url, reqHeaders, maxRedirects = 8) {
  return new Promise((resolve, reject) => {
    if (maxRedirects < 0) return reject(new Error('Too many redirects'));

    const client = url.startsWith('https') ? https : http;
    const outHeaders = {
      'User-Agent': 'Mozilla/5.0 (compatible; IPTVPlayer/1.0)',
      Accept: '*/*',
      Connection: 'keep-alive',
    };
    if (reqHeaders && reqHeaders.range) outHeaders['Range'] = reqHeaders.range;

    const req = client.get(url, { headers: outHeaders, timeout: 20000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.destroy();
        let next;
        try { next = new URL(res.headers.location, url).toString(); } catch { next = res.headers.location; }
        fetchUpstream(next, reqHeaders, maxRedirects - 1).then(resolve).catch(reject);
        return;
      }
      resolve(res);
    });

    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Upstream timeout')); });
  });
}

// ── Shared send logic ──────────────────────────────────────────────────────────

async function sendProxied(targetUrl, req, res) {
  const upstream = await fetchUpstream(targetUrl, req.headers);
  const contentType = (upstream.headers['content-type'] || '').toLowerCase();
  const isM3u8 = contentType.includes('mpegurl') || targetUrl.includes('.m3u8');

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');

  if (isM3u8) {
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    let body = '';
    upstream.setEncoding('utf8');
    upstream.on('data', (chunk) => (body += chunk));
    upstream.on('end', () => res.send(rewriteM3u8(body, targetUrl, req)));
    upstream.on('error', (err) => { if (!res.headersSent) res.status(502).json({ error: err.message }); });
  } else {
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    if (upstream.headers['content-length']) res.setHeader('Content-Length', upstream.headers['content-length']);
    if (upstream.statusCode && upstream.statusCode !== 200) res.status(upstream.statusCode);
    upstream.pipe(res);
    upstream.on('error', () => { if (!res.destroyed) res.end(); });
  }
}

// ── Active viewer tracking ────────────────────────────────────────────────────
// In-memory map of channelId → active connection count for non-web players (VLC, etc.)
const activeStreams = new Map();

// In-memory map of channelId → Map(sessionId -> lastSeenTimestamp) for web players
const activeSessions = new Map();

// #11 — Stream type cache: channelId → { streamType, contentType, cachedAt }
// Avoids an extra upstream probe on every channel switch.
const streamTypeCache = new Map();
const STREAM_TYPE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

function getActiveViewerCount(channelId, excludeSessionId = null) {
  const id = Number(channelId);
  let webCount = 0;

  if (activeSessions.has(id)) {
    const sessions = activeSessions.get(id);
    const now = Date.now();
    const expiryTime = 15000; // 15 seconds expiry
    for (const [sessId, lastSeen] of sessions.entries()) {
      if (now - lastSeen > expiryTime) {
        sessions.delete(sessId);
      } else if (sessId !== excludeSessionId) {
        webCount++;
      }
    }
  }

  const externalCount = activeStreams.get(id) || 0;
  return webCount + externalCount;
}

// ── Stream router ─────────────────────────────────────────────────────────────
// Mounted at /api/stream — note: no /proxy route here to avoid :channelId clash

const streamRouter = express.Router();

/**
 * GET /api/stream/viewers?ids=1,2,3&excludeSessionId=abc
 * Returns active viewer counts for multiple channels in one request.
 * Browser-only (used by the web player's channel list) — gated.
 */
streamRouter.get('/viewers', requireViewerAuth, (req, res) => {
  const ids = String(req.query.ids || '')
    .split(',')
    .map((id) => Number(id.trim()))
    .filter((id) => Number.isInteger(id) && id > 0);
  const excludeSessionId = req.query.excludeSessionId || null;

  const counts = {};
  for (const id of ids) {
    counts[id] = getActiveViewerCount(id, excludeSessionId);
  }
  res.json({ counts });
});

/**
 * GET /api/stream/:channelId/type
 * Probes the upstream to detect whether the stream is HLS or MPEG-TS.
 * Connects to the upstream, reads only the response headers, then disconnects.
 * Returns { streamType: 'hls' | 'mpegts', contentType: string }
 */
streamRouter.get('/:channelId/type', requireViewerAuth, async (req, res) => {
  const channel = db.getChannel(req.params.channelId);
  if (!channel || !channel.enabled) {
    return res.status(404).json({ error: 'Channel not found or not available' });
  }

  const id = Number(req.params.channelId);

  // #11 — Return cached result if still fresh
  const cached = streamTypeCache.get(id);
  if (cached && (Date.now() - cached.cachedAt) < STREAM_TYPE_CACHE_TTL_MS) {
    return res.json({ streamType: cached.streamType, contentType: cached.contentType, cached: true });
  }

  try {
    const upstream = await fetchUpstream(channel.stream_url, {});
    const contentType = (upstream.headers['content-type'] || '').toLowerCase();
    upstream.destroy();

    const isHls =
      contentType.includes('mpegurl') ||
      contentType.includes('x-mpegurl') ||
      channel.stream_url.includes('.m3u8');

    const result = { streamType: isHls ? 'hls' : 'mpegts', contentType };
    streamTypeCache.set(id, { ...result, cachedAt: Date.now() });
    res.json(result);
  } catch {
    // If probe fails, default to mpegts (most common for Xtream Codes providers)
    const fallback = { streamType: 'mpegts', contentType: 'unknown' };
    streamTypeCache.set(id, { ...fallback, cachedAt: Date.now() });
    res.json(fallback);
  }
});

streamRouter.get('/:channelId/viewers', (req, res) => {
  const id = Number(req.params.channelId);
  const excludeSessionId = req.query.excludeSessionId || null;
  const count = getActiveViewerCount(id, excludeSessionId);
  res.json({ count });
});

streamRouter.post('/:channelId/heartbeat', (req, res) => {
  const channelId = Number(req.params.channelId);
  const { sessionId } = req.body;
  if (!sessionId) {
    return res.status(400).json({ error: 'Missing sessionId' });
  }

  if (!activeSessions.has(channelId)) {
    activeSessions.set(channelId, new Map());
  }
  activeSessions.get(channelId).set(sessionId, Date.now());
  res.json({ success: true, count: getActiveViewerCount(channelId, sessionId) });
});

streamRouter.delete('/:channelId/heartbeat', (req, res) => {
  const channelId = Number(req.params.channelId);
  const sessionId = req.body.sessionId || req.query.sessionId;
  if (sessionId && activeSessions.has(channelId)) {
    activeSessions.get(channelId).delete(sessionId);
  }
  res.json({ success: true });
});

streamRouter.get('/:channelId', async (req, res) => {
  const channel = db.getChannel(req.params.channelId);
  if (!channel || !channel.enabled) {
    return res.status(404).json({ error: 'Channel not found or not available' });
  }

  const id = Number(req.params.channelId);
  const sessionId = req.query.sessionId;

  // Only track in activeStreams if no sessionId is provided (i.e. external VLC player)
  if (!sessionId) {
    activeStreams.set(id, (activeStreams.get(id) || 0) + 1);
    res.on('close', () => {
      const n = (activeStreams.get(id) || 1) - 1;
      if (n <= 0) activeStreams.delete(id);
      else activeStreams.set(id, n);
    });
  }

  try {
    await sendProxied(channel.stream_url, req, res);
  } catch (err) {
    console.error(`Stream error [${req.params.channelId}]:`, err.message);
    if (!res.headersSent) res.status(502).json({ error: 'Failed to connect to stream' });
  }
});

// ── Proxy router ──────────────────────────────────────────────────────────────
// Mounted at /api/proxy — serves HLS segments/sub-playlists with HMAC verification

const proxyRouter = express.Router();

proxyRouter.get('/', async (req, res) => {
  const { url, sig } = req.query;
  if (!url || !sig) return res.status(400).json({ error: 'Missing url or sig' });

  const decodedUrl = decodeURIComponent(url);
  if (!verifyUrl(decodedUrl, sig)) return res.status(403).json({ error: 'Invalid signature' });

  try {
    await sendProxied(decodedUrl, req, res);
  } catch (err) {
    console.error('Proxy error:', err.message);
    if (!res.headersSent) res.status(502).json({ error: 'Failed to fetch proxied resource' });
  }
});

module.exports = { streamRouter, proxyRouter };
