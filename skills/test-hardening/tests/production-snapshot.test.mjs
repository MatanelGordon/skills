import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skillRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const skillText = () => readFileSync(join(skillRoot, 'SKILL.md'), 'utf8');

// Both bash blocks are read from the skill, so this test pins what the skill tells a parent to run.
const blocksFromSkill = () => {
  const text = skillText();
  const section = text.slice(text.indexOf('## Production snapshot'));
  const blocks = [...section.matchAll(/```bash\r?\n([\s\S]*?)\r?\n```/g)].map((match) => match[1]);
  assert.equal(blocks.length, 2, 'the Production snapshot section has two bash blocks');
  return blocks;
};
const commandsFromSkill = () => blocksFromSkill()[0].split(/\r?\n/).filter(Boolean);

// No shell: each stage is a git call, and a pipe passes stdout to the next stage's stdin.
// `':!<tests>'` is repeated once per test or fixture location, as the skill says.
const words = (stage) => [...stage.matchAll(/'[^']*'|\S+/g)].map(([word]) => word.replace(/^'|'$/g, ''));

const runCommand = (cwd, command, locations) => {
  const expanded = command.replace("':!<tests>'", locations.map((location) => `':!${location}'`).join(' '));
  let input;
  for (const stage of expanded.split(' | ')) {
    const [program, ...args] = words(stage);
    const result = spawnSync(program, args, { cwd, input, encoding: 'utf8' });
    assert.equal(result.status, 0, `${stage}: ${result.stderr}`);
    input = result.stdout;
  }
  return input;
};

const snapshot = (cwd, commands, locations = ['tests/']) => (
  commands.map((command) => runCommand(cwd, command, locations)).join('\n--\n')
);

const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
};

const put = (cwd, path, content) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};

const withRepository = (body) => {
  const cwd = mkdtempSync(join(tmpdir(), 'production-snapshot-'));
  try {
    git(cwd, 'init', '-q');
    put(cwd, 'retry.py', 'def retry(fn):\n    raise NotImplementedError\n');
    put(cwd, 'tests/test_retry.py', 'def test_first():\n    pass\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'baseline');
    put(cwd, 'retry.py', 'def retry(fn):\n    return fn()\n'); // the feature: uncommitted, as at stage 4
    return body(cwd, commandsFromSkill());
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

test('the skill gives four commands, and the output is stable while nothing changes', () => {
  withRepository((cwd, commands) => {
    assert.equal(commands.length, 4);
    assert.equal(snapshot(cwd, commands), snapshot(cwd, commands));
  });
});

test('files added or edited under the excluded test paths do not change the snapshot', () => {
  withRepository((cwd, commands) => {
    const before = snapshot(cwd, commands);
    put(cwd, 'tests/test_added_later.py', 'def test_new():\n    pass\n');
    put(cwd, 'tests/test_retry.py', 'def test_first():\n    assert True\n');
    assert.equal(snapshot(cwd, commands), before);
  });
});

test('with two test locations the pathspec is repeated once per location', () => {
  withRepository((cwd, commands) => {
    const locations = ['tests/', 'fixtures/'];
    const before = snapshot(cwd, commands, locations);
    put(cwd, 'fixtures/data.json', '{}\n');
    put(cwd, 'tests/test_added_later.py', 'def test_new():\n    pass\n');
    assert.equal(snapshot(cwd, commands, locations), before);
    assert.notEqual(snapshot(cwd, commands), before, 'with only tests/ excluded, a fixtures/ file is production');
  });
});

test('an edit to production, a new production file and a change to it all change the snapshot', () => {
  withRepository((cwd, commands) => {
    const before = snapshot(cwd, commands);

    put(cwd, 'retry.py', 'def retry(fn):\n    return fn() or None\n');
    const edited = snapshot(cwd, commands);
    assert.notEqual(edited, before);

    put(cwd, 'extra.py', 'x = 1\n');
    const added = snapshot(cwd, commands);
    assert.notEqual(added, edited);

    put(cwd, 'extra.py', 'x = 2\n');
    assert.notEqual(snapshot(cwd, commands), added);
  });
});

test('a worker that commits production code changes the snapshot, through HEAD', () => {
  withRepository((cwd, commands) => {
    const before = snapshot(cwd, commands);
    git(cwd, 'add', 'retry.py');
    git(cwd, 'commit', '-q', '-m', 'worker commit');
    assert.notEqual(snapshot(cwd, commands), before);
  });
});

test('a file restaged with other content shows, although its working tree and diff stay the same', () => {
  withRepository((cwd, commands) => {
    put(cwd, 'retry.py', 'def retry(fn):\n    return fn() or 1\n');
    git(cwd, 'add', 'retry.py');
    put(cwd, 'retry.py', 'def retry(fn):\n    return fn() or 2\n'); // staged and unstaged changes: status MM
    const before = snapshot(cwd, commands);

    const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: 'def retry(fn):\n    return None\n', encoding: 'utf8' }).stdout.trim();
    git(cwd, 'update-index', '--cacheinfo', `100644,${blob},retry.py`); // other content in the index, same working tree

    assert.match(git(cwd, 'status', '--porcelain').trim(), /^MM retry\.py$/, 'a plain status still says MM');
    assert.notEqual(snapshot(cwd, commands), before);
  });
});

test('known blind spot: a helper inside the excluded paths is invisible, which is why the parent reads those paths', () => {
  withRepository((cwd, commands) => {
    const before = snapshot(cwd, commands);
    put(cwd, 'tests/conftest.py', 'collect_ignore = ["test_retry.py"]\n');
    assert.equal(snapshot(cwd, commands), before);
    const skill = skillText().replace(/\s+/g, ' ');
    assert.match(skill, /changed `conftest\.py`,\s*setup file or test helper can make failing tests pass/);
    assert.match(skill, /the parent also lists every changed or added path under them/);
    assert.match(skill, /ignored files out/);
  });
});

const hasBash = spawnSync('bash', ['--version'], { stdio: 'ignore' }).status === 0;

test('the scratch-index diff shows added, deleted, untracked-before, glob-matched and binary test changes and leaves the real index alone',
  { skip: hasBash ? false : 'bash is not available on this machine' },
  () => {
    withRepository((cwd) => {
      const [, scratch] = blocksFromSkill();
      assert.match(scratch, /^# \.\.\. the worker runs, then:$/m);

      put(cwd, 'fixtures/golden.txt', 'golden\n');
      writeFileSync(join(cwd, 'fixtures', 'blob.bin'), Buffer.from([0, 1, 2]));
      put(cwd, 'pkg_test.go', 'package pkg\n');
      put(cwd, 'tests/test_untracked.py', 'def test_untracked():\n    assert 1\n'); // never added to git
      git(cwd, 'add', '-A');
      git(cwd, 'reset', '-q', 'tests/test_untracked.py');
      git(cwd, 'commit', '-q', '-m', 'fixtures');
      const realIndex = git(cwd, 'ls-files', '-s');

      const worker = [
        "printf 'import pytest\\npytestmark = pytest.mark.skip\\ndef test_untracked():\\n    assert 1\\n' > tests/test_untracked.py",
        "printf 'def test_new():\\n    pass\\n' > tests/test_new_and_skipped.py",
        'rm tests/test_retry.py pkg_test.go',
        "printf 'changed-golden\\n' > fixtures/golden.txt",
        "printf '\\\\000\\\\011\\\\011' > fixtures/blob.bin",
      ].join('\n');
      const script = scratch
        .replaceAll('<tests>', "tests/ fixtures/ '*_test.go'")
        .replace(/^# \.\.\. the worker runs, then:$/m, worker);
      const run = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { cwd, encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);

      assert.match(run.stdout, /\+pytestmark = pytest\.mark\.skip/, 'an added skip marker in a file that was untracked before');
      assert.match(run.stdout, /new file mode[\s\S]*\+def test_new\(\):/, 'a new file in full');
      assert.match(run.stdout, /deleted file mode[\s\S]*-def test_first\(\):/, 'a deleted test in full');
      assert.match(run.stdout, /deleted file mode[\s\S]*-package pkg/, 'a deleted glob-matched file');
      assert.match(run.stdout, /\+changed-golden/, 'a changed fixture');
      assert.match(run.stdout, /Binary files .*blob\.bin.* differ/, 'a binary fixture shows as changed');
      assert.equal(git(cwd, 'ls-files', '-s'), realIndex, 'the real index is untouched');
    });
  });
