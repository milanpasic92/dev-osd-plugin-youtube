/*
 * DevOsd YouTube plugin settings page (separate WebView2 window opened from
 * the host Plugins tab via manifest settingsEntry).
 * API key: bridge secret 'youtube_api_key' (never echoed in full or logged).
 * Options: bridge storage yt.settings.v1. Clear cache/history removes only
 * yt.cache.* (via yt.cache.index.v1) and yt.history.v1.
 */
(function () {
  'use strict';

  var bridge = window.DevOsdBridge;
  var store = window.YTStore;
  var api = window.YTApi;
  var KEY_NAME = 'youtube_api_key';

  var els = {};
  var testingKey = false;

  function byId(id) {
    return document.getElementById(id);
  }

  function errCode(err) {
    return err && typeof err.code === 'string' && err.code ? err.code : (err && err.message ? String(err.message).slice(0, 120) : 'error');
  }

  function logInfo(message) {
    bridge.log('info', String(message).slice(0, 500));
  }

  function logError(message) {
    bridge.log('error', String(message).slice(0, 500));
  }

  function showNotice(el, text, tone) {
    if (!el) return;
    el.className = 'notice' + (tone ? ' ' + tone : '');
    el.textContent = text;
    el.classList.remove('hidden');
  }

  function hideNotice(el) {
    if (!el) return;
    el.classList.add('hidden');
    el.textContent = '';
  }

  function byteLength(text) {
    if (window.TextEncoder) return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  function cacheDom() {
    els.globalNotice = byId('global-notice');
    els.keyStatus = byId('key-status');
    els.keyInput = byId('key-input');
    els.btnSaveKey = byId('btn-save-key');
    els.btnTestKey = byId('btn-test-key');
    els.btnClearKey = byId('btn-clear-key');
    els.keyNotice = byId('key-notice');
    els.optionsForm = byId('options-form');
    els.optResults = byId('opt-results');
    els.optSafeSearch = byId('opt-safesearch');
    els.optRegion = byId('opt-region');
    els.optAutoplay = byId('opt-autoplay');
    els.optPause = byId('opt-pause');
    els.optHistory = byId('opt-history');
    els.btnSaveOptions = byId('btn-save-options');
    els.optionsNotice = byId('options-notice');
    els.btnClearData = byId('btn-clear-data');
    els.dataNotice = byId('data-notice');
    els.aboutNotice = byId('about-notice');
    els.btnCloseWindow = byId('btn-close-window');
    els.footerVersion = byId('footer-version');
    els.devBadgeSlot = byId('dev-badge-slot');
  }

  async function refreshKeyStatus() {
    els.keyStatus.textContent = 'Checking…';
    els.keyStatus.className = 'status-pill';
    try {
      var res = await bridge.secret.get(KEY_NAME);
      var configured = !!(res && typeof res.value === 'string' && res.value.trim().length > 0);
      els.keyStatus.textContent = configured ? 'Configured' : 'Not configured';
      els.keyStatus.className = 'status-pill ' + (configured ? 'ok' : 'warn');
      els.btnClearKey.disabled = !configured;
    } catch (err) {
      els.keyStatus.textContent = 'Unavailable';
      els.keyStatus.className = 'status-pill warn';
      els.btnClearKey.disabled = true;
      showNotice(els.keyNotice, 'Could not read API key status: ' + errCode(err), 'crit');
      logError('secret.get failed: ' + errCode(err));
    }
  }

  async function handleSaveKey() {
    var value = els.keyInput.value.trim();
    if (!value) {
      showNotice(els.keyNotice, 'Enter an API key first.', 'warn');
      return;
    }
    if (byteLength(value) > 2560) {
      showNotice(els.keyNotice, 'API key is too long (max 2560 bytes).', 'crit');
      return;
    }
    els.btnSaveKey.disabled = true;
    try {
      await bridge.secret.set(KEY_NAME, value);
      els.keyInput.value = '';
      await refreshKeyStatus();
      showNotice(els.keyNotice, 'API key saved to Windows Credential Manager. Use Test key to verify it (1 quota unit).', 'ok');
      logInfo('API key saved');
    } catch (err) {
      showNotice(els.keyNotice, 'Could not save API key: ' + errCode(err), 'crit');
      logError('secret.set failed: ' + errCode(err));
    } finally {
      els.btnSaveKey.disabled = false;
    }
  }

  async function handleTestKey() {
    if (testingKey) return;
    testingKey = true;
    var oldLabel = els.btnTestKey.textContent;
    els.btnTestKey.disabled = true;
    els.btnTestKey.textContent = 'Testing…';
    try {
      var key = els.keyInput.value.trim();
      if (!key) {
        try {
          var res = await bridge.secret.get(KEY_NAME);
          if (res && typeof res.value === 'string') key = res.value.trim();
        } catch (err) {
          showNotice(els.keyNotice, 'Could not read the saved API key: ' + errCode(err), 'crit');
          logError('secret.get failed: ' + errCode(err));
          return;
        }
      }
      if (!key) {
        showNotice(els.keyNotice, 'Enter an API key above or save one first.', 'warn');
        return;
      }
      showNotice(els.keyNotice, 'Testing key with videos.list (1 quota unit)…', '');
      var result = await api.testKey(key);
      key = '';
      var message = result.itemCount > 0
        ? 'Key OK — videos.list returned the test video (1 unit).'
        : 'Key accepted by YouTube — videos.list responded with 0 items for the test ID (1 unit).';
      showNotice(els.keyNotice, message, 'ok');
      logInfo('test key OK');
    } catch (err) {
      var text = err && err.userMessage ? err.userMessage : 'Key test failed.';
      showNotice(els.keyNotice, text, 'crit');
      logError('test key failed: ' + errCode(err));
    } finally {
      testingKey = false;
      els.btnTestKey.disabled = false;
      els.btnTestKey.textContent = oldLabel;
    }
  }

  async function handleClearKey() {
    els.btnClearKey.disabled = true;
    try {
      await bridge.secret.delete(KEY_NAME);
      els.keyInput.value = '';
      await refreshKeyStatus();
      showNotice(els.keyNotice, 'API key removed from Windows Credential Manager.', 'ok');
      logInfo('API key cleared');
    } catch (err) {
      showNotice(els.keyNotice, 'Could not clear API key: ' + errCode(err), 'crit');
      logError('secret.delete failed: ' + errCode(err));
      els.btnClearKey.disabled = false;
    }
  }

  function ensureRegionOption(code) {
    if (!code || code === 'auto') return;
    var exists = false;
    var options = els.optRegion.options;
    for (var i = 0; i < options.length; i++) {
      if (options[i].value === code) {
        exists = true;
        break;
      }
    }
    if (!exists) {
      var option = document.createElement('option');
      option.value = code;
      option.textContent = code;
      els.optRegion.appendChild(option);
    }
  }

  function fillOptionsForm(settings) {
    els.optResults.value = String(settings.resultsPerPage);
    els.optSafeSearch.value = settings.safeSearch;
    ensureRegionOption(settings.regionCode);
    els.optRegion.value = settings.regionCode;
    els.optAutoplay.checked = !!settings.autoplayNext;
    els.optPause.checked = !!settings.pauseOnCollapse;
    els.optHistory.value = String(settings.historySize);
  }

  async function loadOptionsForm() {
    var settings = await store.loadSettings();
    fillOptionsForm(settings);
  }

  function readOptionsForm() {
    return {
      resultsPerPage: Number(els.optResults.value),
      safeSearch: els.optSafeSearch.value,
      regionCode: els.optRegion.value,
      autoplayNext: !!els.optAutoplay.checked,
      pauseOnCollapse: !!els.optPause.checked,
      historySize: Number(els.optHistory.value)
    };
  }

  async function handleSaveOptions(event) {
    event.preventDefault();
    els.btnSaveOptions.disabled = true;
    try {
      var savedOptions = readOptionsForm();
      var normalized = await store.saveSettings(savedOptions);
      fillOptionsForm(normalized);
      showNotice(els.optionsNotice, 'Options saved.', 'ok');
      logInfo('options saved');
    } catch (err) {
      showNotice(els.optionsNotice, 'Could not save options: ' + errCode(err), 'crit');
      logError('options save failed: ' + errCode(err));
    } finally {
      els.btnSaveOptions.disabled = false;
    }
  }

  async function handleClearData() {
    els.btnClearData.disabled = true;
    try {
      var result = await store.clearCacheAndHistory();
      var message = 'Cache and history cleared (' + result.cacheRemoved + ' cache entries' +
        (result.historyCleared ? ', history removed' : ', history already empty') +
        '). Playback state/history, options and API key kept.';
      showNotice(els.dataNotice, message, 'ok');
      logInfo('cache & history cleared from settings');
    } catch (err) {
      showNotice(els.dataNotice, 'Could not clear cache & history: ' + errCode(err), 'crit');
      logError('clear cache failed: ' + errCode(err));
    } finally {
      els.btnClearData.disabled = false;
    }
  }

  function bindExternalLinks() {
    var links = document.querySelectorAll('[data-external]');
    for (var i = 0; i < links.length; i++) {
      links[i].addEventListener('click', function (event) {
        event.preventDefault();
        var link = event.currentTarget;
        var url = link ? link.getAttribute('data-external') : '';
        if (!url || url.indexOf('https://') !== 0) return;
        hideNotice(els.globalNotice);
        bridge.openExternal(url).catch(function (err) {
          logError('open_external failed: ' + errCode(err));
          showNotice(els.globalNotice, 'Could not open browser. Open manually: ' + url, 'warn');
        });
      });
    }
  }

  function bindEvents() {
    els.btnSaveKey.addEventListener('click', handleSaveKey);
    els.btnTestKey.addEventListener('click', handleTestKey);
    els.btnClearKey.addEventListener('click', handleClearKey);
    els.optionsForm.addEventListener('submit', handleSaveOptions);
    els.btnClearData.addEventListener('click', handleClearData);
    els.btnCloseWindow.addEventListener('click', function () {
      try {
        window.close();
      } catch (err) {
        // ignore; the user can close the window with the title bar
      }
    });
    els.keyInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        handleSaveKey();
      }
    });
    bindExternalLinks();
  }

  async function init() {
    cacheDom();
    bindEvents();
    if (bridge.isMock && els.devBadgeSlot) {
      var badge = document.createElement('span');
      badge.className = 'dev-badge';
      badge.textContent = 'dev mock';
      els.devBadgeSlot.appendChild(badge);
    }
    bridge.info().then(function (info) {
      if (info && els.footerVersion) {
        els.footerVersion.textContent = (info.name || 'YouTube') + ' plugin v' + (info.version || '?') +
          ' · plugin API ' + (info.pluginApi || '?') + (info.hostVersion ? ' · host ' + info.hostVersion : '');
      }
    }).catch(function () {});
    await Promise.all([refreshKeyStatus(), loadOptionsForm()]);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
