import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import {
  agentHomes,
  classifyManagedBlock,
  harnessTargets,
  installManagedBlock,
  uninstallManagedBlock,
} from './harnesses.mjs';

const makeTemp = () => mkdtemp(join(tmpdir(), 'skills-harness-test-'));

async function makeSource(root, text = 'Load `get-the-job-done` for every task.\n') {
  const source = join(root, 'harness.md');
  await writeFile(source, text, 'utf8');
  return source;
}

test('agentHomes honors supported configuration-root overrides', () => {
  const home = join('tmp', 'home');
  assert.deepEqual(agentHomes(home, {
    CLAUDE_CONFIG_DIR: join('tmp', 'claude-profile'),
    CODEX_HOME: join('tmp', 'codex-profile'),
    COPILOT_HOME: join('tmp', 'copilot-profile'),
  }), {
    claude: join('tmp', 'claude-profile'),
    codex: join('tmp', 'codex-profile'),
    copilot: join('tmp', 'copilot-profile'),
    tabnine: join(home, '.tabnine'),
  });
});

test('harnessTargets maps the four named agents to native always-on instruction surfaces', () => {
  const home = join('tmp', 'home');
  const root = join('tmp', 'repo');
  const targets = harnessTargets(home, root);
  assert.deepEqual(targets.map(({ platform, strategy, dest }) => ({ platform, strategy, dest })), [
    {
      platform: 'claude',
      strategy: 'file',
      dest: join(home, '.claude', 'rules', 'get-the-job-done.md'),
    },
    {
      platform: 'codex',
      strategy: 'managed-block',
      dest: join(home, '.codex', 'AGENTS.md'),
    },
    {
      platform: 'copilot',
      strategy: 'managed-block',
      dest: join(home, '.copilot', 'copilot-instructions.md'),
    },
    {
      platform: 'tabnine',
      strategy: 'file',
      dest: join(home, '.tabnine', 'guidelines', 'get-the-job-done.md'),
    },
  ]);
  assert.equal(targets.find((target) => target.platform === 'claude').source, join(root, 'harnesses', 'get-the-job-done.md'));
  assert.equal(targets.find((target) => target.platform === 'copilot').source, join(root, 'harnesses', 'get-the-job-done.md'));
  assert(!targets.some((target) => target.platform === 'agents'));
});

test('Codex harness selects AGENTS.override.md when it exists and remembers both global paths', async () => {
  const home = await makeTemp();
  const codex = join(home, '.codex');
  await mkdir(codex, { recursive: true });
  await writeFile(join(codex, 'AGENTS.override.md'), '# Override\n', 'utf8');

  const target = harnessTargets(home, join(home, 'repo')).find((candidate) => candidate.platform === 'codex');
  assert.equal(target.dest, join(codex, 'AGENTS.override.md'));
  assert.deepEqual(target.managedDests, [join(codex, 'AGENTS.override.md'), join(codex, 'AGENTS.md')]);
});

test('managed Codex block appends without changing personal instructions and reinstalls once', async () => {
  const root = await makeTemp();
  const source = await makeSource(root);
  const dest = join(root, '.codex', 'AGENTS.md');
  const personal = '# My instructions\n\nKeep this paragraph exactly.\n';
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, personal, 'utf8');

  const first = await installManagedBlock({ source, dest });
  assert.equal(first.status, 'installed');
  assert.match(first.backup, /AGENTS\.md\.backup-/);
  assert.equal(await readFile(first.backup, 'utf8'), personal);
  const installed = await readFile(dest, 'utf8');
  assert(installed.startsWith(personal));
  assert.match(installed, /matanelgordon-skills:get-the-job-done:start sha256=[a-f0-9]{64} pad=1/);
  assert.match(installed, /Load `get-the-job-done` for every task\./);

  const second = await installManagedBlock({ source, dest });
  assert.equal(second.status, 'unchanged');
  assert.equal(await readFile(dest, 'utf8'), installed);
  assert.equal(installed.match(/get-the-job-done:start/g)?.length, 1);
  assert.equal((await classifyManagedBlock({ source, dest })).state, 'owned-block');
});

test('managed Codex block updates a clean old source but refuses an edited body', async () => {
  const root = await makeTemp();
  const source = await makeSource(root, 'version one\n');
  const dest = join(root, 'AGENTS.md');
  await installManagedBlock({ source, dest });

  await writeFile(source, 'version two\n', 'utf8');
  assert.equal((await classifyManagedBlock({ source, dest })).state, 'stale-owned-block');
  const updated = await installManagedBlock({ source, dest });
  assert.equal(updated.status, 'updated');
  assert.match(updated.backup, /AGENTS\.md\.backup-/);
  assert.match(await readFile(dest, 'utf8'), /version two/);
  assert.doesNotMatch(await readFile(dest, 'utf8'), /version one/);

  const edited = (await readFile(dest, 'utf8')).replace('version two', 'my local edit');
  await writeFile(dest, edited, 'utf8');
  assert.equal((await classifyManagedBlock({ source, dest })).state, 'edited-block');
  const conflict = await installManagedBlock({ source, dest });
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.previousState, 'edited-block');
  assert.equal(await readFile(dest, 'utf8'), edited);
});

test('managed blocks survive CRLF normalization and preserve CRLF through update and uninstall', async () => {
  const root = await makeTemp();
  const source = await makeSource(root, 'version one\nline two\n');
  const dest = join(root, 'AGENTS.md');
  const personal = '# Personal\n\n';
  const normalizedPersonal = personal.replaceAll('\n', '\r\n');
  await writeFile(dest, personal, 'utf8');
  await installManagedBlock({ source, dest });
  await writeFile(dest, (await readFile(dest, 'utf8')).replaceAll('\n', '\r\n'), 'utf8');

  assert.equal((await classifyManagedBlock({ source, dest })).state, 'owned-block');
  await writeFile(source, 'version two\nline two\n', 'utf8');
  const updated = await installManagedBlock({ source, dest });
  assert.equal(updated.status, 'updated');
  const text = await readFile(dest, 'utf8');
  assert.match(text, /version two\r\nline two\r\n/);
  assert.doesNotMatch(text, /(?<!\r)\n/);

  const removed = await uninstallManagedBlock({ source, dest });
  assert.equal(removed.status, 'removed');
  assert.equal(await readFile(dest, 'utf8'), normalizedPersonal);
});

test('managed Codex block can back up and replace an edited owned block only on explicit request', async () => {
  const root = await makeTemp();
  const source = await makeSource(root, 'canonical\n');
  const dest = join(root, 'AGENTS.md');
  await writeFile(dest, '# Personal\n', 'utf8');
  await installManagedBlock({ source, dest });
  await writeFile(dest, (await readFile(dest, 'utf8')).replace('canonical', 'edited'), 'utf8');

  const result = await installManagedBlock({
    source,
    dest,
    onConflict: 'backup',
    now: new Date('2026-12-01T02:03:04.000Z'),
  });
  assert.equal(result.status, 'updated');
  assert.match(result.backup, /AGENTS\.md\.backup-20261201T020304Z$/);
  assert.match(await readFile(result.backup, 'utf8'), /edited/);
  assert.match(await readFile(dest, 'utf8'), /canonical/);
  assert.match(await readFile(dest, 'utf8'), /^# Personal/m);
});

test('managed-block rewrites preserve file mode and abort if the destination changes concurrently', async () => {
  const root = await makeTemp();
  const source = await makeSource(root, 'canonical\n');
  const dest = join(root, 'AGENTS.md');
  await writeFile(dest, '# Personal\n', 'utf8');
  if (process.platform !== 'win32') await chmod(dest, 0o640);
  await installManagedBlock({ source, dest });
  if (process.platform !== 'win32') assert.equal((await stat(dest)).mode & 0o777, 0o640);

  const edited = (await readFile(dest, 'utf8')).replace('canonical', 'edited');
  await writeFile(dest, edited, 'utf8');
  const concurrent = `${edited}\n# Concurrent personal edit\n`;
  const result = await installManagedBlock({
    source,
    dest,
    onConflict: async () => {
      await writeFile(dest, concurrent, 'utf8');
      return 'backup';
    },
  });

  assert.equal(result.status, 'conflict');
  assert.equal(result.previousState, 'concurrent-edit');
  assert.equal(await readFile(dest, 'utf8'), concurrent);
  assert.equal(await readFile(result.backup, 'utf8'), concurrent);
  assert.equal((await readdir(root)).some((name) => name.endsWith('.matanelgordon-skills.tmp')), false);
});

test('managed Codex block never follows or replaces a foreign AGENTS.md symlink', async () => {
  const root = await makeTemp();
  const source = await makeSource(root);
  const personal = join(root, 'personal.md');
  const dest = join(root, '.codex', 'AGENTS.md');
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(personal, '# Personal target\n', 'utf8');
  await symlink(personal, dest);

  assert.equal((await classifyManagedBlock({ source, dest })).state, 'foreign-link');
  const result = await installManagedBlock({ source, dest, onConflict: 'backup' });
  assert.equal(result.status, 'conflict');
  assert.equal(result.previousState, 'foreign-link');
  assert.equal(await readFile(personal, 'utf8'), '# Personal target\n');
});

test('managed Codex block never mutates a hard-linked personal instruction file', async () => {
  const root = await makeTemp();
  const source = await makeSource(root);
  const personal = join(root, 'personal.md');
  const dest = join(root, '.codex', 'AGENTS.md');
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(personal, '# Shared inode\n', 'utf8');
  await link(personal, dest);

  assert.equal((await classifyManagedBlock({ source, dest })).state, 'foreign-hardlink');
  const result = await installManagedBlock({ source, dest, onConflict: 'backup' });
  assert.equal(result.status, 'conflict');
  assert.equal(result.previousState, 'foreign-hardlink');
  assert.equal(await readFile(personal, 'utf8'), '# Shared inode\n');
});

test('managed Codex block fails closed on missing, duplicate, or reversed markers', async (t) => {
  const root = await makeTemp();
  const source = await makeSource(root);
  const malformed = [
    '<!-- matanelgordon-skills:get-the-job-done:start sha256=abc pad=0 -->\nbody\n',
    '<!-- matanelgordon-skills:get-the-job-done:end -->\n<!-- matanelgordon-skills:get-the-job-done:start sha256=abc pad=0 -->\n',
    '<!-- matanelgordon-skills:get-the-job-done:start sha256=abc pad=0 -->\nbody\n<!-- matanelgordon-skills:get-the-job-done:start sha256=abc pad=0 -->\nbody\n<!-- matanelgordon-skills:get-the-job-done:end -->\n',
  ];
  for (const [index, contents] of malformed.entries()) {
    await t.test(`shape ${index + 1}`, async () => {
      const dest = join(root, `AGENTS-${index}.md`);
      await writeFile(dest, contents, 'utf8');
      assert.equal((await classifyManagedBlock({ source, dest })).state, 'malformed-block');
      const result = await installManagedBlock({ source, dest, onConflict: 'backup' });
      assert.equal(result.status, 'conflict');
      assert.equal(await readFile(dest, 'utf8'), contents);
    });
  }
});

test('managed Codex uninstall restores surrounding bytes and protects edited blocks', async () => {
  const root = await makeTemp();
  const source = await makeSource(root);
  const dest = join(root, 'AGENTS.md');
  const personal = '# Personal instructions without a final newline';
  await writeFile(dest, personal, 'utf8');
  await installManagedBlock({ source, dest });

  const removed = await uninstallManagedBlock({ source, dest });
  assert.equal(removed.status, 'removed');
  assert.match(removed.backup, /AGENTS\.md\.backup-/);
  assert.match(await readFile(removed.backup, 'utf8'), /get-the-job-done:start/);
  assert.equal(await readFile(dest, 'utf8'), personal);
  assert.equal((await classifyManagedBlock({ source, dest })).state, 'absent');

  const onlyBlock = join(root, 'only-block.md');
  await installManagedBlock({ source, dest: onlyBlock });
  const onlyBlockRemoved = await uninstallManagedBlock({ source, dest: onlyBlock });
  assert.equal(existsSync(onlyBlock), false);
  assert.equal(onlyBlockRemoved.backup, undefined);

  await installManagedBlock({ source, dest });
  const edited = (await readFile(dest, 'utf8')).replace('Load `get-the-job-done`', 'Keep my edited rule');
  await writeFile(dest, edited, 'utf8');
  const conflict = await uninstallManagedBlock({ source, dest });
  assert.equal(conflict.status, 'conflict');
  assert.equal(await readFile(dest, 'utf8'), edited);

  const forced = await uninstallManagedBlock({
    source,
    dest,
    onConflict: 'backup',
    now: new Date('2026-12-01T04:05:06.000Z'),
  });
  assert.equal(forced.status, 'removed');
  assert.match(forced.backup, /AGENTS\.md\.backup-20261201T040506Z$/);
  assert.equal(await readFile(forced.backup, 'utf8'), edited);
  assert.equal(await readFile(dest, 'utf8'), personal);
});

test('the shipped harness loads the skill once and only for sizeable work', async () => {
  const text = (await readFile(resolve('harnesses', 'get-the-job-done.md'), 'utf8')).replace(/\s+/g, ' ').trim();

  assert.match(text, /For sizeable work[^.]*load and follow the `get-the-job-done` skill once, before planning or editing\./);
  assert.match(text, /do not load it for questions or one-step edits/i);
  assert.match(text, /If a small task grows, load it then\./);
  assert.match(text, /Before saying sizeable work is done, run its forgotten-work sweep/);
  assert.match(text, /Load the skill again only if its text is no longer in context\./);
  assert.doesNotMatch(text, /every task/i);
});
