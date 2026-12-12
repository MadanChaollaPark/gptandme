import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function readJson(relativePath) {
  return JSON.parse(read(relativePath));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sorted(values) {
  return [...values].sort();
}

function assertSameValues(actual, expected, label) {
  assert(
    JSON.stringify(sorted(actual)) === JSON.stringify(sorted(expected)),
    `${label} mismatch: expected ${JSON.stringify(sorted(expected))}, got ${JSON.stringify(sorted(actual))}`
  );
}

function assertMatches(source, pattern, label) {
  assert(pattern.test(source), label);
}

function assertIncludes(source, needle, label) {
  assert(source.includes(needle), label || `expected source to include ${needle}`);
}

function assertNotIncludes(source, needle, label) {
  assert(!source.includes(needle), label || `expected source not to include ${needle}`);
}

const manifest = readJson('manifest.json');
const packageJson = readJson('package.json');
const version = manifest.version;
const targetVersion = '1.6.1';
const contentMatches = manifest.content_scripts.flatMap((entry) => entry.matches || []);
const background = read('background.js');
const content = read('content.js');
const inject = read('inject.js');
const popup = read('popup.js');
const popupHtml = read('popup.html');
const shared = read('shared.js');

assert(version === packageJson.version, 'manifest and package versions must match');
assert(version === targetVersion, `release target must be ${targetVersion}`);
assert(manifest.incognito === 'not_allowed', 'incognito must remain explicitly not_allowed');
assertSameValues(
  manifest.permissions || [],
  ['activeTab', 'alarms', 'scripting', 'storage', 'webRequest'],
  'named permissions'
);
assertSameValues(
  manifest.host_permissions || [],
  ['https://chat.openai.com/*', 'https://chatgpt.com/*'],
  'webRequest host permissions'
);
assertSameValues(
  manifest.optional_host_permissions || [],
  ['https://grok.com/*'],
  'optional Grok host permission'
);
assert(contentMatches.length > 0, 'manifest must declare content-script matches');
assert(
  contentMatches.every((pattern) => pattern.startsWith('https://')),
  'all content-script matches must be HTTPS-only'
);
assert(
  !contentMatches.includes('https://grok.com/*'),
  'Grok must not be a required static content-script match'
);

for (const needle of [
  'gptandme-grok-main',
  'gptandme-grok-isolated',
  'registerContentScripts',
  "world: 'MAIN'",
]) {
  assert(background.includes(needle), `background must configure optional Grok scripts: ${needle}`);
}

const privacy = read('privacy.html');
const publicPrivacy = read('docs/privacy.html');
assert(privacy === publicPrivacy, 'privacy.html and docs/privacy.html must be byte-for-byte identical');

const versionContracts = [
  ['README.md', `GPTandME ${version} requires`],
  ['docs/index.html', `version ${version}`],
  ['docs/privacy.html', `Version ${version}`],
  ['docs/support.html', `version ${version}`],
];
for (const [file, needle] of versionContracts) {
  assert(read(file).includes(needle), `${file} must contain current version text: ${needle}`);
}

// The focused counter removes fragile displays without discarding historical data.
for (const file of ['README.md', 'privacy.html', 'docs/index.html', 'docs/support.html', 'docs/release-checklist.md']) {
  const source = read(file);
  for (const needle of ['ChatGPT', 'CSV', 'JSON backup']) {
    assertIncludes(source, needle, `${file} must describe the current data contract: ${needle}`);
  }
  assertMatches(source, /legacy.*timing|timing.*legacy/i, `${file} must disclose legacy timing preservation`);
  assertMatches(source, /not backfilled/i, `${file} must disclose no historical backfill`);
}

for (const file of ['README.md', 'privacy.html', 'docs/index.html']) {
  const source = read(file);
  for (const needle of ['prompt text', 'response text', 'raw thinking labels', 'raw timing samples']) {
    assertIncludes(source, needle, `${file} must disclose not storing ${needle}`);
  }
}

for (const file of ['README.md', 'privacy.html']) {
  assertIncludes(read(file), 'Existing permissions are unchanged', `${file} must disclose unchanged permissions`);
}
assertIncludes(read('README.md'), 'does not update your installed extension', 'README must distinguish local source from an installed release');
assertIncludes(read('docs/release-checklist.md'), 'source until publication', 'release checklist must distinguish package checks from publication');

assertIncludes(background, 'const STORAGE_SCHEMA_VERSION = 3', 'storage schema must remain v3');
assertIncludes(background, 'const EXPORT_SCHEMA_VERSION = 3', 'JSON export schema must remain v3');
for (const key of ['byDate', 'byModel', 'byProviderModel', 'byThinkingProviderModel', 'byHour', 'sessions']) {
  assertIncludes(background, key, `background must retain historical data: ${key}`);
}
assertIncludes(background, 'byThinkingProviderModel: {}', 'storage defaults must preserve legacy thinking aggregates');
assertIncludes(background, 'recentThinkingEvents: {}', 'storage defaults must preserve legacy thinking deduplication compatibility');
assertIncludes(background, 'buildExportPayload', 'background must support complete JSON backup');
assertIncludes(background, "message.type === 'importData'", 'background must support complete JSON restore');
assertIncludes(shared, 'reportedCount', 'shared normalization must retain reported thinking counts');
assertIncludes(shared, 'totalMs', 'shared normalization must retain legacy timing totals');

// Old tabs can still send to the background compatibility handler until reloaded.
// New page scripts must not start measurements or emit thinking-time events.
assertMatches(
  background,
  /message\.type\s*===\s*['"]thinkingMetric['"][\s\S]{0,1000}parseThinkingMetric\(message,\s*context\)/,
  'legacy timing compatibility handler must validate its payload'
);
assertMatches(
  background,
  /message\.type\s*===\s*['"]thinkingMetric['"][\s\S]{0,3000}supportedSenderContext\(sender\)/,
  'legacy timing compatibility handler must validate the sender'
);
assertMatches(
  background,
  /function parseThinkingMetric[\s\S]{0,1000}context\.provider\s*!==\s*['"]chatgpt['"]/,
  'legacy timing compatibility must remain ChatGPT-only'
);
for (const source of [content, inject]) {
  assertNotIncludes(source, 'thinkingMetric', 'page scripts must not emit thinkingMetric messages');
  assertNotIncludes(source, 'thinkingMs', 'page scripts must not collect thinking durations');
}
for (const id of [
  'thinkingTodayTotal', 'thinkingTodayAverage', 'thinkingAllTimeTotal',
  'thinkingAllTimeAverage', 'thinkingSection', 'costSection', 'costToday',
  'costMonth', 'costTotal', 'last24', 'streak', 'modelBreakdown',
]) {
  assertNotIncludes(popupHtml, `id="${id}"`, `removed popup metric must stay absent: ${id}`);
}
assert(!/id="[^"\n]*(?:thinking|cost|session|streak|modelBreakdown|last24)[^"\n]*"/i.test(popupHtml), 'removed analytics panels must stay absent');
assert(!/renderThinking|estimateCost|renderCost|updateCost/i.test(popup), 'popup must not compute removed analytics');
assertNotIncludes(shared, 'estimateCost', 'shared helpers must not retain the removed API cost estimate');
for (const id of ['today', 'week', 'month', 'total', 'sparkline', 'providerBreakdown', 'pageCounterToggle', 'grokAccessToggle', 'downloadJson', 'restoreJson', 'downloadCsv', 'importCsv', 'resetToday', 'resetAll']) {
  assertIncludes(popupHtml, `id="${id}"`, `focused popup must retain: ${id}`);
}
assertMatches(shared, /date,provider,model,count/, 'CSV header must remain prompt counts only');
assertNotIncludes(shared, 'date,provider,model,count,thinking', 'CSV export must not add thinking columns');

for (const file of ['README.md', 'privacy.html', 'docs/index.html', 'docs/support.html']) {
  const source = read(file);
  assert(source.includes('Claude Code'), `${file} must disclose the browser-only Claude Code boundary`);
  assert(source.includes('Incognito'), `${file} must disclose the Incognito boundary`);
  assert(source.includes('JSON backup'), `${file} must disclose complete JSON backup behavior`);
  assertMatches(source, /submission|submitted/i, `${file} must describe submission-based counts`);
  assertIncludes(source, 'successful response', `${file} must distinguish counting from response success`);
  assertIncludes(source, 'request endpoint', `${file} must disclose provider-change detection limits`);
}

for (const file of ['README.md', 'privacy.html', 'docs/support.html']) {
  assert(
    read(file).includes('chaollapark@gmail.com'),
    `${file} must contain the support contact`
  );
}

for (const workflow of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
  const source = read(workflow);
  for (const match of source.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
    assert(
      /@[0-9a-f]{40}$/.test(match[1]),
      `${workflow} action must be pinned to a full commit SHA: ${match[1]}`
    );
  }
}

const releaseWorkflow = read('.github/workflows/release.yml');
assert(releaseWorkflow.includes('attest-build-provenance@'), 'release workflow must attest provenance');
assert(releaseWorkflow.includes('gptandme.zip.sha256'), 'release workflow must publish a checksum');
assert(releaseWorkflow.includes('GITHUB_REF_NAME'), 'release workflow must validate the version tag');
assert(releaseWorkflow.includes('tag_commit') && releaseWorkflow.includes('main_commit'), 'release tag must equal the exact main commit');
assert(releaseWorkflow.includes('gh release create'), 'release workflow must publish durable release assets');
assert(releaseWorkflow.includes('--draft'), 'release assets must be staged in a draft');
assert(releaseWorkflow.includes('gh release edit') && releaseWorkflow.includes('--draft=false'), 'release must publish only after assets are staged');
assert(releaseWorkflow.includes('Artifact SHA-256:'), 'release notes must record the ZIP checksum');
assert(releaseWorkflow.includes('persist-credentials: false'), 'checkout must not retain push credentials');
assert(!releaseWorkflow.includes('--clobber'), 'published release assets must never be overwritten');
assert(
  read('docs/release-checklist.md').includes('MadanChaollaPark.github.io'),
  'release checklist must identify the separate public Pages source'
);

console.log(`Verified GPTandME ${version} release contract`);
