// popup.js

const shared = typeof GptAndMeShared !== 'undefined'
  ? GptAndMeShared
  : (typeof module !== 'undefined' && module.exports ? require('./shared') : {});

const {
  PROVIDERS,
  buildUsageCsv,
  getMonthTotal,
  getProviderCountsForDate,
  getProviderTotals,
  getRecentDays,
  getWeekTotal,
  isSupportedHost,
  parseUsageCsv,
  siteConfigForHost,
  sumCounts,
  todayKey,
} = shared;

const STORAGE_DEFAULTS = {
  byDate: {},
  byModel: {},
  byProviderModel: {},
  byThinkingProviderModel: {},
  byHour: {},
  sessions: {},
  total: 0,
  showPageCounter: true,
  lastCountedAt: null,
  lastCountReason: null,
  lastCountSite: null,
  lastCountModel: null,
  lastCountSessionId: null,
  lastSeenAt: null,
  lastSeenSite: null,
  extensionVersion: null,
  storageSchemaVersion: null,
  lastIncrementKey: null,
  lastIncrementAt: 0,
  recentEvents: {},
  recentThinkingEvents: {},
};
const SUPPORTED_BACKUP_SCHEMA_VERSION = 3;
const GROK_ORIGIN = 'https://grok.com/*';
function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(value);
}

function setOperationStatus(message, state = 'info') {
  const status = document.getElementById('importStatus');
  if (!status) return;
  status.textContent = String(message);
  status.setAttribute('data-state', state);
}

function sendPopupMessage(message, callback) {
  try {
    chrome.runtime.sendMessage(message, (response) => {
      const runtimeError = chrome.runtime?.lastError;
      if (runtimeError) {
        callback({ ok: false, error: runtimeError.message || 'Extension request failed.' });
        return;
      }
      callback(response || { ok: false, error: 'The extension did not respond.' });
    });
  } catch (error) {
    callback({ ok: false, error: error?.message || 'Extension request failed.' });
  }
}

function askForConfirmation(message) {
  try {
    return typeof globalThis.confirm === 'function' && globalThis.confirm(message);
  } catch (_) {
    return false;
  }
}

function setButtonBusy(button, busy) {
  if (button) button.disabled = Boolean(busy);
}

function manifestVersion() {
  try {
    return chrome.runtime?.getManifest?.().version || 'Unknown';
  } catch (_) {
    return 'Unknown';
  }
}

function getDisplayVersion(data = {}) {
  return manifestVersion();
}

function formatTime(iso) {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatReason(reason) {
  const labels = {
    'chatgpt-network': 'Network',
    'chatgpt-network-upgrade': 'Network correction',
    'claude-network': 'Network',
    'perplexity-network': 'Network',
    'grok-network': 'Network',
    network: 'Network',
    'content-tick': 'Page event',
    'dom-event': 'Page event',
    'chatgpt-dom-fallback': 'Page fallback',
    'claude-dom-fallback': 'Page fallback',
    'perplexity-dom-fallback': 'Page fallback',
    'grok-dom-fallback': 'Page fallback',
    stored: 'Recorded',
  };
  return labels[reason] || reason || 'None';
}

function normalizeLastCounted(storageData = {}, backgroundStatus = null) {
  const sources = [
    backgroundStatus?.status,
    backgroundStatus?.diagnostics,
    backgroundStatus,
    storageData.diagnostics,
    storageData.lastDiagnostics,
    storageData,
  ].filter((source) => source && typeof source === 'object');

  for (const source of sources) {
    const at = source.lastCountedAt || source.countedAt || source.at || source.time || source.timestamp;
    const reason = source.lastCountReason ||
      source.lastCountedReason ||
      source.countReason ||
      source.reason ||
      source.source ||
      '';
    if (at) return { at, reason: String(reason || '') };
  }

  return null;
}

function unavailableSiteInfo() {
  return { supported: null, host: '', site: '', label: 'Unavailable' };
}

function findSupportedSite(url) {
  if (!url) return unavailableSiteInfo();

  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    return unavailableSiteInfo();
  }

  const host = parsed.hostname;
  const site = siteConfigForHost?.(host)?.name || '';
  const supported = parsed.protocol === 'https:' && Boolean(site || isSupportedHost(host));
  const fallbackLabel = host || parsed.protocol.replace(':', '');

  return {
    supported,
    host,
    site,
    label: `${fallbackLabel} ${supported ? 'supported' : 'unsupported'}`,
  };
}

function renderDiagnostics(data = {}) {
  const lastCounted = normalizeLastCounted(data);
  setText('lastCounted', formatTime(lastCounted?.at));
  setText('lastReason', formatReason(lastCounted?.reason));
  setText('version', getDisplayVersion(data));
}

function requestBackgroundStatus(callback) {
  if (!chrome.runtime?.sendMessage) {
    callback(null);
    return;
  }

  try {
    chrome.runtime.sendMessage({ type: 'getStatus' }, (response) => {
      if (chrome.runtime?.lastError || !response?.ok || !response.status) {
        callback(null);
        return;
      }
      callback(response.status);
    });
  } catch (_) {
    callback(null);
  }
}

function pageCounterToggle() {
  return document.getElementById('pageCounterToggle') || document.getElementById('showPageCounter');
}

function renderGrokAccess(enabled, message = '') {
  const toggle = document.getElementById('grokAccessToggle');
  const status = document.getElementById('grokAccessState');
  if (toggle) {
    toggle.checked = Boolean(enabled);
    toggle.disabled = false;
  }
  if (status) {
    status.textContent = message || (
      enabled
        ? 'Enabled. Reload any Grok tabs opened before access was granted.'
        : 'Off. Turn on to allow counting on grok.com.'
    );
  }
}

function updateGrokAccessControl() {
  const toggle = document.getElementById('grokAccessToggle');
  if (!toggle) return;
  if (!chrome.permissions?.contains) {
    toggle.disabled = true;
    setText('grokAccessState', 'Unavailable in this browser.');
    return;
  }

  chrome.permissions.contains({ origins: [GROK_ORIGIN] }, (enabled) => {
    const error = chrome.runtime?.lastError;
    if (error) {
      toggle.disabled = true;
      setText('grokAccessState', error.message || 'Could not check Grok access.');
      return;
    }
    renderGrokAccess(enabled);
  });
}

function changeGrokAccess(enabled) {
  const toggle = document.getElementById('grokAccessToggle');
  if (!toggle || !chrome.permissions) return;
  toggle.disabled = true;
  setText('grokAccessState', enabled ? 'Requesting access…' : 'Removing access…');

  const method = enabled ? 'request' : 'remove';
  chrome.permissions[method]({ origins: [GROK_ORIGIN] }, (changed) => {
    const error = chrome.runtime?.lastError;
    if (error || (enabled && !changed)) {
      renderGrokAccess(!enabled, error?.message || 'Grok access was not granted.');
      return;
    }

    sendPopupMessage({ type: 'syncGrokAccess' }, (response) => {
      if (!response?.ok) {
        renderGrokAccess(
          enabled,
          response?.error || 'Access changed, but Grok counting could not be configured.'
        );
        return;
      }
      renderGrokAccess(
        response.enabled,
        response.enabled
          ? 'Enabled. Reload any Grok tabs opened before access was granted.'
          : 'Off. Reload any open Grok tabs to remove previously loaded counting scripts.'
      );
      updateActiveTabStatus();
    });
  });
}

function formatCount(value) {
  return Number(value || 0).toLocaleString();
}

function renderSparkline(values, now = new Date()) {
  const container = document.getElementById('sparkline');
  if (!container) return;
  container.replaceChildren();
  const max = Math.max(1, ...values.map((value) => Number(value || 0)));
  const descriptions = [];
  values.forEach((value, index) => {
    const date = new Date(now);
    date.setDate(now.getDate() - (values.length - 1 - index));
    const dateLabel = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
    const count = Number(value || 0);
    const isToday = index === values.length - 1;
    const day = document.createElement('div');
    day.className = `chart-day${isToday ? ' is-today' : ''}`;
    day.title = `${dateLabel}: ${pluralize(count, 'prompt')}`;
    day.setAttribute('aria-hidden', 'true');
    const number = document.createElement('span');
    number.className = 'chart-count';
    number.textContent = formatCount(count);
    const track = document.createElement('div');
    track.className = 'chart-track';
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.style.height = `${count ? Math.max(4, Math.round(count / max * 100)) : 0}%`;
    track.append(bar);
    const label = document.createElement('span');
    label.className = 'chart-label';
    label.textContent = isToday ? 'Today' : date.toLocaleDateString([], { weekday: 'short' });
    day.append(number, track, label);
    container.append(day);
    descriptions.push(`${dateLabel}, ${pluralize(count, 'prompt')}`);
  });
  container.setAttribute('aria-label', `Last ${values.length} days: ${descriptions.join('; ')}`);
  const sum = values.reduce((total, n) => total + Number(n || 0), 0);
  setText('activitySummary', `${formatCount(sum)} ${sum === 1 ? 'prompt' : 'prompts'}`);
}

function updateProviderBreakdown(data, todayDate) {
  const container = document.getElementById('providerBreakdown');
  if (!container || !PROVIDERS) return;
  const todayCounts = getProviderCountsForDate(
    data.byDate,
    data.byProviderModel,
    todayDate
  );
  const allTimeCounts = getProviderTotals(data.byDate, data.byProviderModel);
  const providerOrder = ['chatgpt', 'claude', 'gemini', 'perplexity', 'grok', 'unknown'];

  container.replaceChildren();
  for (const provider of providerOrder) {
    const today = Number(todayCounts[provider] || 0);
    const total = Number(allTimeCounts[provider] || 0);
    if (provider === 'unknown' && today === 0 && total === 0) continue;

    const row = document.createElement('div');
    row.className = `service-row${today > 0 ? ' has-activity' : ''}`;
    row.setAttribute('data-provider', provider);

    const label = document.createElement('div');
    label.textContent = PROVIDERS[provider]?.label || provider;

    const todayValue = document.createElement('div');
    todayValue.textContent = formatCount(today);
    todayValue.setAttribute('aria-label', `${today} today`);

    const totalValue = document.createElement('div');
    totalValue.textContent = formatCount(total);
    totalValue.setAttribute('aria-label', `${total} total`);

    row.append(label, todayValue, totalValue);
    container.append(row);
  }
}

function applySiteStatus(siteInfo, state = '') {
  const statusEl = document.getElementById('statusValue');
  const supported = siteInfo.supported === true;
  const requiresAccess = siteInfo.requiresAccess === true;
  const unavailable = siteInfo.supported === null;
  const ready = state === 'ready';
  const needsReload = state === 'reload';
  const statusClass = requiresAccess || needsReload ? 'unsupported'
    : ready ? 'supported' : 'unknown';
  const label = requiresAccess ? 'Grok access off' : needsReload ? 'Reload chat tab'
    : ready ? 'Ready to count' : unavailable ? 'Site unavailable'
    : supported ? 'Supported site' : 'Browse your stats';
  const hint = requiresAccess ? 'Enable Grok in Settings, then reload your Grok tab.'
    : needsReload ? 'Reload this chat tab to activate the current counter.'
    : ready ? `New prompts on ${siteInfo.site || siteInfo.host} count automatically.`
    : unavailable ? 'Open a supported chat website to count new prompts.'
    : supported ? 'Reload the chat tab if new sends are not being counted.'
    : 'Your history is here. New prompts count on supported chat websites.';
  setText('currentSite', siteInfo.label);
  setText('statusValue', label);
  setText('siteHint', hint);
  if (statusEl) statusEl.className = `pill ${statusClass}`;
}

function checkContentScript(tab, siteInfo) {
  if (!siteInfo.supported || !Number.isInteger(tab?.id) || !chrome.tabs?.sendMessage) {
    applySiteStatus(siteInfo);
    return;
  }
  try {
    chrome.tabs.sendMessage(tab.id, { type: 'getCounterStatus' }, (response) => {
      const error = chrome.runtime?.lastError;
      const ready = !error && response?.ok && response.version === manifestVersion();
      applySiteStatus(siteInfo, ready ? 'ready' : 'reload');
    });
  } catch (_) {
    applySiteStatus(siteInfo, 'reload');
  }
}

function updateActiveTabStatus() {
  if (!chrome.tabs?.query) {
    applySiteStatus(unavailableSiteInfo());
    return;
  }
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (chrome.runtime?.lastError) {
      applySiteStatus(unavailableSiteInfo());
      return;
    }
    const tab = tabs?.[0];
    const info = findSupportedSite(tab?.url);
    if (info.host !== 'grok.com' || !chrome.permissions?.contains) {
      checkContentScript(tab, info);
      return;
    }
    chrome.permissions.contains({ origins: [GROK_ORIGIN] }, (enabled) => {
      if (chrome.runtime?.lastError) {
        applySiteStatus(unavailableSiteInfo());
      } else if (!enabled) {
        applySiteStatus({ ...info, requiresAccess: true, label: 'grok.com access off' });
      } else {
        checkContentScript(tab, info);
      }
    });
  });
}

function updateDisplay() {
  chrome.storage.local.get(STORAGE_DEFAULTS, (data) => {
    if (chrome.runtime?.lastError || !data) {
      setOperationStatus(chrome.runtime?.lastError?.message || 'Could not load your counts. Reopen the popup to try again.', 'error');
      return;
    }
    const todayDate = todayKey();
    const byDate = data.byDate || {};
    const today = byDate[todayDate] || 0;
    const total = sumCounts(byDate);
    setText('today', formatCount(today));
    setText('todayUnit', Number(today) === 1 ? 'prompt' : 'prompts');
    setText('todayDate', new Date().toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }));
    setText('week', formatCount(getWeekTotal(byDate)));
    setText('month', formatCount(getMonthTotal(byDate)));
    setText('total', formatCount(total));
    const empty = document.getElementById('emptyState');
    if (empty) empty.hidden = total > 0;
    renderDiagnostics(data);
    const toggle = pageCounterToggle();
    if (toggle) toggle.checked = data.showPageCounter !== false;
    renderSparkline(getRecentDays(byDate, 7));
    updateProviderBreakdown({ ...data, byDate }, todayDate);
    requestBackgroundStatus((status) => {
      if (status) renderDiagnostics(status);
    });
  });
}

function downloadCsv() {
  chrome.storage.local.get({ byDate: {}, byModel: {}, byProviderModel: {} }, (data) => {
    if (chrome.runtime?.lastError) {
      setOperationStatus(chrome.runtime.lastError.message || 'Could not read stored data.', 'error');
      return;
    }
    const blob = new Blob([
      buildUsageCsv(data.byDate, data.byModel, data.byProviderModel),
    ], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'gptandme-usage.csv';
    a.click();
    URL.revokeObjectURL(url);
    setOperationStatus('Usage CSV downloaded. It contains dated counts, not a complete backup.', 'success');
  });
}

function downloadJsonBackup(button = null) {
  setButtonBusy(button, true);
  sendPopupMessage({ type: 'exportData' }, (response) => {
    setButtonBusy(button, false);
    if (!response?.ok || !response.export) {
      setOperationStatus(response?.error || 'Could not create a JSON backup.', 'error');
      return;
    }

    try {
      const blob = new Blob([
        `${JSON.stringify(response.export, null, 2)}\n`,
      ], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gptandme-backup-${todayKey()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setOperationStatus('Complete JSON backup downloaded.', 'success');
    } catch (error) {
      setOperationStatus(error?.message || 'Could not create a JSON backup.', 'error');
    }
  });
}

function csvImportSummary(parsed = {}, currentByDate = {}) {
  const overlappingDates = Object.entries(parsed.byDate || {})
    .filter(([date, count]) => Number(count || 0) > 0 && Number(currentByDate[date] || 0) > 0);
  return {
    overlappingDateCount: overlappingDates.length,
    importedOnOverlappingDates: overlappingDates.reduce(
      (sum, [, count]) => sum + Number(count || 0),
      0
    ),
  };
}

function importCsvText(text) {
  const parsed = parseUsageCsv(text);
  const importedTotal = sumCounts(parsed.byDate);

  if (importedTotal === 0) {
    setOperationStatus(parsed.errors[0] || 'No valid rows found.', 'error');
    return;
  }

  chrome.storage.local.get({ byDate: {} }, (current) => {
    if (chrome.runtime?.lastError) {
      setOperationStatus(chrome.runtime.lastError.message || 'Could not check existing data.', 'error');
      return;
    }

    const overlap = csvImportSummary(parsed, current.byDate);
    const overlapMessage = overlap.overlappingDateCount
      ? ` ${overlap.overlappingDateCount} existing date(s) overlap; ` +
        `${pluralize(overlap.importedOnOverlappingDates, 'prompt')} will be added on those dates.`
      : ' No imported dates currently overlap.';
    const confirmed = askForConfirmation(
      `Merge ${pluralize(importedTotal, 'prompt')} into existing data?` +
      `${overlapMessage} CSV imports add counts and cannot detect a previously imported file. ` +
      'Importing the same CSV again duplicates its counts.'
    );
    if (!confirmed) {
      setOperationStatus('CSV merge canceled. No data changed.', 'info');
      return;
    }

    setOperationStatus('Merging usage CSV…', 'info');
    sendPopupMessage({ type: 'importUsage', data: parsed }, (response) => {
      if (response?.ok) {
        const warning = parsed.errors.length ? ` ${parsed.errors.length} row(s) skipped.` : '';
        setOperationStatus(`Merged ${pluralize(importedTotal, 'prompt')}.${warning}`, 'success');
        updateDisplay();
      } else {
        setOperationStatus(response?.error || 'CSV merge failed.', 'error');
      }
    });
  });
}

function parseJsonBackup(text) {
  let payload;
  try {
    payload = JSON.parse(String(text));
  } catch (_) {
    throw new Error('Backup is not valid JSON.');
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Backup must contain a JSON object.');
  }
  if (
    payload.schemaVersion !== undefined &&
    (!Number.isSafeInteger(Number(payload.schemaVersion)) || Number(payload.schemaVersion) < 1)
  ) {
    throw new Error('Backup has an invalid schema version.');
  }
  if (Number(payload.schemaVersion || 0) > SUPPORTED_BACKUP_SCHEMA_VERSION) {
    throw new Error('Backup was created by a newer GPTandME version. Update the extension first.');
  }

  const data = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? payload.data
    : payload;
  const recognizableKeys = [
    'byDate',
    'byModel',
    'byProviderModel',
    'byThinkingProviderModel',
    'byHour',
    'sessions',
    'total',
  ];
  if (!recognizableKeys.some((key) => Object.hasOwn(data, key))) {
    throw new Error('This does not look like a GPTandME backup.');
  }
  return { payload, data };
}

function restoreJsonText(text) {
  let backup;
  try {
    backup = parseJsonBackup(text);
  } catch (error) {
    setOperationStatus(error?.message || 'Could not read JSON backup.', 'error');
    return;
  }

  const backupTotal = sumCounts(backup.data.byDate || {});
  const confirmed = askForConfirmation(
    `Restore this backup (${pluralize(backupTotal, 'prompt')})? ` +
    'It replaces current prompt counts, thinking-time aggregates, hours, sessions, settings, and diagnostics. This cannot be undone.'
  );
  if (!confirmed) {
    setOperationStatus('JSON restore canceled. No data changed.', 'info');
    return;
  }

  setOperationStatus('Restoring JSON backup…', 'info');
  sendPopupMessage({ type: 'importData', payload: backup.payload }, (response) => {
    if (response?.ok) {
      const restoredTotal = Number(response.import?.total ?? backupTotal);
      setOperationStatus(
        `Restored ${pluralize(restoredTotal, 'prompt')}. Existing local data was replaced.`,
        'success'
      );
      updateDisplay();
    } else {
      setOperationStatus(response?.error || 'JSON restore failed.', 'error');
    }
  });
}

function requestReset(type, button = null) {
  const resetToday = type === 'resetToday';
  const message = resetToday
    ? 'Reset today’s data? This deletes today’s prompt, hourly, and thinking-time aggregates and clears session and recent diagnostic history. Other dated counts remain. This cannot be undone.'
    : 'Reset all usage data? This deletes all prompt counts, thinking-time aggregates, hourly counts, sessions, and recent diagnostics stored by GPTandME. This cannot be undone.';

  if (!askForConfirmation(message)) {
    setOperationStatus('Reset canceled. No data changed.', 'info');
    return;
  }

  setButtonBusy(button, true);
  setOperationStatus(resetToday ? 'Resetting today’s data…' : 'Resetting all usage data…', 'info');
  sendPopupMessage({ type }, (response) => {
    setButtonBusy(button, false);
    if (response?.ok) {
      setOperationStatus(
        resetToday
          ? 'Today’s prompt and thinking-time data plus session history were reset.'
          : 'All locally stored usage data was reset.',
        'success'
      );
      updateDisplay();
    } else {
      setOperationStatus(response?.error || 'Reset failed.', 'error');
    }
  });
}

function startPopup() {
  updateDisplay();
  updateActiveTabStatus();
  updateGrokAccessControl();
  if (typeof setInterval === 'function') {
    let displayedDate = todayKey();
    setInterval(() => {
      const date = todayKey();
      if (date !== displayedDate) {
        displayedDate = date;
        updateDisplay();
      }
    }, 30000);
  }

  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (
      namespace === 'local' &&
      (
        changes.byDate ||
        changes.total ||
        changes.byModel ||
        changes.byProviderModel ||
        changes.byThinkingProviderModel ||
        changes.byHour ||
        changes.sessions ||
        changes.showPageCounter ||
        changes.lastCountedAt ||
        changes.lastCountReason ||
        changes.lastSeenSite ||
        changes.lastSeenAt
      )
    ) {
      updateDisplay();
    }
  });

  const toggle = pageCounterToggle();
  if (toggle) {
    toggle.addEventListener('change', (event) => {
      const checked = event.target.checked;
      chrome.storage.local.set({ showPageCounter: checked }, () => {
        if (chrome.runtime?.lastError) {
          toggle.checked = !checked;
          setOperationStatus(chrome.runtime.lastError.message || 'Could not save this setting.', 'error');
        }
      });
    });
  }

  const grokAccessToggle = document.getElementById('grokAccessToggle');
  if (grokAccessToggle) {
    grokAccessToggle.addEventListener('change', (event) => {
      changeGrokAccess(event.target.checked);
    });
  }

  const resetToday = document.getElementById('resetToday');
  if (resetToday) resetToday.addEventListener('click', () => {
    requestReset('resetToday', resetToday);
  });

  const resetAll = document.getElementById('resetAll');
  if (resetAll) resetAll.addEventListener('click', () => {
    requestReset('resetAll', resetAll);
  });

  const downloadCsvButton = document.getElementById('downloadCsv');
  if (downloadCsvButton) downloadCsvButton.addEventListener('click', downloadCsv);

  const downloadJsonButton = document.getElementById('downloadJson');
  if (downloadJsonButton) downloadJsonButton.addEventListener('click', () => {
    downloadJsonBackup(downloadJsonButton);
  });

  const importCsvButton = document.getElementById('importCsv');
  const importCsvInput = document.getElementById('importCsvInput');
  if (importCsvButton && importCsvInput) {
    importCsvButton.addEventListener('click', () => {
      importCsvInput.click();
    });
  }

  if (importCsvInput) importCsvInput.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      importCsvText(await file.text());
    } catch (_) {
      setOperationStatus('Could not read CSV.', 'error');
    } finally {
      event.target.value = '';
    }
  });

  const restoreJsonButton = document.getElementById('restoreJson');
  const restoreJsonInput = document.getElementById('restoreJsonInput');
  if (restoreJsonButton && restoreJsonInput) {
    restoreJsonButton.addEventListener('click', () => {
      restoreJsonInput.click();
    });
  }

  if (restoreJsonInput) restoreJsonInput.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      restoreJsonText(await file.text());
    } catch (_) {
      setOperationStatus('Could not read JSON backup.', 'error');
    } finally {
      event.target.value = '';
    }
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', startPopup);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    findSupportedSite,
    formatReason,
    formatTime,
    normalizeLastCounted,
    csvImportSummary,
    parseJsonBackup,
  };
}
