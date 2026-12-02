import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { AppStateService } from '@core/state/app-state.service';
import { NotificationsApiProvider } from './providers/notifications-api.provider';
import { NotificationBrowserAccountService } from './notification-browser-account.service';

describe('Notification browser account', () => {
  const token = signal<string | null>('A');
  const sessionId = signal<string | null>('session-A');
  const detachRecipient = vi.fn();
  const records = new Map<string, Response>();
  let cleanup: (session: {token:string;sessionId:string}) => Promise<void>;
  const closeNotification = vi.fn();
  const currentUser = signal<{id:number} | null>({id:1});
  const saveSubscription = vi.fn();
  const put = vi.fn();
  const subscription = { endpoint: 'https://push.test/shared' };
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');

  beforeEach(() => {
    token.set('A'); sessionId.set('session-A'); currentUser.set({id:1});
    records.clear(); closeNotification.mockClear();
    detachRecipient.mockReset(); detachRecipient.mockReturnValue(of(undefined));
    localStorage.setItem('predictor26.session', JSON.stringify({token:'A',sessionId:'session-A'}));
    put.mockReset(); put.mockImplementation(async (key:string,value:Response) => {records.set(key,value.clone());});
    saveSubscription.mockReset(); saveSubscription.mockReturnValue(of({subscribed:true}));
    vi.stubGlobal('caches', {open: async () => ({put,
      match:async (key:string|Request) => records.get(typeof key === 'string' ? key : new URL(key.url).pathname)?.clone(),
      delete:async (key:string|Request) => records.delete(typeof key === 'string' ? key : new URL(key.url).pathname),
      keys:async () => Array.from(records.keys(),key=>({url:'https://app.test'+key}))
    })});
    Object.defineProperty(navigator, 'serviceWorker', {configurable:true, value:{
      getRegistration: async () => ({update:async () => {},getNotifications:async () => [{data:{recipientSessionId:'session-A'},close:closeNotification}],pushManager:{getSubscription:async () => subscription}})
    }});
    TestBed.configureTestingModule({providers:[
      {provide:AppStateService,useValue:{token,currentUser,sessionId,registerSessionCleanup:(handler:typeof cleanup)=>{cleanup=handler;return ()=>{};}}},
      {provide:NotificationsApiProvider,useValue:{saveSubscription,detachRecipient}}
    ]});
  });

  afterEach(() => {
    localStorage.removeItem('predictor26.session');
    vi.unstubAllGlobals();
    if (originalServiceWorker) Object.defineProperty(navigator,'serviceWorker',originalServiceWorker);
    else Reflect.deleteProperty(navigator,'serviceWorker');
  });

  it('selects a newly logged-in account without requesting permission or changing competition choices', async () => {
    const service = TestBed.inject(NotificationBrowserAccountService);
    await service.synchronize(1,'A');
    token.set('B'); sessionId.set('session-B'); currentUser.set({id:2});
    localStorage.setItem('predictor26.session',JSON.stringify({token:'B',sessionId:'session-B'}));
    await service.synchronize(2,'B');
    expect(saveSubscription).toHaveBeenCalledTimes(2);
    expect(saveSubscription).toHaveBeenLastCalledWith(subscription);
    expect(await put.mock.calls[1][1].json()).toEqual({userId:2,sessionId:'session-B'});
    token.set(null); currentUser.set(null); localStorage.removeItem('predictor26.session');
    await service.synchronize(2,'B');
    expect(put).toHaveBeenCalledTimes(2);
    expect(saveSubscription).toHaveBeenCalledTimes(2);
  });

  it('does not let an older tab reclaim the browser from the latest login', async () => {
    localStorage.setItem('predictor26.session',JSON.stringify({token:'B',sessionId:'session-B'}));
    await TestBed.inject(NotificationBrowserAccountService).synchronize(1,'A');
    expect(put).not.toHaveBeenCalled();
    expect(saveSubscription).not.toHaveBeenCalled();
  });

  it('clears local display authorization and visible notifications before offline logout detachment succeeds', async () => {
    const service = TestBed.inject(NotificationBrowserAccountService);
    await service.synchronize(1,'A');
    detachRecipient.mockImplementation(() => { throw new Error('Offline'); });
    token.set(null); sessionId.set(null); currentUser.set(null);
    localStorage.removeItem('predictor26.session');
    await cleanup({token:'A',sessionId:'session-A'});
    expect(records.has('/notification-recipient')).toBe(false);
    expect(closeNotification).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(detachRecipient).toHaveBeenCalledWith(subscription.endpoint,'session-A'));
    expect(records.has('/notification-detach/session-A')).toBe(true);
    detachRecipient.mockReturnValue(of(undefined));
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(records.has('/notification-detach/session-A')).toBe(false));
    expect(saveSubscription).toHaveBeenCalledTimes(1);
  });

  it('does not clear a newer login when an older session finishes logging out', async () => {
    const service = TestBed.inject(NotificationBrowserAccountService);
    await service.synchronize(1,'A');
    token.set('B'); sessionId.set('session-B'); currentUser.set({id:2});
    localStorage.setItem('predictor26.session',JSON.stringify({token:'B',sessionId:'session-B'}));
    await service.synchronize(2,'B');
    await cleanup({token:'A',sessionId:'session-A'});
    expect(await records.get('/notification-recipient')!.clone().json()).toEqual({userId:2,sessionId:'session-B'});
    expect(detachRecipient).not.toHaveBeenCalled();
  });

  it('detaches after an in-flight registration completes without restoring the local recipient', async () => {
    const response=new Subject<{subscribed:boolean}>();
    saveSubscription.mockReturnValueOnce(response);
    const service=TestBed.inject(NotificationBrowserAccountService);
    const synchronization=service.synchronize(1,'A');
    await vi.waitFor(()=>expect(saveSubscription).toHaveBeenCalledOnce());
    token.set(null);sessionId.set(null);currentUser.set(null);localStorage.removeItem('predictor26.session');
    await cleanup({token:'A',sessionId:'session-A'});
    expect(records.has('/notification-recipient')).toBe(false);
    expect(detachRecipient).not.toHaveBeenCalled();
    response.next({subscribed:true});response.complete();
    await synchronization;
    await vi.waitFor(()=>expect(detachRecipient).toHaveBeenCalledWith(subscription.endpoint,'session-A'));
    expect(records.has('/notification-recipient')).toBe(false);
  });

  it('clears a stale recipient when starting with no stored login', async () => {
    const service = TestBed.inject(NotificationBrowserAccountService);
    await service.synchronize(1,'A');
    localStorage.removeItem('predictor26.session');
    await service.clearLoggedOutRecipient();
    expect(records.has('/notification-recipient')).toBe(false);
    await vi.waitFor(() => expect(detachRecipient).toHaveBeenCalledWith(subscription.endpoint,'session-A'));
  });

  it('does not synchronize a stale tab after the same account logs in with a new session', async () => {
    localStorage.setItem('predictor26.session',JSON.stringify({token:'A',sessionId:'new-session-A'}));
    await TestBed.inject(NotificationBrowserAccountService).synchronize(1,'A');
    expect(saveSubscription).not.toHaveBeenCalled();
  });

  it('sets the browser-side recipient even if server synchronization fails, and can retry', async () => {
    saveSubscription.mockImplementationOnce(() => { throw new Error('Offline'); });
    const service = TestBed.inject(NotificationBrowserAccountService);
    await expect(service.synchronize(1,'A')).rejects.toThrow('Offline');
    expect(await put.mock.calls[0][1].json()).toEqual({userId:1,sessionId:'session-A'});
    await service.synchronize(1,'A');
    expect(saveSubscription).toHaveBeenCalledTimes(2);
  });

  it('does not synchronize on focus or reconnect after a successful login sync', async () => {
    const service = TestBed.inject(NotificationBrowserAccountService);
    await service.synchronize(1, 'A');
    const synchronize = vi.spyOn(service, 'synchronize');
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    expect(synchronize).not.toHaveBeenCalled();
    expect(saveSubscription).toHaveBeenCalledTimes(1);
  });

  it.each(['focus', 'online'])('retries failed synchronization on %s only until it succeeds', async event => {
    saveSubscription.mockImplementationOnce(() => { throw new Error('Offline'); });
    const service = TestBed.inject(NotificationBrowserAccountService);
    await expect(service.synchronize(1, 'A')).rejects.toThrow('Offline');
    const synchronize = vi.spyOn(service, 'synchronize');
    window.dispatchEvent(new Event(event));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    expect(synchronize).toHaveBeenCalledTimes(1);
    await synchronize.mock.results[0].value;
    window.dispatchEvent(new Event(event));
    expect(synchronize).toHaveBeenCalledTimes(1);
    expect(saveSubscription).toHaveBeenCalledTimes(2);
  });

  it('does not enqueue focus retries while the initial synchronization is pending', async () => {
    const response = new Subject<{ subscribed: boolean }>();
    saveSubscription.mockReturnValueOnce(response);
    const service = TestBed.inject(NotificationBrowserAccountService);
    const pending = service.synchronize(1, 'A');
    await vi.waitFor(() => expect(saveSubscription).toHaveBeenCalledTimes(1));
    const synchronize = vi.spyOn(service, 'synchronize');
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    expect(synchronize).not.toHaveBeenCalled();
    response.next({ subscribed: true });
    response.complete();
    await pending;
  });

  it('does not retry a failed sync after another tab changes accounts', async () => {
    saveSubscription.mockImplementationOnce(() => { throw new Error('Offline'); });
    const service = TestBed.inject(NotificationBrowserAccountService);
    await expect(service.synchronize(1, 'A')).rejects.toThrow('Offline');
    localStorage.setItem('predictor26.session', JSON.stringify({ token: 'B', sessionId: 'session-B' }));
    const synchronize = vi.spyOn(service, 'synchronize');
    window.dispatchEvent(new Event('focus'));
    expect(synchronize).not.toHaveBeenCalled();
  });
});
