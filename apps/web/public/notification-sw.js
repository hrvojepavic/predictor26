self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  const payload = event.data
    ? event.data.json()
    : {
        title: 'Prediction reminder',
        body: 'A prediction round is closing soon.',
        data: {
          url: '/'
        }
      };

  const title = payload.title || 'Prediction reminder';
  const options = {
    body: payload.body,
    icon: payload.icon || '/icons/predictor26-icon.svg',
    badge: payload.badge || '/icons/predictor26-icon.svg',
    tag: payload.tag,
    renotify: payload.renotify === true,
    data: payload.data || {
      url: '/'
    }
  };

  event.waitUntil((async () => {
    const show = async () => {
      // Serialize display with logout and account changes where Web Locks are available.
      if (!matchesRecipient(await readRecipient(), payload.data)) return;
      await self.registration.showNotification(title, options);
    };
    if (self.navigator?.locks) await self.navigator.locks.request('predictor26-notification-recipient', show);
    else await show();
  })());
});

async function readRecipient() {
  try {
    const cache = await caches.open('predictor26-notification-recipient');
    const saved = await cache.match('/notification-recipient');
    return saved ? await saved.json() : null;
  } catch { return null; }
}

function matchesRecipient(recipient, data) {
  return !!recipient?.sessionId && recipient.userId === data?.userId
    && recipient.sessionId === data?.recipientSessionId;
}


self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  event.waitUntil(
    (async () => {
      const active = matchesRecipient(await readRecipient(), event.notification.data);
      const requested = new URL(active ? event.notification.data?.url || '/' : '/', self.location.origin);
      const targetUrl = requested.origin === self.location.origin ? requested.href : self.location.origin;
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clients) {
        if ('focus' in client && new URL(client.url).origin === self.location.origin) {
          await client.navigate(targetUrl);
          return client.focus();
        }
      }

      return self.clients.openWindow(targetUrl);
    })()
  );
});
