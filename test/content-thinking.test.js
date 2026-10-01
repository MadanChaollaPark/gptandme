const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const shared = require('../shared');
const { TestElement } = require('./helpers');

function harness() {
  const listeners = new Map();
  const messages = [];
  const timers = [];
  const runtimeListeners = [];
  const observers = [];
  const document = {
    body: new TestElement('body'),
    documentElement: new TestElement('html'),
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    querySelectorAll(selector) { return this.body.querySelectorAll(selector); },
  };
  class MutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() {}
  }
  const context = {
    GptAndMeShared: shared, Element: TestElement, document, MutationObserver, URL,
    location: { hostname: 'chatgpt.com', pathname: '/', href: 'https://chatgpt.com/' },
    setTimeout(callback) { timers.push(callback); return timers.length; },
    window: { MutationObserver, addEventListener() {} },
    chrome: { runtime: {
      getManifest() { return { version: 'test-version' }; },
      onMessage: { addListener(callback) { runtimeListeners.push(callback); } },
      sendMessage(message) { messages.push(message); return Promise.resolve({ ok: true }); },
    } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8'), context);
  return { document, messages, observers, runtimeListeners, send() {
    const form = new TestElement('form');
    const input = new TestElement('textarea');
    input.textContent = 'fixture';
    form.append(input, new TestElement('button', { 'data-testid': 'send-button' }));
    document.body.append(form);
    for (const listener of listeners.get('keydown') || []) listener({ target: input, key: 'Enter' });
    for (const timer of timers.splice(0)) timer();
  } };
}

describe('removed thinking capture', () => {
  it('does not observe response text or emit speculative counts or thinking metrics', () => {
    const env = harness();
    env.send();
    const section = new TestElement('section', { 'data-turn': 'assistant', 'data-turn-id': 'test-turn' });
    const label = new TestElement('button');
    label.textContent = 'Thought for 22s';
    section.append(label);
    env.document.body.append(section);
    for (const observer of env.observers) observer.callback([]);
    assert.equal(env.messages.filter(message => message.type === 'tick').length, 0);
    assert.equal(env.messages.some(message => message.type === 'thinkingMetric'), false);
    assert.equal(env.observers.length, 0);
  });

  it('answers an active-tab readiness ping with the loaded script version', () => {
    const env = harness();
    let response;
    env.runtimeListeners[0]({ type: 'getCounterStatus' }, {}, result => { response = result; });
    assert.equal(response.ok, true);
    assert.equal(response.version, 'test-version');
    assert.deepEqual(env.messages, []);
  });
});
