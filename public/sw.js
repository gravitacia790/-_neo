self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (event) {
  var payload;
  try {
    payload = event.data ? event.data.json() : {};
  } catch (_) {
    payload = {};
  }
  // Older pushes may already be queued with a personal preview.
  if (payload && payload.type === 'message_new') {
    payload = {
      type: 'message_new', title: 'Новое сообщение', tag: 'message_new',
      body: 'Откройте «Гравитацию», чтобы прочитать сообщение.', url: '/',
    };
  }
  var title = payload.title || 'Гравитация';
  var options = {
    body: payload.body || '',
    icon: '/icons/icon-192.png',
    tag: payload.tag || 'gravitacia-generic',
    data: {
      url: payload.url || '/',
      type: payload.type || 'generic',
    },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var targetUrl = new URL((event.notification && event.notification.data && event.notification.data.url) || '/', self.location.origin);
  if (targetUrl.origin !== self.location.origin) targetUrl = new URL('/', self.location.origin);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
      for (var i = 0; i < clients.length; i++) {
        var c = clients[i];
        if (c.url && new URL(c.url).origin === self.location.origin) {
          return c.navigate(targetUrl.href).then(function (client) { return (client || c).focus(); });
        }
      }
      return self.clients.openWindow(targetUrl.href);
    })
  );
});
