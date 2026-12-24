/**
 * Which files a patch names.
 *
 * Some agents do not change files one by one. They hand one text to a tool named
 * "apply_patch", and that text says for every file what happens to it. The hook is given the
 * same text, and it has no other way to learn which files are about to change.
 *
 * In such a patch, a line that names a file starts with one of four marks:
 *
 *   *** Add File: <path>
 *   *** Delete File: <path>
 *   *** Update File: <path>
 *   *** Move to: <path>        the new name of the file of the "Update File" line above it
 *
 * A path is counted from the folder the agent works in, or it is a whole path.
 *
 * The form is the one in the source of Codex (the comment at the top of
 * codex-rs/apply-patch/src/parser.rs, read on 2026-12-23). Codex reads such a patch loosely:
 * spaces in front of a mark are allowed, and the patch may be wrapped in the two lines a shell
 * puts around a text. So this code looks at every line and does not ask where the patch
 * starts or ends.
 *
 * A line of content cannot be taken for a mark: it starts with "+" or "-". One kind of line
 * can: an unchanged line that is shown for context starts with a space, and when the words of
 * a mark follow, it reads like a mark here. Then a file is named that is not touched. That is
 * the safe side: at worst, one warning too many.
 */
const MARKS = ['*** Add File: ', '*** Delete File: ', '*** Update File: ', '*** Move to: '] as const;

/** The paths a patch names, each once, in the order they come. Empty for a text that is no patch. */
export function filesOfPatch(patch: string): string[] {
  const files: string[] = [];
  for (const line of patch.split(/\r?\n/)) {
    const text = line.trimStart();
    const mark = MARKS.find((each) => text.startsWith(each));
    if (mark === undefined) continue;
    const file = text.slice(mark.length).trim();
    if (file !== '' && !files.includes(file)) files.push(file);
  }
  return files;
}
