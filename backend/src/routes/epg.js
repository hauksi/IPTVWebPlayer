'use strict';

const express = require('express');
const db = require('../db');
const { effectiveTvgId, computeOutputIds } = require('../epgIdMapper');
const { requireViewerAuth } = require('../middleware/viewer-auth');

const router = express.Router();

/**
 * GET /api/epg/now
 * Returns a map of { [tvgId]: { current, next } } for all channels that have EPG data.
 * Used by the player to bulk-load "now playing" info for the channel list.
 */
router.get('/now', requireViewerAuth, (_req, res) => {
  try {
    const map = db.getNowPlayingMap();
    res.json(map);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/epg/schedule?hours=4&dayOffset=0
 * Returns programmes for N hours starting from the chosen day offset.
 * dayOffset=0 (default) = today, +1 = tomorrow, -1 = yesterday.
 * hours capped at 24 per request.
 */
router.get('/schedule', requireViewerAuth, (req, res) => {
  const hours      = Math.min(Math.max(parseInt(req.query.hours) || 4, 1), 24); // #18 raised cap to 24
  const dayOffset  = Math.max(-7, Math.min(7, parseInt(req.query.dayOffset) || 0)); // #18
  const now        = new Date();

  // Shift base time by dayOffset days
  const baseTime   = new Date(now.getTime() + dayOffset * 24 * 3600 * 1000);

  // When viewing today include programmes already running (started up to 6h ago)
  const lookback   = dayOffset === 0 ? 6 : 0;
  const windowStart = new Date(baseTime.getTime() - lookback * 3600 * 1000).toISOString();
  const windowEnd   = new Date(baseTime.getTime() + hours  * 3600 * 1000).toISOString();

  try {
    const rows = db.getDb()
      .prepare(
        `SELECT channel_tvg_id, title, description, category, start_time, end_time
         FROM programmes
         WHERE end_time > ? AND start_time < ?
         ORDER BY channel_tvg_id, start_time`
      )
      .all(windowStart, windowEnd);

    const schedule = {};
    for (const row of rows) {
      if (!schedule[row.channel_tvg_id]) schedule[row.channel_tvg_id] = [];
      schedule[row.channel_tvg_id].push(row);
    }

    res.json({ from: windowStart, to: windowEnd, schedule });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/epg/xmltv
 * Returns a full XMLTV XML file containing all enabled channels and their stored
 * programme data. Useful for feeding into Plex, Emby, Jellyfin, etc.
 */
router.get('/xmltv', (_req, res) => {
  try {
    const channels = db.getChannels({ enabled: true }).filter((ch) => effectiveTvgId(ch));

    if (channels.length === 0) {
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      return res.send('<?xml version="1.0" encoding="UTF-8"?>\n<tv></tv>');
    }

    // Map each channel to its output id (deduped via synthetic dummy ids
    // when multiple channels share the same source EPG id — see epgIdMapper.js)
    const outputIds = computeOutputIds(channels);

    // Fetch all stored programmes keyed by the underlying source tvg_id
    const sourceIds     = [...new Set(channels.map((ch) => effectiveTvgId(ch)))];
    const placeholders = sourceIds.map(() => '?').join(',');
    const programmes  = db.getDb()
      .prepare(
        `SELECT channel_tvg_id, title, description, category, start_time, end_time
         FROM programmes
         WHERE channel_tvg_id IN (${placeholders})
         ORDER BY channel_tvg_id, start_time`
      )
      .all(...sourceIds);

    // Group stored programmes by their source tvg_id for quick lookup
    const programmesBySourceId = new Map();
    for (const p of programmes) {
      if (!programmesBySourceId.has(p.channel_tvg_id)) programmesBySourceId.set(p.channel_tvg_id, []);
      programmesBySourceId.get(p.channel_tvg_id).push(p);
    }

    const parts = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE tv SYSTEM "xmltv.dtd">',
      '<tv generator-info-name="IPTVWebPlayer">',
    ];

    // <channel> elements — one per output channel, using its (possibly dummy) output id
    for (const ch of channels) {
      const { outputId } = outputIds.get(ch.id);
      parts.push(`  <channel id="${x(outputId)}">`);
      parts.push(`    <display-name>${x(ch.name)}</display-name>`);
      if (ch.logo) parts.push(`    <icon src="${x(ch.logo)}" />`);
      parts.push('  </channel>');
    }

    // <programme> elements — emitted once per output channel that maps to
    // this source id, so shared/dummy ids each get their own full schedule
    for (const ch of channels) {
      const { sourceId, outputId } = outputIds.get(ch.id);
      const progs = programmesBySourceId.get(sourceId) || [];
      for (const prog of progs) {
        parts.push(
          `  <programme start="${xmltvTime(prog.start_time)}" stop="${xmltvTime(prog.end_time)}" channel="${x(outputId)}">`
        );
        parts.push(`    <title lang="en">${x(prog.title)}</title>`);
        if (prog.description) parts.push(`    <desc lang="en">${x(prog.description)}</desc>`);
        if (prog.category)    parts.push(`    <category lang="en">${x(prog.category)}</category>`);
        parts.push('  </programme>');
      }
    }

    parts.push('</tv>');

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="epg.xml"');
    res.send(parts.join('\n'));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Convert an ISO-8601 UTC string to XMLTV timestamp format: YYYYMMDDHHmmss +0000 */
function xmltvTime(isoStr) {
  const d  = new Date(isoStr);
  const p  = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
         `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`;
}

/** XML-escape a string */
function x(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * GET /api/epg/:channelId
 * Returns { current, next } programme for a specific channel (looked up by its DB id).
 * The channel's tvg_id is used to match against the XMLTV programme data.
 */
router.get('/:channelId', requireViewerAuth, (req, res) => {
  const channel = db.getChannel(req.params.channelId);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  const tvgId = channel.tvg_id_override || channel.tvg_id;
  if (!tvgId) return res.json({ current: null, next: null });

  try {
    const data = db.getProgrammesForChannel(req.params.channelId);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
