'use strict';

const https = require('https');
const http  = require('http');
const zlib  = require('zlib');

/**
 * Fetch a URL and return its body as a UTF-8 string.
 * Handles: gzip/deflate compression, HTTP redirects, non-standard ports.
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
        stream.on('end',  () => resolve(Buffer.concat(chunks).toString('utf8')));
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

module.exports = { fetchText };
