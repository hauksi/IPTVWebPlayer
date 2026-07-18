'use strict';

const express = require('express');
const db = require('../db');
const { effectiveTvgId, computeOutputIds } = require('../epgIdMapper');
const { requireViewerAuth } = require('../middleware/viewer-auth');

const router = express.Router();

// List all enabled channels, optionally filtered by group or search
router.get('/', requireViewerAuth, (_req, res) => {
  const channels = db.getChannels({ enabled: true });

  // Strip internal stream_url from the public response
  const safe = channels.map(({ id, name, logo, group_title, tvg_id, tvg_name }) => ({
    id,
    name,
    logo,
    group: group_title,
    tvgId: tvg_id,
    tvgName: tvg_name,
  }));

  res.json(safe);
});

// Export enabled channels as an M3U playlist
router.get('/m3u', (req, res) => {
  const channels = db.getChannels({ enabled: true });
  const baseUrl = `${req.protocol}://${req.get('host')}`;

  // Use the same effective-id + dummy-id logic as the XMLTV export so the
  // M3U tvg-id always matches what /api/epg/xmltv advertises for the same
  // channel (previously this used the raw tvg_id, ignoring overrides).
  const outputIds = computeOutputIds(channels.filter((ch) => effectiveTvgId(ch)));

  let m3u = '#EXTM3U\n';
  for (const ch of channels) {
    const mapped  = outputIds.get(ch.id);
    const tvgId   = (mapped ? mapped.outputId : '').replace(/"/g, '');
    const tvgName = (ch.tvg_name    || ch.name).replace(/"/g, '');
    const logo    = (ch.logo        || '').replace(/"/g, '');
    const group   = (ch.group_title || '').replace(/"/g, '');
    m3u += `#EXTINF:-1 tvg-id="${tvgId}" tvg-name="${tvgName}" tvg-logo="${logo}" group-title="${group}",${ch.name}\n`;
    m3u += `${baseUrl}/api/stream/${ch.id}\n`;
  }

  res.setHeader('Content-Type', 'application/x-mpegURL; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="playlist.m3u"');
  res.send(m3u);
});

// List distinct groups of enabled channels
router.get('/groups', requireViewerAuth, (_req, res) => {
  const groups = db.getGroups(null);
  // Filter to only groups that have at least one enabled channel
  const enabledChannels = db.getChannels({ enabled: true });
  const enabledGroups = [...new Set(enabledChannels.map((c) => c.group_title).filter(Boolean))].sort();
  res.json(enabledGroups);
});

module.exports = router;
