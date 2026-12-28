/**
 * Several names as they are said in a sentence: "a", "a and b", "a, b and c".
 */
export function inWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
