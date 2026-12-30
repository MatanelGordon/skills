import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skillRoot = dirname(dirname(fileURLToPath(import.meta.url)));

// The four commands are read from the skill, so this test pins what the skill tells a worker to run.
const commandsFromSkill = () => {
  const text = readFileSync(join(skillRoot, 'SKILL.md'), 'utf8');
  const section = text.slice(text.indexOf('## Production snapshot'));
  const block = /```bash\r?\n([\s\S]*?)\r?\n```/.exec(section)?.[1];
  assert.ok(block, 'the Production snapshot section has a bash block');
  return block.split(/\r?\n/).filter(Boolean);
};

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

test('a skip marker added to an existing test file is invisible to the snapshot, and a copy diff sees it', () => {
  withRepository((cwd, commands) => {
    const copy = mkdtempSync(join(tmpdir(), 'production-snapshot-copy-'));
    try {
      cpSync(join(cwd, 'tests'), join(copy, 'tests'), { recursive: true });
      const before = snapshot(cwd, commands);
      put(cwd, 'tests/test_retry.py', 'import pytest\npytestmark = pytest.mark.skip\ndef test_first():\n    pass\n');
      assert.equal(snapshot(cwd, commands), before, 'the snapshot excludes the test paths');
      const diff = spawnSync('diff', ['-r', join(copy, 'tests'), join(cwd, 'tests')], { encoding: 'utf8' });
      if (!diff.error) assert.match(diff.stdout, /pytestmark = pytest\.mark\.skip/);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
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

test('known blind spot: a helper inside the excluded paths is invisible, which is why the parent reads those paths', () => {
  withRepository((cwd, commands) => {
    const before = snapshot(cwd, commands);
    put(cwd, 'tests/conftest.py', 'collect_ignore = ["test_retry.py"]\n');
    assert.equal(snapshot(cwd, commands), before);
    const skill = readFileSync(join(skillRoot, 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
    assert.match(skill, /changed `conftest\.py`, setup file or test helper can make failing tests pass/);
    assert.match(skill, /the parent also lists every changed or added path under them/);
  });
});
