import { withoutMark } from '../read-text.ts';

/**
 * The tags of an XML text, and nothing more.
 *
 * A test result file is XML, and this tool has no library for it. What "results" needs is
 * small: which elements there are, in which order, and their attributes. So this reads
 * exactly that. Text between the tags is passed over.
 *
 * It is strict where a mistake could turn into a pass. Something that only looks like a tag,
 * inside a comment or a CDATA block, is not a tag. And a text that is cut off, or whose tags
 * do not fit each other, is refused as a whole: a test runner that died while it wrote its
 * file has not written a result.
 */

export type Tag =
  | {
      readonly kind: 'open';
      readonly name: string;
      readonly attributes: Readonly<Record<string, string>>;
      /** True for a tag that is opened and closed in one, such as <a/>. */
      readonly selfClosing: boolean;
    }
  | { readonly kind: 'close'; readonly name: string };

export type Scan = { readonly ok: true; readonly tags: readonly Tag[] } | { readonly ok: false; readonly problem: string };

/** What stands for a character in XML, and the character it stands for. */
const NAMED: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Turns what XML writes in code back into characters: &lt; and its kind, and characters given by their number. */
function decoded(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, code: string) => {
    if (code.startsWith('#')) {
      const point = code[1] === 'x' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    }
    return NAMED[code] ?? whole;
  });
}

/** The parts of a text that are markup and no element, with the words for one that never ends. */
const PASSED_OVER: readonly (readonly [start: string, end: string, what: string])[] = [
  ['<!--', '-->', 'a comment'],
  ['<![CDATA[', ']]>', 'a CDATA block'],
  ['<?', '?>', 'a processing instruction'],
  ['<!', '>', 'a declaration'],
];

const NAME = /[^\s/>=]+/y;
const SPACE = /\s*/y;

/** Reads every tag of an XML text, in order. */
export function scanTags(written: string): Scan {
  const tags: Tag[] = [];
  /** The elements that are open at this point, the innermost last. */
  const open: string[] = [];
  let roots = 0;
  const refuse = (problem: string): Scan => ({ ok: false, problem });

  // Some programs put an invisible mark in front of the text. It is not part of the XML.
  const text = withoutMark(written);
  let at = 0;

  for (;;) {
    at = text.indexOf('<', at);
    if (at === -1) break;

    const passedOver = PASSED_OVER.find(([start]) => text.startsWith(start, at));
    if (passedOver !== undefined) {
      const [start, end, what] = passedOver;
      const closes = text.indexOf(end, at + start.length);
      if (closes === -1) return refuse(`the text ends in the middle of ${what}`);
      at = closes + end.length;
      continue;
    }

    // A closing tag: </name>
    if (text[at + 1] === '/') {
      const closes = text.indexOf('>', at);
      if (closes === -1) return refuse('the text ends in the middle of a tag');
      const name = text.slice(at + 2, closes).trim();
      const innermost = open.pop();
      if (innermost === undefined) return refuse(`</${name}> closes nothing`);
      if (innermost !== name) return refuse(`</${name}> closes <${innermost}>`);
      tags.push({ kind: 'close', name });
      at = closes + 1;
      continue;
    }

    // An opening tag: <name attribute="value" ...> or <name ... />
    NAME.lastIndex = at + 1;
    const name = NAME.exec(text)?.[0];
    if (name === undefined) return refuse('a "<" is not followed by the name of an element');
    at = NAME.lastIndex;

    const attributes: Record<string, string> = {};
    let selfClosing = false;
    for (;;) {
      SPACE.lastIndex = at;
      SPACE.exec(text);
      at = SPACE.lastIndex;

      if (at >= text.length) return refuse('the text ends in the middle of a tag');
      if (text[at] === '>') {
        at += 1;
        break;
      }
      if (text.startsWith('/>', at)) {
        selfClosing = true;
        at += 2;
        break;
      }

      // One attribute: name = "value", with either kind of quote.
      NAME.lastIndex = at;
      const attribute = NAME.exec(text)?.[0];
      if (attribute === undefined) return refuse(`the tag <${name}> holds something that is not an attribute`);
      SPACE.lastIndex = NAME.lastIndex;
      SPACE.exec(text);
      at = SPACE.lastIndex;
      if (text[at] !== '=') return refuse(`the attribute "${attribute}" of <${name}> has no value`);
      SPACE.lastIndex = at + 1;
      SPACE.exec(text);
      at = SPACE.lastIndex;

      const quote = text[at];
      if (quote !== '"' && quote !== "'") {
        return refuse(at >= text.length ? 'the text ends in the middle of a tag' : `the value of "${attribute}" in <${name}> is not in quotes`);
      }
      const closes = text.indexOf(quote, at + 1);
      if (closes === -1) return refuse('the text ends in the middle of a tag');
      attributes[attribute] = decoded(text.slice(at + 1, closes));
      at = closes + 1;
    }

    if (open.length === 0) roots += 1;
    if (roots > 1) return refuse('the text has more than one top element');
    tags.push({ kind: 'open', name, attributes, selfClosing });
    if (!selfClosing) open.push(name);
  }

  const neverClosed = open.at(-1);
  if (neverClosed !== undefined) return refuse(`<${neverClosed}> is never closed: the text is cut off`);
  if (tags.length === 0) return refuse('the text holds no element');
  return { ok: true, tags };
}
