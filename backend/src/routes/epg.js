'use strict';

const express = require('express');
const db = require('../db');

const router = express.Router();

/**
 * GET /api/epg/now
 * Returns a map of { [tvgId]: { current, next } } for all channels that have EPG data.
 * Used by the player to bulk-load "now playing" info for the channel list.
 */
router.get('/now', (_req, res) => {
  try {
    const map = db.getNowPlayingMap();
    res.json(map);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/epg/:channelId
 * Returns { current, next } programme for a specific channel (looked up by its DB id).
 * The channel's tvg_id is used to match against the XMLTV programme data.
 */
router.get('/:channelId', (req, res) => {
  const channel = db.getChannel(req.params.channelId);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  const tvgId = channel.tvg_id;
  if (!tvgId) return res.json({ current: null, next: null });

  try {
    const data = db.getProgrammesForChannel(tvgId);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
