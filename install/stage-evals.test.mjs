import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stageEvals } from './stage-evals.mjs';

const CLI = fileURLToPath(new URL('./stage-evals.mjs', import.meta.url));
const runCli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const temporaryFolders = [];
const makeTemp = async () => {
  const folder = await mkdtemp(join(tmpdir(), 'skills-stage-evals-test-'));
  temporaryFolders.push(folder);
  return folder;
};
after(async () => {
  // A test may leave a folder read-only on purpose; make it removable first.
  for (const folder of temporaryFolders) {
    spawnSync('chmod', ['-R', 'u+rwx', folder], { stdio: 'ignore' });
    await rm(folder, { recursive: true, force: true });
  }
});

async function put(root, relativePath, content) {
  const file = join(root, ...relativePath.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

/** Every file under `folder` as [forward-slash path, bytes as hex]: a whole tree in one comparable value. */
async function tree(folder, prefix = '') {
  const entries = await readdir(join(folder, ...prefix.split('/').filter(Boolean)), { withFileTypes: true });
  const nested = await Promise.all(entries.sort((a, b) => a.name.localeCompare(b.name)).map(async (entry) => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return tree(folder, path);
    return [[path, (await readFile(join(folder, ...path.split('/')))).toString('hex')]];
  }));
  return nested.flat();
}
const byPath = ([left], [right]) => (left < right ? -1 : left > right ? 1 : 0);
const files = async (folder) => (await tree(folder)).sort(byPath);

const NOT_UTF8 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a]);

// Two skills and one agent in the repository layout: eval sets under evals/, not in the skill.
async function writeRepo() {
  const root = await makeTemp();
  await put(root, 'skills/alpha/SKILL.md', '---\nname: alpha\ndescription: A fixture.\n---\r\n# Alpha\r\n');
  await put(root, 'skills/alpha/references/notes.md', '# Notes\n');
  await put(root, 'skills/alpha/scripts/run.sh', '#!/bin/sh\necho run\n');
  await put(root, 'evals/alpha/evals.json', '{"skill_name":"alpha","evals":[]}\n');
  await put(root, 'evals/alpha/files/1/src/a.ts', 'export const a = 1;\r\n');
  await put(root, 'evals/alpha/files/1/latin1.txt', NOT_UTF8);
  await put(root, 'evals/alpha/config.yml', 'harbor:\n  agent_workdir: /srv/project\n');
  await put(root, 'evals/alpha/environment/Dockerfile', 'FROM python:3.12-slim\n');
  await put(root, 'skills/beta/SKILL.md', '---\nname: beta\ndescription: A fixture.\n---\n# Beta\n');
  await put(root, 'evals/beta/evals.json', '{"skill_name":"beta","evals":[]}\n');
  await put(root, 'agents/reviewer.md', '---\nname: reviewer\ndescription: A fixture.\n---\n');
  await put(root, 'evals/agents/reviewer.evals.json', '{"agent_name":"reviewer","evals":[]}\n');
  return root;
}

const staged = (root, ...parts) => join(root, '.tmp', 'eval', ...parts);

/** What the skill looked like when its evals lived inside it: the layout both evaluators read. */
async function inSkillLayout(root, name) {
  const skill = await tree(join(root, 'skills', name));
  const evals = (await tree(join(root, 'evals', name))).map(([path, hex]) => [`evals/${path}`, hex]);
  return [...skill, ...evals].sort(byPath);
}

test('a staged skill is the skill with its evals laid back out inside it, byte for byte', async () => {
  const root = await writeRepo();
  const result = await stageEvals({ root, names: ['alpha'] });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.staged.map(({ kind, name }) => [kind, name]), [['skill', 'alpha']]);
  assert.deepEqual(await files(staged(root, 'skills', 'alpha')), await inSkillLayout(root, 'alpha'));
  assert.equal(existsSync(staged(root, 'skills', 'beta')), false, 'only the named skill is staged');
  assert.equal(existsSync(join(root, 'skills', 'alpha', 'evals')), false, 'the source skill is left as it was');
});

test('staging with no names stages every skill and agent and drops what is no longer in the repository', async () => {
  const root = await writeRepo();
  await put(root, '.tmp/eval/skills/retired/SKILL.md', 'gone from the repository\n');
  await put(root, '.tmp/eval/agents/old.md', 'gone from the repository\n');
  const result = await stageEvals({ root });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.staged.map(({ kind, name }) => [kind, name]), [['skill', 'alpha'], ['skill', 'beta'], ['agent', 'reviewer']]);
  assert.deepEqual(await readdir(staged(root, 'skills')), ['alpha', 'beta']);
  assert.deepEqual((await readdir(staged(root, 'agents'))).sort(), ['reviewer.evals.json', 'reviewer.md']);
  assert.deepEqual(await files(staged(root, 'skills', 'beta')), await inSkillLayout(root, 'beta'));
  assert.equal(await readFile(staged(root, 'agents', 'reviewer.evals.json'), 'utf8'), '{"agent_name":"reviewer","evals":[]}\n');
});

test('restaging one skill replaces it whole and keeps the others', async () => {
  const root = await writeRepo();
  await stageEvals({ root });
  await rm(join(root, 'evals', 'alpha', 'files', '1', 'latin1.txt'));
  await put(root, 'evals/alpha/files/2/new.txt', 'new\n');
  await stageEvals({ root, names: ['alpha'] });
  assert.deepEqual(await files(staged(root, 'skills', 'alpha')), await inSkillLayout(root, 'alpha'));
  assert.equal(existsSync(staged(root, 'skills', 'alpha', 'evals', 'files', '1', 'latin1.txt')), false, 'a file deleted at the source does not linger');
  assert.ok(existsSync(staged(root, 'skills', 'beta', 'SKILL.md')), 'a skill not named is kept');
});

test('an agent name stages that agent beside its evals', async () => {
  const root = await writeRepo();
  const result = await stageEvals({ root, names: ['reviewer'] });
  assert.deepEqual(result.staged.map(({ kind, name }) => [kind, name]), [['agent', 'reviewer']]);
  assert.deepEqual((await readdir(staged(root, 'agents'))).sort(), ['reviewer.evals.json', 'reviewer.md']);
  assert.equal(existsSync(staged(root, 'skills')), false);
});

test('an unknown name is a usage error and nothing is written', async () => {
  const root = await writeRepo();
  await assert.rejects(stageEvals({ root, names: ['alpha', 'nope'] }), /nope/);
  assert.equal(existsSync(join(root, '.tmp')), false);
  const cli = runCli('--root', root, 'alpha', 'nope');
  assert.equal(cli.status, 2, cli.stdout + cli.stderr);
  assert.match(cli.stderr, /nope/);
  assert.equal(existsSync(join(root, '.tmp')), false);
});

test('a name that is a path is not a skill: nothing outside the staging folder is touched', async () => {
  const root = await writeRepo();
  await put(root, 'outside/keep.txt', 'keep\n');
  for (const name of ['../outside', 'skills/alpha', '../skills/alpha', '.']) {
    await assert.rejects(stageEvals({ root, names: [name] }), /not a skill or agent/);
  }
  assert.equal(await readFile(join(root, 'outside', 'keep.txt'), 'utf8'), 'keep\n');
  assert.equal(existsSync(join(root, '.tmp')), false);
});

test('a skill without an eval set, or with evals still inside it, is refused and nothing is written', async () => {
  const root = await writeRepo();
  await rm(join(root, 'evals', 'beta'), { recursive: true });
  const missing = await stageEvals({ root });
  assert.equal(missing.staged.length, 0);
  assert.ok(missing.problems.some((problem) => /evals\/beta/.test(problem)), missing.problems.join('\n'));
  assert.equal(existsSync(join(root, '.tmp')), false);

  const both = await writeRepo();
  await put(both, 'skills/alpha/evals/evals.json', '{"skill_name":"alpha","evals":[]}\n');
  const result = await stageEvals({ root: both, names: ['alpha'] });
  assert.equal(result.staged.length, 0);
  assert.ok(result.problems.some((problem) => /skills\/alpha\/evals/.test(problem)), result.problems.join('\n'));
  assert.equal(existsSync(join(both, '.tmp')), false);
  const cli = runCli('--root', both, 'alpha');
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  assert.match(cli.stderr, /skills\/alpha\/evals/);
});

test('an agent without its eval file is refused', async () => {
  const root = await writeRepo();
  await rm(join(root, 'evals', 'agents', 'reviewer.evals.json'));
  const result = await stageEvals({ root, names: ['reviewer'] });
  assert.equal(result.staged.length, 0);
  assert.ok(result.problems.some((problem) => /evals\/agents\/reviewer\.evals\.json/.test(problem)), result.problems.join('\n'));
});

test('staging keeps the executable bit', { skip: process.platform === 'win32' }, async () => {
  const root = await writeRepo();
  await chmod(join(root, 'skills', 'alpha', 'scripts', 'run.sh'), 0o755);
  await put(root, 'evals/alpha/environment/fixture/build.sh', '#!/bin/sh\n');
  await chmod(join(root, 'evals', 'alpha', 'environment', 'fixture', 'build.sh'), 0o755);
  await stageEvals({ root, names: ['alpha'] });
  assert.equal((await stat(staged(root, 'skills', 'alpha', 'scripts', 'run.sh'))).mode & 0o777, 0o755);
  assert.equal((await stat(staged(root, 'skills', 'alpha', 'evals', 'environment', 'fixture', 'build.sh'))).mode & 0o777, 0o755);
});

test('the CLI stages and says where, and runs when its directory is reached through a symlink', async () => {
  const root = await writeRepo();
  const linkedInstall = join(await makeTemp(), 'install');
  await symlink(dirname(CLI), linkedInstall, process.platform === 'win32' ? 'junction' : 'dir');
  const result = spawnSync(process.execPath, [join(linkedInstall, 'stage-evals.mjs'), '--root', root], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /2 skills and 1 agent/);
  assert.match(result.stdout, /\.tmp[\\/]eval[\\/]skills/);
  assert.deepEqual(await files(staged(root, 'skills', 'alpha')), await inSkillLayout(root, 'alpha'));
});

test('unknown flags and a missing value for --root are usage errors', () => {
  assert.equal(runCli('--nope').status, 2);
  const result = runCli('--root');
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /--root requires a folder/);
});

test('a folder with no skills/ is a usage error, not an empty stage', async () => {
  const empty = await makeTemp();
  await assert.rejects(stageEvals({ root: empty }), /no skills\/ folder/);
  const cli = runCli('--root', join(empty, 'does-not-exist'));
  assert.equal(cli.status, 2, cli.stdout + cli.stderr);
  assert.match(cli.stderr, /no skills\/ folder/);
});

const unreadable = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

test('a copy that fails partway leaves the staged tree as it was and nothing half-built', unreadable, async () => {
  const root = await writeRepo();
  await stageEvals({ root });
  const before = await files(join(root, '.tmp'));
  const locked = join(root, 'evals', 'alpha', 'files', '1', 'latin1.txt');
  await chmod(locked, 0o000);
  try {
    const result = await stageEvals({ root });
    assert.equal(result.staged.length, 0);
    assert.ok(result.problems.some((problem) => /could not stage/.test(problem) && /left as it was/.test(problem)), result.problems.join('\n'));
    const cli = runCli('--root', root, 'alpha');
    assert.equal(cli.status, 1, cli.stdout + cli.stderr);
    assert.match(cli.stderr, /Nothing was staged/);
  } finally {
    await chmod(locked, 0o644);
  }
  assert.deepEqual(await files(join(root, '.tmp')), before, 'the earlier stage is intact and no partial folder is left');
});

test('a linked file is staged as a copy of what it points at', { skip: process.platform === 'win32' }, async () => {
  const root = await writeRepo();
  await put(root, 'shared/notes.md', '# Shared notes\n');
  await symlink(join('..', '..', '..', 'shared', 'notes.md'), join(root, 'skills', 'alpha', 'references', 'shared.md'));
  await stageEvals({ root, names: ['alpha'] });
  const copy = staged(root, 'skills', 'alpha', 'references', 'shared.md');
  assert.ok((await lstat(copy)).isFile(), 'a regular file, not a link that points nowhere in the copy');
  assert.equal(await readFile(copy, 'utf8'), '# Shared notes\n');
});

test('a failure while moving the new copy into place puts the old one back', unreadable, async () => {
  const root = await writeRepo();
  await stageEvals({ root });
  const before = await files(join(root, '.tmp'));
  // The new copy differs from the staged one, so a stage that is not undone shows.
  await put(root, 'evals/beta/evals.json', '{"skill_name":"beta","evals":[],"changed":true}\n');
  // A read-only folder cannot be moved to another parent: replacing the agents fails after the skills moved.
  const agents = staged(root, 'agents');
  await chmod(agents, 0o555);
  let result;
  try {
    result = await stageEvals({ root });
  } finally {
    await chmod(agents, 0o755);
  }
  assert.equal(result.staged.length, 0);
  assert.ok(result.problems.some((problem) => /could not stage/.test(problem) && /left as it was/.test(problem)), result.problems.join('\n'));
  assert.deepEqual(await files(join(root, '.tmp')), before, 'the earlier stage is back and no partial folder is left');
});

test('a staging folder that is not a folder is reported before anything is built', async () => {
  const root = await writeRepo();
  await put(root, '.tmp/eval', 'a file where the staging folder goes\n');
  const result = await stageEvals({ root });
  assert.equal(result.staged.length, 0);
  assert.ok(result.problems.some((problem) => /\.tmp[\\/]eval is not a folder/.test(problem)), result.problems.join('\n'));
  assert.deepEqual(await readdir(join(root, '.tmp')), ['eval']);
});

const goneProcessId = () => Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);

test('a second stage while one is running is refused; a lock left by a process that is gone is not', async () => {
  const root = await writeRepo();
  // The parent of this test process is alive and is not this process.
  await put(root, '.tmp/eval.lock', String(process.ppid));
  const refused = await stageEvals({ root });
  assert.equal(refused.staged.length, 0);
  assert.ok(refused.problems.some((problem) => /another eval:stage is running/.test(problem)), refused.problems.join('\n'));
  assert.equal(existsSync(staged(root, 'skills')), false);

  const gone = goneProcessId();
  await put(root, '.tmp/eval.lock', String(gone));
  await put(root, `.tmp/eval.partial-${gone}/skills/alpha/SKILL.md`, 'left by an interrupted run\n');
  await put(root, `.tmp/eval.partial-${process.ppid}/skills/alpha/SKILL.md`, 'being built by a run that is alive\n');
  const result = await stageEvals({ root });
  assert.deepEqual(result.problems, []);
  assert.deepEqual((await readdir(join(root, '.tmp'))).sort(), ['eval', `eval.partial-${process.ppid}`],
    'the stale lock and the dead run\'s partial folder are gone; a live run\'s is not touched');
});

test('stages started together in one process are each refused or complete, never half-built', async () => {
  const root = await writeRepo();
  await stageEvals({ root });
  for (let round = 0; round < 5; round++) {
    const results = await Promise.all(['alpha', 'alpha', 'beta', 'reviewer'].map((name) => stageEvals({ root, names: [name] })));
    assert.ok(results.some((result) => result.problems.length === 0), 'one of them stages');
    for (const result of results) {
      if (result.problems.length > 0) {
        assert.ok(result.problems.every((problem) => /another eval:stage is running/.test(problem)), result.problems.join('\n'));
      }
    }
    for (const name of ['alpha', 'beta']) assert.deepEqual(await files(staged(root, 'skills', name)), await inSkillLayout(root, name));
  }
  // A lock holding this process's own id is a stage this process is running.
  await put(root, '.tmp/eval.lock', String(process.pid));
  assert.ok((await stageEvals({ root })).problems.some((problem) => /another eval:stage is running/.test(problem)));
  await rm(join(root, '.tmp', 'eval.lock'));
});

test('an empty lock is a stage that is starting, so it counts as held', async () => {
  const root = await writeRepo();
  await put(root, '.tmp/eval.lock', '');
  const result = await stageEvals({ root });
  assert.ok(result.problems.some((problem) => /another eval:stage is running/.test(problem)), result.problems.join('\n'));
});

test('a linked or missing evals/agents folder is refused like a linked skill eval set', async () => {
  const root = await writeRepo();
  await rm(join(root, 'evals', 'agents'), { recursive: true });
  await put(root, 'evals/agents', 'a file where the folder goes\n');
  const file = await stageEvals({ root, names: ['reviewer'] });
  assert.equal(file.staged.length, 0);
  assert.ok(file.problems.some((problem) => /evals\/agents\/ is missing or not a real folder/.test(problem)), file.problems.join('\n'));
  if (process.platform === 'win32') return;
  await rm(join(root, 'evals', 'agents'));
  await put(root, 'elsewhere/reviewer.evals.json', '{"agent_name":"reviewer","evals":[]}\n');
  await symlink(join(root, 'elsewhere'), join(root, 'evals', 'agents'), 'dir');
  const linked = await stageEvals({ root });
  assert.equal(linked.staged.length, 0);
  assert.ok(linked.problems.some((problem) => /evals\/agents\/ is missing or not a real folder/.test(problem)), linked.problems.join('\n'));
  assert.equal(existsSync(join(root, '.tmp')), false);
});
