import { Injectable, computed, signal } from '@angular/core';

import { AuthUser } from '@models/auth-user.model';
import { Competition } from '@models/competition.models';

interface StoredSession {
  readonly token: string;
  readonly sessionId: string;
  readonly user: AuthUser | null;
  readonly activeCompetition: Competition | null;
}

interface PersistedSession {
  readonly token: string;
  readonly sessionId: string;
  readonly activeCompetition?: Competition | null;
}

const sessionStorageKey = 'predictor26.session';

@Injectable({
  providedIn: 'root'
})
export class AppStateService {
  private readonly sessionSignal = signal<StoredSession | null>(readStoredSession());

  private readonly sessionCleanup = new Set<(session: { token: string; sessionId: string }) => Promise<void>>();
  readonly session = this.sessionSignal.asReadonly();
  readonly sessionId = computed(() => this.sessionSignal()?.sessionId ?? null);
  readonly currentUser = computed(() => this.sessionSignal()?.user ?? null);
  readonly token = computed(() => this.sessionSignal()?.token ?? null);
  readonly activeCompetition = computed(() => this.sessionSignal()?.activeCompetition ?? null);
  readonly isLoggedIn = computed(() => this.sessionSignal() !== null);

  setSession(session: { readonly token: string; readonly user: AuthUser }): void {
    this.sessionSignal.set({
      ...session,
      sessionId: crypto.randomUUID(),
      activeCompetition: null
    });
    writeStoredSession(session.token, null, this.sessionId()!);
  }

  updateCurrentUser(user: AuthUser): void {
    const session = this.sessionSignal();

    if (!session || !isStoredSession(session.sessionId) || (session.user !== null && session.user.id !== user.id)) {
      return;
    }

    this.sessionSignal.set({
      token: session.token,
      sessionId: session.sessionId,
      user,
      activeCompetition: session.activeCompetition
    });
    writeStoredSession(session.token, session.activeCompetition, session.sessionId);
  }

  setToken(token: string): void {
    this.sessionSignal.set({
      token,
      sessionId: crypto.randomUUID(),
      user: null,
      activeCompetition: null
    });
    writeStoredSession(token, null, this.sessionId()!);
  }

  setActiveCompetition(competition: Competition): void {
    const session = this.sessionSignal();

    if (!session || !isStoredSession(session.sessionId)) {
      return;
    }

    this.sessionSignal.set({
      ...session,
      activeCompetition: competition
    });
    writeStoredSession(session.token, competition, session.sessionId);
  }

  clearActiveCompetition(): void {
    const session = this.sessionSignal();

    if (!session || !isStoredSession(session.sessionId)) {
      return;
    }

    this.sessionSignal.set({
      ...session,
      activeCompetition: null
    });
    writeStoredSession(session.token, null, this.sessionId()!);
  }

  registerSessionCleanup(cleanup: (session: { token: string; sessionId: string }) => Promise<void>): () => void {
    this.sessionCleanup.add(cleanup);
    return () => this.sessionCleanup.delete(cleanup);
  }

  async clearSession(): Promise<void> {
    const session = this.sessionSignal();
    this.sessionSignal.set(null);
    // A stale tab's 401/logout must not erase a newer login in another tab.
    try {
      const stored = JSON.parse(localStorage.getItem(sessionStorageKey) ?? 'null');
      if (!stored || stored.sessionId === session?.sessionId) localStorage.removeItem(sessionStorageKey);
    } catch { localStorage.removeItem(sessionStorageKey); }
    if (session) await Promise.allSettled(Array.from(this.sessionCleanup, cleanup => cleanup(session)));
  }
}

function isStoredSession(sessionId: string): boolean {
  try { return JSON.parse(localStorage.getItem(sessionStorageKey) ?? 'null')?.sessionId === sessionId; }
  catch { return false; }
}

function readStoredSession(): StoredSession | null {
  const storedSession = localStorage.getItem(sessionStorageKey);

  if (!storedSession) {
    return null;
  }

  try {
    const parsedSession = JSON.parse(storedSession) as Partial<PersistedSession>;

    if (!parsedSession.token) {
      return null;
    }

    const sessionId = typeof parsedSession.sessionId === 'string' && parsedSession.sessionId
      ? parsedSession.sessionId : crypto.randomUUID();
    if (!parsedSession.sessionId) writeStoredSession(parsedSession.token, normalizePersistedCompetition(parsedSession.activeCompetition), sessionId);
    return {
      sessionId,
      token: parsedSession.token,
      user: null,
      activeCompetition: normalizePersistedCompetition(parsedSession.activeCompetition)
    };
  } catch {
    localStorage.removeItem(sessionStorageKey);
    return null;
  }
}

function writeStoredSession(token: string, activeCompetition: Competition | null, sessionId: string): void {
  localStorage.setItem(sessionStorageKey, JSON.stringify({ token, activeCompetition, sessionId } satisfies PersistedSession));
}

function normalizePersistedCompetition(value: unknown): Competition | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  const competition = value as Partial<Competition>;

  const isValid =
    typeof competition.id === 'number' &&
    Number.isInteger(competition.id) &&
    typeof competition.name === 'string' &&
    typeof competition.slug === 'string' &&
    (typeof competition.logoUrl === 'string' || competition.logoUrl === null) &&
    typeof competition.isFinished === 'boolean' &&
    typeof competition.buyInEur === 'number' &&
    typeof competition.isJoined === 'boolean' &&
    (typeof competition.tiebreakerName === 'string' || competition.tiebreakerName === null);

  if (!isValid) {
    return null;
  }

  return {
    id: competition.id,
    name: competition.name,
    slug: competition.slug,
    logoUrl: competition.logoUrl,
    isFinished: competition.isFinished,
    playoffsEnabled: competition.playoffsEnabled === true || (competition.playoffsEnabled === undefined && competition.slug === 'world-cup-2026'),
    buyInEur: competition.buyInEur,
    isJoined: competition.isJoined,
    tiebreakerName: competition.tiebreakerName
  };
}
