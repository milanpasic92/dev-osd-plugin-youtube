/*
 * YouTube IFrame Player API wrapper.
 * Player size is fixed at 336x200 (inside the 336px OSD content width; RMF
 * minimum player viewport 200x200). No custom UI is placed over the iframe;
 * all plugin controls live below it.
 */
(function () {
  'use strict';

  var STABLE_WIDGET_REFERRER = 'https://plugin.devosd.example/';
  var player = null;
  var ready = false;
  var initialized = false;
  var callbacks = {};

  function pageOrigin() {
    if (window.location && typeof window.location.origin === 'string' &&
        window.location.origin && window.location.origin !== 'null') {
      return window.location.origin;
    }
    return 'https://plugin.devosd.example';
  }

  function playerLanguage() {
    try {
      var lang = (navigator.language || 'en').split('-')[0].toLowerCase();
      if (/^[a-z]{2}$/.test(lang)) return lang;
    } catch (err) {
      // ignore
    }
    return 'en';
  }

  function createPlayer() {
    if (!window.YT || typeof window.YT.Player !== 'function') {
      ready = false;
      if (typeof callbacks.onApiLoadError === 'function') callbacks.onApiLoadError();
      return;
    }
    try {
      player = new window.YT.Player('yt-player', {
        width: 336,
        height: 200,
        playerVars: {
          enablejsapi: 1,
          origin: pageOrigin(),
          widget_referrer: STABLE_WIDGET_REFERRER,
          playsinline: 1,
          rel: 0,
          iv_load_policy: 3,
          controls: 1,
          fs: 0,
          hl: playerLanguage()
        },
        events: {
          onReady: function () {
            ready = true;
            if (typeof callbacks.onReady === 'function') callbacks.onReady();
          },
          onStateChange: function (event) {
            var state = event && typeof event.data === 'number' ? event.data : -1;
            if (typeof callbacks.onStateChange === 'function') callbacks.onStateChange(state);
          },
          onError: function (event) {
            var code = event && typeof event.data === 'number' ? event.data : -1;
            if (typeof callbacks.onError === 'function') callbacks.onError(code);
          },
          onAutoplayBlocked: function () {
            if (typeof callbacks.onAutoplayBlocked === 'function') callbacks.onAutoplayBlocked();
          }
        }
      });
    } catch (err) {
      ready = false;
      player = null;
      if (typeof callbacks.onApiLoadError === 'function') callbacks.onApiLoadError();
    }
  }

  function init(cbs) {
    callbacks = cbs || {};
    if (initialized) return;
    initialized = true;
    if (window.YT && typeof window.YT.Player === 'function') {
      createPlayer();
      return;
    }
    window.onYouTubeIframeAPIReady = function () {
      createPlayer();
    };
    var tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.async = true;
    tag.onerror = function () {
      if (typeof callbacks.onApiLoadError === 'function') callbacks.onApiLoadError();
    };
    document.head.appendChild(tag);
  }

  function invoke(methodName, args) {
    if (!ready || !player || typeof player[methodName] !== 'function') return undefined;
    try {
      return player[methodName].apply(player, args);
    } catch (err) {
      return undefined;
    }
  }

  function startSeconds(value) {
    var n = Number(value);
    if (!isFinite(n) || n < 0) return 0;
    return Math.floor(n);
  }

  window.DevOsdYT = {
    init: init,
    isReady: function () {
      return ready;
    },
    loadVideoById: function (videoId, start) {
      if (!videoId) return;
      invoke('loadVideoById', [{ videoId: String(videoId), startSeconds: startSeconds(start) }]);
    },
    cueVideoById: function (videoId, start) {
      if (!videoId) return;
      invoke('cueVideoById', [{ videoId: String(videoId), startSeconds: startSeconds(start) }]);
    },
    playVideo: function () {
      invoke('playVideo', []);
    },
    pauseVideo: function () {
      invoke('pauseVideo', []);
    },
    stopVideo: function () {
      invoke('stopVideo', []);
    },
    seekTo: function (seconds, allowSeekAhead) {
      var n = Number(seconds);
      if (!isFinite(n) || n < 0) return;
      invoke('seekTo', [n, allowSeekAhead !== false]);
    },
    setVolume: function (value) {
      var n = Number(value);
      if (!isFinite(n)) return;
      n = Math.max(0, Math.min(100, Math.round(n)));
      invoke('setVolume', [n]);
    },
    getVolume: function () {
      var value = invoke('getVolume', []);
      return typeof value === 'number' && isFinite(value) ? value : 0;
    },
    mute: function () {
      invoke('mute', []);
    },
    unMute: function () {
      invoke('unMute', []);
    },
    isMuted: function () {
      return invoke('isMuted', []) === true;
    },
    getCurrentTime: function () {
      var value = invoke('getCurrentTime', []);
      return typeof value === 'number' && isFinite(value) && value > 0 ? value : 0;
    },
    getDuration: function () {
      var value = invoke('getDuration', []);
      return typeof value === 'number' && isFinite(value) && value > 0 ? value : 0;
    },
    getPlayerState: function () {
      var value = invoke('getPlayerState', []);
      return typeof value === 'number' ? value : -1;
    }
  };
})();
