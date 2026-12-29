/*
 * DevOsd YouTube plugin main UI.
 * Fixed 480 px panel: 336x200 official IFrame player + compact controls below.
 * Video mode (playback/restore) vs search mode (form submit stops playback and
 * shows 2-column result cards). No visible queue UI: an internal playback
 * state/history is kept for prev/next navigation and for restoring the last
 * state cued/paused on load. Autoplay continues from the list that started
 * playback (search results or "More from <channel>" uploads) and never
 * advances while the OSD is collapsed/hidden.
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
  var MAX_HISTORY_ITEMS = 60;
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
  var moreFromVideoId = '';
  var moreFromPromise = null;
  var moreFromHasContent = false;
  var searching = false;
  var searchSeq = 0;
  var lastSearch = null;
  var seeking = false;
  var watchUrl = '';
  var viewMode = 'video';
  var keyStatus = '';
  var searchNoticeShown = false;
  var playbackSource = null;
  var failedVideoIds = {};
  var playbackToken = 0;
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

  function copySourceItems(items) {
    var out = [];
    if (!Array.isArray(items)) return out;
    items.forEach(function (raw) {
      var item = sanitizeQueueItem(raw);
      if (item) out.push(item);
    });
    return out;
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
    searchNoticeShown = true;
    showNotice(els.searchNotice, text, tone);
    renderMode();
  }

  function hideSearchNotice() {
    searchNoticeShown = false;
    hideNotice(els.searchNotice);
    renderMode();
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

  function applyKeyPromptDom() {
    if (!els.keyPrompt) return;
    if (keyStatus === 'invalid') {
      els.keyPrompt.className = 'notice crit';
      els.keyPromptTitle.textContent = 'YouTube API key rejected';
      els.keyPromptText.textContent = 'The saved API key was rejected (keyInvalid or disabled). Open Plugins → YouTube → Open settings → Test key to check or replace it.';
    } else {
      els.keyPrompt.className = 'notice warn';
      els.keyPromptTitle.textContent = 'YouTube API key needed';
      els.keyPromptText.textContent = 'Create a free key: Google Cloud Console → enable "YouTube Data API v3" → APIs & Services → Credentials → Create credentials → API key. Then add and test it in Plugins → YouTube → Open settings.';
    }
  }

  function setKeyStatus(status) {
    keyStatus = status || '';
    if (keyStatus) applyKeyPromptDom();
    renderMode();
  }

  function setViewMode(mode) {
    viewMode = mode === 'search' ? 'search' : 'video';
    renderMode();
  }

  /*
   * Video mode: playback/restore view; search results and browsing notices
   * are hidden, while "More from <channel>" stays visible below the active
   * video (loading state, cards, or error notice once the channel is known).
   * Search mode: results (or their notice) are shown, More from is hidden and
   * the key prompt is visible when the key is missing/invalid.
   */
  function renderMode() {
    if (!els.resultsSection) return;
    var search = viewMode === 'search';
    if (search) {
      els.resultsSection.classList.toggle('hidden', !lastSearch);
      els.btnLoadMore.classList.toggle('hidden', !lastSearch || !lastSearch.nextPageToken);
      els.upnextSection.classList.add('hidden');
      els.searchNotice.classList.toggle('hidden', !searchNoticeShown);
      if (keyStatus) {
        applyKeyPromptDom();
        els.keyPrompt.classList.remove('hidden');
      } else {
        els.keyPrompt.classList.add('hidden');
      }
    } else {
      els.resultsSection.classList.add('hidden');
      els.btnLoadMore.classList.add('hidden');
      els.upnextSection.classList.toggle('hidden', !moreFromHasContent || !currentItem());
      els.searchNotice.classList.add('hidden');
      els.keyPrompt.classList.add('hidden');
    }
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
      renderMode();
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

  function paintRange(el, value, max) {
    if (!el) return;
    var pct = max > 0 ? (Number(value) / Number(max)) * 100 : 0;
    if (!isFinite(pct)) pct = 0;
    pct = Math.max(0, Math.min(100, pct));
    el.style.setProperty('--range-pct', pct + '%');
  }

  function updateTransport() {
    var item = currentItem();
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
        paintRange(els.seek, clamped, maxSeconds);
        els.timeCurrent.textContent = formatTime(currentTime);
      }
      els.seek.disabled = !ytReady || !item || lastPlayerState === 0 || duration <= 0;
    }
    els.btnPlay.disabled = !ytReady;
    els.btnPrev.disabled = !ytReady || !item;
    els.btnNext.disabled = !ytReady || !item;
    els.btnMute.disabled = !ytReady;
    els.volume.disabled = !ytReady;
    updatePlayButton();
    updateMuteButton();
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
      for (var i = 0; i < raw.queue.length && queue.length < MAX_HISTORY_ITEMS; i++) {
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
    moreFromVideoId = '';
    moreFromPromise = null;
    moreFromHasContent = false;
    els.upnextSection.classList.add('hidden');
    els.upnext.textContent = '';
  }

  /*
   * Playback source: the list that started playback, used for autoplay when
   * a video ends and for the next button. 'search' = last search result list;
   * 'more' = "More from <channel>" uploads list (also used after restore,
   * loaded lazily from the channel uploads API).
   */
  function bindSourceForItem(item, explicitSource) {
    if (explicitSource && Array.isArray(explicitSource.items)) {
      playbackSource = {
        kind: explicitSource.kind === 'search' ? 'search' : 'more',
        items: copySourceItems(explicitSource.items),
        anchorVideoId: item.videoId
      };
      return;
    }
    if (playbackSource && Array.isArray(playbackSource.items) && playbackSource.items.length > 0) {
      for (var i = 0; i < playbackSource.items.length; i++) {
        if (playbackSource.items[i].videoId === item.videoId) {
          playbackSource.anchorVideoId = item.videoId;
          return;
        }
      }
    }
    playbackSource = { kind: 'more', items: [], anchorVideoId: item.videoId };
  }

  function switchToIndex(index, autoplay, opts) {
    if (index < 0 || index >= state.queue.length) return;
    playbackToken++;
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
    bindSourceForItem(item, opts && opts.source);
    viewMode = 'video';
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
      lastPlayerState = autoplay ? 3 : 5;
      setStatus((autoplay ? 'Loading: ' : 'Cued: ') + item.title, '');
    }
    ensureMoreFrom(item);
    updateTransport();
    renderMode();
    saveState();
  }

  function playNowAndQueue(rawItem, sourceInfo, opts) {
    var item = sanitizeQueueItem(rawItem);
    if (!item) return;
    var userInitiated = !(opts && opts.userInitiated === false);
    var existing = -1;
    for (var i = 0; i < state.queue.length; i++) {
      if (state.queue[i].videoId === item.videoId) {
        existing = i;
        break;
      }
    }
    if (existing >= 0) {
      switchToIndex(existing, true, { userInitiated: userInitiated, source: sourceInfo });
      return;
    }
    if (state.queue.length >= MAX_HISTORY_ITEMS) {
      var removeCount = state.queue.length - MAX_HISTORY_ITEMS + 1;
      state.queue.splice(0, removeCount);
      if (state.index >= 0) state.index = Math.max(-1, state.index - removeCount);
    }
    state.queue.push(item);
    switchToIndex(state.queue.length - 1, true, { userInitiated: userInitiated, source: sourceInfo });
  }

  async function loadMoreItemsForSource(item) {
    var src = playbackSource;
    if (src && src.kind === 'more' && src.anchorVideoId === item.videoId && src.items.length > 0) {
      return src.items;
    }
    var items = await ensureMoreFrom(item);
    if (playbackSource && playbackSource.kind === 'more' && playbackSource.anchorVideoId === item.videoId) {
      if (playbackSource.items.length === 0 && items && items.length) {
        playbackSource.items = copySourceItems(items);
      }
      if (playbackSource.items.length > 0) return playbackSource.items;
    }
    return items || [];
  }

  async function pickNextFromSource(item) {
    if (!item) return null;
    var items;
    if (playbackSource && playbackSource.kind === 'search' && playbackSource.items.length > 0) {
      items = playbackSource.items;
    } else {
      items = await loadMoreItemsForSource(item);
    }
    if (!Array.isArray(items) || items.length === 0) return null;
    var historyIds = {};
    try {
      var history = await store.loadHistory();
      for (var h = 0; h < history.length; h++) {
        if (history[h] && history[h].videoId) historyIds[history[h].videoId] = true;
      }
    } catch (err) {
      // ignore history failures; still skip current/failed ids
    }
    var currentIndex = -1;
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].videoId === item.videoId) {
        currentIndex = i;
        break;
      }
    }
    var start = currentIndex >= 0 ? currentIndex + 1 : 0;
    for (var j = start; j < items.length; j++) {
      var cand = items[j];
      if (!cand || !cand.videoId) continue;
      if (cand.videoId === item.videoId) continue;
      if (historyIds[cand.videoId]) continue;
      if (failedVideoIds[cand.videoId]) continue;
      return cand;
    }
    return null;
  }

  async function advanceToNextFromSource(opts) {
    var item = currentItem();
    if (!item) return false;
    var token = playbackToken;
    var startedIndex = state.index;
    var startedVideoId = item.videoId;
    try {
      await refreshSettings();
      if (playbackToken !== token || state.index !== startedIndex) return false;
      var still = currentItem();
      if (!still || still.videoId !== startedVideoId) return false;
      var nextItem = await pickNextFromSource(item);
      if (playbackToken !== token || state.index !== startedIndex) return false;
      still = currentItem();
      if (!still || still.videoId !== startedVideoId) return false;
      if (!nextItem) {
        if (opts && opts.statusIfNone) setStatus(opts.statusIfNone, 'warn');
        return false;
      }
      var sourceInfo = playbackSource ? { kind: playbackSource.kind, items: playbackSource.items } : null;
      playNowAndQueue(nextItem, sourceInfo, { userInitiated: !!(opts && opts.userInitiated) });
      return true;
    } catch (err) {
      logError('advance failed: ' + errCode(err));
      setStatus('Could not advance to the next video.', 'warn');
      updatePlayButton();
      return false;
    }
  }

  function stopPlaybackForSearch() {
    playbackToken++;
    cancelSkip();
    stopPolling();
    clearAttention();
    clearPlayerError();
    pendingAction = null;
    nextQueued = false;
    consecutiveSkips = 0;
    lastPlayingVideoId = '';
    lastPlayerState = -1;
    var hadItem = !!currentItem();
    state.positionSec = 0;
    if (ytReady) yt.stopVideo();
    if (hadItem) setStatus('Playback stopped.', '');
    updateTransport();
    saveState();
  }

  function handleNext() {
    cancelSkip();
    var item = currentItem();
    if (!item) return;
    if (state.index + 1 < state.queue.length) {
      switchToIndex(state.index + 1, true, { userInitiated: true });
      return;
    }
    advanceToNextFromSource({ userInitiated: true, statusIfNone: 'End of list.' });
  }

  function handlePrev() {
    cancelSkip();
    var item = currentItem();
    if (!item) return;
    if (state.index > 0) {
      switchToIndex(state.index - 1, true, { userInitiated: true });
      return;
    }
    if (!ytReady) return;
    viewMode = 'video';
    var ps = yt.getPlayerState();
    if (ps === 1 || ps === 2 || ps === 3) {
      yt.seekTo(0, true);
      setStatus('Restarted: ' + item.title, '');
      if (ps === 1 && !isHidden()) startPolling();
    } else {
      lastPlayerState = 3;
      yt.loadVideoById(item.videoId, 0);
      setStatus('Replaying: ' + item.title, '');
    }
    renderMode();
    updateTransport();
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
      setStatus('Search and click a result to play.', 'warn');
      return;
    }
    if (playerState === 2 || playerState === 5) {
      playbackToken++;
      viewMode = 'video';
      lastPlayerState = playerState;
      yt.playVideo();
      setStatus('Playing: ' + item.title, '');
      renderMode();
      updateTransport();
      return;
    }
    var token = ++playbackToken;
    await refreshSettings();
    if (playbackToken !== token) return;
    var stillCurrent = currentItem();
    if (!stillCurrent || stillCurrent.videoId !== item.videoId) return;
    viewMode = 'video';
    if (nextQueued) {
      var nextItem = await pickNextFromSource(item);
      if (playbackToken !== token) return;
      var afterPick = currentItem();
      if (!afterPick || afterPick.videoId !== item.videoId) return;
      if (nextItem) {
        nextQueued = false;
        var sourceInfo = playbackSource ? { kind: playbackSource.kind, items: playbackSource.items } : null;
        playNowAndQueue(nextItem, sourceInfo, { userInitiated: true });
        return;
      }
      nextQueued = false;
    }
    nextQueued = false;
    lastPlayerState = 3;
    yt.loadVideoById(item.videoId, 0);
    setStatus('Loading: ' + item.title, '');
    renderMode();
    updateTransport();
  }

  function toggleMute() {
    state.muted = !state.muted;
    if (!state.muted && state.volume === 0) {
      state.volume = 50;
      if (els.volume) {
        els.volume.value = '50';
        paintRange(els.volume, 50, 100);
      }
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
    paintRange(els.volume, value, 100);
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
    paintRange(els.seek, els.seek.value, els.seek.max);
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

  function makeCardThumb(item) {
    function placeholder() {
      var span = document.createElement('span');
      span.className = 'card-thumb card-thumb-empty';
      span.textContent = '▶';
      span.setAttribute('aria-hidden', 'true');
      return span;
    }
    var url = item && typeof item.thumb === 'string' ? item.thumb.trim() : '';
    if (!/^https:\/\//i.test(url)) return placeholder();
    var img = document.createElement('img');
    img.className = 'card-thumb';
    img.alt = '';
    img.width = 96;
    img.height = 54;
    img.loading = 'lazy';
    img.referrerPolicy = 'strict-origin-when-cross-origin';
    img.addEventListener('error', function () {
      if (img.parentNode) img.parentNode.replaceChild(placeholder(), img);
    });
    img.src = url;
    return img;
  }

  function createVideoCard(item, onClick) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'video-card';
    var titleText = item.title || '(untitled)';
    btn.setAttribute('aria-label', 'Play ' + titleText + (item.channelTitle ? ' — ' + item.channelTitle : ''));
    btn.title = titleText + (item.channelTitle ? ' — ' + item.channelTitle : '');
    btn.appendChild(makeCardThumb(item));
    var title = document.createElement('span');
    title.className = 'card-title';
    title.textContent = titleText;
    btn.appendChild(title);
    btn.addEventListener('click', onClick);
    return btn;
  }

  function renderResults() {
    if (!lastSearch) {
      els.results.textContent = '';
      els.resultsSection.classList.add('hidden');
      renderMode();
      return;
    }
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
        els.results.appendChild(createVideoCard(item, function () {
          playNowAndQueue(item, { kind: 'search', items: lastSearch.items });
        }));
      });
    }
    els.btnLoadMore.classList.toggle('hidden', !lastSearch.nextPageToken);
    renderMode();
  }

  function handleSearchError(err) {
    var message = err && err.userMessage ? err.userMessage : 'Search failed. Try again.';
    if (err && (err.code === 'keyInvalid' || err.code === 'keyProblem')) {
      keyStatus = 'invalid';
    }
    showSearchNotice(message, 'crit');
  }

  async function runSearch(isLoadMore) {
    if (isLoadMore && searching) return;
    if (isLoadMore && (!lastSearch || !lastSearch.nextPageToken)) return;
    var seq = ++searchSeq;
    searching = true;
    setSearchBusy(true);
    try {
      var inputQuery = (els.searchInput.value || '').trim().replace(/\s+/g, ' ');
      var query = isLoadMore ? lastSearch.query : inputQuery;
      if (!query) {
        if (seq !== searchSeq) return;
        showSearchNotice('Enter a search query.', 'warn');
        return;
      }
      var requestOptions;
      if (isLoadMore) {
        requestOptions = lastSearch.options;
        els.searchInput.value = lastSearch.query;
      } else {
        await refreshSettings();
        if (seq !== searchSeq) return;
        requestOptions = pickSearchOptions(settings);
      }
      var key = await getStoredKey();
      if (seq !== searchSeq) return;
      if (!key) {
        keyStatus = 'missing';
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
      if (seq !== searchSeq) return;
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
      keyStatus = '';
      hideSearchNotice();
      renderResults();
    } catch (err) {
      if (seq !== searchSeq) return;
      handleSearchError(err);
    } finally {
      if (seq === searchSeq) {
        searching = false;
        setSearchBusy(false);
      }
    }
  }

  function showMoreFromMessage(item, message, tone) {
    moreFromHasContent = true;
    els.upnextTitle.textContent = 'More from ' + ((item && item.channelTitle) || 'channel');
    els.upnext.textContent = '';
    var div = document.createElement('div');
    div.className = 'upnext-message' + (tone ? ' text-' + tone : '');
    div.textContent = message;
    els.upnext.appendChild(div);
    renderMode();
  }

  function renderMoreFromLoading(item) {
    moreFromHasContent = true;
    els.upnextTitle.textContent = 'More from ' + ((item && item.channelTitle) || 'channel');
    els.upnext.textContent = '';
    var div = document.createElement('div');
    div.className = 'upnext-message';
    div.textContent = 'Loading…';
    els.upnext.appendChild(div);
    renderMode();
  }

  function renderMoreFrom(item, items, channelTitle) {
    moreFromHasContent = true;
    els.upnextTitle.textContent = 'More from ' + (channelTitle || (item && item.channelTitle) || 'channel');
    els.upnext.textContent = '';
    var sanitized = [];
    if (Array.isArray(items)) {
      items.forEach(function (raw) {
        var item2 = sanitizeQueueItem(raw);
        if (item2) sanitized.push(item2);
      });
    }
    if (playbackSource && playbackSource.kind === 'more' &&
        item && playbackSource.anchorVideoId === item.videoId && playbackSource.items.length === 0) {
      playbackSource.items = copySourceItems(sanitized);
    }
    if (sanitized.length === 0) {
      var div = document.createElement('div');
      div.className = 'upnext-message';
      div.textContent = 'No unwatched uploads found for this channel.';
      els.upnext.appendChild(div);
      renderMode();
      return sanitized;
    }
    sanitized.forEach(function (item2) {
      els.upnext.appendChild(createVideoCard(item2, function () {
        playNowAndQueue(item2, { kind: 'more', items: sanitized });
      }));
    });
    renderMode();
    return sanitized;
  }

  function handleMoreFromError(err, item, channelTitle) {
    if (err && (err.code === 'keyInvalid' || err.code === 'keyProblem')) {
      keyStatus = 'invalid';
    }
    if (err && err.code === 'no_key') keyStatus = 'missing';
    var message = err && err.userMessage ? err.userMessage : 'Could not load "More from ' + (channelTitle || 'channel') + '".';
    var tone = err && (err.code === 'quotaExceeded' || err.code === 'rateLimitExceeded' || err.code === 'network') ? 'warn' : 'crit';
    showMoreFromMessage(item, message, tone);
  }

  function ensureMoreFrom(item) {
    if (!item) return Promise.resolve([]);
    if (moreFromVideoId === item.videoId && moreFromPromise) return moreFromPromise;
    moreFromVideoId = item.videoId;
    var seq = ++moreFromSeq;
    renderMoreFromLoading(item);
    var p = (async function () {
      var key = await getStoredKey();
      if (seq !== moreFromSeq) return [];
      var channelId = item.channelId || '';
      var channelTitle = item.channelTitle || '';
      if (!key) {
        showMoreFromMessage(item, 'Set a YouTube API key in Plugins → YouTube → Open settings to load "More from ' + (channelTitle || 'channel') + '".', 'warn');
        return [];
      }
      try {
        if (!channelId) {
          var meta = await api.getVideoMeta(key, item.videoId);
          if (seq !== moreFromSeq) return [];
          if (meta) {
            channelId = meta.channelId || '';
            channelTitle = meta.channelTitle || channelTitle;
            var current = currentItem();
            if (current && current.videoId === item.videoId) {
              current.channelId = channelId;
              current.channelTitle = channelTitle;
              current.live = !!meta.live || current.live;
              current.upcoming = !!meta.upcoming || current.upcoming;
              if (meta.thumb && !current.thumb) current.thumb = meta.thumb;
              saveState();
              updateTransport();
            }
          }
        }
        if (!channelId) {
          showMoreFromMessage(item, 'Could not determine the channel for "More from".', 'warn');
          return [];
        }
        var history = await store.loadHistory();
        if (seq !== moreFromSeq) return [];
        var excludeIds = history.map(function (entry) { return entry.videoId; });
        var result = await api.getMoreFromChannel({
          key: key,
          channelId: channelId,
          channelTitle: channelTitle,
          currentVideoId: item.videoId,
          excludeIds: excludeIds
        });
        if (seq !== moreFromSeq) return [];
        return renderMoreFrom(item, result.items, result.channelTitle || channelTitle || 'channel');
      } catch (err) {
        if (seq !== moreFromSeq) return [];
        handleMoreFromError(err, item, channelTitle);
        return [];
      }
    })();
    moreFromPromise = p;
    return p;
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
      renderMode();
      return;
    }
    if (viewMode === 'search') {
      saveState();
      renderMode();
      return;
    }
    var token = playbackToken;
    var startedVideoId = item.videoId;
    try {
      await refreshSettings();
      if (playbackToken !== token || state.index !== startedIndex) return;
      var stillCurrent = currentItem();
      if (!stillCurrent || stillCurrent.videoId !== startedVideoId) return;
      var nextItem = settings.autoplayNext ? await pickNextFromSource(item) : null;
      if (playbackToken !== token || state.index !== startedIndex) return;
      stillCurrent = currentItem();
      if (!stillCurrent || stillCurrent.videoId !== startedVideoId) return;
      if (nextItem) {
        if (isHidden()) {
          nextQueued = true;
          setStatus('Ended while collapsed — next: ' + nextItem.title + ' (no auto-advance while hidden)', 'warn');
          saveState();
          updatePlayButton();
          renderMode();
          return;
        }
        var sourceInfo = playbackSource ? { kind: playbackSource.kind, items: playbackSource.items } : null;
        playNowAndQueue(nextItem, sourceInfo, { userInitiated: false });
        return;
      }
      nextQueued = false;
      if (!settings.autoplayNext) {
        setStatus('Ended: ' + item.title + ' — press ▶ to replay or ⏭ for next', '');
      } else {
        setStatus('Ended: ' + item.title, '');
      }
      saveState();
      updatePlayButton();
      updateTransport();
      renderMode();
    } catch (err) {
      logError('ended handler failed: ' + errCode(err));
      nextQueued = false;
      setStatus('Ended: ' + item.title, '');
      saveState();
      updatePlayButton();
      renderMode();
    }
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
        ensureMoreFrom(item);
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
    renderMode();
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
      renderMode();
    } else if (playerState === 2) {
      stopPolling();
      if (item) {
        state.positionSec = Math.floor(yt.getCurrentTime());
        saveState();
        if (viewMode !== 'search') setStatus('Paused: ' + item.title, '');
      }
      updateTransport();
      renderMode();
    } else if (playerState === 0) {
      stopPolling();
      state.positionSec = 0;
      lastPlayingVideoId = '';
      updateTransport();
      handleEnded();
    } else if (playerState === 3) {
      if (!isHidden()) startPolling();
      if (item && viewMode !== 'search') setStatus('Buffering: ' + item.title, '');
      updateTransport();
      renderMode();
    } else if (playerState === 5 || playerState === -1) {
      stopPolling();
      if (viewMode !== 'search' && item && !nextQueued) setStatus('Cued: ' + item.title + ' — press ▶ to play', '');
      updateTransport();
      renderMode();
    } else {
      updateTransport();
      renderMode();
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
    failedVideoIds[id] = true;
    if (isHidden()) {
      setStatus('Player error while collapsed — skip deferred until visible (press ⏭).', 'warn');
      updatePlayButton();
      return;
    }
    if (consecutiveSkips >= SKIP_LIMIT) {
      setStatus('Stopped after skipping ' + SKIP_LIMIT + ' videos in a row — check your connection.', 'warn');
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
      advanceToNextFromSource({ userInitiated: false, statusIfNone: 'No next video available.' });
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
      renderMode();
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
      lastSearch = null;
      els.results.textContent = '';
      els.resultsMeta.textContent = '';
      els.resultsTitle.textContent = 'Results';
      hideSearchNotice();
      invalidateMoreFrom();
      renderResults();
      renderMode();
      showFooterNotice('Cache and history cleared (' + result.cacheRemoved + ' cache entries). Playback and settings kept.', 'ok');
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
      viewMode = 'search';
      stopPlaybackForSearch();
      renderMode();
      runSearch(false);
    });
    els.btnLoadMore.addEventListener('click', function () {
      runSearch(true);
    });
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
    paintRange(els.volume, state.volume, 100);
    els.seek.max = '0';
    els.seek.value = '0';
    paintRange(els.seek, 0, 0);
    viewMode = 'video';
    var initialItem = currentItem();
    if (initialItem) {
      playbackSource = { kind: 'more', items: [], anchorVideoId: initialItem.videoId };
      setStatus('Cued: ' + initialItem.title + ' — press ▶ to play', '');
    } else {
      setStatus('Search YouTube and click a result to play.', '');
    }
    updateTransport();
    renderMode();
    if (initialItem) ensureMoreFrom(initialItem);
    store.purgeExpiredCache().catch(function () {});
    bridge.info().then(function (info) {
      if (info) logInfo('UI loaded ' + (info.id || 'youtube') + ' ' + (info.version || '') + ' (host ' + (info.hostVersion || '?') + ')');
    }).catch(function () {});
    getStoredKey().then(function (key) {
      keyStatus = key ? '' : 'missing';
      if (keyStatus) applyKeyPromptDom();
      renderMode();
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
