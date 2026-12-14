import assert from 'node:assert/strict';
import { cp, copyFile, mkdtemp, mkdir, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { isEntryPoint } from './entry-point.mjs';
import {
  classifyDestination,
  installPath,
  parseArgs,
  resolveSkillSelection,
} from './index.mjs';

const makeTemp = () => mkdtemp(join(tmpdir(), 'skills-installer-test-'));

// The installer prefers these over HOME, so a test that inherited them would
// install into, rewrite and uninstall from the developer's own agent profiles.
const PROFILE_VARIABLES = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME'];

function isolatedEnv(home, overrides = {}, inherited = process.env) {
  const base = Object.fromEntries(
    Object.entries(inherited).filter(([name]) => !PROFILE_VARIABLES.includes(name.toUpperCase())),
  );
  return { ...base, HOME: home, USERPROFILE: home, NO_COLOR: '1', ...overrides };
}

async function makeSkill(root, name = 'demo') {
  const skill = join(root, name);
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), `---\nname: ${name}\ndescription: demo\n---\n`, 'utf8');
  return skill;
}

test('parseArgs accepts every documented command and install flag', () => {
  assert.deepEqual(parseArgs([]), {
    command: 'install', yes: false, copy: false, all: false, help: false,
  });
  assert.deepEqual(parseArgs(['install', '--yes', '--copy', '--all']), {
    command: 'install', yes: true, copy: true, all: true, help: false,
  });
  assert.equal(parseArgs(['list']).command, 'list');
  assert.equal(parseArgs(['doctor']).command, 'doctor');
  assert.deepEqual(parseArgs(['uninstall', '-y']), {
    command: 'uninstall', yes: true, copy: false, all: false, help: false,
  });
  assert.equal(parseArgs(['help']).help, true);
  assert.equal(parseArgs(['--help']).help, true);
});

test('parseArgs rejects unknown commands, flags, duplicates, and incompatible flags', () => {
  const invalid = [
    ['wat'],
    ['--wat'],
    ['list', 'doctor'],
    ['list', '--yes'],
    ['doctor', '--all'],
    ['uninstall', '--copy'],
    ['--copy'],
    ['--all'],
    ['--yes', '-y'],
    ['--copy', '--copy'],
    ['--help', '-h'],
  ];
  for (const args of invalid) {
    assert.throws(() => parseArgs(args), { name: 'UsageError' }, args.join(' '));
  }
});

test('resolveSkillSelection rejects incompatible direct skills and dependencies', () => {
  const skills = [
    { name: 'portable', depends: [] },
    { name: 'mac-only', platform: 'darwin', depends: [] },
    { name: 'needs-mac', depends: ['mac-only'] },
  ];
  assert.deepEqual(resolveSkillSelection(['portable'], skills, 'linux'), {
    selection: ['portable'], added: [],
  });
  assert.throws(
    () => resolveSkillSelection(['mac-only'], skills, 'linux'),
    /mac-only.*darwin-only.*linux/,
  );
  assert.throws(
    () => resolveSkillSelection(['needs-mac'], skills, 'linux'),
    /mac-only.*darwin-only.*linux/,
  );
});

test('installPath replaces only an owned link or marked managed copy', async () => {
  const root = await makeTemp();
  const source = await makeSkill(join(root, 'source'));
  const linked = join(root, 'targets', 'linked');
  await mkdir(dirname(linked), { recursive: true });
  await symlink(source, linked, process.platform === 'win32' ? 'junction' : 'dir');

  assert.equal((await classifyDestination(source, linked, 'dir')).state, 'owned-link');
  const linkedResult = await installPath({ source, dest: linked, kind: 'dir', mode: 'copy' });
  assert.equal(linkedResult.status, 'copied');
  assert.equal((await classifyDestination(source, linked, 'dir')).state, 'owned-copy');
  assert.match(await readFile(join(linked, 'SKILL.md'), 'utf8'), /name: demo/);

  const managedResult = await installPath({ source, dest: linked, kind: 'dir', mode: 'link' });
  assert.equal(managedResult.status, 'linked');
  assert.equal(resolve(dirname(linked), await readlink(linked)), source);

  const identical = join(root, 'targets', 'identical');
  await mkdir(identical, { recursive: true });
  await writeFile(join(identical, 'SKILL.md'), await readFile(join(source, 'SKILL.md')));
  assert.equal((await classifyDestination(source, identical, 'dir')).state, 'identical-copy');
  const identicalResult = await installPath({ source, dest: identical, kind: 'dir', mode: 'link' });
  assert.equal(identicalResult.status, 'conflict');
  assert.match(await readFile(join(identical, 'SKILL.md'), 'utf8'), /name: demo/);
});

test('installPath preserves foreign links, foreign copies, and edited managed copies', async () => {
  const root = await makeTemp();
  const source = await makeSkill(join(root, 'source'));
  const foreignSource = await makeSkill(join(root, 'foreign-source'), 'foreign');
  const targetRoot = join(root, 'targets');
  await mkdir(targetRoot, { recursive: true });

  const foreignLink = join(targetRoot, 'foreign-link');
  await symlink(foreignSource, foreignLink, process.platform === 'win32' ? 'junction' : 'dir');
  const linkResult = await installPath({ source, dest: foreignLink, kind: 'dir', mode: 'copy' });
  assert.equal(linkResult.status, 'conflict');
  assert.equal(resolve(dirname(foreignLink), await readlink(foreignLink)), foreignSource);

  const foreignCopy = join(targetRoot, 'foreign-copy');
  await mkdir(foreignCopy);
  await writeFile(join(foreignCopy, 'notes.txt'), 'keep me', 'utf8');
  const copyResult = await installPath({ source, dest: foreignCopy, kind: 'dir', mode: 'copy' });
  assert.equal(copyResult.status, 'conflict');
  assert.equal(await readFile(join(foreignCopy, 'notes.txt'), 'utf8'), 'keep me');

  const managed = join(targetRoot, 'managed');
  assert.equal((await installPath({ source, dest: managed, kind: 'dir', mode: 'copy' })).status, 'copied');
  await writeFile(join(managed, 'local-notes.txt'), 'my edit', 'utf8');
  assert.equal((await classifyDestination(source, managed, 'dir')).state, 'edited-copy');
  const editedResult = await installPath({ source, dest: managed, kind: 'dir', mode: 'copy' });
  assert.equal(editedResult.status, 'conflict');
  assert.equal(await readFile(join(managed, 'local-notes.txt'), 'utf8'), 'my edit');
});

test('installPath backs up a conflict only when explicitly requested', async () => {
  const root = await makeTemp();
  const source = await makeSkill(join(root, 'source'));
  const dest = join(root, 'targets', 'demo');
  await mkdir(dest, { recursive: true });
  await writeFile(join(dest, 'notes.txt'), 'keep me', 'utf8');

  const result = await installPath({
    source,
    dest,
    kind: 'dir',
    mode: 'copy',
    onConflict: 'backup',
    now: new Date('2026-11-19T12:34:56.000Z'),
  });
  assert.equal(result.status, 'copied');
  assert.equal(result.previousState, 'foreign-copy');
  assert.match(result.backup, /demo\.backup-20261119T123456Z$/);
  assert.equal(await readFile(join(result.backup, 'notes.txt'), 'utf8'), 'keep me');
  assert.match(await readFile(join(dest, 'SKILL.md'), 'utf8'), /name: demo/);
});

test('real CLI skips skill and agent conflicts noninteractively and exits visibly', async () => {
  const home = await makeTemp();
  const claude = join(home, '.claude');
  const skill = join(claude, 'skills', 'adr');
  const agent = join(claude, 'agents', 'code-archaeologist.md');
  const harness = join(claude, 'rules', 'get-the-job-done.md');
  await mkdir(skill, { recursive: true });
  await mkdir(dirname(agent), { recursive: true });
  await mkdir(dirname(harness), { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), 'foreign skill', 'utf8');
  await writeFile(agent, 'foreign agent', 'utf8');
  await writeFile(harness, 'foreign completion rule', 'utf8');

  const result = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /conflict/i);
  assert.equal(await readFile(join(skill, 'SKILL.md'), 'utf8'), 'foreign skill');
  assert.equal(await readFile(agent, 'utf8'), 'foreign agent');
  assert.equal(await readFile(harness, 'utf8'), 'foreign completion rule');
  assert.match(await readFile(join(claude, 'skills', 'bookkeeper', 'SKILL.md'), 'utf8'), /name: bookkeeper/);
});

test('--all --yes forces every platform even when none is detected', async () => {
  const home = await makeTemp();
  const codexInstructions = join(home, '.codex', 'AGENTS.override.md');
  const codexBase = join(home, '.codex', 'AGENTS.md');
  const copilotInstructions = join(home, '.copilot', 'copilot-instructions.md');
  await mkdir(dirname(codexInstructions), { recursive: true });
  await mkdir(dirname(copilotInstructions), { recursive: true });
  await writeFile(codexInstructions, '# Personal Codex override\n', 'utf8');
  await writeFile(codexBase, '# Inactive Codex base\n', 'utf8');
  await writeFile(copilotInstructions, '# Personal Copilot instructions\n', 'utf8');
  const result = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy', '--all'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const rel of [
    ['.claude', 'skills', 'adr', 'SKILL.md'],
    ['.codex', 'skills', 'adr', 'SKILL.md'],
    ['.copilot', 'skills', 'adr', 'SKILL.md'],
    ['.tabnine', 'agent', 'skills', 'adr', 'SKILL.md'],
    ['.agents', 'skills', 'adr', 'SKILL.md'],
  ]) {
    assert.match(await readFile(join(home, ...rel), 'utf8'), /name: adr/);
  }
  assert.match(await readFile(join(home, '.claude', 'rules', 'get-the-job-done.md'), 'utf8'), /forgotten-work sweep/);
  assert.match(await readFile(copilotInstructions, 'utf8'), /get-the-job-done:start/);
  assert.match(await readFile(copilotInstructions, 'utf8'), /^# Personal Copilot instructions/m);
  assert.match(await readFile(join(home, '.tabnine', 'guidelines', 'get-the-job-done.md'), 'utf8'), /forgotten-work sweep/);
  const codex = await readFile(codexInstructions, 'utf8');
  assert.match(codex, /^# Personal Codex override/m);
  assert.match(codex, /matanelgordon-skills:get-the-job-done:start/);
  assert.equal(codex.match(/get-the-job-done:start/g)?.length, 1);
  assert.equal(await readFile(codexBase, 'utf8'), '# Inactive Codex base\n');
});

test('--all --yes links dedicated harness files back to this checkout', async () => {
  const home = await makeTemp();
  const result = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--all'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const [rel, source] of [
    [['.claude', 'rules', 'get-the-job-done.md'], resolve('harnesses/get-the-job-done.md')],
    [['.tabnine', 'guidelines', 'get-the-job-done.md'], resolve('harnesses/get-the-job-done.md')],
  ]) {
    const dest = join(home, ...rel);
    let target = null;
    try {
      target = await readlink(dest);
    } catch (error) {
      assert.equal(process.platform, 'win32', `${rel.join('/')}: ${error.message}`);
      assert.match(await readFile(dest, 'utf8'), /get-the-job-done/);
    }
    if (target !== null) assert.equal(resolve(dirname(dest), target), source, rel.join('/'));
  }
  assert.match(await readFile(join(home, '.codex', 'AGENTS.md'), 'utf8'), /get-the-job-done:start/);
  assert.match(await readFile(join(home, '.copilot', 'copilot-instructions.md'), 'utf8'), /get-the-job-done:start/);
});

test('uninstall removes owned harnesses and restores personal Codex instructions', async () => {
  const home = await makeTemp();
  const codexInstructions = join(home, '.codex', 'AGENTS.md');
  const copilotInstructions = join(home, '.copilot', 'copilot-instructions.md');
  const personal = '# Personal Codex instructions without a final newline';
  const copilotPersonal = '# Personal Copilot instructions without a final newline';
  await mkdir(dirname(codexInstructions), { recursive: true });
  await mkdir(dirname(copilotInstructions), { recursive: true });
  await writeFile(codexInstructions, personal, 'utf8');
  await writeFile(copilotInstructions, copilotPersonal, 'utf8');

  const install = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy', '--all'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(install.status, 0, install.stdout + install.stderr);
  assert.equal(existsSync(join(home, '.claude', 'rules', 'get-the-job-done.md')), true);
  assert.match(await readFile(codexInstructions, 'utf8'), /get-the-job-done:start/);
  await rm(join(home, '.codex', 'skills'), { recursive: true, force: true });

  const uninstall = spawnSync(process.execPath, ['install/index.mjs', 'uninstall', '--yes'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(uninstall.status, 0, uninstall.stdout + uninstall.stderr);
  for (const rel of [
    ['.claude', 'rules', 'get-the-job-done.md'],
    ['.tabnine', 'guidelines', 'get-the-job-done.md'],
  ]) assert.equal(existsSync(join(home, ...rel)), false, rel.join('/'));
  assert.equal(await readFile(codexInstructions, 'utf8'), personal);
  assert.equal(await readFile(copilotInstructions, 'utf8'), copilotPersonal);
});

test('isolated installer runs never touch agent profiles set in the developer environment', async () => {
  const home = await makeTemp();
  const real = await makeTemp();
  const inherited = {
    ...process.env,
    CLAUDE_CONFIG_DIR: join(real, 'claude'),
    CODEX_HOME: join(real, 'codex'),
    COPILOT_HOME: join(real, 'copilot'),
  };
  const result = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy', '--all'], {
    cwd: resolve('.'),
    env: isolatedEnv(home, {}, inherited),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(await readdir(real), []);
  assert.equal(existsSync(join(home, '.codex', 'AGENTS.md')), true);
});

test('installer honors custom Claude, Codex, and Copilot configuration homes', async () => {
  const home = await makeTemp();
  const profiles = {
    CLAUDE_CONFIG_DIR: join(home, 'profiles', 'claude'),
    CODEX_HOME: join(home, 'profiles', 'codex'),
    COPILOT_HOME: join(home, 'profiles', 'copilot'),
  };
  const result = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy', '--all'], {
    cwd: resolve('.'),
    env: isolatedEnv(home, profiles),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const [path, pattern] of [
    [join(profiles.CLAUDE_CONFIG_DIR, 'skills', 'get-the-job-done', 'SKILL.md'), /name: get-the-job-done/],
    [join(profiles.CLAUDE_CONFIG_DIR, 'rules', 'get-the-job-done.md'), /forgotten-work sweep/],
    [join(profiles.CODEX_HOME, 'skills', 'get-the-job-done', 'SKILL.md'), /name: get-the-job-done/],
    [join(profiles.CODEX_HOME, 'AGENTS.md'), /get-the-job-done:start/],
    [join(profiles.COPILOT_HOME, 'skills', 'get-the-job-done', 'SKILL.md'), /name: get-the-job-done/],
    [join(profiles.COPILOT_HOME, 'copilot-instructions.md'), /get-the-job-done:start/],
  ]) assert.match(await readFile(path, 'utf8'), pattern, path);
  assert.equal(existsSync(join(home, '.codex')), false);
  assert.equal(existsSync(join(home, '.copilot')), false);
});

test('uninstall finds an owned Codex block after override precedence changes', async () => {
  const home = await makeTemp();
  const install = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy', '--all'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(install.status, 0, install.stdout + install.stderr);
  const base = join(home, '.codex', 'AGENTS.md');
  const override = join(home, '.codex', 'AGENTS.override.md');
  assert.match(await readFile(base, 'utf8'), /get-the-job-done:start/);
  await writeFile(override, '# New override\n', 'utf8');

  const uninstall = spawnSync(process.execPath, ['install/index.mjs', 'uninstall', '--yes'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(uninstall.status, 0, uninstall.stdout + uninstall.stderr);
  assert.equal(existsSync(base), false);
  assert.equal(await readFile(override, 'utf8'), '# New override\n');
});

test('list and doctor expose a Codex block hidden by a later override', async () => {
  const home = await makeTemp();
  const env = isolatedEnv(home);
  const install = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy', '--all'], {
    cwd: resolve('.'), env, encoding: 'utf8',
  });
  assert.equal(install.status, 0, install.stdout + install.stderr);
  const override = join(home, '.codex', 'AGENTS.override.md');
  await writeFile(override, '# New override\n', 'utf8');

  const listed = spawnSync(process.execPath, ['install/index.mjs', 'list'], {
    cwd: resolve('.'), env, encoding: 'utf8',
  });
  assert.equal(listed.status, 0, listed.stdout + listed.stderr);
  assert.match(listed.stdout, /not installed/);
  assert.match(listed.stdout, /inactive path: .*AGENTS\.md/);

  const doctor = spawnSync(process.execPath, ['install/index.mjs', 'doctor'], {
    cwd: resolve('.'), env, encoding: 'utf8',
  });
  assert.equal(doctor.status, 1, doctor.stdout + doctor.stderr);
  assert.match(doctor.stdout, /absent at .*AGENTS\.override\.md/);
  assert.match(doctor.stdout, /owned content remains in inactive path .*AGENTS\.md/);

  const repaired = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy', '--all'], {
    cwd: resolve('.'), env, encoding: 'utf8',
  });
  assert.equal(repaired.status, 0, repaired.stdout + repaired.stderr);
  assert.match(repaired.stdout, /inactive harness removed from .*AGENTS\.md/);
  assert.match(await readFile(override, 'utf8'), /get-the-job-done:start/);
  assert.equal(existsSync(join(home, '.codex', 'AGENTS.md')), false);

  const healthy = spawnSync(process.execPath, ['install/index.mjs', 'doctor'], {
    cwd: resolve('.'), env, encoding: 'utf8',
  });
  assert.equal(healthy.status, 0, healthy.stdout + healthy.stderr);
  assert.match(healthy.stdout, /No broken skill or harness links/);
});

test('doctor reports missing and edited dedicated harnesses for installed skills', async () => {
  const home = await makeTemp();
  const env = isolatedEnv(home);
  const install = spawnSync(process.execPath, ['install/index.mjs', '--yes', '--copy', '--all'], {
    cwd: resolve('.'), env, encoding: 'utf8',
  });
  assert.equal(install.status, 0, install.stdout + install.stderr);
  const claudeHarness = join(home, '.claude', 'rules', 'get-the-job-done.md');
  const tabnineHarness = join(home, '.tabnine', 'guidelines', 'get-the-job-done.md');
  await rm(claudeHarness);
  await writeFile(tabnineHarness, '# Local edit\n', 'utf8');

  const doctor = spawnSync(process.execPath, ['install/index.mjs', 'doctor'], {
    cwd: resolve('.'), env, encoding: 'utf8',
  });
  assert.equal(doctor.status, 1, doctor.stdout + doctor.stderr);
  assert.match(doctor.stdout, /Claude Code completion harness: absent/);
  assert.match(doctor.stdout, /Tabnine completion harness: edited copy/);
});

test('doctor ignores an unrelated Codex AGENTS.md symlink with no managed block', async () => {
  const home = await makeTemp();
  const personal = join(home, 'personal-agents.md');
  const codexInstructions = join(home, '.codex', 'AGENTS.md');
  await mkdir(dirname(codexInstructions), { recursive: true });
  await writeFile(personal, '# Personal instructions\n', 'utf8');
  await symlink(personal, codexInstructions);

  const result = spawnSync(process.execPath, ['install/index.mjs', 'doctor'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /No broken skill or harness links/);
  assert.equal(await readFile(personal, 'utf8'), '# Personal instructions\n');
});

test('unknown CLI input fails before creating installation directories', async () => {
  const home = await makeTemp();
  const result = spawnSync(process.execPath, ['install/index.mjs', 'wat'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr + result.stdout, /Unknown command.*wat/);
});

test('uninstall --yes preserves unmarked identical skill and agent copies', async () => {
  const home = await makeTemp();
  const skill = join(home, '.claude', 'skills', 'adr');
  const agent = join(home, '.claude', 'agents', 'code-archaeologist.md');
  await mkdir(dirname(skill), { recursive: true });
  await mkdir(dirname(agent), { recursive: true });
  await cp(resolve('skills/adr'), skill, { recursive: true });
  await copyFile(resolve('agents/code-archaeologist.md'), agent);

  const result = spawnSync(process.execPath, ['install/index.mjs', 'uninstall', '--yes'], {
    cwd: resolve('.'),
    env: isolatedEnv(home),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /kept \(identical-copy\)/);
  assert.match(await readFile(join(skill, 'SKILL.md'), 'utf8'), /name: adr/);
  assert.match(await readFile(agent, 'utf8'), /name: code-archaeologist/);
});

test('isEntryPoint recognises only the script Node was started with', () => {
  assert.equal(isEntryPoint(import.meta.url, fileURLToPath(import.meta.url)), true);
  assert.equal(isEntryPoint(import.meta.url, resolve('install/index.mjs')), false);
  // An empty path stands in for a missing argv[1] (REPL, --eval); passing undefined would select the default.
  assert.equal(isEntryPoint(import.meta.url, ''), false);
});

test('isEntryPoint compares paths as written when argv[1] cannot be resolved', async () => {
  // "-" is what argv[1] holds when the program is piped in on stdin; it must not throw at import time.
  assert.equal(isEntryPoint(import.meta.url, '-'), false);
  const missing = join(await makeTemp(), 'gone.mjs');
  assert.equal(isEntryPoint(pathToFileURL(missing).href, missing), true);
});

test('installer runs when its directory is reached through a symlink', async () => {
  const linkedInstall = join(await makeTemp(), 'install');
  await symlink(resolve('install'), linkedInstall, process.platform === 'win32' ? 'junction' : 'dir');

  const result = spawnSync(process.execPath, [join(linkedInstall, 'index.mjs'), '--help'], {
    env: { ...process.env, NO_COLOR: '1' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /install-skills --yes/);
});

test('installer runs through an extensionless file symlink, the shape of an npm bin shim', {
  skip: process.platform === 'win32' ? 'npm installs .cmd shims on Windows, not symlinks' : false,
}, async () => {
  const bin = join(await makeTemp(), 'install-skills');
  await symlink(resolve('install/index.mjs'), bin);

  const result = spawnSync(process.execPath, [bin, '--help'], {
    env: { ...process.env, NO_COLOR: '1' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /install-skills --yes/);
});
