/*
 * Plugin storage model (bridge storage.get/set/remove only; no key enumeration).
 * Keys:
 *   yt.settings.v1        options saved by the settings page
 *   yt.state.v1           internal playback history, current index, volume/muted, last position
 *   yt.history.v1         recently played metadata (ids/titles/timestamps only)
 *   yt.cache.index.v1     index of yt.cache.* keys + expiry (for purge/clear)
 *   yt.cache.*            API data caches (search 24h, channel id 30d, uploads 8h, video 7d)
 * API data is never kept longer than 30 days. No video/audio content is stored.
 */
(function () {
  'use strict';

  var bridge = window.DevOsdBridge;
  var DAY_MS = 24 * 60 * 60 * 1000;
  var MAX_API_CACHE_MS = 30 * DAY_MS;
  var SAFE_SEARCH_VALUES = ['none', 'moderate', 'strict'];

  var KEYS = {
    settings: 'yt.settings.v1',
    state: 'yt.state.v1',
    history: 'yt.history.v1',
    cacheIndex: 'yt.cache.index.v1'
  };

  var DEFAULTS = {
    resultsPerPage: 10,
    safeSearch: 'moderate',
    regionCode: 'auto',
    autoplayNext: true,
    pauseOnCollapse: false,
    historySize: 50
  };

  function errCode(err) {
    if (!err) return 'unknown';
    if (typeof err.code === 'string' && err.code) return err.code;
    if (typeof err.message === 'string' && err.message) return err.message.slice(0, 120);
    return 'unknown';
  }

  function logWarn(message) {
    try {
      bridge.log('warn', String(message).slice(0, 500));
    } catch (err) {
      // ignore logging failures
    }
  }

  function clampInt(value, min, max, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    n = Math.round(n);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function truncate(value, max) {
    var s = typeof value === 'string' ? value : '';
    return s.length > max ? s.slice(0, max) : s;
  }

  function normalizeSettings(raw) {
    var source = raw && typeof raw === 'object' ? raw : {};
    var safeSearch = SAFE_SEARCH_VALUES.indexOf(source.safeSearch) !== -1 ? source.safeSearch : DEFAULTS.safeSearch;
    var regionCode = typeof source.regionCode === 'string' ? source.regionCode.trim().toUpperCase() : DEFAULTS.regionCode;
    if (regionCode === 'AUTO' || regionCode === '') {
      regionCode = 'auto';
    } else if (!/^[A-Z]{2}$/.test(regionCode)) {
      regionCode = DEFAULTS.regionCode;
    }
    return {
      resultsPerPage: clampInt(source.resultsPerPage, 5, 25, DEFAULTS.resultsPerPage),
      safeSearch: safeSearch,
      regionCode: regionCode,
      autoplayNext: typeof source.autoplayNext === 'boolean' ? source.autoplayNext : DEFAULTS.autoplayNext,
      pauseOnCollapse: typeof source.pauseOnCollapse === 'boolean' ? source.pauseOnCollapse : DEFAULTS.pauseOnCollapse,
      historySize: clampInt(source.historySize, 10, 100, DEFAULTS.historySize)
    };
  }

  async function loadSettings() {
    try {
      var res = await bridge.storage.get(KEYS.settings);
      return normalizeSettings(res && res.value);
    } catch (err) {
      logWarn('settings load failed: ' + errCode(err));
      return normalizeSettings(null);
    }
  }

  async function saveSettings(raw) {
    var normalized = normalizeSettings(raw);
    await bridge.storage.set(KEYS.settings, normalized);
    return normalized;
  }

  async function loadState() {
    try {
      var res = await bridge.storage.get(KEYS.state);
      return res && res.value && typeof res.value === 'object' ? res.value : null;
    } catch (err) {
      logWarn('state load failed: ' + errCode(err));
      return null;
    }
  }

  async function saveState(state) {
    try {
      await bridge.storage.set(KEYS.state, state);
      return true;
    } catch (err) {
      logWarn('state save failed: ' + errCode(err));
      return false;
    }
  }

  function sanitizeHistoryEntry(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.videoId !== 'string' || !raw.videoId) return null;
    return {
      videoId: truncate(raw.videoId, 32),
      title: truncate(typeof raw.title === 'string' ? raw.title : '', 200),
      channelId: truncate(typeof raw.channelId === 'string' ? raw.channelId : '', 64),
      channelTitle: truncate(typeof raw.channelTitle === 'string' ? raw.channelTitle : '', 120),
      ts: typeof raw.ts === 'number' && isFinite(raw.ts) ? raw.ts : 0
    };
  }

  async function loadHistory() {
    try {
      var res = await bridge.storage.get(KEYS.history);
      var list = res && Array.isArray(res.value) ? res.value : [];
      var out = [];
      for (var i = 0; i < list.length && out.length < 100; i++) {
        var entry = sanitizeHistoryEntry(list[i]);
        if (entry) out.push(entry);
      }
      return out;
    } catch (err) {
      logWarn('history load failed: ' + errCode(err));
      return [];
    }
  }

  var historyQueue = Promise.resolve();

  function addHistory(entry, maxSize) {
    if (!entry || typeof entry.videoId !== 'string' || !entry.videoId) return Promise.resolve([]);
    var run = historyQueue.catch(function () {}).then(async function () {
      var size = clampInt(maxSize, 10, 100, DEFAULTS.historySize);
      var list = await loadHistory();
      var filtered = list.filter(function (item) {
        return item.videoId !== entry.videoId;
      });
      filtered.unshift({
        videoId: truncate(entry.videoId, 32),
        title: truncate(typeof entry.title === 'string' ? entry.title : '', 200),
        channelId: truncate(typeof entry.channelId === 'string' ? entry.channelId : '', 64),
        channelTitle: truncate(typeof entry.channelTitle === 'string' ? entry.channelTitle : '', 120),
        ts: Date.now()
      });
      filtered = filtered.slice(0, size);
      try {
        await bridge.storage.set(KEYS.history, filtered);
      } catch (err) {
        logWarn('history save failed: ' + errCode(err));
      }
      return filtered;
    });
    historyQueue = run.catch(function () {});
    return run;
  }

  var cacheIndexQueue = Promise.resolve();

  function withCacheIndexLock(task) {
    var run = cacheIndexQueue.catch(function () {}).then(task);
    cacheIndexQueue = run.catch(function () {});
    return run;
  }

  async function readCacheIndex() {
    var map = new Map();
    try {
      var res = await bridge.storage.get(KEYS.cacheIndex);
      var list = res && res.value;
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length; i++) {
          var item = list[i];
          if (item && typeof item.key === 'string' && item.key.indexOf('yt.cache.') === 0 &&
              typeof item.exp === 'number' && isFinite(item.exp)) {
            map.set(item.key, item.exp);
          }
        }
      }
    } catch (err) {
      logWarn('cache index load failed: ' + errCode(err));
    }
    return map;
  }

  async function writeCacheIndex(map) {
    var list = [];
    map.forEach(function (exp, key) {
      list.push({ key: key, exp: exp });
    });
    try {
      await bridge.storage.set(KEYS.cacheIndex, list);
    } catch (err) {
      logWarn('cache index save failed: ' + errCode(err));
    }
  }

  async function removeStorageKeys(keys) {
    var removed = 0;
    for (var i = 0; i < keys.length; i++) {
      try {
        await bridge.storage.remove(keys[i]);
        removed++;
      } catch (err) {
        logWarn('cache remove failed: ' + errCode(err));
      }
    }
    return removed;
  }

  function enforceCacheCaps(index) {
    var caps = [
      ['yt.cache.search.', 40],
      ['yt.cache.uploads.', 40],
      ['yt.cache.video.', 80],
      ['yt.cache.ch.', 100]
    ];
    var removed = [];
    caps.forEach(function (pair) {
      var prefix = pair[0];
      var cap = pair[1];
      var entries = [];
      index.forEach(function (exp, itemKey) {
        if (itemKey.indexOf(prefix) === 0) entries.push({ key: itemKey, exp: exp });
      });
      if (entries.length > cap) {
        entries.sort(function (a, b) {
          return a.exp - b.exp;
        });
        while (entries.length > cap) {
          var drop = entries.shift();
          index.delete(drop.key);
          removed.push(drop.key);
        }
      }
    });
    return removed;
  }

  async function cacheGet(key) {
    if (typeof key !== 'string' || key.indexOf('yt.cache.') !== 0) return null;
    try {
      var res = await bridge.storage.get(key);
      var value = res && res.value;
      if (!value || typeof value !== 'object') return null;
      var exp = typeof value.exp === 'number' && isFinite(value.exp) ? value.exp : 0;
      var now = Date.now();
      if (!exp || exp <= now || exp - now > MAX_API_CACHE_MS) return null;
      return value;
    } catch (err) {
      logWarn('cache read failed: ' + errCode(err));
      return null;
    }
  }

  async function cacheSet(key, ttlMs, data) {
    if (typeof key !== 'string' || key.indexOf('yt.cache.') !== 0) {
      throw new Error('invalid cache key');
    }
    var now = Date.now();
    var ttl = Number(ttlMs);
    if (!isFinite(ttl) || ttl <= 0) ttl = 60 * 1000;
    ttl = Math.min(ttl, MAX_API_CACHE_MS);
    var exp = now + ttl;
    var entry = Object.assign({}, data || {}, { ts: now, exp: exp });
    try {
      await bridge.storage.set(key, entry);
    } catch (err) {
      logWarn('cache write failed: ' + errCode(err));
      return null;
    }
    await withCacheIndexLock(async function () {
      try {
        var index = await readCacheIndex();
        var indexNow = Date.now();
        var expiredKeys = [];
        index.forEach(function (itemExp, itemKey) {
          if (itemKey !== key && (itemExp <= indexNow || itemExp - indexNow > MAX_API_CACHE_MS)) {
            expiredKeys.push(itemKey);
          }
        });
        expiredKeys.forEach(function (itemKey) {
          index.delete(itemKey);
        });
        if (expiredKeys.length > 0) await removeStorageKeys(expiredKeys);
        index.set(key, exp);
        var cappedKeys = enforceCacheCaps(index);
        if (cappedKeys.length > 0) await removeStorageKeys(cappedKeys);
        if (index.size > 500) {
          var sorted = Array.from(index.entries()).sort(function (a, b) {
            return a[1] - b[1];
          });
          var overflow = [];
          while (sorted.length > 500) {
            var dropped = sorted.shift();
            index.delete(dropped[0]);
            overflow.push(dropped[0]);
          }
          if (overflow.length > 0) await removeStorageKeys(overflow);
        }
        await writeCacheIndex(index);
      } catch (err) {
        logWarn('cache index update failed: ' + errCode(err));
      }
    });
    return entry;
  }

  async function purgeExpiredCache() {
    return withCacheIndexLock(async function () {
      var index = await readCacheIndex();
      var now = Date.now();
      var expiredKeys = [];
      index.forEach(function (exp, key) {
        if (exp <= now || exp - now > MAX_API_CACHE_MS) expiredKeys.push(key);
      });
      if (expiredKeys.length === 0) return 0;
      expiredKeys.forEach(function (key) {
        index.delete(key);
      });
      var removed = await removeStorageKeys(expiredKeys);
      await writeCacheIndex(index);
      return removed;
    });
  }

  async function clearAllCache() {
    return withCacheIndexLock(async function () {
      var index = await readCacheIndex();
      var keys = Array.from(index.keys());
      var removed = await removeStorageKeys(keys);
      index.clear();
      try {
        await bridge.storage.remove(KEYS.cacheIndex);
      } catch (err) {
        logWarn('cache index remove failed: ' + errCode(err));
      }
      return removed;
    });
  }

  async function clearCacheAndHistory() {
    var firstError = null;
    var cacheRemoved = 0;
    var historyCleared = false;
    try {
      cacheRemoved = await clearAllCache();
    } catch (err) {
      firstError = firstError || err;
    }
    try {
      var res = await bridge.storage.remove(KEYS.history);
      historyCleared = !!(res && res.removed);
    } catch (err) {
      firstError = firstError || err;
    }
    if (firstError) throw firstError;
    return { cacheRemoved: cacheRemoved, historyCleared: historyCleared };
  }

  window.YTStore = {
    KEYS: KEYS,
    DEFAULTS: DEFAULTS,
    MAX_API_CACHE_MS: MAX_API_CACHE_MS,
    normalizeSettings: normalizeSettings,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    loadState: loadState,
    saveState: saveState,
    loadHistory: loadHistory,
    addHistory: addHistory,
    cacheGet: cacheGet,
    cacheSet: cacheSet,
    purgeExpiredCache: purgeExpiredCache,
    clearCacheAndHistory: clearCacheAndHistory
  };
})();
