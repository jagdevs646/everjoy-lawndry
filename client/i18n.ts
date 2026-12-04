import { useSyncExternalStore } from 'react';

type Messages = Readonly<Record<string, string>>;
type LanguageDefinition = {
  name: string;
  locale: string;
  direction: 'ltr' | 'rtl';
  load?: () => Promise<Messages>;
};

export const languages = {
  en: { name: 'English', locale: 'en-IN', direction: 'ltr' },
  hi: { name: 'हिन्दी', locale: 'hi-IN', direction: 'ltr', load: () => import('./locales/hi.json').then(module => module.default) },
  kn: { name: 'ಕನ್ನಡ', locale: 'kn-IN', direction: 'ltr', load: () => import('./locales/kn.json').then(module => module.default) },
  te: { name: 'తెలుగు', locale: 'te-IN', direction: 'ltr', load: () => import('./locales/te.json').then(module => module.default) },
  mr: { name: 'मराठी', locale: 'mr-IN', direction: 'ltr', load: () => import('./locales/mr.json').then(module => module.default) },
  ta: { name: 'தமிழ்', locale: 'ta-IN', direction: 'ltr', load: () => import('./locales/ta.json').then(module => module.default) },
} satisfies Record<string, LanguageDefinition>;
export type Language = keyof typeof languages;

const storageKey = 'everjoy-language';
const listeners = new Set<() => void>();
const catalogs = new Map<Language, Messages>([['en', {}]]);
const isLanguage = (value: unknown): value is Language => typeof value === 'string' && Object.hasOwn(languages, value);
function readLanguage(): Language {
  try {
    const saved = localStorage.getItem(storageKey);
    if (isLanguage(saved)) return saved;
  } catch { /* Storage may be blocked. */ }
  return 'en';
}
let language: Language = 'en';
let generation = 0;

async function applyLanguage(value: Language, persist: boolean) {
  const request = ++generation;
  const definition: LanguageDefinition = languages[value];
  if (!catalogs.has(value) && definition.load) catalogs.set(value, await definition.load());
  if (request !== generation) return;
  language = value;
  document.documentElement.lang = value;
  document.documentElement.dir = definition.direction;
  if (persist) {
    try { localStorage.setItem(storageKey, value); } catch { /* Keep the choice for this session. */ }
  }
  for (const listener of listeners) listener();
}

export async function initializeLanguage() {
  await applyLanguage(readLanguage(), false).catch(() => applyLanguage('en', false));
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === storageKey) void applyLanguage(readLanguage(), false).catch(() => {});
  });
}

export const currentLanguage = () => language;
export const uiLocale = () => languages[language].locale;

export async function setLanguage(value: string) {
  if (isLanguage(value)) await applyLanguage(value, true);
}

export const subscribeLanguage = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const useLanguage = () => useSyncExternalStore(subscribeLanguage, currentLanguage, () => 'en');

export function translate(source: string, values?: Readonly<Record<string, unknown>>): string {
  const messages = catalogs.get(language);
  const translated = (messages && Object.hasOwn(messages, source) ? messages[source] : undefined) || source;
  return values ? translated.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(values, name) ? String(values[name]) : token) : translated;
}
