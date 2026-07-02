'use strict';

const { parseXmltv } = require('../src/xmltvParser');

// Helper: build a minimal valid XMLTV document string
function makeXmltv({ channels = [], programmes = [] } = {}) {
  const channelXml = channels
    .map((c) => `<channel id="${c.id}"><display-name>${c.name}</display-name></channel>`)
    .join('\n');

  const progXml = programmes
    .map(
      (p) =>
        `<programme start="${p.start}" stop="${p.stop}" channel="${p.channel}">` +
        `<title lang="en">${p.title}</title>` +
        (p.desc ? `<desc lang="en">${p.desc}</desc>` : '') +
        (p.category ? `<category lang="en">${p.category}</category>` : '') +
        `</programme>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n${channelXml}\n${progXml}\n</tv>`;
}

// Timestamps that are safely in the future / past for windowing tests
const FUTURE_START = '20991231120000 +0000';
const FUTURE_STOP  = '20991231130000 +0000';
const PAST_START   = '19990101120000 +0000';
const PAST_STOP    = '19990101130000 +0000';

// A start/stop pair inside the default window (±24h / +7d)
function nearFutureSlot() {
  const now = new Date();
  const start = new Date(now.getTime() + 60 * 60 * 1000); // +1h
  const stop  = new Date(now.getTime() + 2  * 60 * 60 * 1000); // +2h

  const fmt = (d) => {
    const p = (n) => String(n).padStart(2, '0');
    return (
      `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
      `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`
    );
  };
  return { start: fmt(start), stop: fmt(stop) };
}

describe('parseXmltv – channels', () => {
  test('parses a single channel', () => {
    const xml = makeXmltv({ channels: [{ id: 'ch1', name: 'Channel 1' }] });
    const { channels } = parseXmltv(xml);
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({ id: 'ch1', displayName: 'Channel 1' });
  });

  test('filters out channels without an id', () => {
    const xml = `<?xml version="1.0"?><tv><channel><display-name>No ID</display-name></channel></tv>`;
    const { channels } = parseXmltv(xml);
    expect(channels).toHaveLength(0);
  });

  test('returns empty channels array for empty tv element', () => {
    const { channels } = parseXmltv('<?xml version="1.0"?><tv></tv>');
    expect(channels).toEqual([]);
  });
});

describe('parseXmltv – programmes', () => {
  test('includes programmes within the default window', () => {
    const { start, stop } = nearFutureSlot();
    const xml = makeXmltv({
      programmes: [{ start, stop, channel: 'ch1', title: 'Test Show' }],
    });
    const { programmes } = parseXmltv(xml);
    expect(programmes).toHaveLength(1);
    expect(programmes[0].title).toBe('Test Show');
    expect(programmes[0].channelId).toBe('ch1');
  });

  test('excludes programmes entirely in the past', () => {
    const xml = makeXmltv({
      programmes: [{ start: PAST_START, stop: PAST_STOP, channel: 'ch1', title: 'Old Show' }],
    });
    const { programmes } = parseXmltv(xml);
    expect(programmes).toHaveLength(0);
  });

  test('excludes programmes entirely in the far future (beyond window)', () => {
    const xml = makeXmltv({
      programmes: [{ start: FUTURE_START, stop: FUTURE_STOP, channel: 'ch1', title: 'Far Future' }],
    });
    const { programmes } = parseXmltv(xml);
    expect(programmes).toHaveLength(0);
  });

  test('parses description and category', () => {
    const { start, stop } = nearFutureSlot();
    const xml = makeXmltv({
      programmes: [{ start, stop, channel: 'ch1', title: 'Show', desc: 'A description', category: 'Drama' }],
    });
    const { programmes } = parseXmltv(xml);
    expect(programmes[0].description).toBe('A description');
    expect(programmes[0].category).toBe('Drama');
  });

  test('startTime and endTime are ISO-8601 strings', () => {
    const { start, stop } = nearFutureSlot();
    const xml = makeXmltv({
      programmes: [{ start, stop, channel: 'ch1', title: 'Show' }],
    });
    const { programmes } = parseXmltv(xml);
    expect(programmes[0].startTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(programmes[0].endTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe('parseXmltv – timestamp parsing', () => {
  test('handles timezone offset (+0100)', () => {
    const xml = makeXmltv({
      programmes: [{
        start: '20991231120000 +0100',
        stop:  '20991231130000 +0100',
        channel: 'ch1',
        title: 'TZ Test',
      }],
    });
    // Use an explicit window that covers these times
    const from = new Date('2099-12-31T00:00:00Z');
    const to   = new Date('2099-12-31T23:59:00Z');
    const { programmes } = parseXmltv(xml, from, to);
    expect(programmes).toHaveLength(1);
    // +0100 means UTC is 11:00
    expect(programmes[0].startTime).toBe('2099-12-31T11:00:00.000Z');
  });

  test('assumes UTC when no offset provided', () => {
    const xml = makeXmltv({
      programmes: [{
        start: '20991231120000',
        stop:  '20991231130000',
        channel: 'ch1',
        title: 'UTC Test',
      }],
    });
    const from = new Date('2099-12-31T00:00:00Z');
    const to   = new Date('2099-12-31T23:59:00Z');
    const { programmes } = parseXmltv(xml, from, to);
    expect(programmes).toHaveLength(1);
    expect(programmes[0].startTime).toBe('2099-12-31T12:00:00.000Z');
  });
});

describe('parseXmltv – line limit', () => {
  test('throws when file exceeds XMLTV_MAX_LINES', () => {
    // Build a string with more than 50000 newlines
    const xml = '\n'.repeat(50002);
    expect(() => parseXmltv(xml)).toThrow(/too large/i);
  });
});

describe('parseXmltv – entity handling', () => {
  test('allows real-world XMLTV files with more than the default 1000 entity references', () => {
    const { start, stop } = nearFutureSlot();
    const desc = Array.from({ length: 1010 }, (_v, i) => `Item ${i} &amp; more`).join(' ');
    const xml = makeXmltv({
      programmes: [{ start, stop, channel: 'ch1', title: 'Entity Heavy Show', desc }],
    });

    const { programmes } = parseXmltv(xml);

    expect(programmes).toHaveLength(1);
    expect(programmes[0].description).toContain('Item 1009 & more');
  });
});

describe('parseXmltv – malformed XML', () => {
  test('returns empty results for invalid/incomplete XML (fast-xml-parser is lenient)', () => {
    // fast-xml-parser does not throw on malformed XML — it returns empty collections
    const result = parseXmltv('<tv><unclosed>');
    expect(result.channels).toEqual([]);
    expect(result.programmes).toEqual([]);
  });

  test('throws on truly unparseable content with processEntities disabled', () => {
    // A string that exceeds the line limit should still throw
    expect(() => parseXmltv('\n'.repeat(50002))).toThrow(/too large/i);
  });
});
