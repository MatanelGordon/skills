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
  const text = skillText().replace(/\r\n/g, '\n'); // a Windows checkout may hold CRLF, which bash would read as part of an argument
  const section = text.slice(text.indexOf('## Production snapshot'));
  const blocks = [...section.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((match) => match[1]);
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

// On Windows CI the first `bash` on PATH can be the WSL launcher, so prefer Git for Windows' bash.
const findBash = () => {
  const candidates = [];
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
      candidates.push(join(base, 'Git', 'bin', 'bash.exe'));
    }
  }
  candidates.push('bash');
  return candidates.find((candidate) => spawnSync(candidate, ['--version'], { stdio: 'ignore' }).status === 0);
};
const bashPath = findBash();

// Each call is its own plain `bash -c` process, as the skill says: nothing is shared between the
// commands, and no `-e` or `pipefail` is added, so the command has to fail closed by itself.
const bashRaw = (cwd, script) => spawnSync(bashPath, ['-c', script], { cwd, encoding: 'utf8' });
const bash = (cwd, script) => {
  const run = bashRaw(cwd, script);
  assert.equal(run.status, 0, `${script}\n${run.stderr}`);
  return run.stdout;
};

const TESTS = "'tests/' 'fixtures/' '*_test.go'";

test('the scratch-index check shows added, deleted, untracked-before, tracked-but-ignored, nested-glob and binary test changes and leaves the real index alone',
  { skip: bashPath ? false : 'bash is not available on this machine' },
  () => {
    withRepository((cwd) => {
      const [, scratch] = blocksFromSkill();
      const [treeCommand, indexCommand, diffCommand] = scratch.split('\n').filter((line) => line && !line.startsWith('#'));
      assert.doesNotMatch(scratch, /\bexport\b/, 'no variable outlives a call');
      assert.match(treeCommand, /GIT_INDEX_FILE="\$idx" git write-tree/);
      assert.match(treeCommand, /^\( set -o pipefail; /, 'the command sets pipefail itself, inside a subshell');
      assert.match(indexCommand, /^\( set -o pipefail; git ls-files -s -v \| git hash-object --stdin \)$/, 'the index hash includes the flags and sets pipefail itself');

      put(cwd, '.gitignore', '*.log\n');
      put(cwd, 'fixtures/golden.txt', 'golden\n');
      put(cwd, 'fixtures/expected.log', 'expected\n');
      writeFileSync(join(cwd, 'fixtures', 'blob.bin'), Buffer.from([0, 1, 2]));
      put(cwd, 'pkg_test.go', 'package pkg\n');
      put(cwd, 'deep/nested/foo_test.go', 'package nested\n');
      put(cwd, 'tests/test_untracked.py', 'def test_untracked():\n    assert 1\n'); // never added to git
      git(cwd, 'add', '-A');
      git(cwd, 'add', '-f', 'fixtures/expected.log'); // tracked although ignored
      git(cwd, 'reset', '-q', 'tests/test_untracked.py');
      git(cwd, 'commit', '-q', '-m', 'fixtures');
      assert.match(git(cwd, 'ls-files'), /expected\.log/);
      const realIndex = git(cwd, 'ls-files', '-s');
      const statusBefore = git(cwd, 'status', '--porcelain=v2', '--untracked-files=all');

      const tree = treeCommand.replaceAll('<tests>', TESTS);
      const before = bash(cwd, tree).trim();
      const indexHash = bash(cwd, indexCommand);
      assert.match(before, /^[0-9a-f]{40}$/);
      assert.equal(git(cwd, 'ls-files', '-s'), realIndex, 'the first call left the real index alone');
      assert.equal(git(cwd, 'status', '--porcelain=v2', '--untracked-files=all'), statusBefore, 'and staged nothing');

      put(cwd, 'tests/test_untracked.py', 'import pytest\npytestmark = pytest.mark.skip\ndef test_untracked():\n    assert 1\n');
      put(cwd, 'tests/test_new_and_skipped.py', 'def test_new():\n    pass\n');
      rmSync(join(cwd, 'tests', 'test_retry.py'));
      rmSync(join(cwd, 'pkg_test.go'));
      put(cwd, 'fixtures/golden.txt', 'changed-golden\n');
      put(cwd, 'fixtures/expected.log', 'changed-expected\n');
      put(cwd, 'deep/nested/foo_test.go', 'package nested // weakened\n');
      writeFileSync(join(cwd, 'fixtures', 'blob.bin'), Buffer.from([0, 9, 9]));

      const after = bash(cwd, tree).trim();
      assert.equal(bash(cwd, indexCommand), indexHash, 'the worker did not touch the index');
      const diff = bash(cwd, diffCommand.replace('<tree id before>', before).replace('<tree id after>', after));

      assert.match(diff, /\+pytestmark = pytest\.mark\.skip/, 'an added skip marker in a file that was untracked before');
      assert.match(diff, /new file mode[\s\S]*\+def test_new\(\):/, 'a new file in full');
      assert.match(diff, /deleted file mode[\s\S]*-def test_first\(\):/, 'a deleted test in full');
      assert.match(diff, /deleted file mode[\s\S]*-package pkg\n/, 'a deleted glob-matched file');
      assert.match(diff, /\+package nested \/\/ weakened/, 'a nested file matched by the quoted glob');
      assert.match(diff, /\+changed-golden/, 'a changed fixture');
      assert.match(diff, /\+changed-expected/, 'a fixture that is tracked although ignored');
      assert.match(diff, /Binary files .*blob\.bin.* differ/, 'a binary fixture shows as changed');
      assert.equal(git(cwd, 'ls-files', '-s'), realIndex, 'the real index is untouched');
    });
  });

test('restaging a test file is caught by the index hash, although neither the tree id nor the status command sees it',
  { skip: bashPath ? false : 'bash is not available on this machine' },
  () => {
    withRepository((cwd, commands) => {
      const [, scratch] = blocksFromSkill();
      const [treeCommand, indexCommand] = scratch.split('\n').filter((line) => line && !line.startsWith('#'));
      const tree = treeCommand.replaceAll('<tests>', TESTS);
      const treeBefore = bash(cwd, tree);
      const indexBefore = bash(cwd, indexCommand);
      const snapshotBefore = snapshot(cwd, commands);

      const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: 'def test_first():\n    assert False\n', encoding: 'utf8' }).stdout.trim();
      git(cwd, 'update-index', '--cacheinfo', `100644,${blob},tests/test_retry.py`); // other content staged, same working tree

      assert.equal(bash(cwd, tree), treeBefore, 'the working-tree content is unchanged');
      assert.equal(snapshot(cwd, commands), snapshotBefore, 'the production snapshot excludes the test paths');
      assert.notEqual(bash(cwd, indexCommand), indexBefore, 'the index hash shows it');
    });
  });

test('the tree command fails closed: a git step that dies gives a non-zero exit and no tree id',
  { skip: bashPath ? false : 'bash is not available on this machine' },
  () => {
    withRepository((cwd) => {
      const [, scratch] = blocksFromSkill();
      const [treeCommand] = scratch.split('\n').filter((line) => line && !line.startsWith('#'));
      const ok = bashRaw(cwd, treeCommand.replaceAll('<tests>', TESTS));
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout.trim(), /^[0-9a-f]{40}$/, 'one tree id on success');

      const outside = bashRaw(cwd, treeCommand.replaceAll('<tests>', "'../outside'"));
      assert.notEqual(outside.status, 0, 'a pathspec outside the repository');
      assert.doesNotMatch(outside.stdout, /[0-9a-f]{40}/, 'and no id is printed');

      const head = git(cwd, 'rev-parse', 'HEAD').trim();
      git(cwd, 'update-index', '--add', '--cacheinfo', `160000,${head},tests/sub`); // a submodule entry...
      mkdirSync(join(cwd, 'tests', 'sub'), { recursive: true }); // ...whose checkout is an empty directory, as after a clone without --recurse-submodules
      const submodule = bashRaw(cwd, treeCommand.replaceAll('<tests>', TESTS));
      assert.notEqual(submodule.status, 0, 'an uninitialised submodule under the test paths');
      assert.doesNotMatch(submodule.stdout, /[0-9a-f]{40}/, 'and no empty-tree id is printed');
    });
  });

test('the index hash shows an index flag being set, which a plain index listing does not',
  { skip: bashPath ? false : 'bash is not available on this machine' },
  () => {
    withRepository((cwd) => {
      const [, scratch] = blocksFromSkill();
      const [, indexCommand] = scratch.split('\n').filter((line) => line && !line.startsWith('#'));
      const before = bash(cwd, indexCommand);
      git(cwd, 'update-index', '--assume-unchanged', 'retry.py');
      assert.notEqual(bash(cwd, indexCommand), before);
    });
  });

test('the tree command exits non-zero and prints no id when the test locations match no file, or when run below the root',
  { skip: bashPath ? false : 'bash is not available on this machine' },
  () => {
    withRepository((cwd) => {
      const [, scratch] = blocksFromSkill();
      const [treeCommand] = scratch.split('\n').filter((line) => line && !line.startsWith('#'));
      const noMatch = bashRaw(cwd, treeCommand.replaceAll('<tests>', "'test/'"));
      assert.notEqual(noMatch.status, 0, 'a typo in the location');
      assert.doesNotMatch(noMatch.stdout, /[0-9a-f]{40}/);

      const joined = bashRaw(cwd, treeCommand.replaceAll('<tests>', "'tests/ *_test.go'"));
      assert.notEqual(joined.status, 0, 'two locations inside one pair of quotes');
      assert.doesNotMatch(joined.stdout, /[0-9a-f]{40}/);

      const below = bashRaw(join(cwd, 'tests'), treeCommand.replaceAll('<tests>', "'tests/'"));
      assert.notEqual(below.status, 0, 'run from a subdirectory');
      assert.doesNotMatch(below.stdout, /[0-9a-f]{40}/);
    });
  });

test('the index command exits non-zero when git cannot read the index, with no pipefail added by the caller',
  { skip: bashPath ? false : 'bash is not available on this machine' },
  () => {
    withRepository((cwd) => {
      const [, scratch] = blocksFromSkill();
      const [, indexCommand] = scratch.split('\n').filter((line) => line && !line.startsWith('#'));
      assert.equal(bashRaw(cwd, indexCommand).status, 0);
      const broken = bashRaw(cwd, `export GIT_DIR=${join(cwd, 'no-such-git-dir')}; ${indexCommand}`);
      assert.notEqual(broken.status, 0);
    });
  });

test('a line-ending change to an untracked file is shown, although a .gitattributes line-ending rule normalizes it', () => {
  withRepository((cwd, commands) => {
    put(cwd, '.gitattributes', '* text=auto\n');
    put(cwd, 'run.sh', '#!/bin/sh\necho hi\n');
    const before = snapshot(cwd, commands);
    put(cwd, 'run.sh', '#!/bin/sh\r\necho hi\r\n');
    assert.notEqual(snapshot(cwd, commands), before);
  });
});

test('switching branches at the same commit is shown by the first command', () => {
  withRepository((cwd, commands) => {
    const before = snapshot(cwd, commands);
    git(cwd, 'checkout', '-q', '-b', 'worker-branch');
    assert.notEqual(snapshot(cwd, commands), before);
  });
});

test('the import check names a commit that edits production and a later one that reverts it, and prints nothing for test-only commits', () => {
  withRepository((cwd) => {
    const text = skillText().replace(/\r\n/g, '\n');
    const found = /`(git log --format= --name-only <HEAD it started from>\.\.HEAD -- \. ':!<tests>')`/.exec(text);
    assert.ok(found, 'the skill gives the log command');
    const run = (start) => {
      const expanded = found[1].replace('<HEAD it started from>', start).replace("':!<tests>'", "':!tests/'");
      const [program, ...args] = words(expanded);
      const result = spawnSync(program, args, { cwd, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'feature');
    const start = git(cwd, 'rev-parse', 'HEAD').trim();

    put(cwd, 'tests/test_more.py', 'def test_more():\n    pass\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'tests only');
    assert.equal(run(start), '', 'test-only commits: nothing to name');

    const original = readFileSync(join(cwd, 'retry.py'), 'utf8');
    put(cwd, 'retry.py', 'def retry(fn):\n    return None\n');
    git(cwd, 'commit', '-q', '-am', 'edit production');
    put(cwd, 'retry.py', original);
    git(cwd, 'commit', '-q', '-am', 'revert production');
    assert.equal(git(cwd, 'diff', start, 'HEAD', '--', '.', ':!tests/'), '', 'the endpoint diff is empty');
    assert.match(run(start), /retry\.py/, 'but the log names the path');
  });
});
