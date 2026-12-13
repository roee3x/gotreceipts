/** The greeting for one person. A name with nothing in it gets the greeting for everybody. */
export function greeting(name: string): string {
  const trimmed = name.trim();
  return trimmed === '' ? 'Hello, everybody.' : `Hello, ${trimmed}.`;
}
