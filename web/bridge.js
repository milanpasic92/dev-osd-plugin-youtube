/*
 * Thin wrapper around the host-injected window.devosd bridge (plugin model v2).
 * Uses only the documented ops: plugin.info, storage.get/set/remove,
 * secret.get/set/delete, log, and optional open_external. Never logs secrets.
 */
(function () {
  'use strict';

  var raw = window.devosd || null;

  function bridgeError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  function callMethod(target, method, args) {
    if (!raw) {
      return Promise.reject(bridgeError('denied', 'DevOsd bridge unavailable (window.devosd missing)'));
    }
    if (!target || typeof target[method] !== 'function') {
      return Promise.reject(bridgeError('unsupported_op', 'Bridge method unavailable: ' + method));
    }
    try {
      return Promise.resolve(target[method].apply(target, args));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  function storageCall(method, args) {
    if (!raw || !raw.storage) {
      return Promise.reject(bridgeError('denied', 'DevOsd bridge storage unavailable'));
    }
    return callMethod(raw.storage, method, args);
  }

  function secretCall(method, args) {
    if (!raw || !raw.secret) {
      return Promise.reject(bridgeError('denied', 'DevOsd bridge secret unavailable'));
    }
    return callMethod(raw.secret, method, args);
  }

  window.DevOsdBridge = {
    isMock: window.__devosdDevMock === true,

    info: function () {
      return callMethod(raw, 'info', []);
    },

    storage: {
      get: function (key) {
        return storageCall('get', [key]);
      },
      set: function (key, value) {
        return storageCall('set', [key, value]);
      },
      remove: function (key) {
        return storageCall('remove', [key]);
      }
    },

    secret: {
      get: function (name) {
        return secretCall('get', [name]);
      },
      set: function (name, value) {
        return secretCall('set', [name, value]);
      },
      delete: function (name) {
        return secretCall('delete', [name]);
      }
    },

    log: function (level, message) {
      if (!raw || typeof raw.log !== 'function') return Promise.resolve({ logged: false });
      try {
        return Promise.resolve(raw.log(level, message)).catch(function () {
          return { logged: false };
        });
      } catch (err) {
        return Promise.resolve({ logged: false });
      }
    },

    openExternal: function (url) {
      if (!raw || typeof raw.openExternal !== 'function') {
        return Promise.reject(bridgeError('unsupported_op', 'Host does not implement open_external'));
      }
      return callMethod(raw, 'openExternal', [url]);
    }
  };
})();
