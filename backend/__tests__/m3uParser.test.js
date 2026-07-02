'use strict';

const { parseM3u } = require('../src/m3uParser');

describe('parseM3u', () => {
  test('returns empty array for empty input', () => {
    expect(parseM3u('')).toEqual([]);
  });

  test('returns empty array for header-only file', () => {
    expect(parseM3u('#EXTM3U')).toEqual([]);
  });

  test('parses a single channel with all attributes', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="CH1" tvg-name="Channel 1" tvg-logo="http://logo.png" group-title="Group A",Channel 1',
      'http://stream.example.com/ch1',
    ].join('\n');

    const result = parseM3u(m3u);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      tvgId: 'CH1',
      tvgName: 'Channel 1',
      logo: 'http://logo.png',
      groupTitle: 'Group A',
      name: 'Channel 1',
      streamUrl: 'http://stream.example.com/ch1',
    });
  });

  test('parses multiple channels', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="A" group-title="Sports",Channel A',
      'http://stream.example.com/a',
      '#EXTINF:-1 tvg-id="B" group-title="News",Channel B',
      'http://stream.example.com/b',
    ].join('\n');

    const result = parseM3u(m3u);
    expect(result).toHaveLength(2);
    expect(result[0].tvgId).toBe('A');
    expect(result[1].tvgId).toBe('B');
  });

  test('handles Windows line endings (CRLF)', () => {
    const m3u = '#EXTM3U\r\n#EXTINF:-1 tvg-id="X",Channel X\r\nhttp://stream.example.com/x\r\n';
    const result = parseM3u(m3u);
    expect(result).toHaveLength(1);
    expect(result[0].streamUrl).toBe('http://stream.example.com/x');
  });

  test('falls back to tvg-name when display name is empty', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-name="Fallback Name",',
      'http://stream.example.com/fallback',
    ].join('\n');
    const result = parseM3u(m3u);
    expect(result[0].name).toBe('Fallback Name');
  });

  test('skips EXTINF entries with no following stream URL', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="A",Channel A',
      '#SOME-OTHER-DIRECTIVE',
      '#EXTINF:-1 tvg-id="B",Channel B',
      'http://stream.example.com/b',
    ].join('\n');
    const result = parseM3u(m3u);
    expect(result).toHaveLength(1);
    expect(result[0].tvgId).toBe('B');
  });

  test('handles attributes with case-insensitive keys', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 TVG-ID="CASE" TVG-NAME="CaseName" GROUP-TITLE="CaseGroup",Display',
      'http://stream.example.com/case',
    ].join('\n');
    const result = parseM3u(m3u);
    expect(result[0].tvgId).toBe('CASE');
    expect(result[0].groupTitle).toBe('CaseGroup');
  });

  test('parses name from last comma (commas in attributes)', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="X" group-title="A,B",Real Name',
      'http://stream.example.com/x',
    ].join('\n');
    const result = parseM3u(m3u);
    expect(result[0].name).toBe('Real Name');
  });
});
