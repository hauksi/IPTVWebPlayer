'use strict';

const { effectiveTvgId, computeOutputIds } = require('../src/epgIdMapper');

describe('epgIdMapper.effectiveTvgId', () => {
  test('returns tvg_id_override when set', () => {
    expect(effectiveTvgId({ tvg_id: 'raw', tvg_id_override: 'override' })).toBe('override');
  });

  test('falls back to tvg_id when override is empty/whitespace', () => {
    expect(effectiveTvgId({ tvg_id: 'raw', tvg_id_override: '' })).toBe('raw');
    expect(effectiveTvgId({ tvg_id: 'raw', tvg_id_override: '   ' })).toBe('raw');
    expect(effectiveTvgId({ tvg_id: 'raw', tvg_id_override: null })).toBe('raw');
  });

  test('returns empty string when neither is set', () => {
    expect(effectiveTvgId({ tvg_id: '', tvg_id_override: '' })).toBe('');
  });
});

describe('epgIdMapper.computeOutputIds', () => {
  test('unique source ids pass through unchanged', () => {
    const channels = [
      { id: 1, tvg_id: 'espn', tvg_id_override: '' },
      { id: 2, tvg_id: 'fox', tvg_id_override: '' },
    ];
    const result = computeOutputIds(channels);
    expect(result.get(1)).toEqual({ sourceId: 'espn', outputId: 'espn', isDummy: false });
    expect(result.get(2)).toEqual({ sourceId: 'fox', outputId: 'fox', isDummy: false });
  });

  test('duplicate source ids get stable dummy ids keyed by channel id', () => {
    const channels = [
      { id: 10, tvg_id: 'espn', tvg_id_override: '' },
      { id: 20, tvg_id: '', tvg_id_override: 'espn' }, // mapped via override to same source
      { id: 30, tvg_id: 'fox', tvg_id_override: '' },
    ];
    const result = computeOutputIds(channels);

    expect(result.get(10).isDummy).toBe(true);
    expect(result.get(20).isDummy).toBe(true);
    expect(result.get(10).outputId).toBe('espn__ch10');
    expect(result.get(20).outputId).toBe('espn__ch20');
    expect(result.get(10).outputId).not.toBe(result.get(20).outputId);

    // Unique one is untouched
    expect(result.get(30)).toEqual({ sourceId: 'fox', outputId: 'fox', isDummy: false });
  });

  test('dummy ids are stable across repeated calls (deterministic)', () => {
    const channels = [
      { id: 5, tvg_id: 'bbc1', tvg_id_override: '' },
      { id: 7, tvg_id: 'bbc1', tvg_id_override: '' },
    ];
    const first  = computeOutputIds(channels);
    const second = computeOutputIds(channels);
    expect(first.get(5).outputId).toBe(second.get(5).outputId);
    expect(first.get(7).outputId).toBe(second.get(7).outputId);
  });

  test('channels without any source id are skipped', () => {
    const channels = [{ id: 1, tvg_id: '', tvg_id_override: '' }];
    const result = computeOutputIds(channels);
    expect(result.has(1)).toBe(false);
  });
});
