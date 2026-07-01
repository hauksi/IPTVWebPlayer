'use strict';

const { XMLParser } = require('fast-xml-parser');

// ── Configuration ──────────────────────────────────────────────────────────────
// Maximum number of lines allowed in an XMLTV file before rejecting it.
// Prevents memory exhaustion and parser timeouts on large EPG files.
// Override with the XMLTV_MAX_LINES environment variable.
const MAX_LINES = (() => {
  const raw = process.env.XMLTV_MAX_LINES;
  if (raw) {
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 1) {
      throw new Error('XMLTV_MAX_LINES must be a positive integer');
    }
    return n;
  }
  return 50000; // sensible default: covers most real-world EPG files
})();

// ── Parser config ──────────────────────────────────────────────────────────────
// Always treat these tags as arrays even when there's only one element
const ALWAYS_ARRAY = new Set([
  'channel', 'programme', 'display-name', 'title', 'desc', 'category', 'icon',
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  isArray: (name) => ALWAYS_ARRAY.has(name),
  parseAttributeValue: false,
  trimValues: true,
  // fast-xml-parser v4.5+ uses processEntities.maxTotalExpansions (default: 1000).
  // Real-world EPG/XMLTV files routinely exceed 1000 entity references in programme
  // descriptions (e.g. &amp;, &lt;, &gt;), so we raise the limit significantly.
  processEntities: { maxTotalExpansions: 100000 },
});

/**
 * Parse XMLTV content string into { channels, programmes }.
 *
 * channels  → [{ id, displayName, icon }]
 * programmes → [{ channelId, title, description, category, startTime, endTime }]
 *             where *Time values are ISO-8601 strings (UTC)
 *
 * Only programmes that end in the future (relative to `windowStart`) are returned.
 * Only programmes that start before `windowEnd` are returned.
 */
function parseXmltv(content, windowStart = null, windowEnd = null) {
  // ── Enforce maximum line count ──────────────────────────────────────────────
  // This prevents memory exhaustion and parser hangs on very large XMLTV files.
  // Uses indexOf in a loop — avoids allocating a full array, and indexOf is
  // implemented in V8 C++ for fast scanning of large strings.
  const maxLines = MAX_LINES;
  let lineCount = 0;
  let idx = -1;
  while ((idx = content.indexOf('\n', idx + 1)) !== -1) {
    lineCount++;
    if (lineCount > maxLines) {
      throw new Error(
        `XMLTV file is too large: ${lineCount.toLocaleString()} lines (max ${maxLines.toLocaleString()}). ` +
        `Reduce the EPG data or increase the limit by setting XMLTV_MAX_LINES.`
      );
    }
  }
  if (content.length > 0 && content.charCodeAt(content.length - 1) !== 10) {
    lineCount++; // count the last line if it doesn't end with '\n'
  }

  const now = new Date();
  const from = windowStart ?? new Date(now.getTime() - 24 * 60 * 60 * 1000); // -24h
  const to   = windowEnd   ?? new Date(now.getTime() + 7  * 24 * 60 * 60 * 1000); // +7d

  let parsed;
  try {
    parsed = parser.parse(content);
  } catch (err) {
    console.error('[XMLTV Parser] Parse error:', err.message);
    throw new Error('Failed to parse XMLTV XML: ' + err.message);
  }

  const tv = parsed.tv || {};

  // ── Channels ────────────────────────────────────────────────────────────────
  const channels = (tv.channel || []).map((ch) => {
    const nameEntry = (ch['display-name'] || [])[0] || {};
    const iconEntry = (ch.icon || [])[0] || {};
    return {
      id:          ch['@_id'] || '',
      displayName: typeof nameEntry === 'string' ? nameEntry : (nameEntry['#text'] || ''),
      icon:        iconEntry['@_src'] || '',
    };
  }).filter((c) => c.id);

  // ── Programmes ──────────────────────────────────────────────────────────────
  const programmes = [];
  for (const prog of tv.programme || []) {
    const start = parseXmltvTime(prog['@_start']);
    const end   = parseXmltvTime(prog['@_stop']);

    if (!start || !end) continue;

    const startDate = new Date(start);
    const endDate   = new Date(end);

    // Skip programmes outside our window
    if (endDate <= from || startDate >= to) continue;

    const titleEntry    = (prog.title    || [])[0] || {};
    const descEntry     = (prog.desc     || [])[0] || {};
    const categoryEntry = (prog.category || [])[0] || {};

    programmes.push({
      channelId:   prog['@_channel'] || '',
      title:       textOf(titleEntry),
      description: textOf(descEntry),
      category:    textOf(categoryEntry),
      startTime:   start,
      endTime:     end,
    });
  }

  return { channels, programmes };
}

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * Extract text content from a fast-xml-parser text node.
 * The node may be a plain string or an object with a '#text' key.
 */
function textOf(node) {
  if (!node) return '';
  if (typeof node === 'string') return node.trim();
  if (typeof node === 'number') return String(node);
  return String(node['#text'] || '').trim();
}

/**
 * Parse an XMLTV timestamp into an ISO-8601 string.
 * Formats supported:
 *   20260219083000 +0100   (with timezone offset)
 *   20260219083000         (assumed UTC)
 */
function parseXmltvTime(str) {
  if (!str) return null;
  const s = String(str).trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{2}:?\d{2})?$/);
  if (!m) return null;

  const [, yr, mo, dy, hr, mn, sc, rawTz] = m;
  let tz = '+00:00';
  if (rawTz) {
    // Normalise "+0100" → "+01:00"
    tz = rawTz.replace(/([+-])(\d{2}):?(\d{2})/, '$1$2:$3');
  }

  try {
    return new Date(`${yr}-${mo}-${dy}T${hr}:${mn}:${sc}${tz}`).toISOString();
  } catch {
    return null;
  }
}

module.exports = { parseXmltv };
