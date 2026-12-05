import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AVAILABLE_LANGUAGES, DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY } from '@core/i18n/language.config';
import type { TranslationDictionary, TranslationKey, TranslationParams } from '@models/translation.models';
import { TranslationsProvider } from '@services/providers/translations.provider';
import type { ApplicationLanguage, LocalizedContentEntry } from '@models/content-localization.models';

@Injectable({ providedIn: 'root' })
export class TranslationService {
  private readonly document = inject(DOCUMENT);
  private readonly provider = inject(TranslationsProvider);
  private readonly selectedLanguage = signal<string>(DEFAULT_LANGUAGE);
  private readonly dictionaries = signal<Partial<Record<string, TranslationDictionary>>>({});
  private readonly pending = new Map<string, Promise<void>>();
  private readonly languageOptions = signal<readonly ApplicationLanguage[]>(
    AVAILABLE_LANGUAGES.map(option => ({ code: option.language, name: option.name, enabled: true }))
  );
  readonly languages = this.languageOptions.asReadonly();
  private initialization?: Promise<void>;
  private selectionVersion = 0;
  private notificationWrite: Promise<void> = Promise.resolve();
  private notificationRounds?: readonly LocalizedContentEntry[];
  readonly language = this.selectedLanguage.asReadonly();

  constructor() {
    this.document.documentElement.lang = this.language();
  }

  initialize(): Promise<void> {
    return this.initialization ??= this.initializeLanguage();
  }

  private async initializeLanguage(): Promise<void> {
    await this.load(DEFAULT_LANGUAGE);
    const saved = this.readLanguage();
    if (saved !== DEFAULT_LANGUAGE) {
      await this.setLanguage(saved);
    }
    await this.saveNotificationLanguage();
  }

  async configureLanguages(languages: readonly ApplicationLanguage[], entries?: readonly LocalizedContentEntry[]): Promise<void> {
    if (entries) this.notificationRounds = entries.filter(entry => entry.kind === 'round');
    this.languageOptions.set(languages.filter(option => option.enabled));
    await this.setLanguage(this.readLanguage());
  }

  async setLanguage(language: string): Promise<boolean> {
    if (!this.languages().some(option => option.code === language)) return false;
    const version = ++this.selectionVersion;
    try {
      await this.load(language);
    } catch {
      return false;
    }
    // Only the latest selection may activate, regardless of response order.
    if (version !== this.selectionVersion) return false;
    this.selectedLanguage.set(language);
    this.document.documentElement.lang = language;
    try {
      this.document.defaultView?.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
      // Language switching still works when browser storage is unavailable.
    }
    await this.saveNotificationLanguage();
    return true;
  }

  translate(key: TranslationKey, params: TranslationParams = {}): string {
    const dictionaries = this.dictionaries();
    const current = dictionaries[this.language()];
    const fallback = dictionaries[DEFAULT_LANGUAGE];
    const template = (current && Object.hasOwn(current, key) ? current[key] : undefined)
      ?? (fallback && Object.hasOwn(fallback, key) ? fallback[key] : undefined) ?? key;
    return template.replace(/\{\{\s*(\w+)\s*}}/g, (placeholder, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : placeholder
    );
  }

  private saveNotificationLanguage(): Promise<void> {
    // Keep only notification templates, with English fallback. The worker cannot
    // read localStorage and must not fetch translations while displaying a push.
    this.notificationWrite = this.notificationWrite.then(async () => {
      if (!this.document.defaultView?.caches) return;
      const cache = await this.document.defaultView.caches.open('predictor26-notification-language');
      const language = this.language();
      const merged = { ...this.dictionaries()[DEFAULT_LANGUAGE], ...this.dictionaries()[language] };
      const templates = Object.fromEntries(Object.entries(merged).filter(([key]) => key.startsWith('push.')));
      // Preserve the last loaded round catalog until DB content finishes loading.
      const previous = this.notificationRounds === undefined ? await cache.match('/notification-language') : undefined;
      const rounds = this.notificationRounds ?? (previous ? (await previous.json()).rounds : undefined);
      await cache.put('/notification-language', new Response(JSON.stringify({ language, templates, rounds })));
    }).catch(() => { /* Pushes retain their English server fallback if storage is unavailable. */ });
    return this.notificationWrite;
  }

  private load(language: string): Promise<void> {
    if (this.dictionaries()[language]) return Promise.resolve();
    const pending = this.pending.get(language);
    if (pending) return pending;
    const request = firstValueFrom(this.provider.load(language))
      .then(dictionary => {
        this.dictionaries.update(current => ({ ...current, [language]: dictionary }));
      })
      .finally(() => this.pending.delete(language));
    this.pending.set(language, request);
    return request;
  }

  private readLanguage(): string {
    try {
      const saved = this.document.defaultView?.localStorage.getItem(LANGUAGE_STORAGE_KEY);
      return this.languages().find(option => option.code === saved)?.code ?? DEFAULT_LANGUAGE;
    } catch {
      return DEFAULT_LANGUAGE;
    }
  }
}
