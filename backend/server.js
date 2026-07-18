'use strict';

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const compression = require('compression');
const path = require('path');

const { initDb } = require('./src/db');
const scheduler    = require('./src/scheduler');
const m3uScheduler = require('./src/m3uScheduler'); // #16
const adminRoutes = require('./src/routes/admin');
const channelsRoutes = require('./src/routes/channels');
const { streamRouter, proxyRouter } = require('./src/routes/stream');
const epgRoutes = require('./src/routes/epg');
const hdhrRoutes = require('./src/routes/hdhr');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ─────────────────────────────────────────────────────────────────
app.use(cors());
app.use(compression()); // #19 gzip/deflate compression
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev', {
  skip: () => process.env.NODE_ENV === 'test',
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ── Static files (frontend) ────────────────────────────────────────────────────
const FRONTEND_DIR = path.join(__dirname, '../frontend');
app.use(express.static(FRONTEND_DIR));

// ── API Routes ─────────────────────────────────────────────────────────────────
app.use('/api/admin', adminRoutes);
app.use('/api/channels', channelsRoutes);

app.use('/api/stream', streamRouter);
app.use('/api/proxy', proxyRouter);
app.use('/api/epg', epgRoutes);

// ── HDHomeRun emulation ────────────────────────────────────────────────────────
app.use('/', hdhrRoutes);

// ── M3U / XMLTV export shortcuts ───────────────────────────────────────────────
app.get('/m3u', (req, res) => res.redirect(301, '/api/channels/m3u'));
app.get('/playlist.m3u', (req, res) => res.redirect(301, '/api/channels/m3u'));
app.get('/xmltv.xml', (_req, res) => res.redirect(301, '/api/epg/xmltv'));
app.get('/epg.xml',   (_req, res) => res.redirect(301, '/api/epg/xmltv'));

// ── Health check #22 ──────────────────────────────────────────────────────────
const _startTime = Date.now();
app.get('/healthz', (_req, res) => {
  res.json({ status: 'ok', uptime: Math.floor((Date.now() - _startTime) / 1000) });
});

// ── Catch-all: serve the SPA ───────────────────────────────────────────────────
app.get('*', (req, res) => {
  if (req.path.startsWith('/admin')) {
    return res.sendFile(path.join(FRONTEND_DIR, 'admin.html'));
  }
  if (req.path.startsWith('/guide')) {
    return res.sendFile(path.join(FRONTEND_DIR, 'guide.html'));
  }
  if (req.path.startsWith('/user-login')) {
    return res.sendFile(path.join(FRONTEND_DIR, 'user-login.html'));
  }
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

// ── Export app for testing ─────────────────────────────────────────────────────
module.exports = app;

// ── Start (only when run directly, not when required by tests) ─────────────────
if (require.main === module) {
  initDb();
  scheduler.start();
  m3uScheduler.start(); // #16

  app.listen(PORT, () => {
    console.log(`\nIPTV Web Player running on http://localhost:${PORT}`);
    console.log(`Player:      http://localhost:${PORT}/`);
    console.log(`Admin panel: http://localhost:${PORT}/admin\n`);
  });
}
