'use strict';

/**
 * Parse an M3U/M3U8 playlist file content into an array of channel objects.
 * Handles the extended M3U format (#EXTM3U / #EXTINF).
 *
 * @param {string} content - Raw M3U file content
 * @returns {Array<{tvgId, tvgName, name, logo, groupTitle, streamUrl}>}
 */
function parseM3u(content) {
  const channels = [];
  const lines = content.split(/\r?\n/).map((l) => l.trim());

  let pending = null;

  for (const line of lines) {
    if (!line || line === '#EXTM3U') continue;

    if (line.startsWith('#EXTINF:')) {
      pending = parseExtInf(line);
      continue;
    }

    // Any non-comment non-empty line after #EXTINF is the stream URL
    if (pending && !line.startsWith('#')) {
      pending.streamUrl = line;
      // Skip separator/header lines that aren't real streams
      if (pending.streamUrl) {
        channels.push(pending);
      }
      pending = null;
      continue;
    }

    // If we hit another directive without a URL, discard the pending entry
    if (line.startsWith('#')) {
      pending = null;
    }
  }

  return channels;
}

/**
 * Parse a single #EXTINF line into a channel metadata object.
 *
 * Example:
 *   #EXTINF:-1 tvg-ID="SVT1" tvg-name="SE: SVT 1 HD" tvg-logo="..." group-title="Sweden",SE: SVT 1 HD
 */
function parseExtInf(line) {
  const channel = {
    tvgId: '',
    tvgName: '',
    name: '',
    logo: '',
    groupTitle: '',
    streamUrl: '',
  };

  // Channel display name is everything after the last comma
  const commaIdx = line.lastIndexOf(',');
  if (commaIdx !== -1) {
    channel.name = line.substring(commaIdx + 1).trim();
  }

  // Extract known attributes using case-insensitive regex
  const attr = (pattern) => {
    const m = line.match(pattern);
    return m ? m[1] : '';
  };

  channel.tvgId = attr(/tvg-id="([^"]*)"/i);
  channel.tvgName = attr(/tvg-name="([^"]*)"/i);
  channel.logo = attr(/tvg-logo="([^"]*)"/i);
  channel.groupTitle = attr(/group-title="([^"]*)"/i);

  // Fall back to tvg-name if display name is empty
  if (!channel.name && channel.tvgName) {
    channel.name = channel.tvgName;
  }

  return channel;
}

module.exports = { parseM3u };
