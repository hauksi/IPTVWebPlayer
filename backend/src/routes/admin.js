'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const rateLimit = require('express-rate-limit');

const { requireAuth, signToken } = require('../middleware/auth');
const { requireUserAuth, signUserToken } = require('../middleware/user-auth');
const db = require('../db');
const { parseM3u } = require('../m3uParser');
const { parseXmltv } = require('../xmltvParser');
const { fetchText } = require('../utils/fetch');
const scheduler    = require('../scheduler');
const m3uScheduler = require('../m3uScheduler'); // #16

const router = express.Router();

// ── Rate limiter: max 10 login attempts per 15 minutes per IP ──────────────────
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' },
});

// ── Rate limiter: max 50 user creation attempts per 15 minutes per IP ──────────────────
const userCreateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many user creation attempts. Please try again later.' },
});

const UPLOAD_DIR = path.join(__dirname, '../../../uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.m3u' || ext === '.m3u8' || file.mimetype === 'application/octet-stream' || file.mimetype === 'audio/mpegurl' || file.mimetype === 'application/vnd.apple.mpegurl' || file.mimetype === 'text/plain') {
      cb(null, true);
    } else {
      cb(new Error('Only M3U/M3U8 files are allowed'));
    }
  },
});

// ── Auth ───────────────────────────────────────────────────────────────────────────────

router.post('/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }

  const admin = db.getAdminByUsername(username);
  if (!admin) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const valid = await bcrypt.compare(password, admin.password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = signToken({ id: admin.id, username: admin.username });
  res.json({ token, username: admin.username, isAdmin: true });
});

// User login endpoint
router.post('/user/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }

  const user = db.getUserByUsername(username);
  if (!user) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = signUserToken({ id: user.id, username: user.username });
  res.json({ token, username: user.username, isAdmin: false });
});

router.put('/password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'currentPassword and newPassword required' });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  const admin = db.getAdminByUsername(req.admin.username);
  const valid = await bcrypt.compare(currentPassword, admin.password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }

  const hash = await bcrypt.hash(newPassword, 10);
  db.updateAdminPassword(admin.id, hash);
  res.json({ message: 'Password updated successfully' });
});

// ── User management ────────────────────────────────────────────────────────────────

router.get('/users', requireAuth, (_req, res) => {
  res.json(db.getAllUsers());
});

router.post('/users', requireAuth, userCreateLimiter, async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }

  // Check if user already exists
  const existingUser = db.getUserByUsername(username);
  if (existingUser) {
    return res.status(400).json({ error: 'Username already exists' });
  }

  const hash = await bcrypt.hash(password, 10);
  const userId = db.createUser(username, hash);
  
  res.status(201).json({ id: userId, username: username });
});

router.delete('/users/:id', requireAuth, (req, res) => {
  const userId = req.params.id;
  const user = db.getUserById(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  db.deleteUser(userId);
  res.json({ message: 'User deleted' });
});

// Admin sets/resets a user's password directly (no current-password needed —
// this is an admin action, not the user changing their own password).
router.put('/users/:id/password', requireAuth, async (req, res) => {
  const userId = req.params.id;
  const user = db.getUserById(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const { password } = req.body;
  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }

  const hash = await bcrypt.hash(password, 10);
  db.updateUserPassword(userId, hash);
  res.json({ message: 'Password updated' });
});

// ── Sources ────────────────────────────────────────────────────────────────────

router.get('/sources', requireAuth, (_req, res) => {
  res.json(db.getSources());
});

// Add a URL-based source
router.post('/sources/url', requireAuth, async (req, res) => {
  const { name, url } = req.body;
  if (!name || !url) {
    return res.status(400).json({ error: 'name and url are required' });
  }

  try {
    new URL(url); // validate URL format
  } catch {
    return res.status(400).json({ error: 'Invalid URL format' });
  }

  const id = db.createSource(name, 'url', url, null);
  res.status(201).json(db.getSource(id));
});

// Add a file-based source
router.post('/sources/file', requireAuth, upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'M3U file is required' });
  }

  const name = req.body.name || req.file.originalname;
  const id = db.createSource(name, 'file', null, req.file.path);
  res.status(201).json(db.getSource(id));
});

router.delete('/sources/:id', requireAuth, (req, res) => {
  const source = db.getSource(req.params.id);
  if (!source) {
    return res.status(404).json({ error: 'Source not found' });
  }

  // Remove uploaded file if it exists
  if (source.type === 'file' && source.filename && fs.existsSync(source.filename)) {
    fs.unlinkSync(source.filename);
  }

  db.deleteSource(req.params.id);
  res.json({ message: 'Source deleted' });
});

// Sync/parse a source - fetch the M3U and import channels
router.post('/sources/:id/sync', requireAuth, async (req, res) => {
  const source = db.getSource(req.params.id);
  if (!source) {
    return res.status(404).json({ error: 'Source not found' });
  }

  try {
    let content;

    if (source.type === 'url') {
      content = await fetchText(source.url);
    } else {
      if (!fs.existsSync(source.filename)) {
        return res.status(400).json({ error: 'Uploaded file no longer exists' });
      }
      content = fs.readFileSync(source.filename, 'utf8');
    }

    const channels = parseM3u(content);
    let imported = 0;

    for (const ch of channels) {
      if (ch.streamUrl) {
        db.upsertChannel(source.id, ch);
        imported++;
      }
    }

    db.updateSourceSynced(source.id, imported);
    res.json({ message: `Synced ${imported} channels`, count: imported });
  } catch (err) {
    console.error('Sync error:', err.message);
    res.status(500).json({ error: `Failed to sync: ${err.message}` });
  }
});

// ── Channels (admin view) ──────────────────────────────────────────────────────

router.get('/channels', requireAuth, (req, res) => {
  const filters = {};
  if (req.query.sourceId) filters.sourceId = req.query.sourceId;
  if (req.query.group) filters.group = req.query.group;
  if (req.query.search) filters.search = req.query.search;
  if (req.query.enabled !== undefined) filters.enabled = req.query.enabled === 'true';
  res.json(db.getChannels(filters));
});

router.get('/channels/groups', requireAuth, (req, res) => {
  res.json(db.getGroups(req.query.sourceId || null));
});

// Toggle a single channel
router.put('/channels/:id/enabled', requireAuth, (req, res) => {
  const channel = db.getChannel(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  const enabled = req.body.enabled !== undefined ? !!req.body.enabled : !channel.enabled;
  db.setChannelEnabled(req.params.id, enabled);
  res.json({ id: channel.id, enabled });
});

// #6 — Set/clear tvg-id override for a channel
router.put('/channels/:id/tvg-id-override', requireAuth, (req, res) => {
  const channel = db.getChannel(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  const override = typeof req.body.tvgIdOverride === 'string' ? req.body.tvgIdOverride.trim() : '';
  db.setChannelTvgIdOverride(req.params.id, override);
  res.json({ id: channel.id, tvgIdOverride: override });
});

// Bulk toggle by group
router.put('/channels/bulk/group', requireAuth, (req, res) => {
  const { sourceId, group, enabled } = req.body;
  if (!sourceId || !group || enabled === undefined) {
    return res.status(400).json({ error: 'sourceId, group and enabled are required' });
  }
  db.setChannelsEnabledByGroup(sourceId, group, enabled);
  res.json({ message: 'Group updated' });
});

// Bulk toggle all channels in a source
router.put('/channels/bulk/all', requireAuth, (req, res) => {
  const { sourceId, enabled } = req.body;
  if (!sourceId || enabled === undefined) {
    return res.status(400).json({ error: 'sourceId and enabled are required' });
  }
  db.setAllChannelsEnabled(sourceId, enabled);
  res.json({ message: 'All channels updated' });
});

// ── EPG Sources ────────────────────────────────────────────────────────────────

router.get('/epg/sources', requireAuth, (_req, res) => {
  res.json(db.getEpgSources());
});

router.post('/epg/sources', requireAuth, async (req, res) => {
  const { name, url } = req.body;
  if (!name || !url) return res.status(400).json({ error: 'name and url are required' });
  try { new URL(url); } catch { return res.status(400).json({ error: 'Invalid URL format' }); }

  const id = db.createEpgSource(name, url);
  res.status(201).json(db.getEpgSource(id));
});

router.delete('/epg/sources/:id', requireAuth, (req, res) => {
  const source = db.getEpgSource(req.params.id);
  if (!source) return res.status(404).json({ error: 'EPG source not found' });
  db.deleteEpgSource(req.params.id);
  res.json({ message: 'EPG source deleted' });
});

router.post('/epg/sources/:id/sync', requireAuth, async (req, res) => {
  const source = db.getEpgSource(req.params.id);
  if (!source) return res.status(404).json({ error: 'EPG source not found' });

  try {
    const content = await fetchText(source.url);
    const { channels, programmes } = parseXmltv(content);
    db.replaceProgrammes(source.id, programmes);
    db.replaceEpgChannels(source.id, channels);
    db.updateEpgSourceSynced(source.id, programmes.length);
    console.log(`[EPG Sync] ✓ \"${source.name}\" — ${programmes.length} programmes, ${channels.length} channels synced`);
    res.json({ message: `Synced ${programmes.length} programmes`, count: programmes.length, channelCount: channels.length });
  } catch (err) {
    console.error(`[EPG Sync] ✗ \"${source.name}\" — ${err.message}`);
    res.status(500).json({ error: `Failed to sync EPG: ${err.message}` });
  }
});

// GET /api/admin/epg/channels?search=  — searchable list of known EPG ids
// from synced feeds, used to power the manual channel-mapping picker.
router.get('/epg/channels', requireAuth, (req, res) => {
  res.json(db.getEpgChannels(req.query.search || ''));
});

// ── EPG auto-sync info & manual sync-all ──────────────────────────────────────

router.get('/epg/auto-sync', requireAuth, (_req, res) => {
  res.json(scheduler.getInfo());
});

router.post('/epg/sources/sync-all', requireAuth, async (_req, res) => {
  // Kick off the sync in the background — don't await so the HTTP response is immediate
  scheduler.syncAll().catch((err) => console.error('[sync-all]', err.message));
  res.json({ message: 'Sync started for all EPG sources' });
});

// ── M3U auto-sync info & manual sync-all (#16) ────────────────────────────────

router.get('/sources/auto-sync', requireAuth, (_req, res) => {
  res.json(m3uScheduler.getInfo());
});

router.post('/sources/sync-all', requireAuth, async (_req, res) => {
  m3uScheduler.syncAll().catch((err) => console.error('[m3u-sync-all]', err.message));
  res.json({ message: 'M3U auto-sync started for all URL sources' });
});

module.exports = router;