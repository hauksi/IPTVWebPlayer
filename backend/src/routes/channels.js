'use strict';

const express = require('express');
const db = require('../db');

const router = express.Router();

// List all enabled channels, optionally filtered by group or search
router.get('/', (_req, res) => {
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

// List distinct groups of enabled channels
router.get('/groups', (_req, res) => {
  const groups = db.getGroups(null);
  // Filter to only groups that have at least one enabled channel
  const enabledChannels = db.getChannels({ enabled: true });
  const enabledGroups = [...new Set(enabledChannels.map((c) => c.group_title).filter(Boolean))].sort();
  res.json(enabledGroups);
});

module.exports = router;
