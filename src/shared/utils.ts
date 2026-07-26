// utils.ts - Shared utility functions

export const sleep = (ms: number): Promise<void> =>
  new Promise(r => setTimeout(r, ms));

export function nanoid(len = 12): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < len; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }
  return result;
}

export function isoNow(): string {
  return new Date().toISOString();
}

/**
 * Turn a raw stored `settings` value (a chrome.storage change payload, say)
 * into the shape the UI store holds.
 *
 * The `hasApiKey` flag has to be re-derived here. Both storage listeners used
 * to do `{ ...change.newValue, apiKey: '' }`, which dropped it - so the moment
 * anyone saved settings, the review tab decided there was no API key and
 * quietly downgraded every later run to offline heuristics.
 */
export function sanitizeStoredSettings(
  raw: unknown,
  defaults: import('./types').Settings,
): Omit<import('./types').Settings, 'apiKey'> & { apiKey: ''; hasApiKey: boolean } {
  const merged: import('./types').Settings = {
    ...defaults,
    ...((raw as Partial<import('./types').Settings>) ?? {}),
  };
  return {
    ...merged,
    apiKey: '',
    hasApiKey: typeof merged.apiKey === 'string' && merged.apiKey.length > 0,
  };
}

/** Check if settings has a configured API key */
export function hasApiKey(settings: import('./types').Settings): boolean {
  return settings.apiKey.length > 0;
}
