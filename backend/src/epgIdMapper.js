'use strict';

/**
 * Computes the "effective" tvg-id used to pull EPG programme data for a
 * channel: a manual override if set, otherwise the value from the M3U feed.
 */
function effectiveTvgId(channel) {
  return (channel.tvg_id_override && channel.tvg_id_override.trim())
    ? channel.tvg_id_override.trim()
    : (channel.tvg_id || '');
}

/**
 * Given a list of channels, returns a Map of channel.id -> output tvg-id to
 * use in exported guide data (XMLTV <channel>/<programme channel=...>, and
 * the M3U tvg-id attribute).
 *
 * Multiple channels can intentionally share the same source EPG id (e.g.
 * two regional feeds both mapped to the same upstream "ESPN" guide) so that
 * they get overlapping programme schedules. But guide consumers like Plex
 * key their guide state on tvg-id, so if two *distinct* output channels
 * both advertise the same id, Plex collapses them into one guide entry.
 *
 * To avoid that, any source id shared by more than one enabled channel gets
 * a synthetic "dummy" id per channel: `${sourceId}__ch${channel.id}`. The
 * channel's own DB id is immutable and stable across restarts/re-syncs, so
 * the same channel always gets the same dummy id — Plex's guide mapping
 * for that channel doesn't get invalidated by re-scans.
 *
 * Channels whose source id is unique among the given list are left as-is,
 * so the common case (no sharing) has zero behavioural change.
 */
function computeOutputIds(channels) {
  const bySourceId = new Map();
  for (const ch of channels) {
    const sourceId = effectiveTvgId(ch);
    if (!sourceId) continue;
    if (!bySourceId.has(sourceId)) bySourceId.set(sourceId, []);
    bySourceId.get(sourceId).push(ch);
  }

  const outputIds = new Map();
  for (const [sourceId, group] of bySourceId) {
    if (group.length === 1) {
      outputIds.set(group[0].id, { sourceId, outputId: sourceId, isDummy: false });
    } else {
      for (const ch of group) {
        outputIds.set(ch.id, { sourceId, outputId: `${sourceId}__ch${ch.id}`, isDummy: true });
      }
    }
  }
  return outputIds;
}

module.exports = { effectiveTvgId, computeOutputIds };
