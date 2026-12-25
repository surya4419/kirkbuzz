/* Krikbuzz Live Service_Worker. Policy helpers live in offline-cache-policy.js. */
importScripts('/offline-cache-policy.js');

var P = self.KrikbuzzOfflineCache;

self.addEventListener('install', function (event) {
  // Only the policy script is precached; hashed /assets/* are cached at runtime (cache-first).
  event.waitUntil(
    caches
      .open(P.SHELL_CACHE)
      .then(function (c) { return c.addAll(['/', '/offline-cache-policy.js', '/manifest.webmanifest']); })
      .then(function () { return self.skipWaiting(); }),
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (names) {
        return Promise.all(P.staleCacheNames(names).map(function (n) { return caches.delete(n); }));
      })
      .then(function () { return self.clients.claim(); }),
  );
});

function readOrder() {
  return caches.open(P.SCORECARD_CACHE).then(function (c) {
    return c.match(P.META_URL).then(function (r) { return r ? r.json() : []; });
  }).catch(function () { return []; });
}

function writeOrder(order) {
  return caches.open(P.SCORECARD_CACHE).then(function (c) {
    return c.put(P.META_URL, new Response(JSON.stringify(order), { headers: { 'Content-Type': 'application/json' } }));
  });
}

function scorecardKey(id) {
  return new Request('/api/matches/' + encodeURIComponent(id));
}

function recordView(id) {
  return readOrder().then(function (order) {
    var r = P.touch(order, id, P.MAX_MATCHES);
    return caches.open(P.SCORECARD_CACHE).then(function (c) {
      return Promise.all(r.evicted.map(function (e) { return c.delete(scorecardKey(e)); }));
    }).then(function () { return writeOrder(r.order); });
  });
}

// Copy of the response with the time it was cached, so the UI can show "last updated".
function stamped(res) {
  return res.blob().then(function (body) {
    var h = new Headers(res.headers);
    h.set(P.CACHED_AT_HEADER, String(Date.now()));
    return new Response(body, { status: res.status, statusText: res.statusText, headers: h });
  });
}

function scorecardNetworkFirst(request, id) {
  return fetch(request)
    .then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        return caches.open(P.SCORECARD_CACHE)
          .then(function (c) { return stamped(copy).then(function (s) { return c.put(scorecardKey(id), s); }); })
          .then(function () { return recordView(id); })
          .then(function () { return res; });
      }
      return res;
    })
    .catch(function () {
      return caches.open(P.SCORECARD_CACHE).then(function (c) {
        return c.match(scorecardKey(id)).then(function (hit) {
          if (!hit) return Response.error();
          return recordView(id).then(function () { return hit; });
        });
      });
    });
}

function shellNetworkFirst(request) {
  return fetch(request)
    .then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(P.SHELL_CACHE).then(function (c) { return c.put('/', copy); });
      }
      return res;
    })
    .catch(function () {
      return caches.open(P.SHELL_CACHE).then(function (c) { return c.match('/'); }).then(function (hit) {
        return hit || Response.error();
      });
    });
}

function assetCacheFirst(request) {
  return caches.open(P.SHELL_CACHE).then(function (c) {
    return c.match(request).then(function (hit) {
      if (hit) return hit;
      return fetch(request).then(function (res) {
        if (res && res.ok) c.put(request, res.clone());
        return res;
      });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (P.isNeverCached(req.method, req.url, self.location.origin, req.headers.has('Authorization'))) return;

  var id = P.scorecardMatchId(req.url, self.location.origin);
  if (id) {
    event.respondWith(scorecardNetworkFirst(req, id));
    return;
  }
  if (url.pathname.indexOf('/api/') === 0) return;

  if (req.mode === 'navigate') {
    event.respondWith(shellNetworkFirst(req));
    return;
  }
  if (url.pathname.indexOf('/assets/') === 0 || url.pathname.indexOf('/fonts/') === 0) {
    event.respondWith(assetCacheFirst(req));
  }
});

self.addEventListener('push', function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Krikbuzz Live', {
      body: data.body || 'A wicket has fallen.',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: data.tag || 'wicket',
      renotify: true, // a new wicket replaces the last alert and still buzzes
      data: { matchId: data.matchId || null },
    }),
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var m = event.notification.data && event.notification.data.matchId;
  var target = m ? '/matches/' + encodeURIComponent(m) : '/';
  event.waitUntil(self.clients.openWindow(target));
});
