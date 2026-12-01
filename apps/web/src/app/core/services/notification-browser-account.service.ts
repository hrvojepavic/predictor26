import { DestroyRef, inject, Injectable } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';
import { AppStateService } from '@core/state/app-state.service';
import { NotificationsApiProvider } from './providers/notifications-api.provider';

// Shared with notification-sw.js. Only the current login may display pushes.
const recipientCache = 'predictor26-notification-recipient';
const recipientKey = '/notification-recipient';

@Injectable({ providedIn: 'root' })
export class NotificationBrowserAccountService {
  private readonly appState = inject(AppStateService);
  private readonly api = inject(NotificationsApiProvider);
  private pending: Promise<void> = Promise.resolve();
  private retryAccount: { userId: number; token: string; sessionId: string | null } | null = null;
  private synchronizationVersion = 0;

  constructor() {
    const unregister = this.appState.registerSessionCleanup(session => this.clearRecipient(session.sessionId));
    const storageChanged = (event: StorageEvent) => {
      if (event.key === 'predictor26.session' || event.key === null) void this.clearLoggedOutRecipient();
    };
    // Retry a failed server update when connectivity or the active tab returns.
    const retry = () => {
      void this.flushDetachments();
      const user = this.appState.currentUser();
      const token = this.appState.token();
      if (user && token && this.retryAccount?.userId === user.id
        && this.retryAccount.token === token && this.retryAccount.sessionId === this.appState.sessionId() && this.isCurrentSession(token)) {
        void this.synchronize(user.id, token).catch(() => {});
      }
    };
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    window.addEventListener('storage', storageChanged);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
      window.removeEventListener('storage', storageChanged);
      unregister();
    });
    void this.flushDetachments();
  }

  async clearLoggedOutRecipient(): Promise<void> {
    try {
      if (readStoredSession()?.token) return;
      await this.clearRecipient();
    } catch { /* Missing/unavailable storage is handled by the push display guard. */ }
  }

  private async clearRecipient(sessionId?: string): Promise<void> {
    if (!sessionId || this.retryAccount?.sessionId === sessionId) this.retryAccount = null;
    if (!('caches' in window) || !('serviceWorker' in navigator)) return;
    const clear = async () => {
      const cache = await caches.open(recipientCache);
      const saved = await cache.match(recipientKey);
      const recipient = saved ? await saved.json() : null;
      const stored = readStoredSession();
      if (sessionId ? !!recipient && recipient.sessionId !== sessionId : !!stored?.token) return;
      // Remove display authorization before any network work, including offline logout.
      await cache.delete(recipientKey);
      const registration = await navigator.serviceWorker.getRegistration('/notification-sw.js');
      const subscription = await registration?.pushManager.getSubscription();
      const detachedSessionId = sessionId ?? recipient?.sessionId;
      if (detachedSessionId && subscription) {
        await cache.put(`/notification-detach/${detachedSessionId}`, new Response(JSON.stringify({
          endpoint: subscription.endpoint, recipientSessionId: detachedSessionId
        })));
      }
      const notifications = await registration?.getNotifications();
      for (const notification of notifications ?? []) {
        if (!notification.data?.recipientSessionId || notification.data.recipientSessionId === detachedSessionId) notification.close();
      }
    };
    await (navigator.locks ? navigator.locks.request('predictor26-notification-recipient', clear) : clear());
    // Let logout navigation finish after local cleanup. Detachment is retried on
    // focus/online and startup; it cannot clear a later login's session binding.
    void this.flushDetachments();
  }

  private detaching = false;
  private async flushDetachments(): Promise<void> {
    if (this.detaching || !('caches' in window)) return;
    this.detaching = true;
    try {
      const cache = await caches.open(recipientCache);
      for (const request of await cache.keys()) {
        if (!new URL(request.url).pathname.startsWith('/notification-detach/')) continue;
        const saved = await cache.match(request);
        if (!saved) continue;
        const detached = await saved.json();
        const send = async () => {
          await firstValueFrom(this.api.detachRecipient(detached.endpoint, detached.recipientSessionId).pipe(timeout(10000)));
          await cache.delete(request);
        };
        await this.pending;
        if (navigator.locks) await navigator.locks.request('predictor26-notification-account', send);
        else await send();
      }
    } catch { /* Keep the durable, session-scoped detachment for a later retry. */ }
    finally { this.detaching = false; }
  }

  synchronize(userId: number, token: string): Promise<void> {
    return this.withCurrentAccount(userId, token, async () => {}).then(() => {});
  }

  withCurrentAccount<T>(userId: number, token: string, action: () => Promise<T>): Promise<T | undefined> {
    const sessionId = this.appState.sessionId();
    const version = ++this.synchronizationVersion;
    this.retryAccount = null;
    const remember = async () => {
      if (!this.isCurrentSession(token, sessionId) || !('caches' in window) || !('serviceWorker' in navigator)) return false;
      const cache = await caches.open(recipientCache);
      if (!this.isCurrentSession(token, sessionId)) return false;
      await cache.put(recipientKey, new Response(JSON.stringify({ userId, sessionId })));
      return true;
    };
    // Update the display guard without waiting for an older network request.
    const remembered = (navigator.locks
      ? navigator.locks.request('predictor26-notification-recipient', remember) : remember()).catch(() => false);
    const update = async () => {
      if (!await remembered || !this.isCurrentSession(token, sessionId)) return;
      try {
        const registration = await navigator.serviceWorker.getRegistration('/notification-sw.js');
        if (registration) void registration.update().catch(() => {});
        const subscription = await registration?.pushManager.getSubscription();
        if (!this.isCurrentSession(token, sessionId)) return;
        if (subscription) await firstValueFrom(this.api.saveSubscription(subscription).pipe(timeout(10000)));
      } catch (error) {
        if (version === this.synchronizationVersion && this.isCurrentSession(token, sessionId)) {
          this.retryAccount = { userId, token, sessionId };
        }
        throw error;
      }
      if (!this.isCurrentSession(token, sessionId)) { await this.clearRecipient(sessionId ?? undefined); return; }
      return action();
    };
    // Serialize login and registration requests across tabs, so an older request
    // cannot arrive after the new login and reclaim this browser on the server.
    const result = this.pending.then(async (): Promise<T | undefined> =>
      navigator.locks ? await navigator.locks.request('predictor26-notification-account', update) : await update());
    this.pending = result.then(() => {}, () => {});
    return result;
  }

  private isCurrentSession(token: string, sessionId = this.appState.sessionId()): boolean {
    if (this.appState.token() !== token || this.appState.sessionId() !== sessionId) return false;
    // An older tab must not reclaim the browser after another account logs in.
    try {
      const stored = JSON.parse(localStorage.getItem('predictor26.session') ?? 'null');
      return stored?.token === token && !!sessionId && stored.sessionId === sessionId;
    } catch { return false; }
  }
}

function readStoredSession(): { token?: string; sessionId?: string } | null {
  try { return JSON.parse(localStorage.getItem('predictor26.session') ?? 'null'); }
  catch { return null; }
}
