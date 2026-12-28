/*
 * DEV-ONLY fallback mock for the DevOsd plugin bridge (window.devosd).
 *
 * This file does NOTHING inside DevOsd: the host injects window.devosd before
 * any page script runs, so the guard below returns immediately. When the page
 * is opened directly in a normal browser for static/dev checks, it provides a
 * small localStorage-backed storage mock and an in-memory (per-page, never
 * persisted) secret mock. Not a security boundary; never use real secrets with
 * the dev mock.
 */
(function () {
  'use strict';
  if (window.devosd) return;

  var STORAGE_PREFIX = 'devosd:devmock:youtube:storage:';
  var DECLARED_SECRETS = ['youtube_api_key'];
  var memoryStorage = new Map();
  var memorySecrets = new Map();

  function bridgeError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  function byteLength(text) {
    if (window.TextEncoder) {
      return new TextEncoder().encode(text).length;
    }
    return unescape(encodeURIComponent(text)).length;
  }

  function validKey(key) {
    return typeof key === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(key);
  }

  function readRaw(key) {
    try {
      var raw = window.localStorage.getItem(STORAGE_PREFIX + key);
      if (raw !== null) return JSON.parse(raw);
    } catch (err) {
      // localStorage may be unavailable; fall back to memory.
    }
    return memoryStorage.has(key) ? memoryStorage.get(key) : undefined;
  }

  function writeRaw(key, value) {
    try {
      window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
      memoryStorage.delete(key);
      return;
    } catch (err) {
      // ignore and use memory fallback
    }
    memoryStorage.set(key, value);
  }

  function removeRaw(key) {
    var existed = memoryStorage.has(key);
    try {
      if (window.localStorage.getItem(STORAGE_PREFIX + key) !== null) existed = true;
      window.localStorage.removeItem(STORAGE_PREFIX + key);
    } catch (err) {
      // ignore
    }
    memoryStorage.delete(key);
    return existed;
  }

  async function storageGet(key) {
    if (!validKey(key)) throw bridgeError('invalid_args', 'key must be 1-128 chars [A-Za-z0-9._-]');
    var value = readRaw(key);
    return { value: value === undefined ? null : value };
  }

  async function storageSet(key, value) {
    if (!validKey(key)) throw bridgeError('invalid_args', 'key must be 1-128 chars [A-Za-z0-9._-]');
    var serialized;
    try {
      serialized = JSON.stringify(value);
    } catch (err) {
      throw bridgeError('invalid_args', 'value must be JSON-serializable');
    }
    if (typeof serialized !== 'string') throw bridgeError('invalid_args', 'value must be JSON-serializable');
    if (serialized.length > 64 * 1024) throw bridgeError('storage_quota_exceeded', 'value exceeds 64 KiB');
    writeRaw(key, value);
    return { stored: true };
  }

  async function storageRemove(key) {
    if (!validKey(key)) throw bridgeError('invalid_args', 'key must be 1-128 chars [A-Za-z0-9._-]');
    return { removed: removeRaw(key) };
  }

  function assertDeclared(name) {
    if (typeof name !== 'string' || DECLARED_SECRETS.indexOf(name) === -1) {
      throw bridgeError('denied', 'secret is not declared by this plugin');
    }
  }

  async function secretGet(name) {
    assertDeclared(name);
    return { value: memorySecrets.has(name) ? memorySecrets.get(name) : null };
  }

  async function secretSet(name, value) {
    assertDeclared(name);
    if (typeof value !== 'string' || value.length === 0 || byteLength(value) > 2560) {
      throw bridgeError('invalid_args', 'secret must be 1-2560 UTF-8 bytes');
    }
    memorySecrets.set(name, value);
    return { stored: true };
  }

  async function secretDelete(name) {
    assertDeclared(name);
    memorySecrets.delete(name);
    return { deleted: true };
  }

  async function log(level, message) {
    var allowed = ['debug', 'info', 'warn', 'error'];
    var lvl = allowed.indexOf(level) === -1 ? 'info' : level;
    var text = typeof message === 'string' ? message : String(message === undefined ? '' : message);
    if (window.console && typeof console[lvl] === 'function') {
      console[lvl]('[dev-mock][youtube][' + lvl + '] ' + text);
    }
    return { logged: true };
  }

  async function info() {
    return {
      id: 'youtube',
      name: 'YouTube',
      version: '0.1.0',
      origin: 'https://plugin.devosd.example',
      hostVersion: 'dev-mock',
      pluginApi: '2.0.0',
      settings: {}
    };
  }

  async function openExternal(url) {
    if (typeof url !== 'string' || url.indexOf('https://') !== 0 || url.length > 2048 || /[\s\u0000-\u001f]/.test(url)) {
      throw bridgeError('invalid_args', 'open_external requires an https URL');
    }
    if (typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    return { opened: true };
  }

  async function invoke(op, args) {
    var a = args && typeof args === 'object' ? args : {};
    switch (op) {
      case 'plugin.info': return info();
      case 'storage.get': return storageGet(a.key);
      case 'storage.set': return storageSet(a.key, a.value);
      case 'storage.remove': return storageRemove(a.key);
      case 'secret.get': return secretGet(a.name);
      case 'secret.set': return secretSet(a.name, a.value);
      case 'secret.delete': return secretDelete(a.name);
      case 'log': return log(a.level || 'info', a.message || '');
      case 'open_external': return openExternal(a.url);
      default: throw bridgeError('unknown_op', 'unknown op: ' + op);
    }
  }

  window.devosd = {
    invoke: invoke,
    info: info,
    storage: {
      get: storageGet,
      set: storageSet,
      remove: storageRemove
    },
    secret: {
      get: secretGet,
      set: secretSet,
      delete: secretDelete
    },
    log: log,
    openExternal: openExternal
  };
  window.__devosdDevMock = true;
  if (window.console && typeof console.info === 'function') {
    console.info('[dev-mock] window.devosd was not injected by DevOsd; using DEV-ONLY browser mock (secrets are memory-only per page).');
  }
})();
