const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { TestElement, createContentScriptHarness } = require('./helpers');

const PRIVATE_PATH_SEGMENT = 'private-conversation-7f4c1d';
const PRIVATE_PROMPT = 'Confidential launch codename marigold';

function enterEvent(target, overrides = {}) {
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

function nestedComposer({ input, send, busyControl = null }) {
  // Sanitized representation of the provider layouts: the editor and actions
  // live in separate, multi-level branches beneath their shared composer root.
  const root = new TestElement('form', { 'data-testid': 'composer-root' });
  const editorBranch = new TestElement('div', { 'data-testid': 'editor-branch' });
  const editorPadding = new TestElement('div');
  const editorSurface = new TestElement('div');
  editorSurface.append(input);
  editorPadding.append(editorSurface);
  editorBranch.append(editorPadding);

  const actionsBranch = new TestElement('div', { 'data-testid': 'actions-branch' });
  const actionsRow = new TestElement('div');
  const sendSlot = new TestElement('div');
  const clickTarget = new TestElement('span', { 'aria-hidden': 'true' });
  send.append(clickTarget);
  sendSlot.append(send);
  actionsRow.append(sendSlot);
  if (busyControl) actionsRow.append(busyControl);
  actionsBranch.append(actionsRow);

  root.append(editorBranch, actionsBranch);
  return { root, input, send, clickTarget };
}

function claudeComposer(options = {}) {
  const {
    prompt = PRIVATE_PROMPT,
    disabled = false,
    busy = false,
    queued = false,
  } = options;
  const input = new TestElement('div', {
    'data-testid': 'chat-input',
    'contenteditable': 'true',
    'aria-label': 'Write your prompt to Claude',
  });
  input.textContent = prompt;

  const send = new TestElement('button', {
    'aria-label': queued ? 'Queue message' : 'Send message',
    'data-testid': queued ? 'queue-message' : 'send-message',
  }, { disabled });
  const busyControl = busy
    ? new TestElement('button', { 'aria-label': 'Stop response' })
    : null;

  return nestedComposer({ input, send, busyControl });
}

function perplexityComposer(options = {}) {
  const {
    prompt = PRIVATE_PROMPT,
    disabled = false,
    busy = false,
  } = options;
  const input = new TestElement('textarea', {
    id: 'ask-input',
    'data-lexical-editor': 'true',
  });
  input.value = prompt;

  const send = new TestElement('button', {
    'aria-label': 'Submit',
    'data-testid': 'submit-button',
  }, { disabled });
  const busyControl = busy
    ? new TestElement('button', { 'aria-label': 'Stop generating answer' })
    : null;

  return nestedComposer({ input, send, busyControl });
}

function harnessFor(provider, options = {}) {
  const hostname = provider === 'claude' ? 'claude.ai' : 'www.perplexity.ai';
  return createContentScriptHarness({
    hostname,
    pathname: `/chat/${PRIVATE_PATH_SEGMENT}`,
    ...options,
  });
}

function plainMessages(harness) {
  return JSON.parse(JSON.stringify(harness.messages));
}

function emitNetworkSend(harness, provider, eventId = `${provider}:request-1`) {
  harness.emitWindowEvent('__gptandme_send', {
    detail: { provider, eventId, model: provider === 'claude' ? 'sonnet' : 'sonar' },
  });
}

function assertSingleOpaqueNetworkTick(harness, provider) {
  const messages = plainMessages(harness);
  assert.equal(messages.length, 1, 'one observed request must produce exactly one tick');
  const [message] = messages;
  assert.equal(message.type, 'tick');
  assert.equal(message.provider, provider);
  assert.equal(message.reason, `${provider}-network`);
  assert.equal(message.eventId, `${provider}:request-1`);
  assert.match(message.sessionId, new RegExp(`^${provider}:page-[^/:]+$`));
  assert.equal(JSON.stringify(message).includes(PRIVATE_PROMPT), false);
  assert.equal(JSON.stringify(message).includes(PRIVATE_PATH_SEGMENT), false);
}

for (const provider of ['claude', 'perplexity']) {
  const buildComposer = provider === 'claude' ? claudeComposer : perplexityComposer;

  describe(`${provider} request-based counting`, () => {
    it('does not count composer actions until a request is observed', () => {
      const harness = harnessFor(provider, { deferTimers: true });
      const { input, clickTarget, root } = buildComposer();
      harness.dispatch('keydown', enterEvent(input));
      harness.dispatch('click', { target: clickTarget });
      harness.dispatch('submit', { target: root });
      harness.runTimers();
      assert.deepEqual(harness.messages, []);

      emitNetworkSend(harness, provider);
      harness.runTimers();
      assertSingleOpaqueNetworkTick(harness, provider);
    });

    it('does not double-count when a request is observed before its DOM event', () => {
      const harness = harnessFor(provider, { deferTimers: true });
      const { input, clickTarget } = buildComposer();
      emitNetworkSend(harness, provider);
      harness.dispatch('keydown', enterEvent(input));
      harness.dispatch('click', { target: clickTarget });
      harness.runTimers();
      assertSingleOpaqueNetworkTick(harness, provider);
    });

    it('counts a queued request only once after a long delay', () => {
      const harness = harnessFor(provider, { deferTimers: true });
      const { clickTarget } = buildComposer({ busy: true, queued: true });
      harness.dispatch('click', { target: clickTarget });
      harness.runTimers();
      harness.setNow(301_000);
      assert.deepEqual(harness.messages, []);
      emitNetworkSend(harness, provider);
      harness.runTimers();
      assertSingleOpaqueNetworkTick(harness, provider);
    });

    it('forwards distinct rapid requests without time-window suppression', () => {
      const harness = harnessFor(provider, { deferTimers: true });
      for (const suffix of ['one', 'two']) emitNetworkSend(harness, provider, `${provider}:${suffix}`);
      assert.deepEqual(harness.messages.map(message => message.eventId), [`${provider}:one`, `${provider}:two`]);
    });
  });
}

describe('page-network to content-script bridge', () => {
  it('ignores malformed and wrong-provider page events', () => {
    const harness = harnessFor('claude', { deferTimers: true });
    harness.emitWindowEvent('__gptandme_send', { detail: null });
    harness.emitWindowEvent('__gptandme_send', {
      detail: { provider: 'perplexity', eventId: 'perplexity:wrong-provider' },
    });
    harness.emitWindowEvent('__gptandme_send', { detail: { provider: 'claude' } });
    assert.deepEqual(harness.messages, []);
  });
});
