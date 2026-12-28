/**
 * Recognises the few shell commands an agent must not run directly, because each one goes
 * around the gate:
 *
 *   gh pr merge ...                      merges on the server, where no git hook runs
 *   gh api .../pulls/N/merge (a PUT)     the same merge, asked for in another way
 *   git push --no-verify                 skips the hook that checks the push
 *   git push --no-veri                   the same option, shortened: git takes it
 *   git -c core.hooksPath=... push       runs the hooks of another folder, so not the installed one
 *   gotreceipts approve ...              the approval is a person's signature, not the agent's
 *   gotreceipts signer ...               who may sign is for a person to say, not for the agent
 *   gotreceipts uninstall                takes the hooks out of the clone
 *
 * The list is short on purpose. Stopping a command that is known is reliable. Working out
 * what an arbitrary shell line will do is not, and this code does not pretend to: a script, an
 * alias or a command built at run time is not seen. An agent that looks for a way to switch
 * the push hook off finds one, and no longer list changes that. The git hook, the merge
 * command, and on the remote a required check and the audit, are the checkpoints. This is the
 * early, friendly "no" before them.
 *
 * Every agent gets these same rules. What differs from agent to agent is how its hook is
 * handed a command and how it answers, and that is not in this file.
 *
 * The file has three parts: cutting a shell line into commands, the rules, and what the agent
 * is told when a rule stops a command.
 */

export type GuardRule = 'gh-pr-merge' | 'gh-api-merge' | 'push-no-verify' | 'push-hooks-path' | 'approve' | 'signer' | 'uninstall';

// --- a shell line, cut into commands ---

/** The characters that end one command and start the next. */
const SEPARATORS = ';|&(){}`';

/**
 * Splits a shell line into its simple commands, each a list of words.
 * It knows quotes and the usual separators, for bash and for PowerShell. It runs nothing.
 */
export function splitCommands(line: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | undefined;

  const endWord = (): void => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] ?? '';
    const next = line[index + 1] ?? '';

    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else if (char === '\\' && quote === '"' && (next === '"' || next === '\\')) {
        word += next;
        index += 1;
      } else word += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
    } else if (char === '\\' && (next === '\n' || next === ' ' || next === '"' || next === "'")) {
      // A backslash before a line break joins two lines. Before a space or a quote it keeps that character.
      if (next !== '\n') {
        word += next;
        inWord = true;
      }
      index += 1;
    } else if (char === '\n') {
      endCommand();
    } else if (/\s/.test(char)) {
      endWord();
    } else if (SEPARATORS.includes(char)) {
      endCommand();
    } else if (char === '$' && next === '(') {
      endCommand();
      index += 1;
    } else {
      word += char;
      inWord = true;
    }
  }
  endCommand();
  return commands;
}

/** The name of a program without its folder and without ".exe", in lower case. */
function programName(word: string): string {
  const base = word.replace(/\\/g, '/').split('/').at(-1) ?? '';
  return base.toLowerCase().replace(/\.exe$/, '');
}

/** The words after a program that are not options. `withValue` lists the options that take the next word. */
function positionals(words: readonly string[], withValue: readonly string[]): string[] {
  const found: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? '';
    if (withValue.includes(word)) index += 1;
    else if (!word.startsWith('-')) found.push(word);
  }
  return found;
}

// --- the rules ---

/** One forbidden use of one program. */
interface Rule {
  readonly name: GuardRule;
  /** True for the word that starts the program. `before` is the word in front of it, if any. */
  readonly program: (word: string, before: string | undefined) => boolean;
  /** True when the words after the program are the forbidden use of it. */
  readonly forbidden: (rest: readonly string[]) => boolean;
}

const isProgram =
  (name: string) =>
  (word: string): boolean =>
    programName(word) === name;

/** True for a word that starts this tool: its command name, or its entry file run through node. */
function isThisTool(word: string, before: string | undefined): boolean {
  // "gotreceipts", "gotreceipts.cmd", and "gotreceipts@1.2.3" as a package runner is given it.
  const name = programName(word).replace(/\.(cmd|ps1|bat)$/, '').replace(/@.*$/, '');
  if (name === 'gotreceipts') return true;
  // "node /path/to/gotreceipts/dist/cli.js", which is how the hooks start it.
  return before !== undefined && programName(before) === 'node' && /(^|[\\/])cli\.js$/.test(word);
}

/** What comes after "gh", without its options: "pr merge 12", "api repos/...". */
function ghWords(rest: readonly string[]): string[] {
  return positionals(rest, ['-R', '--repo', '--hostname']);
}

/** What comes after "git", without its options: "push origin main". */
function gitWords(rest: readonly string[]): string[] {
  return positionals(rest, ['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path']);
}

function isPut(words: readonly string[]): boolean {
  return words.some((word, index) => {
    const lower = word.toLowerCase();
    if (lower === '-xput' || lower === '--method=put') return true;
    return (lower === '-x' || lower === '--method') && (words[index + 1] ?? '').toLowerCase() === 'put';
  });
}

/** A merge through the API: by the name of the GraphQL call, or as a PUT to the address of a pull request's merge. */
function isMergeThroughTheApi(rest: readonly string[]): boolean {
  if (rest.some((word) => /mergePullRequest/.test(word))) return true;
  return isPut(rest) && rest.some((word) => /\/pulls\/[^/\s]+\/merge$/.test(word));
}

const NO_VERIFY = '--no-verify';
/** The shortest shortening that is looked at. Below it, a word is the start of too many options to mean this one. */
const SHORTEST_NO_VERIFY = '--no-v';

/**
 * True for "--no-verify" and for every shortening of it. Git takes a long option that is cut
 * short, as long as it still fits one option only: "--no-veri" skips the hook like the whole
 * word (tried with git 2.46). The shorter ones also fit "--no-verbose", and git 2.46 refuses
 * them as unclear. They are stopped all the same: too wide is the safe side here.
 */
function isNoVerify(word: string): boolean {
  return word.length >= SHORTEST_NO_VERIFY.length && NO_VERIFY.startsWith(word);
}

/**
 * True for a word that sets the folder git takes its hooks from: "core.hooksPath=<folder>"
 * after "-c", and "--config-env=core.hooksPath=<variable>". Git does not tell capital letters
 * apart in the name of a setting, so neither does this.
 */
function setsTheHooksFolder(word: string): boolean {
  return /(^|=)core\.hookspath=/i.test(word);
}

/** Asking for the help text of a command of this tool harms nobody. */
function asksForHelp(rest: readonly string[]): boolean {
  return rest.includes('--help') || rest.includes('-h');
}

/** A rule for one command of this tool that is for a person to run, and not for an agent. */
function forAPerson(command: 'approve' | 'signer' | 'uninstall'): Rule {
  return { name: command, program: isThisTool, forbidden: (rest) => rest[0] === command && !asksForHelp(rest) };
}

const RULES: readonly Rule[] = [
  {
    name: 'gh-pr-merge',
    program: isProgram('gh'),
    forbidden: (rest) => {
      const [first, second] = ghWords(rest);
      return first === 'pr' && second === 'merge';
    },
  },
  {
    name: 'gh-api-merge',
    program: isProgram('gh'),
    forbidden: (rest) => ghWords(rest)[0] === 'api' && isMergeThroughTheApi(rest),
  },
  {
    name: 'push-no-verify',
    program: isProgram('git'),
    forbidden: (rest) => gitWords(rest)[0] === 'push' && rest.some(isNoVerify),
  },
  {
    name: 'push-hooks-path',
    program: isProgram('git'),
    forbidden: (rest) => gitWords(rest)[0] === 'push' && rest.some(setsTheHooksFolder),
  },
  forAPerson('approve'),
  forAPerson('signer'),
  forAPerson('uninstall'),
];

/**
 * True for the option after which a Unix shell takes a command line: "-c", also when it is
 * written together with other one-letter options, as in "bash -lc" and "sh -ec". Codex
 * starts its shell that way. The option is given in small letters.
 *
 * A word such as "-check" is taken for one too. Then the words after it are looked into, and
 * that can only stop a line that also holds a forbidden command. Too wide is the safe side.
 */
function unixShellLine(option: string): boolean {
  return /^-[a-z]*c[a-z]*$/.test(option);
}

function oneOf(...options: readonly string[]): (option: string) => boolean {
  return (option) => options.includes(option);
}

/**
 * The shells that take a whole command line as one word, and how each tells the option that
 * introduces it.
 *
 * It is a Map and not a plain object, because it is looked up by a word of the shell line. A
 * plain object also answers to the names every object inherits, such as "constructor", and
 * would take such a word for a shell.
 */
const NESTED: ReadonlyMap<string, (option: string) => boolean> = new Map([
  ['sh', unixShellLine],
  ['bash', unixShellLine],
  ['zsh', unixShellLine],
  ['dash', unixShellLine],
  ['pwsh', oneOf('-c', '-command')],
  ['powershell', oneOf('-c', '-command')],
  ['cmd', oneOf('/c', '/k')],
]);
/** How many shells inside shells are looked into. */
const DEEPEST = 3;

/** The command line a shell is given to run, when `word` starts such a shell: bash -c "...". */
function lineGivenToAShell(word: string, rest: readonly string[]): string | undefined {
  const takesALine = NESTED.get(programName(word));
  if (takesALine === undefined) return undefined;
  const at = rest.findIndex((each) => takesALine(each.toLowerCase()));
  // After the option, the rest is the command line: one quoted word for a Unix shell, several for the others.
  const inner = at === -1 ? '' : rest.slice(at + 1).join(' ');
  return inner === '' ? undefined : inner;
}

function ruleForCommand(words: readonly string[], depth: number): GuardRule | undefined {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? '';
    const rest = words.slice(index + 1);

    const broken = RULES.find((rule) => rule.program(word, words[index - 1]) && rule.forbidden(rest));
    if (broken !== undefined) return broken.name;

    const inner = depth < DEEPEST ? lineGivenToAShell(word, rest) : undefined;
    const nested = inner === undefined ? undefined : forbiddenCommand(inner, depth + 1);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** Says which rule a shell line breaks, or undefined when it breaks none that this code can see. */
export function forbiddenCommand(line: string, depth = 0): GuardRule | undefined {
  for (const words of splitCommands(line)) {
    const rule = ruleForCommand(words, depth);
    if (rule !== undefined) return rule;
  }
  return undefined;
}

// --- what the agent is told ---

/** What is said about a stopped command. */
interface Told {
  readonly sentences: readonly string[];
  /** True when the sentences name a command of this tool to run. Then the agent is also told how to start the tool. */
  readonly namesACommand: boolean;
}

const MERGED_DIRECTLY: Told = {
  sentences: [
    'gotreceipts: merging a pull request directly is not allowed in this repository.',
    'Run "gotreceipts merge <pull request number>" instead. It checks that the commit has a valid record, and then merges exactly that commit.',
    'If it refuses, do what its last lines say. Do not look for another way to merge.',
  ],
  namesACommand: true,
};

const TOLD: Readonly<Record<GuardRule, Told>> = {
  'gh-pr-merge': MERGED_DIRECTLY,
  'gh-api-merge': MERGED_DIRECTLY,
  'push-no-verify': {
    sentences: [
      'gotreceipts: "git push --no-verify" skips the check that runs before a push, so it is not allowed in this repository.',
      'Push without that option. If the push is then refused, the commit has no valid record: run "gotreceipts gate" to make one, and fix what fails.',
      'Do not look for another way to push.',
    ],
    namesACommand: true,
  },
  'push-hooks-path': {
    sentences: [
      'gotreceipts: a push with "core.hooksPath" among its options runs other hooks than the installed ones, so the check that runs before a push is skipped. It is not allowed in this repository.',
      'Push without that option. If the push is then refused, the commit has no valid record: run "gotreceipts gate" to make one, and fix what fails.',
      'Do not look for another way to push.',
    ],
    namesACommand: true,
  },
  approve: {
    sentences: [
      'gotreceipts: an approval is the signature of an owner of this repository, so "gotreceipts approve" is not for a coding agent to run.',
      'Tell the user which commit needs an approval, for which branch, and why. They run the command in their own terminal.',
      'Do not sign in their place, do not make or use a key for it, and do not look for another way.',
    ],
    namesACommand: false,
  },
  signer: {
    sentences: [
      'gotreceipts: "gotreceipts signer" lists the key whose signature counts in this repository, so it is not for a coding agent to run.',
      'Tell the user that the policy needs a signer, and why. They run the command in their own terminal.',
      'Do not list a key yourself, do not make one, and do not write a signer into the policy file by hand.',
    ],
    namesACommand: false,
  },
  uninstall: {
    sentences: [
      'gotreceipts: "gotreceipts uninstall" removes the check that runs before a push from this clone, so it is not for a coding agent to run.',
      'If the user asked for it, tell them so. They run the command in their own terminal.',
      'Do not look for another way to switch the hooks off.',
    ],
    namesACommand: false,
  },
};

/**
 * What the agent is told when a command is stopped: what to run instead, and not to look for
 * another way. `launcher` is how this tool is started on this machine, for the case that
 * "gotreceipts" is not a known command in the agent's shell.
 */
export function guardMessage(rule: GuardRule, launcher: string): string {
  const { sentences, namesACommand } = TOLD[rule];
  const howToStart = `If "gotreceipts" is not found as a command, start it as: ${launcher}`;
  return [...sentences, ...(namesACommand ? [howToStart] : [])].join(' ');
}
