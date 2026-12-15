import { isObject } from '../json.ts';
import type { Signer } from '../policy/policy.ts';

/**
 * Writing a signer into the text of a policy file.
 *
 * The policy file is protected: a person signs for a change to it, after looking at what
 * changed. So the change must be the signer and nothing else. Reading the file and writing
 * it out again would lay every line out anew, and the person would sign for a diff of the
 * whole file. This finds the one place in the text, and puts the signer there.
 */

/** One value in a JSON text: where it starts, and where the text goes on after it. */
interface Span {
  readonly start: number;
  readonly end: number;
}

/** One setting of an object: its name, and where its value is. */
interface Member extends Span {
  readonly name: string;
}

// The readers below walk a text that JSON.parse has already accepted. So they do not look
// for mistakes in it: they only keep count of where they are.

/** The first place at or after `from` that holds something other than space. */
function skipSpace(text: string, from: number): number {
  let at = from;
  while (at < text.length && ' \t\n\r'.includes(text.charAt(at))) at += 1;
  return at;
}

/** Where the text goes on after the string whose opening quote is at `from`. */
function endOfString(text: string, from: number): number {
  let at = from + 1;
  // A backslash takes the character after it along, so an escaped quote does not end the string.
  while (at < text.length && text.charAt(at) !== '"') at += text.charAt(at) === '\\' ? 2 : 1;
  return at + 1;
}

/** Where the text goes on after the value that starts at `from`. */
function endOfValue(text: string, from: number): number {
  const first = text.charAt(from);
  if (first === '"') return endOfString(text, from);
  if (first === '{') return membersOf(text, from).end;
  if (first === '[') return elementsOf(text, from).end;
  // A number, true, false or null: it ends where a comma, a bracket or space begins.
  let at = from;
  while (at < text.length && !',]} \t\n\r'.includes(text.charAt(at))) at += 1;
  return at;
}

/** The settings of the object whose opening brace is at `from`. */
function membersOf(text: string, from: number): { readonly members: readonly Member[]; readonly end: number } {
  const members: Member[] = [];
  let at = skipSpace(text, from + 1);
  while (at < text.length && text.charAt(at) !== '}') {
    const nameEnd = endOfString(text, at);
    const name = JSON.parse(text.slice(at, nameEnd)) as string;
    const colon = skipSpace(text, nameEnd);
    const start = skipSpace(text, colon + 1);
    const end = endOfValue(text, start);
    members.push({ name, start, end });
    at = skipSpace(text, end);
    if (text.charAt(at) === ',') at = skipSpace(text, at + 1);
  }
  return { members, end: at + 1 };
}

/** The entries of the list whose opening bracket is at `from`. */
function elementsOf(text: string, from: number): { readonly elements: readonly Span[]; readonly end: number } {
  const elements: Span[] = [];
  let at = skipSpace(text, from + 1);
  while (at < text.length && text.charAt(at) !== ']') {
    const end = endOfValue(text, at);
    elements.push({ start: at, end });
    at = skipSpace(text, end);
    if (text.charAt(at) === ',') at = skipSpace(text, at + 1);
  }
  return { elements, end: at + 1 };
}

/** A signer as one entry of the list, in the layout the README shows. */
export function signerEntry(signer: Signer): string {
  return `{ "name": ${JSON.stringify(signer.name)}, "key": ${JSON.stringify(signer.key)} }`;
}

/**
 * The text of a policy file with one more signer in it, or nothing when this cannot say for
 * sure where the signer goes. The caller reads the answer as a policy before writing it.
 *
 * - A policy that lists nobody gets the section "approval" as its last setting.
 * - A policy that lists signers gets the new one after the last, on a line of its own when
 *   the last one stands on a line of its own.
 *
 * Not one other character changes. The line endings of the file are kept.
 */
export function withSigner(policyText: string, signer: Signer): string | undefined {
  let read: unknown;
  try {
    read = JSON.parse(policyText);
  } catch {
    return undefined;
  }
  if (!isObject(read)) return undefined;

  const newline = policyText.includes('\r\n') ? '\r\n' : '\n';
  const entry = signerEntry(signer);
  const settings = membersOf(policyText, skipSpace(policyText, 0)).members;
  const approval = settings.find((member) => member.name === 'approval');

  if (approval === undefined) {
    const last = settings.at(-1);
    if (last === undefined) return undefined;
    const section = [',', '  "approval": {', '    "signers": [', `      ${entry}`, '    ]', '  }'].join(newline);
    return policyText.slice(0, last.end) + section + policyText.slice(last.end);
  }

  if (policyText.charAt(approval.start) !== '{') return undefined;
  const signers = membersOf(policyText, approval.start).members.find((member) => member.name === 'signers');
  if (signers === undefined || policyText.charAt(signers.start) !== '[') return undefined;
  const last = elementsOf(policyText, signers.start).elements.at(-1);
  if (last === undefined) return undefined;

  // What stands in front of the last signer on its line. Only space: it has a line of its own, and so gets the new one.
  const inFront = policyText.slice(policyText.lastIndexOf('\n', last.start) + 1, last.start);
  const between = inFront.trim() === '' ? `,${newline}${inFront}` : ', ';
  return policyText.slice(0, last.end) + between + entry + policyText.slice(last.end);
}
