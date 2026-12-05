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
    body: reminderBody(payload),
    icon: payload.icon || '/icons/predictor26-icon.svg',
    badge: payload.badge || '/icons/predictor26-icon.svg',
    tag: payload.tag,
    renotify: payload.renotify === true,
    data: payload.data || {
      url: '/'
    }
  };

  event.waitUntil((async () => {
    const localized = localizeNotification(payload, await readNotificationLanguage());
    options.body = localized.body;
    const show = async () => {
      // Serialize display with logout and account changes where Web Locks are available.
      if (!matchesRecipient(await readRecipient(), payload.data)) return;
      await self.registration.showNotification(localized.title || title, options);
    };
    if (self.navigator?.locks) await self.navigator.locks.request('predictor26-notification-recipient', show);
    else await show();
  })());
});

async function readNotificationLanguage() {
  try {
    const cache = await caches.open('predictor26-notification-language');
    const saved = await cache.match('/notification-language');
    return saved ? await saved.json() : null;
  } catch { return null; }
}

function localizeNotification(payload, saved, now = new Date()) {
  const fallback = { title: payload.title, body: reminderBody(payload, now) };
  if (!saved?.templates) return fallback;
  const data = payload.data || {};
  const params = { competition: data.competitionName, round: notificationRound(data.predictionRound || data.roundLabel, saved), count: data.missingCount };
  const text = (key, values = params) => {
    const template = saved.templates[`push.${key}`];
    if (typeof template !== 'string') throw new Error('Missing notification translation');
    return template.replace(/\{\{\s*(\w+)\s*}}/g, (_, name) => {
      if (values[name] === undefined) throw new Error('Missing notification parameter');
      return String(values[name]);
    });
  };
  try {
    if (data.test) return { title: text('test_title'), body: text('test_body') };
    if (data.notificationType === 'roundOpened') return { title: text('opened_title'), body: text('opened_body') };
    if (data.reminderHours !== 1 && data.reminderHours !== 9) return fallback;
    const deadline = new Date(data.deadlineAt);
    if (!Number.isFinite(deadline.getTime()) || !Number.isFinite(data.missingCount)) return fallback;
    const today = deadline.getFullYear() === now.getFullYear()
      && deadline.getMonth() === now.getMonth() && deadline.getDate() === now.getDate();
    const locale = saved.language === 'hr' ? 'hr-HR' : 'en-GB';
    const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(deadline);
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(deadline);
    return {
      title: text(data.missingCount > 0 ? 'title_missing' : 'title_complete'),
      body: `${text(today ? 'today' : 'date', { date, time })} ${text(data.missingCount > 0 ? 'missing' : 'complete')}`
    };
  } catch { return fallback; }
}

function notificationRound(source, saved) {
  if (!source || !Array.isArray(saved.rounds)) return source;
  const value = entry => entry.translations?.find(item => item.languageCode === saved.language)?.value
    || entry.translations?.find(item => item.languageCode === 'en')?.value || source;
  const exact = saved.rounds.find(entry => entry.sourceText === source);
  if (exact) return value(exact);
  for (const entry of saved.rounds) {
    const names = [];
    const pattern = entry.sourceText.split(/(\{\{\w+}})/).map(part => {
      const match = /^\{\{(\w+)}}$/.exec(part);
      if (match) { names.push(match[1]); return match[1] === 'number' ? '(\\d+)' : '(.+)'; }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');
    if (!names.length) continue;
    const match = new RegExp(`^${pattern}$`).exec(source);
    if (!match) continue;
    const params = Object.fromEntries(names.map((name, index) => [name, match[index + 1]]));
    return value(entry).replace(/\{\{(\w+)}}/g, (placeholder, name) => params[name] ?? placeholder);
  }
  return source;
}

function reminderBody(payload, now = new Date()) {
  const data = payload.data;
  if (data?.reminderHours !== 1 && data?.reminderHours !== 9) return payload.body;
  const deadline = new Date(data.deadlineAt);
  if (!Number.isFinite(deadline.getTime()) || !Number.isFinite(data.missingCount)) return payload.body;
  const isToday = deadline.getFullYear() === now.getFullYear()
    && deadline.getMonth() === now.getMonth() && deadline.getDate() === now.getDate();
  const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(deadline);
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(deadline);
  const action = data.missingCount > 0
    ? `Submit ${data.missingCount} missing ${data.missingCount === 1 ? 'prediction' : 'predictions'}.`
    : 'You can still update your predictions.';
  return `Prediction round closes ${isToday ? 'today' : `on ${date}`} at ${time}. ${action}`;
}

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
