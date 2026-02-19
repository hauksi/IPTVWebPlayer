'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const zlib = require('zlib');

const { requireAuth, signToken } = require('../middleware/auth');
const db = require('../db');
const { parseM3u } = require('../m3uParser');
const { parseXmltv } = require('../xmltvParser');

const router = express.Router();

// Configure multer for M3U file uploads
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

// ── Auth ───────────────────────────────────────────────────────────────────────

router.post('/login', async (req, res) => {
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
  res.json({ token, username: admin.username });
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
    const { programmes } = parseXmltv(content);
    db.replaceProgrammes(source.id, programmes);
    db.updateEpgSourceSynced(source.id, programmes.length);
    res.json({ message: `Synced ${programmes.length} programmes`, count: programmes.length });
  } catch (err) {
    console.error('EPG sync error:', err.message);
    res.status(500).json({ error: `Failed to sync EPG: ${err.message}` });
  }
});

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * Fetch a URL and return its body as a UTF-8 string.
 * Handles: gzip/deflate/br compression, HTTP redirects, non-standard ports.
 */
function fetchText(url, maxRedirects = 8) {
  return new Promise((resolve, reject) => {
    if (maxRedirects < 0) return reject(new Error('Too many redirects'));

    const client = url.startsWith('https') ? https : http;
    const req = client.get(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; IPTVPlayer/1.0)',
          Accept: '*/*',
          // Tell the server we can handle compressed responses
          'Accept-Encoding': 'gzip, deflate',
        },
        timeout: 60000,
      },
      (res) => {
        // Follow redirects
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.destroy();
          let redirectUrl;
          try { redirectUrl = new URL(res.headers.location, url).toString(); }
          catch { redirectUrl = res.headers.location; }
          fetchText(redirectUrl, maxRedirects - 1).then(resolve).catch(reject);
          return;
        }

        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.destroy();
          return reject(new Error(`HTTP ${res.statusCode} from ${url}`));
        }

        // Decompress if the server sent a compressed body
        const encoding = (res.headers['content-encoding'] || '').toLowerCase();
        let stream;
        if (encoding === 'gzip') {
          stream = res.pipe(zlib.createGunzip());
        } else if (encoding === 'deflate') {
          stream = res.pipe(zlib.createInflate());
        } else {
          stream = res;
        }

        const chunks = [];
        stream.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        stream.on('error', reject);
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out after 60s'));
    });
  });
}

module.exports = router;
