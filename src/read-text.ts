/**
 * The invisible mark at the start of a text.
 *
 * Some editors on Windows put one character in front of a file they save: U+FEFF, the "byte
 * order mark". A program that hands a text on can put it in front of what it sends, too. It is
 * no part of the content. JSON does not allow it, and XML does not count it.
 *
 * It is written here as an escape, and nowhere else in the code. Typed as the character
 * itself, a line that removes it looks as if it removed nothing, and the next person to tidy
 * that line up takes the handling out. A test looks for the bare character in the source.
 */
const MARK = '\uFEFF';

/**
 * The text without that mark at its start. Everything that reads a text a person or another
 * program wrote goes through this first: the policy, the word list, a result file, and what an
 * agent's hook is handed.
 *
 * Only the first character can be the mark. Anywhere else it is content, and it stays.
 */
export function withoutMark(text: string): string {
  return text.startsWith(MARK) ? text.slice(MARK.length) : text;
}
