'use strict';

const express = require('express');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { URL } = require('url');

const db = require('../db');

const PROXY_SECRET = process.env.PROXY_SECRET || 'fallback-proxy-secret';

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
// In-memory map of channelId → active connection count.
// Each GET /api/stream/:channelId connection increments on open and decrements
// on client disconnect, giving other clients a real-time viewer count.

const activeStreams = new Map();

// ── Stream router ─────────────────────────────────────────────────────────────
// Mounted at /api/stream — note: no /proxy route here to avoid :channelId clash

const streamRouter = express.Router();

/**
 * GET /api/stream/:channelId/type
 * Probes the upstream to detect whether the stream is HLS or MPEG-TS.
 * Connects to the upstream, reads only the response headers, then disconnects.
 * Returns { streamType: 'hls' | 'mpegts', contentType: string }
 */
streamRouter.get('/:channelId/type', async (req, res) => {
  const channel = db.getChannel(req.params.channelId);
  if (!channel || !channel.enabled) {
    return res.status(404).json({ error: 'Channel not found or not available' });
  }

  try {
    const upstream = await fetchUpstream(channel.stream_url, {});
    const contentType = (upstream.headers['content-type'] || '').toLowerCase();
    // Immediately abort — we only needed the headers
    upstream.destroy();

    const isHls =
      contentType.includes('mpegurl') ||
      contentType.includes('x-mpegurl') ||
      channel.stream_url.includes('.m3u8');

    res.json({ streamType: isHls ? 'hls' : 'mpegts', contentType });
  } catch {
    // If probe fails, default to mpegts (most common for Xtream Codes providers)
    res.json({ streamType: 'mpegts', contentType: 'unknown' });
  }
});

streamRouter.get('/:channelId/viewers', (req, res) => {
  const id = Number(req.params.channelId);
  const count = activeStreams.get(id) || 0;
  res.json({ count });
});

streamRouter.get('/:channelId', async (req, res) => {
  const channel = db.getChannel(req.params.channelId);
  if (!channel || !channel.enabled) {
    return res.status(404).json({ error: 'Channel not found or not available' });
  }

  const id = Number(req.params.channelId);
  activeStreams.set(id, (activeStreams.get(id) || 0) + 1);
  res.on('close', () => {
    const n = (activeStreams.get(id) || 1) - 1;
    if (n <= 0) activeStreams.delete(id);
    else activeStreams.set(id, n);
  });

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
