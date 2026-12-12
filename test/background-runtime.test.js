const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const shared = require('../shared');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function chromeEvent() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    },
  };
}

function loadBackground({
  initialStorage = {},
  manifestVersion = '9.9.9',
  grokAccessGranted = false,
  storageGetDelayMs = 0,
  storageGetError = null,
  storageSetError = null,
} = {}) {
  const storage = clone(initialStorage);
  const badge = {};
  const onInstalled = chromeEvent();
  const onStartup = chromeEvent();
  const onMessage = chromeEvent();
  const onBeforeRequest = chromeEvent();
  const onStorageChanged = chromeEvent();
  const onAlarm = chromeEvent();
  const onPermissionsAdded = chromeEvent();
  const onPermissionsRemoved = chromeEvent();
  const registeredContentScripts = new Map();
  let hasGrokAccess = grokAccessGranted;

  const chrome = {
    action: {
      setBadgeBackgroundColor({ color }) {
        badge.backgroundColor = color;
      },
      setBadgeTextColor({ color }) {
        badge.textColor = color;
      },
      setBadgeText({ text }) {
        badge.text = text;
      },
    },
    alarms: {
      create() {},
      onAlarm,
    },
    permissions: {
      async contains({ origins }) {
        return Boolean(hasGrokAccess && origins?.includes('https://grok.com/*'));
      },
      onAdded: onPermissionsAdded,
      onRemoved: onPermissionsRemoved,
    },
    runtime: {
      getManifest() {
        return { version: manifestVersion };
      },
      onInstalled,
      onMessage,
      onStartup,
    },
    storage: {
      local: {
        get(defaults, callback) {
          const result = { ...clone(defaults), ...clone(storage) };
          const invoke = () => {
            if (storageGetError) chrome.runtime.lastError = { message: storageGetError };
            callback(result);
            delete chrome.runtime.lastError;
          };
          if (storageGetDelayMs > 0) {
            setTimeout(invoke, storageGetDelayMs);
          } else {
            invoke();
          }
        },
        set(data, callback) {
          if (!storageSetError) Object.assign(storage, clone(data));
          if (storageSetError) chrome.runtime.lastError = { message: storageSetError };
          callback?.();
          delete chrome.runtime.lastError;
        },
      },
      onChanged: onStorageChanged,
    },
    scripting: {
      async getRegisteredContentScripts({ ids } = {}) {
        const requested = ids ? new Set(ids) : null;
        return [...registeredContentScripts.values()]
          .filter((script) => !requested || requested.has(script.id))
          .map(clone);
      },
      async registerContentScripts(scripts) {
        for (const script of scripts) {
          if (registeredContentScripts.has(script.id)) {
            throw new Error(`Duplicate content script: ${script.id}`);
          }
          registeredContentScripts.set(script.id, clone(script));
        }
      },
      async unregisterContentScripts({ ids }) {
        for (const id of ids) registeredContentScripts.delete(id);
      },
    },
    webRequest: {
      onBeforeRequest,
    },
  };

  const sandbox = {
    chrome,
    console,
    Date,
    GptAndMeShared: shared,
    importScripts() {},
    setInterval() {
      return 1;
    },
    TextDecoder,
    Uint8Array,
    URL,
  };
  vm.createContext(sandbox);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8'),
    sandbox,
    { filename: 'background.js' }
  );

  return {
    badge,
    chrome,
    registeredContentScripts,
    sandbox,
    setGrokAccess(value) {
      hasGrokAccess = Boolean(value);
    },
    storage,
  };
}

function sendMessage(env, message, sender = {}) {
  const listener = env.chrome.runtime.onMessage.listeners[0];
  return new Promise((resolve) => {
    const keepAlive = listener(message, sender, resolve);
    if (keepAlive !== true) setImmediate(() => resolve(undefined));
  });
}

function flushIncrements(env) {
  return vm.runInContext('incrementQueue', env.sandbox);
}

describe('background counting diagnostics', () => {
  it('preserves count updates while recording non-sensitive diagnostics', async () => {
    const env = loadBackground();

    await env.sandbox.increment(
      'gpt-4o',
      'https://chatgpt.com/c/session-id?model=gpt-4o',
      'session-1',
      'dedupe-1',
      'unit-test'
    );

    const day = shared.todayKey();
    const hour = shared.hourKey();
    assert.equal(env.storage.byDate[day], 1);
    assert.equal(env.storage.byHour[hour], 1);
    assert.equal(env.storage.byModel[day]['gpt-4o'], 1);
    assert.equal(env.storage.sessions['session-1'].prompts, 1);
    assert.equal(
      env.storage.sessions['session-1'].site,
      'chatgpt.com'
    );
    assert.equal(env.storage.byProviderModel[day].chatgpt['gpt-4o'], 1);
    assert.equal(env.storage.total, 1);

    assert.match(env.storage.lastCountedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(env.storage.lastCountReason, 'unit-test');
    assert.equal(env.storage.lastCountSite, 'chatgpt.com');
    assert.equal(env.storage.lastCountModel, 'gpt-4o');
    assert.equal(env.storage.lastCountSessionId, 'session-1');
    assert.equal(env.storage.extensionVersion, '9.9.9');
    assert.equal(env.storage.storageSchemaVersion, 3);
    assert.equal(env.badge.text, '1');
  });

  it('does not update counts or diagnostics for deduped increments', async () => {
    const env = loadBackground();

    await env.sandbox.increment('gpt-4o', 'chatgpt.com', 'session-1', 'same', 'first');
    const firstCountedAt = env.storage.lastCountedAt;
    await env.sandbox.increment('gpt-4o', 'chatgpt.com', 'session-1', 'same', 'second');

    const day = shared.todayKey();
    assert.equal(env.storage.byDate[day], 1);
    assert.equal(env.storage.byModel[day]['gpt-4o'], 1);
    assert.equal(env.storage.total, 1);
    assert.equal(env.storage.lastCountReason, 'first');
    assert.equal(env.storage.lastCountedAt, firstCountedAt);
  });

  it('dedupes each recent key even when another key is recorded between duplicates', async () => {
    const env = loadBackground();

    assert.equal(await env.sandbox.increment('gpt-5', 'chatgpt.com', 's-1', 'A'), true);
    assert.equal(await env.sandbox.increment('gpt-5', 'chatgpt.com', 's-1', 'B'), true);
    assert.equal(await env.sandbox.increment('gpt-5', 'chatgpt.com', 's-1', 'A'), false);

    const day = shared.todayKey();
    assert.equal(env.storage.byDate[day], 2);
    assert.equal(Object.keys(env.storage.recentIncrements).length, 2);
  });
});

describe('background storage support hooks', () => {
  it('reports storage read and write failures instead of acknowledging persistence', async () => {
    const readFailure = loadBackground({ storageGetError: 'read denied' });
    const readResponse = await sendMessage(readFailure, { type: 'getStatus' });
    assert.equal(readResponse.ok, false);
    assert.match(readResponse.error, /Could not read GPT&Me data: read denied/);

    const writeFailure = loadBackground({ storageSetError: 'quota exceeded' });
    const writeResponse = await sendMessage(
      writeFailure,
      {
        type: 'tick',
        eventId: 'gemini:dom-1',
        model: 'unknown',
        sessionId: 'gemini:page-1',
      },
      { tab: { id: 22, url: 'https://gemini.google.com/app' } }
    );
    assert.equal(writeResponse.ok, false);
    assert.match(writeResponse.error, /Could not save GPT&Me data: quota exceeded/);
    assert.equal(writeFailure.storage.byDate, undefined);
  });

  it('returns normalized status data', async () => {
    const env = loadBackground({
      initialStorage: {
        byDate: {
          '2026-01-01': 2,
          '2026-02-31': 9,
          '2026-99-99': 9,
        },
        byModel: null,
        byHour: {
          '2026-02-31-12': 9,
          '2026-01-01-77': 9,
        },
        total: 2,
      },
    });

    const response = clone(await sendMessage(env, { type: 'getStatus' }));

    assert.equal(response.ok, true);
    assert.deepEqual(response.status.byDate, { '2026-01-01': 2 });
    assert.deepEqual(response.status.byModel, { '2026-01-01': { unknown: 2 } });
    assert.deepEqual(response.status.byProviderModel, {
      '2026-01-01': { unknown: { unknown: 2 } },
    });
    assert.deepEqual(response.status.byHour, {});
    assert.deepEqual(response.status.sessions, {});
    assert.equal(response.status.total, 2);
    assert.equal(response.status.storageSchemaVersion, 3);
    assert.equal(response.status.extensionVersion, '9.9.9');
  });

  it('exports and imports storage snapshots from extension UI senders', async () => {
    const day = shared.todayKey();
    const env = loadBackground({
      initialStorage: {
        byDate: { [day]: 2 },
        byModel: { [day]: { unknown: 2 } },
        byHour: {},
        sessions: {},
        total: 2,
        lastCountReason: 'existing',
      },
    });

    const exported = await sendMessage(env, { type: 'exportData' });
    assert.equal(exported.ok, true);
    assert.equal(exported.export.schemaVersion, 3);
    assert.equal(exported.export.storageSchemaVersion, 3);
    assert.equal(exported.export.extensionVersion, '9.9.9');
    assert.equal(exported.export.data.total, 2);
    assert.equal(exported.export.data.lastCountReason, 'existing');

    const unauthorized = await sendMessage(
      env,
      { type: 'importData', payload: { data: { total: 99 } } },
      { tab: { id: 123 } }
    );
    assert.equal(unauthorized.ok, false);
    assert.match(unauthorized.error, /extension UI/);

    const imported = await sendMessage(env, {
      type: 'importData',
      payload: {
        data: {
          byDate: { [day]: 4 },
          byModel: { [day]: { 'gpt-4o': 4 } },
          byHour: {},
          sessions: { restored: { prompts: 4, site: 'chatgpt.com' } },
          total: 4,
          lastCountReason: 'restore-test',
        },
      },
    });

    assert.equal(imported.ok, true);
    assert.equal(imported.import.total, 4);
    assert.equal(env.storage.byDate[day], 4);
    assert.equal(env.storage.byModel[day]['gpt-4o'], 4);
    assert.equal(env.storage.byProviderModel[day].unknown['gpt-4o'], 4);
    assert.equal(env.storage.sessions.restored.prompts, 4);
    assert.equal(env.storage.total, 4);
    assert.equal(env.storage.lastCountReason, 'restore-test');
    assert.equal(env.storage.extensionVersion, '9.9.9');
    assert.equal(env.badge.text, '4');
  });

  it('bounds persisted page sessions to the 500 most recent records', async () => {
    const sessions = {};
    for (let index = 0; index < 600; index += 1) {
      sessions[`session-${index}`] = {
        prompts: 1,
        site: 'claude.ai',
        lastSeenAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      };
    }
    const env = loadBackground({ initialStorage: { sessions } });

    const response = clone(await sendMessage(env, { type: 'getStatus' }));

    assert.equal(Object.keys(response.status.sessions).length, 500);
    assert.equal(Object.hasOwn(response.status.sessions, 'session-599'), true);
    assert.equal(Object.hasOwn(response.status.sessions, 'session-0'), false);
  });
});

describe('background provider message validation and event dedupe', () => {
  it('ignores stale ChatGPT DOM fallbacks while counting recognized network requests', async () => {
    const env = loadBackground();
    const sender = { tab: { id: 31, url: 'https://chatgpt.com/' } };

    const fallback = clone(await sendMessage(env, {
      type: 'tick',
      eventId: 'chatgpt:dom-1',
      model: 'gpt-4o',
      sessionId: 'chatgpt:page-private',
      reason: 'chatgpt-dom-fallback',
    }, sender));
    assert.deepEqual(fallback, { ok: true, counted: false });

    const payload = JSON.stringify({
      action: 'next',
      model: 'gpt-5.5',
      messages: [{ role: 'user', content: 'sanitized fixture' }],
    });
    const encoded = new TextEncoder().encode(payload);
    const splitAt = Math.floor(encoded.length / 2);
    env.chrome.webRequest.onBeforeRequest.listeners[0]({
      method: 'POST',
      requestBody: {
        raw: [
          { bytes: encoded.slice(0, splitAt).buffer },
          { bytes: encoded.slice(splitAt).buffer },
        ],
      },
      tabId: 31,
      url: 'https://chatgpt.com/backend-api/conversation',
    });
    await flushIncrements(env);

    const day = shared.todayKey();
    assert.equal(env.storage.byDate[day], 1);
    assert.equal(env.storage.byModel[day]['gpt-5.5'], 1);
    assert.equal(env.storage.byModel[day]['gpt-4o'], undefined);
    assert.equal(env.storage.byProviderModel[day].chatgpt['gpt-5.5'], 1);
    assert.equal(env.storage.sessions['chatgpt:tab-31'].lastModel, 'gpt-5.5');
    assert.equal(env.storage.lastCountReason, 'chatgpt-network');
  });

  it('ignores non-POST and lookalike-host ChatGPT web requests', async () => {
    const env = loadBackground();
    const bytes = new TextEncoder().encode(JSON.stringify({
      action: 'next',
      messages: [{ role: 'user', content: 'sanitized fixture' }],
    })).buffer;
    const listener = env.chrome.webRequest.onBeforeRequest.listeners[0];

    listener({
      method: 'GET', requestBody: { raw: [{ bytes }] }, tabId: 1,
      url: 'https://chatgpt.com/backend-api/conversation',
    });
    listener({
      method: 'POST', requestBody: { raw: [{ bytes }] }, tabId: 1,
      url: 'https://chatgpt.com.evil.example/backend-api/conversation',
    });
    await flushIncrements(env);

    assert.equal(env.storage.byDate, undefined);
  });

  it('derives Claude attribution from the sender tab and ignores forged message fields', async () => {
    const env = loadBackground();
    await sendMessage(
      env,
      {
        type: 'tick',
        eventId: 'claude:event-1',
        model: 'claude-sonnet',
        provider: 'perplexity',
        site: 'perplexity.ai',
        sessionId: 'claude:page-safe',
        reason: 'claude-network',
      },
      { tab: { id: 7, url: 'https://claude.ai/new' } }
    );
    await flushIncrements(env);

    const day = shared.todayKey();
    assert.equal(env.storage.byProviderModel[day].claude['claude-sonnet'], 1);
    assert.equal(env.storage.byProviderModel[day].perplexity, undefined);
    assert.equal(env.storage.lastCountSite, 'claude.ai');
  });

  it('dedupes a stable provider event across worker restarts but keeps distinct rapid events', async () => {
    const first = loadBackground();
    const sender = { tab: { id: 8, url: 'https://www.perplexity.ai/' } };

    for (const eventId of ['perplexity:event-1', 'perplexity:event-1', 'perplexity:event-2']) {
      await sendMessage(first, {
        type: 'tick',
        eventId,
        model: 'sonar',
        reason: 'perplexity-network',
        sessionId: 'perplexity:page-safe',
      }, sender);
    }
    await flushIncrements(first);

    const day = shared.todayKey();
    assert.equal(first.storage.byDate[day], 2);
    assert.equal(first.storage.byProviderModel[day].perplexity.sonar, 2);

    const restarted = loadBackground({ initialStorage: first.storage });
    await sendMessage(restarted, {
      type: 'tick',
      eventId: 'perplexity:event-1',
      model: 'sonar',
        reason: 'perplexity-network',
      sessionId: 'perplexity:page-safe',
    }, sender);
    await flushIncrements(restarted);

    assert.equal(restarted.storage.byDate[day], 2);
    assert.equal(restarted.storage.byProviderModel[day].perplexity.sonar, 2);
  });

  it('rejects tick messages without a supported sender tab', async () => {
    const env = loadBackground();

    await sendMessage(env, { type: 'tick', eventId: 'event-1' });
    await sendMessage(
      env,
      { type: 'tick', eventId: 'event-2' },
      { tab: { id: 4, url: 'https://claude.ai.evil.example/' } }
    );
    await flushIncrements(env);

    assert.equal(env.storage.byDate, undefined);
  });

  it('never stores a query-derived path received as a session ID', async () => {
    const env = loadBackground();
    const rawSession = 'perplexity:/search/private-query-words?secret=true';

    await sendMessage(
      env,
      {
        type: 'tick',
        eventId: 'perplexity:event-private',
        model: 'sonar',
        reason: 'perplexity-network',
        sessionId: rawSession,
      },
      { tab: { id: 9, url: 'https://perplexity.ai/search/private-query-words' } }
    );
    await flushIncrements(env);

    const serialized = JSON.stringify(env.storage);
    assert.doesNotMatch(serialized, /private-query-words|secret=true|\/search\//);
    assert.match(env.storage.lastCountSessionId, /^legacy-/);
  });

  it('rejects prototype-polluting session IDs', async () => {
    delete Object.prototype.prompts;
    const env = loadBackground();

    await sendMessage(
      env,
      {
        type: 'tick',
        eventId: 'claude:event-safe',
        model: 'sonnet',
        reason: 'claude-network',
        sessionId: '__proto__',
      },
      { tab: { id: 10, url: 'https://claude.ai/new' } }
    );
    await flushIncrements(env);

    assert.equal(Object.prototype.prompts, undefined);
    assert.equal(Object.hasOwn(env.storage.sessions, '__proto__'), false);
    assert.equal(env.storage.sessions['claude:tab-10'].prompts, 1);
  });
});

describe('serialized background reset mutations', () => {
  it('reset today clears every today dimension, sessions, and event dedupe state', async () => {
    const day = shared.todayKey();
    const env = loadBackground({
      initialStorage: {
        byDate: { '2026-01-01': 2, [day]: 3 },
        byModel: { '2026-01-01': { legacy: 2 }, [day]: { sonnet: 3 } },
        byProviderModel: {
          '2026-01-01': { unknown: { legacy: 2 } },
          [day]: { claude: { sonnet: 3 } },
        },
        byHour: { '2026-01-01-08': 2, [`${day}-12`]: 3 },
        sessions: { current: { prompts: 3, site: 'claude.ai' } },
        recentEvents: { 'claude:event-1': Date.now() },
        total: 5,
      },
    });

    const response = clone(await sendMessage(env, { type: 'resetToday' }));

    assert.equal(response.ok, true);
    assert.deepEqual(env.storage.byDate, { '2026-01-01': 2 });
    assert.deepEqual(env.storage.byModel, { '2026-01-01': { legacy: 2 } });
    assert.deepEqual(env.storage.byProviderModel, {
      '2026-01-01': { unknown: { legacy: 2 } },
    });
    assert.deepEqual(env.storage.byHour, { '2026-01-01-08': 2 });
    assert.deepEqual(env.storage.sessions, {});
    assert.deepEqual(env.storage.recentEvents, {});
    assert.equal(env.storage.total, 2);
  });

  it('queues reset after an in-flight increment so deleted counts cannot reappear', async () => {
    const env = loadBackground();
    const sender = { tab: { id: 12, url: 'https://claude.ai/new' } };

    void sendMessage(env, {
      type: 'tick',
      eventId: 'claude:in-flight',
      model: 'sonnet',
        reason: 'claude-network',
      sessionId: 'claude:page-in-flight',
    }, sender);
    const reset = clone(await sendMessage(env, { type: 'resetToday' }));

    assert.equal(reset.ok, true);
    assert.deepEqual(env.storage.byDate, {});
    assert.deepEqual(env.storage.byProviderModel, {});
    assert.deepEqual(env.storage.sessions, {});
    assert.deepEqual(env.storage.recentEvents, {});
    assert.equal(env.storage.total, 0);
  });

  it('merges a CSV usage delta after an in-flight increment without overwriting it', async () => {
    const env = loadBackground();
    const day = shared.todayKey();

    void sendMessage(env, {
      type: 'tick',
      eventId: 'claude:before-import',
      model: 'sonnet',
        reason: 'claude-network',
      sessionId: 'claude:page-before-import',
    }, { tab: { id: 13, url: 'https://claude.ai/new' } });

    const response = clone(await sendMessage(env, {
      type: 'importUsage',
      data: {
        byDate: { [day]: 2 },
        byModel: { [day]: { sonar: 2 } },
        byProviderModel: { [day]: { perplexity: { sonar: 2 } } },
      },
    }));

    assert.equal(response.ok, true);
    assert.equal(env.storage.byDate[day], 3);
    assert.equal(env.storage.byProviderModel[day].claude.sonnet, 1);
    assert.equal(env.storage.byProviderModel[day].perplexity.sonar, 2);
    assert.equal(env.storage.total, 3);
  });

  it('rejects reset requests sent from a web page tab', async () => {
    const env = loadBackground();
    const response = await sendMessage(
      env,
      { type: 'resetAll' },
      { tab: { id: 99, url: 'https://claude.ai/' } }
    );

    assert.equal(response.ok, false);
    assert.match(response.error, /extension UI/);
  });

  it('serializes delayed startup migration before a concurrent tick', async () => {
    const day = shared.todayKey();
    const env = loadBackground({
      storageGetDelayMs: 5,
      initialStorage: {
        byDate: { [day]: 1 },
        byModel: { [day]: { legacy: 1 } },
      },
    });

    const startup = env.chrome.runtime.onStartup.listeners[0]();
    void sendMessage(env, {
      type: 'tick',
      eventId: 'claude:during-startup',
      model: 'sonnet',
        reason: 'claude-network',
      sessionId: 'claude:page-startup',
    }, { tab: { id: 14, url: 'https://claude.ai/new' } });

    await startup;
    await flushIncrements(env);

    assert.equal(env.storage.byDate[day], 2);
    assert.equal(env.storage.byProviderModel[day].unknown.legacy, 1);
    assert.equal(env.storage.byProviderModel[day].claude.sonnet, 1);
  });

  it('persists hourly pruning of expired opaque event IDs', async () => {
    const now = Date.now();
    const env = loadBackground({
      initialStorage: {
        recentEvents: {
          'claude:expired': now - (25 * 60 * 60 * 1000),
          'claude:fresh': now - 1000,
        },
      },
    });

    env.chrome.alarms.onAlarm.listeners[0]({ name: 'gptandme-refresh-badge' });
    await flushIncrements(env);

    assert.deepEqual(env.storage.recentEvents, { 'claude:fresh': now - 1000 });
  });
});

describe('optional Grok content-script access', () => {
  it('rejects ticks from an already-loaded Grok tab after access is removed', async () => {
    const env = loadBackground({ grokAccessGranted: false });
    const response = clone(await sendMessage(
      env,
      {
        type: 'tick',
        eventId: 'grok:stale-tab-event',
        model: 'grok-4',
        sessionId: 'grok:stale-tab',
      },
      { tab: { id: 8, url: 'https://grok.com/' } }
    ));

    assert.deepEqual(response, { ok: true, counted: false });
    assert.deepEqual(env.storage.byDate, undefined);
    assert.equal(env.storage.total, undefined);
  });

  it('registers Grok scripts only after the optional host grant and removes them again', async () => {
    const env = loadBackground({ grokAccessGranted: true });

    const enabled = await env.sandbox.syncOptionalGrokContentScripts();
    assert.equal(enabled.enabled, true);
    assert.deepEqual(
      [...env.registeredContentScripts.keys()].sort(),
      ['gptandme-grok-isolated', 'gptandme-grok-main']
    );
    const main = env.registeredContentScripts.get('gptandme-grok-main');
    assert.deepEqual(main.matches, ['https://grok.com/*']);
    assert.deepEqual(main.js, ['inject.js']);
    assert.equal(main.world, 'MAIN');
    assert.equal(main.runAt, 'document_start');

    env.setGrokAccess(false);
    const disabled = await env.sandbox.syncOptionalGrokContentScripts();
    assert.equal(disabled.enabled, false);
    assert.equal(env.registeredContentScripts.size, 0);
  });

  it('allows only extension UI to request a Grok registration sync', async () => {
    const env = loadBackground({ grokAccessGranted: true });
    const rejected = await sendMessage(
      env,
      { type: 'syncGrokAccess' },
      { tab: { id: 2, url: 'https://grok.com/' } }
    );
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /extension UI/);

    const accepted = await sendMessage(env, { type: 'syncGrokAccess' });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.enabled, true);
    assert.equal(env.registeredContentScripts.size, 2);
  });
});


function chatGptRequest(env, { requestId, messageId, tabId = 41, payload }) {
  const message = { author: { role: 'user' }, content: { parts: ['fixture prompt'] } };
  if (messageId) message.id = messageId;
  env.chrome.webRequest.onBeforeRequest.listeners[0]({
    requestId, method: 'POST', tabId,
    url: 'https://chatgpt.com/backend-api/conversation',
    requestBody: { raw: [{ bytes: new TextEncoder().encode(JSON.stringify(payload || {
      action: 'next', model: 'gpt-5.5', messages: [message],
    })).buffer }] },
  });
  return flushIncrements(env);
}

describe('request-only ChatGPT counting', () => {
  it('counts distinct rapid user messages from the same tab', async () => {
    const env = loadBackground();
    await chatGptRequest(env, { requestId: 'request-one', messageId: 'message-one' });
    await chatGptRequest(env, { requestId: 'request-two', messageId: 'message-two' });
    assert.equal(env.storage.total, 2);
  });

  it('uses request IDs when a payload has no user-message ID', async () => {
    const env = loadBackground();
    await chatGptRequest(env, { requestId: 'request-one' });
    await chatGptRequest(env, { requestId: 'request-two' });
    await chatGptRequest(env, { requestId: 'request-two' });
    assert.equal(env.storage.total, 2);
  });

  it('dedupes a retried message across worker restarts and a different request ID', async () => {
    const env = loadBackground();
    await chatGptRequest(env, { requestId: 'request-one', messageId: 'message-one' });
    const restarted = loadBackground({ initialStorage: env.storage });
    await chatGptRequest(restarted, { requestId: 'retry-request', messageId: 'message-one' });
    assert.equal(restarted.storage.total, 1);
  });

  it('never borrows an older user ID for a new message without one', async () => {
    const env = loadBackground();
    const history = { role: 'user', id: 'old-id', content: 'older fixture' };
    for (const requestId of ['one', 'two', 'two']) {
      const payload = { messages: [history, { role: 'user', content: 'new fixture' }] };
      await chatGptRequest(env, { requestId, payload });
    }
    assert.equal(env.storage.total, 2);
    assert.equal(env.storage.byProviderModel[shared.todayKey()].chatgpt.unknown, 2);
  });

  it('uses request IDs when input ends in an unlabelled part after an older turn', async () => {
    const env = loadBackground();
    const input = [{ role: 'user', id: 'old-id', content: 'older fixture' }, 'next fixture'];
    for (const requestId of ['one', 'two', 'two']) {
      await chatGptRequest(env, { requestId, payload: { input } });
    }
    assert.equal(env.storage.total, 2);
  });

  it('falls back to the request ID for unusable Responses message IDs', async () => {
    for (const id of [' \t ', ' __proto__ ', {}, ['id'], true]) {
      const env = loadBackground();
      const payload = { input: [{ role: 'user', id, content: 'fixture' }] };
      for (const requestId of ['one', 'two', 'two']) {
        await chatGptRequest(env, { requestId, payload });
      }
      assert.equal(env.storage.total, 2, JSON.stringify(id));
    }
  });

  it('dedupes responses-style user input across requests and ignores primitive JSON', async () => {
    const env = loadBackground();
    const payload = { input: [{ role: 'user', id: 'current-id', content: 'fixture' }] };
    await chatGptRequest(env, { requestId: 'one', payload });
    await chatGptRequest(env, { requestId: 'two', payload });
    await chatGptRequest(env, { requestId: 'three', payload: 'ignored' });
    assert.equal(env.storage.total, 1);
  });

  it('ignores old speculative ticks regardless of delay or delivery order', async () => {
    for (const networkFirst of [true, false]) {
      const env = loadBackground();
      let now = Date.now();
      env.sandbox.Date = class extends Date { static now() { return now; } };
      const fallback = () => sendMessage(env, {
        type: 'tick', eventId: 'old-dom', reason: 'chatgpt-dom-fallback',
      }, { tab: { id: 41, url: 'https://chatgpt.com/' } });
      if (networkFirst) {
        await chatGptRequest(env, { requestId: 'request-one' });
        now += 5 * 60 * 1000;
        await fallback();
      } else {
        await fallback();
        now += 5 * 60 * 1000;
        await chatGptRequest(env, { requestId: 'request-one' });
      }
      assert.equal(env.storage.total, 1);
    }
  });

  it('rejects old DOM fallback ticks from every provider with network detection', async () => {
    const env = loadBackground({ grokAccessGranted: true });
    for (const [provider, host] of [['claude', 'claude.ai'], ['perplexity', 'perplexity.ai'], ['grok', 'grok.com']]) {
      const sender = { tab: { id: 42, url: `https://${host}/` } };
      const ignored = await sendMessage(env, {
        type: 'tick', eventId: `${provider}-old`, reason: `${provider}-dom-fallback`,
      }, sender);
      assert.equal(ignored.counted, false);
      await sendMessage(env, {
        type: 'tick', eventId: `${provider}-network`, reason: `${provider}-network`,
      }, sender);
    }
    assert.equal(env.storage.total, 3);
  });
});

describe('restore integrity', () => {
  it('rejects invalid replacements in the worker without touching storage or badge', async () => {
    const initialStorage = { byDate: { '2026-01-01': 7 }, total: 7 };
    const env = loadBackground({ initialStorage });
    for (const payload of [{ data: { byDate: [] } }, { byDate: { bad: 9 } }, { schemaVersion: 4, byDate: {} }]) {
      const result = await sendMessage(env, { type: 'importData', payload });
      assert.equal(result.ok, false);
      assert.deepEqual(env.storage, initialStorage);
      assert.equal(env.badge.text, undefined);
    }
  });
});
