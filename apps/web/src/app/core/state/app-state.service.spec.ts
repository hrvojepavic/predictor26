import { TestBed } from '@angular/core/testing';
import { AppStateService } from './app-state.service';
import { AuthUser } from '@models/auth-user.model';
import { Competition } from '@models/competition.models';

describe('Browser login session lifecycle', () => {
  const user = {id:1,username:'player'} as AuthUser;
  beforeEach(() => localStorage.removeItem('predictor26.session'));
  afterEach(() => localStorage.removeItem('predictor26.session'));

  it('creates a new browser session per login and preserves it when switching competitions', () => {
    const state=TestBed.inject(AppStateService);
    state.setSession({token:'same-account-token',user});
    const first=state.sessionId();
    state.setActiveCompetition({id:1} as Competition);
    state.clearActiveCompetition();
    expect(state.sessionId()).toBe(first);
    state.setSession({token:'same-account-token',user});
    expect(state.sessionId()).not.toBe(first);
  });

  it('migrates a persisted login without logging the user out and retains its session on reload', () => {
    localStorage.setItem('predictor26.session',JSON.stringify({token:'legacy'}));
    const state=TestBed.inject(AppStateService);
    expect(state.token()).toBe('legacy');
    const id=state.sessionId();
    expect(id).toBeTruthy();
    TestBed.resetTestingModule();
    expect(TestBed.inject(AppStateService).sessionId()).toBe(id);
  });

  it('clears login immediately, then waits for local notification cleanup', async () => {
    const state=TestBed.inject(AppStateService);
    state.setSession({token:'token',user});
    const cleanup=vi.fn(async () => {});
    state.registerSessionCleanup(cleanup);
    const sessionId=state.sessionId();
    const cleared=state.clearSession();
    expect(state.token()).toBeNull();
    expect(localStorage.getItem('predictor26.session')).toBeNull();
    await cleared;
    expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({token:'token',sessionId}));
  });

  it('does not let stale logout or user refresh overwrite a newer tab login', async () => {
    const state=TestBed.inject(AppStateService);
    state.setSession({token:'old',user});
    const current=JSON.stringify({token:'new',sessionId:'new-session'});
    localStorage.setItem('predictor26.session',current);
    state.updateCurrentUser(user);
    state.setActiveCompetition({id:1} as Competition);
    await state.clearSession();
    expect(localStorage.getItem('predictor26.session')).toBe(current);
  });
});
