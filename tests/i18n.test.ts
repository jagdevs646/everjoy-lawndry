import { expect, it } from 'vitest';
import hindi from '../client/locales/hi.json';
import { translate } from '../client/i18n.js';

it('retains the named substitutions in every Hindi message', () => {
  const placeholders = (message: string) => [...message.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, translated] of Object.entries(hindi)) {
    expect(placeholders(translated), source).toEqual(placeholders(source));
  }
});

it('uses the source message when a translation is unavailable', () => {
  expect(translate('Card {card}', { card: 'EJ-0084' })).toBe('Card EJ-0084');
});
