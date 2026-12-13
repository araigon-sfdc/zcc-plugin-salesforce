import { vi } from 'vitest';

type Spy = { mockRestore(): void };
const spies: Spy[] = [];

/**
 * Format numbers and dates as en-US for the current test, whatever the machine locale is.
 * The code under test calls `toLocaleString(undefined, ...)`, which follows the system locale.
 * Pair with `afterEach(unpinLocale)`.
 */
export function pinLocale(locale = 'en-US'): void {
  const number = Number.prototype.toLocaleString;
  const date = Date.prototype.toLocaleString;
  spies.push(
    vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(function (this: number, _locales, options) { return number.call(this, locale, options); }),
    vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (this: Date, _locales, options) { return date.call(this, locale, options); }),
  );
}

export function unpinLocale(): void {
  while (spies.length) spies.pop()!.mockRestore();
}
