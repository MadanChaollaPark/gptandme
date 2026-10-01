const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { getModelCountsForDate } = require('./helpers');

describe('getModelCountsForDate', () => {
  it('uses model counts when they cover the date total', () => {
    const counts = getModelCountsForDate(
      { '2026-05-16': 3 },
      { '2026-05-16': { 'gpt-4o': 2, 'o3-mini': 1 } },
      '2026-05-16'
    );

    assert.deepEqual(counts, { 'gpt-4o': 2, 'o3-mini': 1 });
  });

  it('adds unknown counts for legacy date totals without model data', () => {
    const counts = getModelCountsForDate({ '2026-05-16': 13 }, {}, '2026-05-16');

    assert.deepEqual(counts, { unknown: 13 });
  });

  it('adds only the missing remainder as unknown for partial model data', () => {
    const counts = getModelCountsForDate(
      { '2026-05-16': 5 },
      { '2026-05-16': { 'gpt-4o': 2 } },
      '2026-05-16'
    );

    assert.deepEqual(counts, { 'gpt-4o': 2, unknown: 3 });
  });
});
