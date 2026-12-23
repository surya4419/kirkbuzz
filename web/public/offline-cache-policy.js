/*
 * Pure offline cache policy helpers. Plain script (no ES module syntax) so it can be
 * loaded by the Service_Worker with importScripts() and by tests via require/import.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KrikbuzzOfflineCache = api;
})(typeof self !== 'undefined' ? self : this, function () {
  var MAX_MATCHES = 10;
  var CACHE_VERSION = 'v1';
  var SHELL_CACHE = 'krikbuzz-shell-' + CACHE_VERSION;
  var SCORECARD_CACHE = 'krikbuzz-scorecards-' + CACHE_VERSION;
  var META_URL = '/__sw-meta/scorecards';
  var CACHED_AT_HEADER = 'X-Krikbuzz-Cached-At';

  /** Returns the match id for GET /api/matches/:id (no sub-paths), else null. */
  function scorecardMatchId(urlString, origin) {
    var u;
    try {
      u = new URL(urlString, origin || 'http://localhost');
    } catch (e) {
      return null;
    }
    var m = /^\/api\/matches\/([^/]+)\/?$/.exec(u.pathname);
    return m ? decodeURIComponent(m[1]) : null;
  }

  /**
   * Marks `id` as most recently viewed. `order` is least-recent first.
   * Returns { order, evicted } with order.length <= max.
   */
  function touch(order, id, max) {
    var limit = max == null ? MAX_MATCHES : max;
    var next = (order || []).filter(function (x) { return x !== id; });
    next.push(id);
    var evicted = [];
    while (next.length > limit) evicted.push(next.shift());
    return { order: next, evicted: evicted };
  }

  /** True when the request must never be handled/cached by the Service_Worker. */
  function isNeverCached(method, urlString, origin, hasAuthHeader) {
    if (method !== 'GET') return true;
    if (hasAuthHeader) return true;
    var u;
    try {
      u = new URL(urlString, origin || 'http://localhost');
    } catch (e) {
      return true;
    }
    var p = u.pathname;
    return /^\/(api\/(auth|chat|predictions|me)(\/|$)|ws(\/|$))/.test(p);
  }

  /** Cache names that belong to this app but are not current. */
  function staleCacheNames(names) {
    var current = [SHELL_CACHE, SCORECARD_CACHE];
    return (names || []).filter(function (n) {
      return n.indexOf('krikbuzz-') === 0 && current.indexOf(n) === -1;
    });
  }

  return {
    MAX_MATCHES: MAX_MATCHES,
    CACHE_VERSION: CACHE_VERSION,
    SHELL_CACHE: SHELL_CACHE,
    SCORECARD_CACHE: SCORECARD_CACHE,
    META_URL: META_URL,
    CACHED_AT_HEADER: CACHED_AT_HEADER,
    scorecardMatchId: scorecardMatchId,
    touch: touch,
    isNeverCached: isNeverCached,
    staleCacheNames: staleCacheNames,
  };
});
