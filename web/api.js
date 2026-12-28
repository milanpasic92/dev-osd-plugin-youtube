/*
 * YouTube Data API v3 client (browser-side fetch from the plugin page).
 * Auth v1: bring-your-own API key passed in a local variable; the key is never
 * stored, logged or put in error messages/URLs that are logged. The page's own
 * host storage caches API responses (24h search, 30d channel id, 8h uploads,
 * 7d video metadata; max 30 days) and never stores media content.
 *
 * v2 seam: "Find similar" (on-demand search.list, 1 search-bucket call) is
 * deferred and intentionally not implemented in v1.
 */
(function () {
  'use strict';

  var bridge = window.DevOsdBridge;
  var store = window.YTStore;
  var BASE_URL = 'https://www.googleapis.com/youtube/v3/';
  var DAY_MS = 24 * 60 * 60 * 1000;
  var SEARCH_TTL_MS = 1 * DAY_MS;
  var CHANNEL_TTL_MS = 30 * DAY_MS;
  var UPLOADS_TTL_MS = 8 * 60 * 60 * 1000;
  var VIDEO_TTL_MS = 7 * DAY_MS;
  var REQUEST_TIMEOUT_MS = 20000;
  var TEST_VIDEO_ID = 'M7lc1UVf-VE';

  var REASON_ALIASES = {
    keyInvalid: 'keyInvalid',
    API_KEY_INVALID: 'keyInvalid',
    keyExpired: 'keyProblem',
    keyDisabled: 'keyProblem',
    API_KEY_EXPIRED: 'keyProblem',
    API_KEY_DISABLED: 'keyProblem',
    ipRefererBlocked: 'ipRefererBlocked',
    API_KEY_HTTP_REFERRER_BLOCKED: 'ipRefererBlocked',
    API_KEY_IP_ADDRESS_BLOCKED: 'ipRefererBlocked',
    accessNotConfigured: 'accessNotConfigured',
    SERVICE_DISABLED: 'accessNotConfigured',
    quotaExceeded: 'quotaExceeded',
    QUOTA_EXCEEDED: 'quotaExceeded',
    dailyLimitExceeded: 'quotaExceeded',
    rateLimitExceeded: 'rateLimitExceeded',
    RATE_LIMIT_EXCEEDED: 'rateLimitExceeded',
    userRateLimitExceeded: 'rateLimitExceeded',
    backendError: 'backendError',
    badRequest: 'badRequest',
    forbidden: 'forbidden'
  };

  function errCode(err) {
    return err && typeof err.code === 'string' && err.code ? err.code : 'unknown';
  }

  function logWarn(message) {
    try {
      bridge.log('warn', String(message).slice(0, 500));
    } catch (err) {
      // ignore
    }
  }

  function makeError(code, message, userMessage) {
    var err = new Error(message || code);
    err.code = code;
    if (userMessage) err.userMessage = userMessage;
    return err;
  }

  function clampInt(value, min, max, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    n = Math.round(n);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function validVideoId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9_-]{6,32}$/.test(id) ? id : '';
  }

  function toHttpsUrl(url) {
    if (typeof url !== 'string') return '';
    var trimmed = url.trim();
    if (trimmed.length > 500) return '';
    if (!/^https:\/\//i.test(trimmed) || /\s/.test(trimmed)) return '';
    return trimmed;
  }

  function decodeHtmlEntities(text) {
    if (typeof text !== 'string') return '';
    return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);/g, function (match, entity) {
      if (entity.charAt(0) === '#') {
        var code;
        if (entity.charAt(1).toLowerCase() === 'x') {
          code = parseInt(entity.slice(2), 16);
        } else {
          code = parseInt(entity.slice(1), 10);
        }
        if (isFinite(code) && code > 0 && code <= 0x10FFFF) {
          try {
            return String.fromCodePoint(code);
          } catch (err) {
            return match;
          }
        }
        return match;
      }
      switch (entity) {
        case 'amp': return '&';
        case 'lt': return '<';
        case 'gt': return '>';
        case 'quot': return '"';
        case 'apos': return "'";
        case 'nbsp': return ' ';
        default: return match;
      }
    });
  }

  function pickThumb(thumbnails) {
    if (!thumbnails || typeof thumbnails !== 'object') return '';
    var order = ['medium', 'high', 'default', 'standard', 'maxres'];
    for (var i = 0; i < order.length; i++) {
      var thumb = thumbnails[order[i]];
      var url = thumb && toHttpsUrl(thumb.url);
      if (url) return url;
    }
    return '';
  }

  function parseIsoDuration(value) {
    if (typeof value !== 'string') return null;
    var match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value);
    if (!match) return null;
    if (!match[1] && !match[2] && !match[3] && !match[4]) return null;
    var seconds = 0;
    if (match[1]) seconds += parseInt(match[1], 10) * 86400;
    if (match[2]) seconds += parseInt(match[2], 10) * 3600;
    if (match[3]) seconds += parseInt(match[3], 10) * 60;
    if (match[4]) seconds += Math.floor(parseFloat(match[4]));
    return isFinite(seconds) ? seconds : null;
  }

  function mapSearchItem(item) {
    if (!item || typeof item !== 'object') return null;
    var id = validVideoId(item.id && item.id.videoId);
    if (!id) return null;
    var snippet = item.snippet && typeof item.snippet === 'object' ? item.snippet : {};
    var liveContent = typeof snippet.liveBroadcastContent === 'string' ? snippet.liveBroadcastContent : 'none';
    return {
      videoId: id,
      title: decodeHtmlEntities(snippet.title || '') || '(untitled)',
      channelId: typeof snippet.channelId === 'string' ? snippet.channelId : '',
      channelTitle: decodeHtmlEntities(snippet.channelTitle || ''),
      thumb: pickThumb(snippet.thumbnails),
      live: liveContent === 'live',
      upcoming: liveContent === 'upcoming'
    };
  }

  function mapVideoResource(resource) {
    if (!resource || typeof resource !== 'object') return null;
    var id = validVideoId(resource.id);
    if (!id) return null;
    var snippet = resource.snippet && typeof resource.snippet === 'object' ? resource.snippet : {};
    var status = resource.status && typeof resource.status === 'object' ? resource.status : {};
    var details = resource.contentDetails && typeof resource.contentDetails === 'object' ? resource.contentDetails : {};
    return {
      videoId: id,
      title: decodeHtmlEntities(snippet.title || '') || '(untitled)',
      channelId: typeof snippet.channelId === 'string' ? snippet.channelId : '',
      channelTitle: decodeHtmlEntities(snippet.channelTitle || ''),
      thumb: pickThumb(snippet.thumbnails),
      live: snippet.liveBroadcastContent === 'live',
      upcoming: snippet.liveBroadcastContent === 'upcoming',
      durationSec: parseIsoDuration(details.duration),
      embeddable: status.embeddable !== false,
      privacyStatus: typeof status.privacyStatus === 'string' ? status.privacyStatus : ''
    };
  }

  function classifyError(httpStatus, payload) {
    var error = payload && payload.error && typeof payload.error === 'object' ? payload.error : {};
    // Google APIs can return a generic `badRequest` in errors[0].reason while the
    // real reason (e.g. API_KEY_INVALID) is in details[].reason. Collect both and
    // prefer any reason we have an explicit mapping for.
    var reasons = [];
    if (Array.isArray(error.errors)) {
      for (var i = 0; i < error.errors.length; i++) {
        if (error.errors[i] && typeof error.errors[i].reason === 'string' && error.errors[i].reason) {
          reasons.push(error.errors[i].reason);
        }
      }
    }
    if (Array.isArray(error.details)) {
      for (var j = 0; j < error.details.length; j++) {
        if (error.details[j] && typeof error.details[j].reason === 'string' && error.details[j].reason) {
          reasons.push(error.details[j].reason);
        }
      }
    }
    if (typeof error.status === 'string' && error.status) reasons.push(error.status);
    var rawReason = reasons.length > 0 ? reasons[0] : '';
    var canonical = '';
    var fallbackRaw = '';
    var fallbackCanonical = '';
    for (var k = 0; k < reasons.length; k++) {
      var mapped = REASON_ALIASES[reasons[k]] || '';
      if (!mapped) continue;
      // Generic HTTP-level reasons are only used when no specific reason exists
      // (Google returns badRequest in errors[] and API_KEY_INVALID in details[]).
      if (mapped === 'badRequest' || mapped === 'forbidden') {
        if (!fallbackCanonical) {
          fallbackCanonical = mapped;
          fallbackRaw = reasons[k];
        }
        continue;
      }
      rawReason = reasons[k];
      canonical = mapped;
      break;
    }
    if (!canonical && fallbackCanonical) {
      rawReason = fallbackRaw;
      canonical = fallbackCanonical;
    }
    if (!canonical) {
      if (httpStatus === 400) canonical = 'badRequest';
      else if (httpStatus === 403) canonical = 'forbidden';
      else if (httpStatus === 404) canonical = 'notFound';
      else if (httpStatus === 429) canonical = 'rateLimitExceeded';
      else if (httpStatus >= 500) canonical = 'backendError';
      else canonical = 'httpError';
    }
    return { rawReason: rawReason, canonical: canonical };
  }

  function describeApiError(canonical, httpStatus, endpointName) {
    switch (canonical) {
      case 'keyInvalid':
        return 'API key not valid (keyInvalid). Use Plugins → YouTube → Open settings to check or replace the key.';
      case 'keyProblem':
        return 'API key is expired or disabled. Create or check the key in Google Cloud Console (Plugins → YouTube → Open settings).';
      case 'ipRefererBlocked':
        return 'API key blocked for this origin (ipRefererBlocked). In Google Cloud Console set the key\'s Application restrictions → HTTP referrers to https://plugin.devosd.example/*, or set Application restrictions to None while keeping the API restriction to YouTube Data API v3.';
      case 'accessNotConfigured':
        return 'YouTube Data API v3 is not enabled for this API key\'s project (accessNotConfigured). Enable it in Google Cloud Console → APIs & Services → Library.';
      case 'quotaExceeded':
        if (endpointName === 'search') {
          return 'YouTube search quota exceeded (quotaExceeded): 100 search calls/day. It resets at midnight Pacific Time. Playback, the queue and "More from <channel>" (separate 10,000 units/day bucket) still work.';
        }
        return 'YouTube API daily quota exceeded (quotaExceeded). Non-search endpoints share 10,000 units/day; search has 100 calls/day. Quotas reset at midnight Pacific Time. Playback and the queue still work.';
      case 'rateLimitExceeded':
        return 'YouTube API short-term rate limit exceeded (rateLimitExceeded). Wait a moment and try again.';
      case 'backendError':
        return 'YouTube API backend error (HTTP ' + httpStatus + '). Try again later.';
      case 'badRequest':
        return 'YouTube API rejected the request (400 badRequest). Check your search query and try again.';
      case 'forbidden':
        return 'YouTube API request forbidden (403). Check the API key restrictions and enabled API in Google Cloud Console.';
      case 'notFound':
        return 'YouTube API resource not found (404).';
      default:
        return 'YouTube API error (HTTP ' + httpStatus + (canonical === 'httpError' ? '' : ' ' + canonical) + '). Try again later.';
    }
  }

  async function apiRequest(endpoint, params, key, endpointName) {
    if (typeof key !== 'string' || key.trim().length === 0) {
      throw makeError('no_key', 'Missing API key', 'No YouTube API key configured. Use Plugins → YouTube → Open settings to add one.');
    }
    var query = new URLSearchParams();
    Object.keys(params || {}).forEach(function (name) {
      var value = params[name];
      if (value !== undefined && value !== null && value !== '') query.set(name, String(value));
    });
    query.set('key', key);
    var url = BASE_URL + endpoint + '?' + query.toString();
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () {
      controller.abort();
    }, REQUEST_TIMEOUT_MS) : null;
    var response;
    var bodyText = '';
    try {
      response = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        referrerPolicy: 'strict-origin-when-cross-origin',
        signal: controller ? controller.signal : undefined
      });
      bodyText = await response.text();
    } catch (err) {
      if (timer) clearTimeout(timer);
      logWarn('YouTube API ' + endpoint + ' network error/failure');
      throw makeError('network', 'Network error contacting YouTube Data API', 'Network error contacting the YouTube Data API. Check your internet connection and try again.');
    }
    if (timer) clearTimeout(timer);
    var payload = null;
    if (bodyText) {
      try {
        payload = JSON.parse(bodyText);
      } catch (err) {
        payload = null;
      }
    }
    if (!response.ok) {
      var info = classifyError(response.status, payload);
      var apiErr = makeError(info.canonical, 'YouTube API ' + response.status + ' ' + info.canonical, describeApiError(info.canonical, response.status, endpointName));
      apiErr.reason = info.rawReason;
      apiErr.canonical = info.canonical;
      apiErr.httpStatus = response.status;
      apiErr.endpoint = endpoint;
      logWarn('YouTube API ' + endpoint + ' failed: HTTP ' + response.status + ' ' + info.canonical + (info.rawReason ? ' [' + info.rawReason + ']' : ''));
      throw apiErr;
    }
    if (!payload || typeof payload !== 'object') return {};
    return payload;
  }

  function hashString(text) {
    var h1 = 0x811c9dc5;
    var h2 = 0x9e3779b9;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
  }

  async function searchPage(options) {
    var key = options.key;
    var query = String(options.query || '').trim().replace(/\s+/g, ' ');
    if (!query) {
      throw makeError('empty_query', 'Empty query', 'Enter a search query.');
    }
    var settings = store.normalizeSettings(options.settings);
    var pageToken = typeof options.pageToken === 'string' ? options.pageToken : '';
    var params = {
      part: 'snippet',
      type: 'video',
      q: query,
      maxResults: String(clampInt(settings.resultsPerPage, 5, 25, 10)),
      videoEmbeddable: 'true',
      safeSearch: settings.safeSearch,
      order: 'relevance'
    };
    if (settings.regionCode && settings.regionCode !== 'auto') {
      params.regionCode = settings.regionCode;
    }
    if (pageToken) params.pageToken = pageToken;
    var hashInput = [
      query.toLowerCase(),
      params.maxResults,
      params.safeSearch,
      params.regionCode || 'auto',
      params.order,
      pageToken || 'page1'
    ].join('|');
    var cacheKey = 'yt.cache.search.' + hashString(hashInput);
    var cached = await store.cacheGet(cacheKey);
    if (cached && Array.isArray(cached.items)) {
      return {
        items: cached.items,
        nextPageToken: typeof cached.nextPageToken === 'string' ? cached.nextPageToken : null,
        totalResults: typeof cached.totalResults === 'number' ? cached.totalResults : null,
        cached: true
      };
    }
    var data = await apiRequest('search', params, key, 'search');
    var items = [];
    var rawItems = Array.isArray(data.items) ? data.items : [];
    for (var i = 0; i < rawItems.length; i++) {
      var mapped = mapSearchItem(rawItems[i]);
      if (mapped) items.push(mapped);
    }
    var result = {
      items: items,
      nextPageToken: typeof data.nextPageToken === 'string' ? data.nextPageToken : null,
      totalResults: data.pageInfo && typeof data.pageInfo.totalResults === 'number' ? data.pageInfo.totalResults : null
    };
    await store.cacheSet(cacheKey, SEARCH_TTL_MS, result);
    return {
      items: items,
      nextPageToken: result.nextPageToken,
      totalResults: result.totalResults,
      cached: false
    };
  }

  async function testKey(key) {
    var data = await apiRequest('videos', { part: 'id', id: TEST_VIDEO_ID }, key, 'test');
    return { itemCount: Array.isArray(data.items) ? data.items.length : 0 };
  }

  async function getVideoMeta(key, videoId) {
    var id = validVideoId(videoId);
    if (!id) throw makeError('invalid_video', 'Invalid video id', 'Invalid video id.');
    var cacheKey = 'yt.cache.video.' + id;
    var cached = await store.cacheGet(cacheKey);
    if (cached && cached.meta && cached.meta.videoId === id) return cached.meta;
    var data = await apiRequest('videos', { part: 'snippet,contentDetails,status', id: id }, key, 'video metadata');
    var raw = Array.isArray(data.items) ? data.items[0] : null;
    var meta = mapVideoResource(raw);
    if (meta) await store.cacheSet(cacheKey, VIDEO_TTL_MS, { meta: meta });
    return meta;
  }

  async function getUploadsPlaylistId(key, channelId) {
    if (typeof channelId !== 'string' || !channelId) return null;
    var cacheKey = 'yt.cache.ch.' + channelId;
    var cached = await store.cacheGet(cacheKey);
    if (cached && typeof cached.playlistId === 'string' && cached.playlistId) return cached.playlistId;
    var data = await apiRequest('channels', { part: 'contentDetails', id: channelId }, key, 'channel uploads');
    var channel = Array.isArray(data.items) ? data.items[0] : null;
    var playlistId = channel && channel.contentDetails && channel.contentDetails.relatedPlaylists &&
      typeof channel.contentDetails.relatedPlaylists.uploads === 'string' ? channel.contentDetails.relatedPlaylists.uploads : '';
    if (!playlistId) return null;
    await store.cacheSet(cacheKey, CHANNEL_TTL_MS, { playlistId: playlistId });
    return playlistId;
  }

  async function getUploadsItems(key, playlistId, channelId, channelTitle) {
    var cacheKey = 'yt.cache.uploads.' + playlistId;
    var cached = await store.cacheGet(cacheKey);
    if (cached && Array.isArray(cached.items)) return cached;
    var data = await apiRequest('playlistItems', { part: 'snippet,contentDetails', playlistId: playlistId, maxResults: '15' }, key, 'channel uploads');
    var rawItems = [];
    var rawList = Array.isArray(data.items) ? data.items : [];
    for (var i = 0; i < rawList.length; i++) {
      var entry = rawList[i];
      var snippet = entry && entry.snippet && typeof entry.snippet === 'object' ? entry.snippet : {};
      var contentDetails = entry && entry.contentDetails && typeof entry.contentDetails === 'object' ? entry.contentDetails : {};
      var resourceId = snippet.resourceId && typeof snippet.resourceId === 'object' ? snippet.resourceId : {};
      var videoId = validVideoId(contentDetails.videoId || resourceId.videoId || '');
      if (!videoId) continue;
      var ownerChannelId = snippet.videoOwnerChannelId || snippet.channelId || channelId || '';
      var ownerChannelTitle = snippet.videoOwnerChannelTitle || snippet.channelTitle || channelTitle || '';
      rawItems.push({
        videoId: videoId,
        title: decodeHtmlEntities(snippet.title || '') || '(untitled)',
        channelId: typeof ownerChannelId === 'string' ? ownerChannelId : '',
        channelTitle: decodeHtmlEntities(ownerChannelTitle),
        thumb: pickThumb(snippet.thumbnails),
        live: false,
        upcoming: false,
        embeddable: true,
        privacyStatus: ''
      });
    }
    var items = rawItems;
    if (rawItems.length > 0) {
      try {
        var ids = rawItems.map(function (item) { return item.videoId; }).join(',');
        var details = await apiRequest('videos', { part: 'status,snippet,contentDetails', id: ids }, key, 'channel uploads');
        var byId = {};
        var detailItems = Array.isArray(details.items) ? details.items : [];
        for (var j = 0; j < detailItems.length; j++) {
          var meta = mapVideoResource(detailItems[j]);
          if (meta && meta.videoId) byId[meta.videoId] = meta;
        }
        if (Object.keys(byId).length > 0) {
          var filtered = [];
          for (var k = 0; k < rawItems.length; k++) {
            var base = rawItems[k];
            var info = byId[base.videoId];
            if (!info) continue;
            if (info.embeddable === false) continue;
            if (info.privacyStatus === 'private') continue;
            filtered.push({
              videoId: base.videoId,
              title: info.title || base.title,
              channelId: info.channelId || base.channelId,
              channelTitle: info.channelTitle || base.channelTitle,
              thumb: info.thumb || base.thumb,
              live: !!info.live,
              upcoming: !!info.upcoming,
              embeddable: info.embeddable !== false,
              privacyStatus: info.privacyStatus || '',
              durationSec: info.durationSec
            });
          }
          items = filtered;
        }
      } catch (err) {
        logWarn('More-from embeddable filter skipped: ' + errCode(err));
        items = rawItems;
      }
    }
    await store.cacheSet(cacheKey, UPLOADS_TTL_MS, { playlistId: playlistId, items: items });
    return { playlistId: playlistId, items: items };
  }

  async function getMoreFromChannel(options) {
    var key = options.key;
    var channelId = typeof options.channelId === 'string' ? options.channelId : '';
    var fallbackTitle = typeof options.channelTitle === 'string' ? options.channelTitle : '';
    if (!channelId) return { channelTitle: fallbackTitle, items: [] };
    var playlistId = await getUploadsPlaylistId(key, channelId);
    if (!playlistId) return { channelTitle: fallbackTitle, items: [] };
    var uploads = await getUploadsItems(key, playlistId, channelId, fallbackTitle);
    var exclude = new Set(Array.isArray(options.excludeIds) ? options.excludeIds : []);
    if (options.currentVideoId) exclude.add(options.currentVideoId);
    var seen = new Set();
    var picked = [];
    var list = Array.isArray(uploads.items) ? uploads.items : [];
    for (var i = 0; i < list.length && picked.length < 5; i++) {
      var item = list[i];
      if (!item || !item.videoId) continue;
      if (exclude.has(item.videoId) || seen.has(item.videoId)) continue;
      if (item.upcoming) continue;
      if (item.embeddable === false) continue;
      if (item.privacyStatus === 'private') continue;
      seen.add(item.videoId);
      picked.push({
        videoId: item.videoId,
        title: item.title || '(untitled)',
        channelId: item.channelId || channelId,
        channelTitle: item.channelTitle || fallbackTitle,
        thumb: item.thumb || '',
        live: !!item.live,
        upcoming: false
      });
    }
    var resolvedTitle = fallbackTitle || (picked.length > 0 ? picked[0].channelTitle : '') || '';
    return { channelTitle: resolvedTitle, items: picked, playlistId: playlistId };
  }

  window.YTApi = {
    searchPage: searchPage,
    testKey: testKey,
    getVideoMeta: getVideoMeta,
    getMoreFromChannel: getMoreFromChannel,
    validVideoId: validVideoId
  };
})();
