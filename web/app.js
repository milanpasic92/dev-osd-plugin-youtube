/*
 * DevOsd YouTube plugin main UI.
 * Player: official IFrame API 336x200; controls live below the player.
 * Search: submit-only search.list; queue persisted in bridge storage;
 * "More from <channel>" via channel uploads playlist (0 search-bucket calls).
 * Auth v1: API key read from bridge secret 'youtube_api_key' per use; never
 * stored/logged/localStorage.
 */
(function () {
  'use strict';

  var bridge = window.DevOsdBridge;
  var store = window.YTStore;
  var api = window.YTApi;
  var yt = window.DevOsdYT;

  var KEY_NAME = 'youtube_api_key';
  var MAX_QUEUE_ITEMS = 60;
  var SKIP_LIMIT = 3;
  var SKIP_DELAY_MS = 1500;
  var POLL_MS = 500;

  var settings = store.normalizeSettings(null);
  var state = { queue: [], index: -1, volume: 100, muted: false, positionSec: 0 };
  var ytReady = false;
  var pendingAction = null;
  var collapsed = false;
  var lastPlayerState = -1;
  var nextQueued = false;
  var pollTimer = null;
  var skipTimer = null;
  var consecutiveSkips = 0;
  var lastPlayingVideoId = '';
  var moreFromSeq = 0;
  var searching = false;
  var lastSearch = null;
  var seeking = false;
  var watchUrl = '';
  var els = {};

  function byId(id) {
    return document.getElementById(id);
  }

  function errCode(err) {
    return err && typeof err.code === 'string' && err.code ? err.code : 'error';
  }

  function logInfo(message) {
    bridge.log('info', String(message).slice(0, 500));
  }

  function logError(message) {
    bridge.log('error', String(message).slice(0, 500));
  }

  function logWarn(message) {
    bridge.log('warn', String(message).slice(0, 500));
  }

  function clamp(value, min, max) {
    var n = Number(value);
    if (!isFinite(n)) return min;
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function cleanText(value, max) {
    var text = typeof value === 'string' ? value : '';
    text = text.trim();
    if (text.length > max) text = text.slice(0, max);
    return text;
  }

  function sanitizeQueueItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var videoId = api.validVideoId(raw.videoId);
    if (!videoId) return null;
    var thumb = typeof raw.thumb === 'string' ? raw.thumb.trim() : '';
    if (!/^https:\/\//i.test(thumb) || /\s/.test(thumb) || thumb.length > 300) thumb = '';
    return {
      videoId: videoId,
      title: cleanText(raw.title, 200) || '(untitled)',
      channelId: cleanText(raw.channelId, 64),
      channelTitle: cleanText(raw.channelTitle, 100),
      thumb: thumb,
      live: !!raw.live,
      upcoming: !!raw.upcoming
    };
  }

  function currentItem() {
    if (state.index < 0 || state.index >= state.queue.length) return null;
    return state.queue[state.index] || null;
  }

  /*
   * Collapse detection: plugin model v2 defines no host -> plugin visibility
   * event, so the plugin treats document.hidden (the WebView2 page being
   * hidden while the host keeps it alive) as the collapsed signal. This
   * conflates page hidden/occlusion with OSD collapse until live host
   * behaviour is verified; pause_on_collapse still pauses on this signal.
   * If the host later adds an osd:visibility event, route it into
   * handleVisibility(collapsed) and keep document.hidden as fallback.
   */
  function isHidden() {
    return collapsed || !!document.hidden;
  }

  function formatTime(seconds) {
    var total = Math.max(0, Math.floor(Number(seconds) || 0));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var secs = total % 60;
    function pad(n) { return n < 10 ? '0' + n : String(n); }
    if (hours > 0) return hours + ':' + pad(minutes) + ':' + pad(secs);
    return minutes + ':' + pad(secs);
  }

  function cacheDom() {
    var ids = [
      'app', 'yt-player', 'status-line', 'player-error', 'player-error-text', 'btn-watch',
      'key-prompt', 'key-prompt-title', 'key-prompt-text', 'search-form', 'search-input',
      'search-btn', 'search-notice', 'results-section', 'results-title', 'results-meta',
      'results', 'btn-load-more', 'upnext-section', 'upnext-title', 'upnext',
      'queue-count', 'queue', 'queue-empty', 'btn-clear-queue', 'queue-pos',
      'btn-prev', 'btn-play', 'btn-next', 'btn-mute', 'volume', 'seek',
      'time-current', 'time-total', 'btn-clear-cache', 'footer-notice', 'footer'
    ];
    ids.forEach(function (id) {
      var key = id.replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); });
      els[key] = byId(id);
    });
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

  function showSearchNotice(text, tone) {
    showNotice(els.searchNotice, text, tone);
  }

  function hideSearchNotice() {
    hideNotice(els.searchNotice);
  }

  function showFooterNotice(text, tone) {
    showNotice(els.footerNotice, text, tone);
  }

  function setStatus(text, tone) {
    if (!els.statusLine) return;
    els.statusLine.textContent = text || '';
    if (tone === 'crit') tone = 'warn';
    els.statusLine.className = tone || '';
  }

  function showKeyPrompt(mode) {
    if (!els.keyPrompt) return;
    els.keyPrompt.className = 'notice ' + (mode === 'invalid' ? 'crit' : 'warn');
    els.keyPrompt.classList.remove('hidden');
    if (mode === 'invalid') {
      els.keyPromptTitle.textContent = 'YouTube API key rejected';
      els.keyPromptText.textContent = 'The saved API key was rejected (keyInvalid or disabled). Open Plugins → YouTube → Open settings → Test key to check or replace it.';
    } else {
      els.keyPromptTitle.textContent = 'YouTube API key needed';
      els.keyPromptText.textContent = 'Create a free key: Google Cloud Console → enable "YouTube Data API v3" → APIs & Services → Credentials → Create credentials → API key. Then open Plugins → YouTube → Open settings to save and test it.';
    }
  }

  function hideKeyPrompt() {
    if (els.keyPrompt) els.keyPrompt.classList.add('hidden');
  }

  function clearPlayerError() {
    watchUrl = '';
    if (els.playerError) els.playerError.classList.add('hidden');
    if (els.playerErrorText) els.playerErrorText.textContent = '';
    if (els.btnWatch) els.btnWatch.classList.add('hidden');
  }

  function showPlayerError(message, watch) {
    if (!els.playerError) return;
    els.playerError.classList.remove('hidden');
    els.playerErrorText.textContent = message;
    watchUrl = watch || '';
    els.btnWatch.classList.toggle('hidden', !watchUrl);
  }

  function clearAttention() {
    if (els.btnPlay) els.btnPlay.classList.remove('attention');
  }

  function cancelSkip() {
    if (skipTimer) {
      clearTimeout(skipTimer);
      skipTimer = null;
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    if (isHidden() || !ytReady) return;
    pollTimer = window.setTimeout(pollTick, POLL_MS);
  }

  function pollTick() {
    pollTimer = null;
    if (isHidden() || !ytReady) return;
    var playerState = yt.getPlayerState();
    lastPlayerState = playerState;
    if (playerState === 1 || playerState === 3) {
      updatePlayButton();
      updateTransport();
      pollTimer = window.setTimeout(pollTick, POLL_MS);
    } else {
      stopPolling();
      updatePlayButton();
      updateTransport();
    }
  }

  function updateMuteButton() {
    if (!els.btnMute) return;
    var muted = state.muted || state.volume === 0;
    els.btnMute.textContent = muted ? '🔇' : '🔊';
    els.btnMute.setAttribute('aria-label', state.muted ? 'Unmute' : 'Mute');
    els.btnMute.title = state.muted ? 'Unmute' : 'Mute';
  }

  function updatePlayButton() {
    if (!els.btnPlay) return;
    var playing = lastPlayerState === 1 || lastPlayerState === 3;
    els.btnPlay.textContent = playing ? '⏸' : '▶';
    els.btnPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    els.btnPlay.title = playing ? 'Pause' : 'Play';
  }

  function updateTransport() {
    if (!els.queuePos) return;
    var item = currentItem();
    var queueLength = state.queue.length;
    els.queuePos.textContent = (state.index >= 0 && queueLength ? state.index + 1 : 0) + '/' + queueLength;
    var live = !!(item && item.live);
    var currentTime = 0;
    var duration = 0;
    if (ytReady && item) {
      currentTime = yt.getCurrentTime();
      duration = yt.getDuration();
    }
    if (live) {
      els.seek.classList.add('hidden');
      els.timeTotal.textContent = 'LIVE';
      els.timeTotal.classList.add('live');
      els.timeCurrent.textContent = formatTime(currentTime);
      els.seek.disabled = true;
    } else {
      els.seek.classList.remove('hidden');
      els.timeTotal.classList.remove('live');
      els.timeTotal.textContent = formatTime(duration);
      if (!seeking) {
        var maxSeconds = Math.max(0, Math.floor(duration));
        els.seek.max = String(maxSeconds);
        var clamped = Math.min(maxSeconds, Math.max(0, Math.floor(currentTime)));
        els.seek.value = String(clamped);
        els.timeCurrent.textContent = formatTime(currentTime);
      }
      els.seek.disabled = !ytReady || !item || lastPlayerState === 0 || duration <= 0;
    }
    els.btnPlay.disabled = !ytReady;
    els.btnPrev.disabled = !ytReady || !item;
    els.btnNext.disabled = !ytReady || !item || state.index + 1 >= queueLength;
    els.btnMute.disabled = !ytReady;
    els.volume.disabled = !ytReady;
    updatePlayButton();
    updateMuteButton();
  }

  function renderQueue() {
    if (!els.queue) return;
    var list = state.queue;
    els.queue.textContent = '';
    els.queue.classList.toggle('hidden', list.length === 0);
    els.queueEmpty.classList.toggle('hidden', list.length > 0);
    els.queueCount.textContent = list.length ? '(' + list.length + ')' : '';
    els.btnClearQueue.disabled = list.length === 0;
    var oldScroll = els.queue.scrollTop;
    list.forEach(function (item, index) {
      var row = document.createElement('div');
      row.className = 'item-row queue-row' + (index === state.index ? ' current' : '');
      var main = document.createElement('button');
      main.type = 'button';
      main.className = 'item-main';
      main.setAttribute('aria-label', 'Play ' + item.title);
      appendItemContent(main, item, index === state.index ? 'Now playing · ' : '');
      main.addEventListener('click', function () {
        switchToIndex(index, true, { userInitiated: true });
      });
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'item-remove';
      remove.textContent = '×';
      remove.title = 'Remove from queue';
      remove.setAttribute('aria-label', 'Remove ' + item.title + ' from queue');
      remove.addEventListener('click', function (event) {
        event.stopPropagation();
        removeQueueItem(index);
      });
      row.appendChild(main);
      row.appendChild(remove);
      els.queue.appendChild(row);
    });
    els.queue.scrollTop = oldScroll;
    updateTransport();
  }

  function makeThumbPlaceholder() {
    var span = document.createElement('span');
    span.className = 'thumb thumb-empty';
    span.textContent = '▶';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }

  function makeThumb(item) {
    var url = item && typeof item.thumb === 'string' ? item.thumb.trim() : '';
    if (!/^https:\/\//i.test(url)) return makeThumbPlaceholder();
    var img = document.createElement('img');
    img.className = 'thumb';
    img.alt = '';
    img.width = 112;
    img.height = 63;
    img.loading = 'lazy';
    img.referrerPolicy = 'strict-origin-when-cross-origin';
    img.addEventListener('error', function () {
      if (img.parentNode) img.parentNode.replaceChild(makeThumbPlaceholder(), img);
    });
    img.src = url;
    return img;
  }

  function appendItemContent(container, item, subPrefix) {
    container.appendChild(makeThumb(item));
    var text = document.createElement('span');
    text.className = 'item-text';
    var title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = item.title || '(untitled)';
    var sub = document.createElement('span');
    sub.className = 'item-sub';
    var channel = item.channelTitle || item.channelId || '';
    var extra = item.live ? 'LIVE' : (item.upcoming ? 'UPCOMING' : '');
    sub.textContent = (subPrefix || '') + channel + (extra ? (channel ? ' · ' : '') + extra : '');
    text.appendChild(title);
    text.appendChild(sub);
    container.appendChild(text);
  }

  function createResultRow(item, onClick) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'item-row';
    btn.title = item.title || '';
    appendItemContent(btn, item, '');
    btn.addEventListener('click', onClick);
    return btn;
  }

  function persistSnapshot() {
    return {
      queue: state.queue,
      index: state.index,
      volume: state.volume,
      muted: state.muted,
      positionSec: Math.max(0, Math.floor(state.positionSec || 0))
    };
  }

  function saveState() {
    store.saveState(persistSnapshot());
  }

  async function refreshSettings() {
    settings = await store.loadSettings();
    return settings;
  }

  async function getStoredKey() {
    try {
      var res = await bridge.secret.get(KEY_NAME);
      if (res && typeof res.value === 'string') {
        var key = res.value.trim();
        if (key) return key;
      }
    } catch (err) {
      logError('secret.get failed: ' + errCode(err));
    }
    return '';
  }

  async function loadPersistedState() {
    var raw = await store.loadState();
    state = { queue: [], index: -1, volume: 100, muted: false, positionSec: 0 };
    if (!raw || typeof raw !== 'object') return;
    var queue = [];
    if (Array.isArray(raw.queue)) {
      for (var i = 0; i < raw.queue.length && queue.length < MAX_QUEUE_ITEMS; i++) {
        var item = sanitizeQueueItem(raw.queue[i]);
        if (item) queue.push(item);
      }
    }
    state.queue = queue;
    var index = Number(raw.index);
    if (queue.length === 0) state.index = -1;
    else if (isFinite(index) && Math.floor(index) >= 0 && Math.floor(index) < queue.length) state.index = Math.floor(index);
    else state.index = 0;
    state.volume = Math.round(clamp(raw.volume, 0, 100));
    state.muted = !!raw.muted;
    var pos = Number(raw.positionSec);
    state.positionSec = isFinite(pos) && pos > 0 ? Math.floor(pos) : 0;
  }

  function invalidateMoreFrom() {
    moreFromSeq++;
    els.upnextSection.classList.add('hidden');
    els.upnext.textContent = '';
  }

  function switchToIndex(index, autoplay, opts) {
    if (index < 0 || index >= state.queue.length) return;
    cancelSkip();
    clearPlayerError();
    clearAttention();
    invalidateMoreFrom();
    state.index = index;
    state.positionSec = 0;
    nextQueued = false;
    lastPlayingVideoId = '';
    if (opts && opts.userInitiated) consecutiveSkips = 0;
    var item = state.queue[index];
    if (ytReady) {
      if (autoplay) {
        lastPlayerState = 3;
        setStatus('Loading: ' + item.title, '');
        yt.loadVideoById(item.videoId, 0);
      } else {
        lastPlayerState = 5;
        setStatus('Cued: ' + item.title + ' — press ▶ to play', '');
        yt.cueVideoById(item.videoId, 0);
      }
    } else {
      pendingAction = autoplay ? 'play' : 'cue';
      setStatus((autoplay ? 'Queued: ' : 'Cued: ') + item.title, '');
    }
    renderQueue();
    updateTransport();
    updatePlayButton();
    saveState();
  }

  function playNowAndQueue(rawItem) {
    var item = sanitizeQueueItem(rawItem);
    if (!item) return;
    var existing = -1;
    for (var i = 0; i < state.queue.length; i++) {
      if (state.queue[i].videoId === item.videoId) {
        existing = i;
        break;
      }
    }
    if (existing >= 0) {
      switchToIndex(existing, true, { userInitiated: true });
      return;
    }
    if (state.queue.length >= MAX_QUEUE_ITEMS) {
      showFooterNotice('Queue is full (max ' + MAX_QUEUE_ITEMS + ' items). Remove an item or clear the queue first.', 'warn');
      return;
    }
    state.queue.push(item);
    switchToIndex(state.queue.length - 1, true, { userInitiated: true });
  }

  function removeQueueItem(index) {
    if (index < 0 || index >= state.queue.length) return;
    var wasCurrent = index === state.index;
    var wasActive = wasCurrent && (lastPlayerState === 1 || lastPlayerState === 3);
    cancelSkip();
    clearPlayerError();
    state.queue.splice(index, 1);
    if (state.queue.length === 0) {
      state.index = -1;
      state.positionSec = 0;
      nextQueued = false;
      lastPlayingVideoId = '';
      if (ytReady) yt.stopVideo();
      invalidateMoreFrom();
      setStatus('Queue cleared.', '');
      renderQueue();
      updateTransport();
      saveState();
      return;
    }
    if (wasCurrent) {
      var newIndex = Math.min(index, state.queue.length - 1);
      var play = wasActive && !isHidden();
      switchToIndex(newIndex, play, { userInitiated: true });
    } else {
      if (index < state.index) state.index--;
      renderQueue();
      saveState();
    }
  }

  function clearQueue() {
    cancelSkip();
    stopPolling();
    clearPlayerError();
    invalidateMoreFrom();
    state.queue = [];
    state.index = -1;
    state.positionSec = 0;
    nextQueued = false;
    lastPlayingVideoId = '';
    lastPlayerState = -1;
    if (ytReady) yt.stopVideo();
    setStatus('Queue cleared.', '');
    renderQueue();
    updateTransport();
    saveState();
  }

  function handleNext() {
    cancelSkip();
    if (state.index + 1 < state.queue.length) {
      switchToIndex(state.index + 1, true, { userInitiated: true });
    } else {
      setStatus('End of queue.', 'warn');
    }
  }

  function handlePrev() {
    cancelSkip();
    var item = currentItem();
    if (!item) return;
    if (state.index > 0) {
      switchToIndex(state.index - 1, true, { userInitiated: true });
    } else if (ytReady) {
      yt.seekTo(0, true);
      setStatus('Restarted: ' + item.title, '');
      if (lastPlayerState === 1 && !isHidden()) startPolling();
      updateTransport();
    }
  }

  async function togglePlay() {
    cancelSkip();
    clearAttention();
    if (!ytReady) {
      setStatus('Player is still loading…', 'warn');
      return;
    }
    var playerState = yt.getPlayerState();
    if (playerState === 1 || playerState === 3) {
      yt.pauseVideo();
      return;
    }
    var item = currentItem();
    if (!item) {
      setStatus('No video queued. Search and click a result to play.', 'warn');
      return;
    }
    if (playerState === 0 || lastPlayerState === 0) {
      await refreshSettings();
      var stillCurrent = currentItem();
      if (!stillCurrent || stillCurrent.videoId !== item.videoId) return;
      var nextIndex = state.index + 1;
      if (settings.autoplayNext && nextIndex < state.queue.length) {
        switchToIndex(nextIndex, true, { userInitiated: true });
        return;
      }
      nextQueued = false;
      yt.loadVideoById(item.videoId, 0);
      setStatus('Replaying: ' + item.title, '');
      return;
    }
    lastPlayerState = playerState;
    yt.playVideo();
    setStatus('Playing: ' + item.title, '');
  }

  function toggleMute() {
    state.muted = !state.muted;
    if (!state.muted && state.volume === 0) {
      state.volume = 50;
      if (els.volume) els.volume.value = '50';
      if (ytReady) yt.setVolume(50);
    }
    if (ytReady) {
      if (state.muted) yt.mute();
      else yt.unMute();
    }
    updateMuteButton();
    saveState();
  }

  function handleVolumeInput() {
    var value = Math.round(clamp(els.volume.value, 0, 100));
    state.volume = value;
    if (ytReady) yt.setVolume(value);
    updateMuteButton();
  }

  function handleVolumeChange() {
    handleVolumeInput();
    saveState();
  }

  function handleSeekInput() {
    if (els.seek.disabled) return;
    seeking = true;
    cancelSkip();
    els.timeCurrent.textContent = formatTime(Number(els.seek.value));
  }

  function handleSeekChange() {
    if (els.seek.disabled) {
      seeking = false;
      return;
    }
    seeking = false;
    cancelSkip();
    var value = Number(els.seek.value);
    if (isFinite(value) && ytReady) yt.seekTo(value, true);
    updateTransport();
    if (lastPlayerState === 1 && !isHidden()) startPolling();
  }

  function pickSearchOptions(source) {
    return {
      resultsPerPage: source.resultsPerPage,
      safeSearch: source.safeSearch,
      regionCode: source.regionCode
    };
  }

  function setSearchBusy(busy) {
    els.searchBtn.disabled = busy;
    els.btnLoadMore.disabled = busy;
    els.searchBtn.textContent = busy ? 'Searching…' : 'Search';
    els.btnLoadMore.textContent = busy ? 'Loading…' : 'Load more (uses 1 search call)';
  }

  function renderResults() {
    if (!lastSearch) {
      els.resultsSection.classList.add('hidden');
      els.results.textContent = '';
      return;
    }
    els.resultsSection.classList.remove('hidden');
    els.resultsTitle.textContent = 'Results for "' + lastSearch.query + '"';
    els.resultsMeta.textContent = lastSearch.items.length + ' shown' + (lastSearch.cachedAny ? ' · cached' : '');
    els.results.textContent = '';
    if (lastSearch.items.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No results.';
      els.results.appendChild(empty);
    } else {
      lastSearch.items.forEach(function (item) {
        els.results.appendChild(createResultRow(item, function () {
          playNowAndQueue(item);
        }));
      });
    }
    els.btnLoadMore.classList.toggle('hidden', !lastSearch.nextPageToken);
  }

  function handleSearchError(err) {
    var message = err && err.userMessage ? err.userMessage : 'Search failed. Try again.';
    if (err && (err.code === 'keyInvalid' || err.code === 'keyProblem')) {
      showKeyPrompt('invalid');
    }
    showSearchNotice(message, 'crit');
  }

  async function runSearch(isLoadMore) {
    if (searching) return;
    if (isLoadMore && (!lastSearch || !lastSearch.nextPageToken)) return;
    searching = true;
    setSearchBusy(true);
    try {
      var inputQuery = (els.searchInput.value || '').trim().replace(/\s+/g, ' ');
      var query = isLoadMore ? lastSearch.query : inputQuery;
      if (!query) {
        showSearchNotice('Enter a search query.', 'warn');
        return;
      }
      var requestOptions;
      if (isLoadMore) {
        requestOptions = lastSearch.options;
        els.searchInput.value = lastSearch.query;
      } else {
        await refreshSettings();
        requestOptions = pickSearchOptions(settings);
      }
      var key = await getStoredKey();
      if (!key) {
        showKeyPrompt('missing');
        showSearchNotice('Search needs a YouTube API key. Use Plugins → YouTube → Open settings to add one.', 'warn');
        return;
      }
      showSearchNotice('Searching…', '');
      var res = await api.searchPage({
        key: key,
        query: query,
        pageToken: isLoadMore ? lastSearch.nextPageToken : '',
        settings: requestOptions
      });
      key = '';
      if (!isLoadMore) {
        lastSearch = {
          query: query,
          options: requestOptions,
          items: [],
          nextPageToken: null,
          totalResults: null,
          cachedAny: !!res.cached
        };
        els.searchInput.value = query;
      } else if (!lastSearch) {
        return;
      }
      if (res.cached) lastSearch.cachedAny = true;
      var seen = {};
      lastSearch.items.forEach(function (existing) { seen[existing.videoId] = true; });
      (Array.isArray(res.items) ? res.items : []).forEach(function (raw) {
        var item = sanitizeQueueItem(raw);
        if (item && !seen[item.videoId]) {
          seen[item.videoId] = true;
          lastSearch.items.push(item);
        }
      });
      lastSearch.nextPageToken = res.nextPageToken || null;
      if (typeof res.totalResults === 'number') lastSearch.totalResults = res.totalResults;
      hideSearchNotice();
      hideKeyPrompt();
      renderResults();
    } catch (err) {
      handleSearchError(err);
    } finally {
      searching = false;
      setSearchBusy(false);
    }
  }

  function showMoreFromMessage(item, message, tone) {
    els.upnextSection.classList.remove('hidden');
    els.upnextTitle.textContent = 'More from ' + ((item && item.channelTitle) || 'channel');
    els.upnext.textContent = '';
    var div = document.createElement('div');
    div.className = 'upnext-message' + (tone ? ' text-' + tone : '');
    div.textContent = message;
    els.upnext.appendChild(div);
  }

  function renderMoreFromLoading(item) {
    els.upnextSection.classList.remove('hidden');
    els.upnextTitle.textContent = 'More from ' + ((item && item.channelTitle) || 'channel');
    els.upnext.textContent = '';
    var div = document.createElement('div');
    div.className = 'upnext-message';
    div.textContent = 'Loading…';
    els.upnext.appendChild(div);
  }

  function renderMoreFrom(item, items, channelTitle) {
    els.upnextSection.classList.remove('hidden');
    els.upnextTitle.textContent = 'More from ' + (channelTitle || (item && item.channelTitle) || 'channel');
    els.upnext.textContent = '';
    if (!Array.isArray(items) || items.length === 0) {
      var div = document.createElement('div');
      div.className = 'upnext-message';
      div.textContent = 'No unwatched uploads found for this channel.';
      els.upnext.appendChild(div);
      return;
    }
    items.forEach(function (raw) {
      var item2 = sanitizeQueueItem(raw);
      if (!item2) return;
      els.upnext.appendChild(createResultRow(item2, function () {
        playNowAndQueue(item2);
      }));
    });
  }

  function handleMoreFromError(err, item, channelTitle) {
    if (err && (err.code === 'keyInvalid' || err.code === 'keyProblem')) {
      showKeyPrompt('invalid');
    }
    if (err && err.code === 'no_key') showKeyPrompt('missing');
    var message = err && err.userMessage ? err.userMessage : 'Could not load "More from ' + (channelTitle || 'channel') + '".';
    var tone = err && (err.code === 'quotaExceeded' || err.code === 'rateLimitExceeded' || err.code === 'network') ? 'warn' : 'crit';
    showMoreFromMessage(item, message, tone);
  }

  async function ensureMoreFrom(item) {
    var seq = ++moreFromSeq;
    var videoId = item.videoId;
    renderMoreFromLoading(item);
    var key = await getStoredKey();
    if (seq !== moreFromSeq) return;
    var channelId = item.channelId || '';
    var channelTitle = item.channelTitle || '';
    if (!key) {
      showMoreFromMessage(item, 'Set a YouTube API key in Plugins → YouTube → Open settings to load "More from ' + (channelTitle || 'channel') + '".', 'warn');
      return;
    }
    try {
      if (!channelId) {
        var meta = await api.getVideoMeta(key, videoId);
        if (seq !== moreFromSeq) return;
        if (meta) {
          channelId = meta.channelId || '';
          channelTitle = meta.channelTitle || channelTitle;
          var current = currentItem();
          if (current && current.videoId === videoId) {
            current.channelId = channelId;
            current.channelTitle = channelTitle;
            current.live = !!meta.live || current.live;
            current.upcoming = !!meta.upcoming || current.upcoming;
            if (meta.thumb && !current.thumb) current.thumb = meta.thumb;
            saveState();
            renderQueue();
            updateTransport();
          }
        }
      }
      if (!channelId) {
        showMoreFromMessage(item, 'Could not determine the channel for "More from".', 'warn');
        return;
      }
      var history = await store.loadHistory();
      if (seq !== moreFromSeq) return;
      var excludeIds = history.map(function (entry) { return entry.videoId; });
      var result = await api.getMoreFromChannel({
        key: key,
        channelId: channelId,
        channelTitle: channelTitle,
        currentVideoId: videoId,
        excludeIds: excludeIds
      });
      if (seq !== moreFromSeq) return;
      renderMoreFrom(item, result.items, result.channelTitle || channelTitle || 'channel');
    } catch (err) {
      if (seq !== moreFromSeq) return;
      handleMoreFromError(err, item, channelTitle);
    }
  }

  async function handlePlayingStarted(item) {
    await refreshSettings();
    var current = currentItem();
    if (!current || current.videoId !== item.videoId) return;
    await store.addHistory({
      videoId: item.videoId,
      title: item.title,
      channelId: item.channelId,
      channelTitle: item.channelTitle
    }, settings.historySize);
    current = currentItem();
    if (!current || current.videoId !== item.videoId) return;
    ensureMoreFrom(item);
  }

  async function handleEnded() {
    var startedIndex = state.index;
    var item = currentItem();
    if (!item) {
      saveState();
      return;
    }
    var startedVideoId = item.videoId;
    var nextIndex = startedIndex + 1;
    var hasNext = nextIndex < state.queue.length;
    await refreshSettings();
    if (state.index !== startedIndex) return;
    var stillCurrent = currentItem();
    if (!stillCurrent || stillCurrent.videoId !== startedVideoId) return;
    var hiddenNow = isHidden();
    if (hasNext) {
      if (hiddenNow) {
        nextQueued = true;
        setStatus('Ended while collapsed — next queued: ' + state.queue[nextIndex].title + ' (no auto-advance while hidden)', 'warn');
        saveState();
        updatePlayButton();
        return;
      }
      if (settings.autoplayNext) {
        switchToIndex(nextIndex, true, { userInitiated: false });
        return;
      }
      nextQueued = true;
      setStatus('Ended — next queued: ' + state.queue[nextIndex].title + ' (press ⏭ or ▶)', 'warn');
    } else {
      nextQueued = false;
      setStatus('Ended: ' + item.title, '');
    }
    saveState();
    updatePlayButton();
  }

  function handlePlayerReady() {
    ytReady = true;
    yt.setVolume(state.volume);
    if (state.muted) yt.mute();
    else yt.unMute();
    clearPlayerError();
    var item = currentItem();
    if (item) {
      var action = pendingAction;
      pendingAction = null;
      if (action === 'play') {
        lastPlayerState = 3;
        setStatus('Loading: ' + item.title, '');
        yt.loadVideoById(item.videoId, state.positionSec);
      } else {
        lastPlayerState = 5;
        setStatus('Cued: ' + item.title + ' — press ▶ to play', '');
        yt.cueVideoById(item.videoId, state.positionSec);
      }
    } else {
      pendingAction = null;
      setStatus('Search YouTube and click a result to play.', '');
    }
    updateTransport();
  }

  function handleStateChange(playerState) {
    lastPlayerState = playerState;
    var item = currentItem();
    if (playerState === 1) {
      consecutiveSkips = 0;
      nextQueued = false;
      cancelSkip();
      clearPlayerError();
      clearAttention();
      if (item) {
        setStatus('Now playing: ' + item.title, '');
        if (lastPlayingVideoId !== item.videoId) {
          lastPlayingVideoId = item.videoId;
          handlePlayingStarted(item);
        }
      } else {
        setStatus('Now playing.', '');
      }
      startPolling();
      updateTransport();
    } else if (playerState === 2) {
      stopPolling();
      if (item) {
        state.positionSec = Math.floor(yt.getCurrentTime());
        saveState();
        setStatus('Paused: ' + item.title, '');
      }
      updateTransport();
    } else if (playerState === 0) {
      stopPolling();
      state.positionSec = 0;
      lastPlayingVideoId = '';
      updateTransport();
      handleEnded();
    } else if (playerState === 3) {
      if (!isHidden()) startPolling();
      if (item) setStatus('Buffering: ' + item.title, '');
      updateTransport();
    } else if (playerState === 5 || playerState === -1) {
      stopPolling();
      if (item && !nextQueued) setStatus('Cued: ' + item.title + ' — press ▶ to play', '');
      updateTransport();
    } else {
      updateTransport();
    }
  }

  function handlePlayerError(code) {
    var codeNum = Number(code);
    var item = currentItem();
    var id = item ? item.videoId : '';
    var messages = {
      2: 'Invalid video parameter or ID (error 2).',
      5: 'HTML5 player error (error 5).',
      100: 'Video not found — removed or private (error 100).',
      101: 'Embedding disabled by owner (error 101).',
      150: 'Embedding disabled, region-restricted, or age-restricted (error 150).',
      153: 'Player configuration error: missing HTTP Referer (error 153). The host must serve this plugin from https://plugin.devosd.example/ and allow Referer headers.'
    };
    var message = messages[codeNum] || ('YouTube player error (code ' + codeNum + ').');
    logError('player error ' + codeNum + (id ? ' video=' + id : '') + ' ' + message);
    var watch = (codeNum === 101 || codeNum === 150) && id ? 'https://www.youtube.com/watch?v=' + encodeURIComponent(id) : '';
    showPlayerError(message, watch);
    if (codeNum === 153) {
      setStatus('Player configuration error (error 153).', 'warn');
      updatePlayButton();
      return;
    }
    if (!id) {
      updatePlayButton();
      return;
    }
    if (isHidden()) {
      setStatus('Player error while collapsed — skip deferred until visible (press ⏭).', 'warn');
      updatePlayButton();
      return;
    }
    if (state.index + 1 >= state.queue.length) {
      updatePlayButton();
      return;
    }
    if (consecutiveSkips >= SKIP_LIMIT) {
      setStatus('Stopped after skipping ' + SKIP_LIMIT + ' videos in a row — check your queue or connection.', 'warn');
      updatePlayButton();
      return;
    }
    cancelSkip();
    skipTimer = window.setTimeout(function () {
      skipTimer = null;
      if (isHidden()) {
        setStatus('Error skip deferred while collapsed — press ⏭ when expanded.', 'warn');
        return;
      }
      var current = currentItem();
      if (!current || current.videoId !== id) return;
      consecutiveSkips++;
      var nextIndex = state.index + 1;
      if (nextIndex < state.queue.length) {
        switchToIndex(nextIndex, true, { userInitiated: false });
      } else {
        setStatus('No next item in queue.', 'warn');
      }
    }, SKIP_DELAY_MS);
    setStatus(message + ' Skipping in ' + Math.round(SKIP_DELAY_MS / 1000) + ' s…', 'warn');
    updatePlayButton();
  }

  function handleAutoplayBlocked() {
    logWarn('YouTube autoplay blocked');
    setStatus('Autoplay blocked — press ▶ below the player to start playback.', 'warn');
    if (els.btnPlay) els.btnPlay.classList.add('attention');
  }

  function handleApiLoadError() {
    logError('YouTube IFrame API failed to load from https://www.youtube.com/iframe_api');
    showPlayerError('Could not load the YouTube IFrame Player API. Check your internet connection.', '');
    setStatus('YouTube player unavailable.', 'warn');
    updateTransport();
  }

  /*
   * Plugin model v2 does not define a host -> plugin visibility event; the host
   * hides/keeps the WebView2 alive (IsVisible=false). We use document.hidden /
   * visibilitychange as the collapse signal. If the host later adds an
   * "osd:visibility" event, route it into handleVisibility(collapsed).
   */
  async function handleVisibility(hidden) {
    collapsed = hidden;
    if (hidden) {
      stopPolling();
      if (ytReady && currentItem()) {
        state.positionSec = Math.floor(yt.getCurrentTime());
        saveState();
      }
      await refreshSettings();
      if (!isHidden()) return;
      if (settings.pauseOnCollapse && ytReady) {
        var playerState = yt.getPlayerState();
        if (playerState === 1 || playerState === 3) {
          yt.pauseVideo();
          state.positionSec = Math.floor(yt.getCurrentTime());
          saveState();
          logInfo('paused on visibility loss (pause_on_collapse=true)');
        }
      }
    } else {
      if (ytReady && currentItem()) {
        lastPlayerState = yt.getPlayerState();
        updateTransport();
        if (lastPlayerState === 1) startPolling();
      } else {
        updateTransport();
      }
    }
  }

  function bindExternalLinks(container) {
    if (!container) return;
    var links = container.querySelectorAll('[data-external]');
    for (var i = 0; i < links.length; i++) {
      links[i].addEventListener('click', function (event) {
        event.preventDefault();
        var link = event.currentTarget;
        var url = link ? link.getAttribute('data-external') : '';
        if (!url || url.indexOf('https://') !== 0) return;
        bridge.openExternal(url).catch(function (err) {
          logError('open_external failed: ' + errCode(err));
          showFooterNotice('Could not open browser. Open manually: ' + url, 'warn');
        });
      });
    }
  }

  async function clearLocalData() {
    els.btnClearCache.disabled = true;
    try {
      var result = await store.clearCacheAndHistory();
      moreFromSeq++;
      els.upnextSection.classList.add('hidden');
      els.upnext.textContent = '';
      lastSearch = null;
      els.resultsSection.classList.add('hidden');
      els.results.textContent = '';
      els.resultsMeta.textContent = '';
      hideSearchNotice();
      showFooterNotice('Cache and history cleared (' + result.cacheRemoved + ' cache entries). Queue and settings kept.', 'ok');
      logInfo('cache & history cleared from main UI');
    } catch (err) {
      showFooterNotice('Could not clear cache & history: ' + errCode(err), 'crit');
      logError('clear cache failed: ' + errCode(err));
    } finally {
      els.btnClearCache.disabled = false;
    }
  }

  function persistOnLeave() {
    stopPolling();
    cancelSkip();
    if (ytReady && currentItem()) {
      state.positionSec = Math.floor(yt.getCurrentTime());
    }
    saveState();
  }

  function bindEvents() {
    els.btnPrev.addEventListener('click', handlePrev);
    els.btnPlay.addEventListener('click', togglePlay);
    els.btnNext.addEventListener('click', handleNext);
    els.btnMute.addEventListener('click', toggleMute);
    els.volume.addEventListener('input', handleVolumeInput);
    els.volume.addEventListener('change', handleVolumeChange);
    els.seek.addEventListener('input', handleSeekInput);
    els.seek.addEventListener('change', handleSeekChange);
    els.searchForm.addEventListener('submit', function (event) {
      event.preventDefault();
      runSearch(false);
    });
    els.btnLoadMore.addEventListener('click', function () {
      runSearch(true);
    });
    els.btnClearQueue.addEventListener('click', clearQueue);
    els.btnClearCache.addEventListener('click', clearLocalData);
    els.btnWatch.addEventListener('click', function () {
      if (!watchUrl) return;
      bridge.openExternal(watchUrl).catch(function (err) {
        logError('open_external failed: ' + errCode(err));
        showFooterNotice('Could not open browser. Open manually: ' + watchUrl, 'warn');
      });
    });
    document.addEventListener('visibilitychange', function () {
      handleVisibility(!!document.hidden);
    });
    window.addEventListener('pagehide', persistOnLeave);
    bindExternalLinks(els.app);
  }

  async function init() {
    cacheDom();
    bindEvents();
    collapsed = !!document.hidden;
    if (bridge.isMock) {
      var badge = document.createElement('span');
      badge.className = 'dev-badge';
      badge.textContent = 'dev mock';
      var row = els.footer ? els.footer.querySelector('.footer-row') : null;
      if (row) row.appendChild(badge);
    }
    setStatus('Loading YouTube…', '');
    await refreshSettings();
    await loadPersistedState();
    els.volume.value = String(state.volume);
    els.seek.max = '0';
    els.seek.value = '0';
    renderQueue();
    updateTransport();
    if (currentItem()) {
      setStatus('Cued: ' + currentItem().title + ' — press ▶ to play', '');
    } else {
      setStatus('Search YouTube and click a result to play.', '');
    }
    store.purgeExpiredCache().catch(function () {});
    bridge.info().then(function (info) {
      if (info) logInfo('UI loaded ' + (info.id || 'youtube') + ' ' + (info.version || '') + ' (host ' + (info.hostVersion || '?') + ')');
    }).catch(function () {});
    getStoredKey().then(function (key) {
      if (!key) showKeyPrompt('missing');
      else hideKeyPrompt();
    });
    yt.init({
      onReady: handlePlayerReady,
      onStateChange: handleStateChange,
      onError: handlePlayerError,
      onAutoplayBlocked: handleAutoplayBlocked,
      onApiLoadError: handleApiLoadError
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
