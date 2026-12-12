const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createPopupScriptHarness, todayKey } = require('./helpers');

describe('focused prompt counter', () => {
  it('shows real counts and preserves old data without presenting removed metrics', () => {
    const today = todayKey();
    const data = {
      byDate: { [today]: 1234 }, total: 98765,
      byProviderModel: { [today]: { chatgpt: { unknown: 1234 } } },
      byThinkingProviderModel: { [today]: { chatgpt: { old: { totalMs: 4000, reportedCount: 2 } } } },
      sessions: { previous: { prompts: 19 } },
    };
    const original = JSON.stringify(data);
    const harness = createPopupScriptHarness(data);
    harness.fireDOMContentLoaded();
    assert.equal(harness.document.getElementById('today').textContent, (1234).toLocaleString());
    assert.equal(harness.document.getElementById('total').textContent, (1234).toLocaleString());
    assert.equal(harness.document.getElementById('emptyState').hidden, true);
    for (const id of ['cost', 'thinkingSection', 'sessions', 'last24', 'streak', 'modelSection']) {
      assert.equal(harness.document.getElementById(id), null, id);
    }
    assert.equal(JSON.stringify(data), original);
    assert.equal(harness.sets.length, 0);
  });

  it('explains the empty state and updates as new counts arrive', () => {
    const harness = createPopupScriptHarness();
    harness.fireDOMContentLoaded();
    assert.equal(harness.document.getElementById('today').textContent, '0');
    assert.equal(harness.document.getElementById('emptyState').hidden, false);
    harness.emitStorageChange({ byDate: { [todayKey()]: 1 } });
    assert.equal(harness.document.getElementById('today').textContent, '1');
    assert.equal(harness.document.getElementById('emptyState').hidden, true);
  });

  it('renders zero days as zero-height bars with day labels and exact counts', () => {
    const harness = createPopupScriptHarness({ byDate: { [todayKey()]: 3 } });
    harness.fireDOMContentLoaded();
    const days = harness.document.getElementById('sparkline').children;
    assert.equal(days[0].children[0].textContent, '0');
    assert.equal(days[0].children[1].children[0].style.height, '0%');
    assert.equal(days.at(-1).children[0].textContent, '3');
    assert.equal(days.at(-1).children[2].textContent, 'Today');
    assert.equal(harness.document.getElementById('activitySummary').textContent, '3 prompts');
  });

  it('asks for reload when a supported tab has missing or outdated scripts', () => {
    for (const contentStatus of [null, { ok: true, version: 'old' }]) {
      const harness = createPopupScriptHarness({}, { contentStatus });
      harness.fireDOMContentLoaded();
      assert.equal(harness.document.getElementById('statusValue').textContent, 'Reload chat tab');
    }
  });

  it('does not advertise unsupported protocols as counting', () => {
    const harness = createPopupScriptHarness({ activeTabUrl: 'http://chatgpt.com/' });
    harness.fireDOMContentLoaded();
    assert.equal(harness.document.getElementById('statusValue').textContent, 'Browse your stats');
  });

  it('surfaces storage failure rather than reporting zero counts', () => {
    const harness = createPopupScriptHarness({}, { storageReadError: 'Storage unavailable.' });
    harness.fireDOMContentLoaded();
    assert.equal(harness.document.getElementById('importStatus').textContent, 'Storage unavailable.');
    assert.notEqual(harness.document.getElementById('today').textContent, '0');
  });

  it('rolls the setting back when persistence fails', async () => {
    const harness = createPopupScriptHarness({}, { storageWriteError: 'Could not save.' });
    harness.fireDOMContentLoaded();
    await harness.change('pageCounterToggle', false);
    assert.equal(harness.document.getElementById('pageCounterToggle').checked, true);
    assert.equal(harness.document.getElementById('importStatus').textContent, 'Could not save.');
  });

  it('does not label page activity as a counted prompt', () => {
    const harness = createPopupScriptHarness({ sessions: { old: { lastSeenAt: '2026-01-01T12:00:00Z' } } });
    harness.fireDOMContentLoaded();
    assert.equal(harness.document.getElementById('lastCounted').textContent, 'Never');
  });
});

it('keeps the newest counts, setting and diagnostics when storage reads finish out of order', () => {
  const pendingReads = [];
  const today = todayKey();
  const harness = createPopupScriptHarness({ byDate: { [today]: 2 } }, { pendingReads });
  harness.fireDOMContentLoaded();
  harness.emitStorageChange({
    byDate: { [today]: 3 },
    lastCountedAt: new Date().toISOString(),
    lastCountReason: 'chatgpt-network',
    showPageCounter: false,
  });
  assert.equal(pendingReads.length, 2);
  pendingReads.pop()();
  pendingReads.pop()();
  assert.equal(harness.document.getElementById('today').textContent, '3');
  assert.equal(harness.document.getElementById('lastReason').textContent, 'Network');
  assert.equal(harness.document.getElementById('pageCounterToggle').checked, false);
  harness.emitStorageChange({ lastSeenAt: new Date().toISOString() });
  assert.equal(pendingReads.length, 0);
  assert.equal(harness.runtimeMessages.some(m => m.type === 'getStatus'), false);
});
