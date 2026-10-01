const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { TestElement, createContentScriptHarness } = require('./helpers');

function fakeEnterEvent(target, overrides = {}) {
  return {
    target,
    key: 'Enter',
    isComposing: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...overrides,
  };
}

function composer(options = {}) {
  const {
    sendAttributes = { 'aria-label': 'Send message' },
    sendOptions = {},
    busyAttributes = null,
    inputText = 'Hello from the test composer',
  } = options;
  const form = new TestElement('form');
  const input = new TestElement('textarea');
  input.textContent = inputText;
  const send = new TestElement('button', sendAttributes, sendOptions);

  form.append(input, send);
  if (busyAttributes) {
    form.append(new TestElement('button', busyAttributes));
  }

  return { input, send };
}

describe('request-based providers', () => {
  for (const [provider, hostname] of [['chatgpt', 'chatgpt.com'], ['claude', 'claude.ai'], ['perplexity', 'www.perplexity.ai'], ['grok', 'grok.com']]) {
    it(`${provider} never counts a composer click or Enter as a speculative send`, () => {
      const harness = createContentScriptHarness({ hostname, deferTimers: true });
      const { input, send } = composer();
      harness.dispatch('keydown', fakeEnterEvent(input));
      harness.dispatch('click', { target: send });
      harness.runTimers();
      assert.deepEqual(harness.messages, []);
    });
  }

  for (const networkFirst of [true, false]) {
    it(`counts a recognized request once with networkFirst=${networkFirst}`, () => {
      const harness = createContentScriptHarness({ hostname: 'claude.ai', deferTimers: true });
      const { input } = composer();
      const sendNetwork = () => harness.emitWindowEvent('__gptandme_send', {
        detail: { provider: 'claude', eventId: 'network-id', model: 'Claude Sonnet' },
      });
      if (networkFirst) sendNetwork();
      harness.dispatch('keydown', fakeEnterEvent(input));
      harness.runTimers();
      harness.setNow(5 * 60 * 1000);
      if (!networkFirst) sendNetwork();
      assert.equal(harness.messages.length, 1);
      assert.equal(harness.messages[0].reason, 'claude-network');
      assert.equal(harness.messages[0].model, 'claude-sonnet');
    });
  }
});

describe('Gemini composer counting', () => {
  it('counts an active composer Enter and dedupes its corresponding click', () => {
    const harness = createContentScriptHarness({ hostname: 'gemini.google.com' });
    const { input, send } = composer();
    harness.dispatch('keydown', fakeEnterEvent(input));
    harness.dispatch('click', { target: send });
    assert.equal(harness.messages.length, 1);
    assert.equal(harness.messages[0].provider, 'gemini');
    assert.equal(harness.messages[0].reason, 'dom-event');
  });

  for (const options of [
    { sendOptions: { disabled: true } },
    { busyAttributes: { 'aria-label': 'Stop generating' } },
    { inputText: '' },
  ]) {
    it(`ignores an unavailable composer: ${JSON.stringify(options)}`, () => {
      const harness = createContentScriptHarness({ hostname: 'gemini.google.com' });
      const { input, send } = composer(options);
      harness.dispatch('keydown', fakeEnterEvent(input));
      harness.dispatch('click', { target: send });
      assert.deepEqual(harness.messages, []);
    });
  }

  it('ignores Shift+Enter and Enter outside the composer', () => {
    const harness = createContentScriptHarness({ hostname: 'gemini.google.com' });
    const { input } = composer();
    harness.dispatch('keydown', fakeEnterEvent(input, { shiftKey: true }));
    harness.dispatch('keydown', fakeEnterEvent(new TestElement('div')));
    assert.deepEqual(harness.messages, []);
  });
});
