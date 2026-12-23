/**
 * Text that comes out of a commit, made safe to print on a screen a person decides from.
 *
 * A commit title and a file name may hold any character, and some characters do not show:
 * they act. A terminal code can move the cursor and wipe a line that was printed before it. A
 * line break in a file name starts a line that looks like one of the tool's own. A direction
 * mark turns the letters after it around, so that a name reads as another name.
 *
 * Each of them is shown as a question mark. The place stays visible, and the screen stays
 * the way the tool wrote it. Letters of every script stay as they are.
 */

/**
 * Control characters (the escape character, line feed, carriage return and tab among them),
 * the two Unicode line separators, and the marks that set the direction of text.
 */
const ACTS_ON_THE_SCREEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;

export function plainToShow(text: string): string {
  return text.replace(ACTS_ON_THE_SCREEN, '?');
}
