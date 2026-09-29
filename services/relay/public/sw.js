/* BY AI companion — background notification service worker.
 *
 * The relay signs each send with its VAPID key; this worker only displays what
 * arrives. It never contacts the desktop directly and holds no credentials.
 */
self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (event) {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    data = {};
  }

  var title = data.title || 'BY AI';
  var options = {
    body: data.body || '',
    tag: data.id ? 'byai-' + data.id : 'byai',
    renotify: true,
    requireInteraction: false,
    silent: false,
    data: { url: './#notifications' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        if ('focus' in list[i]) return list[i].focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./');
      return undefined;
    })
  );
});
