import { greeting } from '@sample/greeting';

/** What the program prints: one greeting per name, or one for everybody when no name is given. */
export function lines(names: readonly string[]): string[] {
  return names.length === 0 ? [greeting('')] : names.map(greeting);
}
