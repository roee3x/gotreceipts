// Outside-in tests for what "install", "uninstall" and "doctor" do for OpenCode: its hook is a
// plugin, a file of its own in .opencode/plugins, and the skill is in the folder it shares with
// other agents. What the plugin does when OpenCode calls it is in opencode-plugin.blackbox.test.ts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { gitIn, homeWith, lastLine, looseFiles, NO_AGENT, runCli, tempRepo, writeIn, type RunResult } from './helpers/temp-repo.ts';

const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: 'feature/*', level: 'G0' }],
};

/** Machines on which OpenCode is used: its settings folder, its data folder, and one with two more agents. */
const WITH_OPENCODE = homeWith('.config/opencode');
const WITH_ITS_DATA = homeWith('.local/share/opencode');
const WITH_TWO_MORE = homeWith('.codex', '.gemini/antigravity-cli', '.config/opencode');
/** The folder ".config" alone is that of many programs. */
const WITH_OTHER_PROGRAMS = homeWith('.config/git', '.local/share/fonts');

const PLUGIN = '.opencode/plugins/gotreceipts.js';
const SKILL = '.agents/skills/gotreceipts/SKILL.md';
const IN_PLACE = 'VERDICT: PASS (the push hook and the OpenCode hook are in place)';
const NOT_IN_PLACE = 'VERDICT: NOT PROTECTED (not in place: the OpenCode hook)';
const SOMEONE_ELSES = 'export default { id: "mine", server: async () => ({}) };\n';

function on(machine: Record<string, string>, repo: string, ...args: string[]): RunResult {
  return runCli(repo, args, machine);
}

function pluginIn(repo: string): string {
  return readFileSync(join(repo, PLUGIN), 'utf8');
}

test('on a machine with OpenCode, install writes its hook as a plugin file of its own, and the skill', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_OPENCODE, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: OpenCode, found on this machine or in this project$/m);
  assert.match(result.stdout, /^ {2}OpenCode hook: written into \.opencode\/plugins\/gotreceipts\.js$/m);
  assert.match(result.stdout, /^ {2}OpenCode skill: written into \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(lastLine(result.stdout), IN_PLACE);

  const plugin = pluginIn(repo);
  // The first line marks the file as written by this tool.
  assert.ok(plugin.startsWith('// gotreceipts:managed-plugin\n'), plugin.slice(0, 80));
  // It names the tool on this machine, with forward slashes, and nothing else of the machine.
  assert.match(plugin, /^const NODE = ".+";$/m);
  assert.match(plugin, /^const CLI = "[^"\\]*\/cli\.js";$/m);
  // The form OpenCode loads: a default export with an id and "server".
  assert.match(plugin, /^export default \{\n {2}id: 'gotreceipts',\n {2}async server\(/m);

  assert.ok(readFileSync(join(repo, SKILL), 'utf8').startsWith('---\nname: gotreceipts\n'));
  // Both files hold a path of this machine, so git does not see them. And nothing is written for an agent that is not here.
  assert.equal(looseFiles(repo), '');
  assert.equal(existsSync(join(repo, '.claude')), false);
  assert.equal(existsSync(join(repo, '.codex')), false);
  assert.equal(existsSync(join(repo, '.agents', 'hooks.json')), false);
});

test('install says when OpenCode loads the plugin, and doctor says that OpenCode cannot ask', (t) => {
  const repo = tempRepo(t, { policy: { ...POLICY, protected: ['ci'] } });

  const result = on(WITH_OPENCODE, repo, 'install');
  assert.match(result.stdout, /^ {4}That file holds paths of this machine\. It is now kept out of git through \.git\/info\/exclude\.$/m);
  assert.match(result.stdout, /^ {4}OpenCode loads the plugins of a project when it starts\. Start it again in this project\.$/m);

  const doctor = on(WITH_OPENCODE, repo, 'doctor');
  assert.equal(doctor.status, 0, doctor.stdout);
  assert.match(doctor.stdout, /^ {2}OpenCode hook {7}INSTALLED$/m);
  assert.match(doctor.stdout, /^ {2}OpenCode skill {6}INSTALLED$/m);
  assert.equal(lastLine(doctor.stdout), IN_PLACE);

  // The commands are stopped, and so is an edit of a protected file: OpenCode cannot be made to ask, so it is refused.
  const [stops = '', doesNot = ''] = doctor.stdout.split('It does not stop:');
  assert.match(stops, /- OpenCode running a bare "gh pr merge", or the same merge through "gh api"\.\n {4}It is told to use "gotreceipts merge"/);
  assert.doesNotMatch(stops, /without a question to the user first/);
  assert.match(
    stops,
    /- OpenCode changing a protected file with its edit tools \(the policy file and 1 more that the policy lists\)\.\n {4}It cannot ask the user first, so the edit is refused, and it is told to hand the change to the user\./,
  );
  assert.doesNotMatch(doesNot, /OpenCode changing a protected file/);
});

test('the plugins the project has in that folder are kept, and uninstall takes out only the file the tool wrote', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, '.opencode/plugins/notify.js', SOMEONE_ELSES);
  writeIn(repo, '.opencode/opencode.json', '{}\n');

  const result = on(NO_AGENT, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // The folder ".opencode" in the project shows that OpenCode is used here.
  assert.match(result.stdout, /^ {2}coding agents: OpenCode, found on this machine or in this project$/m);

  // Written again, it is the same file.
  const first = pluginIn(repo);
  const again = on(NO_AGENT, repo, 'install');
  assert.match(again.stdout, /^ {2}OpenCode hook: was already in \.opencode\/plugins\/gotreceipts\.js, written again$/m);
  assert.equal(pluginIn(repo), first);

  const removed = on(NO_AGENT, repo, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /^ {2}OpenCode hook: removed from \.opencode\/plugins\/gotreceipts\.js$/m);
  assert.equal(existsSync(join(repo, PLUGIN)), false);
  assert.equal(readFileSync(join(repo, '.opencode/plugins/notify.js'), 'utf8'), SOMEONE_ELSES);
  assert.equal(readFileSync(join(repo, '.opencode/opencode.json'), 'utf8'), '{}\n');
});

test('a plugin of the same name that someone else wrote is left as it is, by install and by uninstall', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, PLUGIN, SOMEONE_ELSES);
  const reason = 'another plugin has that name, and this tool did not write it';

  const result = on(WITH_OPENCODE, repo, 'install');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  OpenCode hook: NOT WRITTEN: ${PLUGIN} could not be read: ${reason}. Nothing in it was changed.\n`), result.stdout);
  assert.equal(pluginIn(repo), SOMEONE_ELSES);
  assert.ok(result.stdout.includes(`  OpenCode hook       UNKNOWN: ${PLUGIN} could not be read: ${reason}\n`), result.stdout);
  assert.equal(lastLine(result.stdout), NOT_IN_PLACE);

  // Nothing of the tool is in that file, so there is nothing to remove, and nothing failed.
  const removed = on(WITH_OPENCODE, repo, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /^ {2}OpenCode hook: was not installed, nothing to remove$/m);
  assert.equal(pluginIn(repo), SOMEONE_ELSES);
});

test('a plugin file that is committed is not written to: it holds a path of this machine', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_OPENCODE, repo, 'install').status, 0);
  const written = pluginIn(repo);
  // Someone committed the file of another machine, against the exclude line.
  assert.equal(gitIn(repo, 'add', '--force', PLUGIN).status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'test: the plugin of one machine').status, 0);

  const result = on(WITH_OPENCODE, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}OpenCode hook: NOT WRITTEN: \.opencode\/plugins\/gotreceipts\.js is committed in this repository\.$/m);
  assert.equal(pluginIn(repo), written);
});

test('doctor says when the plugin calls a tool that is no longer there', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_OPENCODE, repo, 'install').status, 0);

  const moved = pluginIn(repo).replace(/^const CLI = ".*";$/m, 'const CLI = "/somewhere/else/dist/cli.js";');
  writeIn(repo, PLUGIN, moved);

  const doctor = on(WITH_OPENCODE, repo, 'doctor');
  assert.equal(doctor.status, 1, doctor.stdout);
  assert.match(
    doctor.stdout,
    /^ {2}OpenCode hook {7}BROKEN: the entry calls a tool that is no longer there \(\/somewhere\/else\/dist\/cli\.js\)\n {22}the agent is not stopped until "gotreceipts install" is run again$/m,
  );
  assert.ok(doctor.stdout.includes(`\n${NOT_IN_PLACE}\n`), doctor.stdout);

  // A file with the mark of the tool that does not say which tool it calls is broken too.
  writeIn(repo, PLUGIN, '// gotreceipts:managed-plugin\nexport default {};\n');
  assert.match(on(WITH_OPENCODE, repo, 'doctor').stdout, /^ {2}OpenCode hook {7}BROKEN: the entry does not say which tool it calls$/m);

  // And install writes it again from where the tool is now.
  const again = on(WITH_OPENCODE, repo, 'install');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(lastLine(again.stdout), IN_PLACE);
});

test('uninstall removes the plugin and the skill of OpenCode, and the folders the tool made for them', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(NO_AGENT, repo, 'install', '--agent', 'opencode').status, 0);
  assert.equal(existsSync(join(repo, PLUGIN)), true);
  assert.equal(existsSync(join(repo, SKILL)), true);

  const result = on(NO_AGENT, repo, 'uninstall');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}OpenCode hook: removed from \.opencode\/plugins\/gotreceipts\.js$/m);
  assert.match(result.stdout, /^ {2}OpenCode skill: removed from \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(existsSync(join(repo, '.opencode')), false);
  assert.equal(existsSync(join(repo, '.agents')), false);
});

test('OpenCode counts where it is used: its folders in the home folder, or its own files in the project', (t) => {
  const FOUND = /^ {2}coding agents: OpenCode, found on this machine or in this project$/m;

  assert.match(on(WITH_ITS_DATA, tempRepo(t, { policy: POLICY }), 'install').stdout, FOUND);

  for (const settings of ['opencode.json', 'opencode.jsonc']) {
    const withSettings = tempRepo(t, { policy: POLICY });
    writeIn(withSettings, settings, '{}\n');
    assert.match(on(NO_AGENT, withSettings, 'install').stdout, FOUND, settings);
  }

  const named = tempRepo(t, { policy: POLICY });
  const result = on(NO_AGENT, named, 'install', '--agent', 'opencode');
  assert.match(result.stdout, /^ {2}coding agents: OpenCode, named with --agent$/m);
  assert.equal(lastLine(result.stdout), IN_PLACE);
  // Its plugin is in the project from then on, so it counts in this clone.
  assert.equal(lastLine(on(NO_AGENT, named, 'doctor').stdout), IN_PLACE);

  // The folders ".config" and ".local" alone are those of many programs.
  assert.match(on(WITH_OTHER_PROGRAMS, tempRepo(t, { policy: POLICY }), 'install').stdout, /^ {2}coding agents: none found/m);
});

test('three agents that read the skill from the same file get it once, and the two that cannot ask are named together', (t) => {
  const repo = tempRepo(t, { policy: { ...POLICY, protected: ['ci'] } });

  const result = on(WITH_TWO_MORE, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: Codex, Antigravity, OpenCode, found on this machine or in this project$/m);
  assert.match(result.stdout, /^ {2}Codex, Antigravity and OpenCode skill: written into \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(result.stdout.match(/skill: written into/g)?.length, 1);
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (the push hook and the hooks of Codex, Antigravity and OpenCode are in place)');

  const [stops = '', doesNot = ''] = result.stdout.split('It does not stop:');
  assert.match(stops, /- Codex, Antigravity and OpenCode running a bare "gh pr merge"/);
  assert.match(stops, /- Antigravity changing a protected file with its edit tools, without a question to the user first/);
  assert.match(
    stops,
    /- Codex and OpenCode changing a protected file with their edit tools \(the policy file and 1 more that the policy lists\)\.\n {4}They cannot ask the user first, so the edit is refused, and each is told to hand the change to the user\./,
  );
  assert.doesNotMatch(doesNot, /changing a protected file/);

  const removed = on(WITH_TWO_MORE, repo, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /^ {2}Codex, Antigravity and OpenCode skill: removed from \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  for (const folder of ['.agents', '.codex', '.opencode']) assert.equal(existsSync(join(repo, folder)), false, folder);
});

test('"--agent all" sets up OpenCode too, and the help of "install" and of "hook" names it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(NO_AGENT, repo, 'install', '--agent', 'all');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: .*\bOpenCode\b.*, every one the tool knows$/m);
  assert.equal(existsSync(join(repo, PLUGIN)), true);

  const install = runCli(repo, ['install', '--help']).stdout;
  assert.match(install, /^ {19}Names: .*\bopencode\b.*, or "all" for every one of them\.$/m);
  assert.match(install, /^ {2}opencode {5}\.opencode\/plugins\/gotreceipts\.js and \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.match(install, /^For OpenCode the hook is a plugin: a file of its own, written whole\.$/m);
  assert.match(runCli(repo, ['hook', '--help']).stdout, /^ {2}opencode {6}Called by the plugin this tool writes for OpenCode, before OpenCode runs a\n/m);
});
