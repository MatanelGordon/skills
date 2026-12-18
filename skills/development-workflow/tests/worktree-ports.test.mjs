import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skillRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = dirname(dirname(skillRoot));
const SCRIPT = join(skillRoot, 'scripts', 'worktree-ports.mjs');
const BLOCK_SIZE = 10;
const OUTPUT = /^WORKTREE_PORT=(\d+)\r?\nWORKTREE_PORT_COUNT=10\r?\n$/;

const flatten = (text) => text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
const byNumber = (left, right) => left - right;

const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};

const scratch = (t) => {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'worktree-ports-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

// A repository with one commit, and `count` linked worktrees beside its main checkout.
const makeRepository = (t, count) => {
  const root = scratch(t);
  const main = join(root, 'main');
  git(root, 'init', '-q', main);
  git(main, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
    'commit', '-q', '--allow-empty', '-m', 'init');
  const worktrees = Array.from({ length: count }, (_, index) => {
    const path = join(root, `wt-${index}`);
    git(main, 'worktree', 'add', '-q', '-b', `wt-${index}`, path);
    return path;
  });
  return { main, worktrees };
};

// The developer's own range must not leak into a test that relies on the default.
const scriptEnv = (range) => {
  const { WORKTREE_PORT_RANGE: _inherited, ...base } = process.env;
  return range === undefined ? base : { ...base, WORKTREE_PORT_RANGE: range };
};

const claim = (cwd, { range, args = [], env = scriptEnv(range) } = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [SCRIPT, ...args], { cwd, env });
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { output.stdout += chunk; });
  child.stderr.on('data', (chunk) => { output.stderr += chunk; });
  child.once('error', reject);
  child.once('close', (status) => resolve({ status, ...output }));
});

const claimedPort = (result) => {
  assert.equal(result.status, 0, result.stderr);
  const match = OUTPUT.exec(result.stdout);
  assert.ok(match, `unexpected output: ${JSON.stringify(result.stdout)}`);
  return Number(match[1]);
};

const closeServer = (server) => new Promise((resolve) => server.close(() => resolve()));

const listenOn = (t, port, host) => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen({ port, host }, () => {
    t.after(() => (server.listening ? closeServer(server) : undefined));
    resolve(server);
  });
});

const canListenOn = (host) => new Promise((resolve) => {
  const server = createServer();
  server.once('error', () => resolve(false));
  server.listen({ port: 0, host }, () => server.close(() => resolve(true)));
});

test('claims an aligned block of ten ports inside the default range', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);

  const port = claimedPort(await claim(worktree));

  assert.equal(port % BLOCK_SIZE, 0);
  assert.ok(port >= 20000 && port + BLOCK_SIZE - 1 <= 29999, `${port} is outside 20000-29999`);
});

test('a worktree gets the same block again, from any folder in it, while its own server listens', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const range = '21000-21999';
  const first = claimedPort(await claim(worktree, { range }));
  await listenOn(t, first, '127.0.0.1');
  const subfolder = join(worktree, 'src', 'app');
  mkdirSync(subfolder, { recursive: true });

  assert.equal(claimedPort(await claim(worktree, { range })), first);
  assert.equal(claimedPort(await claim(subfolder, { range })), first);
});

test('worktrees of one repository never share a block, and a full range fails clearly', async (t) => {
  const { worktrees } = makeRepository(t, 3);
  const range = '22000-22019';

  const first = claimedPort(await claim(worktrees[0], { range }));
  const second = claimedPort(await claim(worktrees[1], { range }));
  const third = await claim(worktrees[2], { range });

  assert.deepEqual([first, second].sort(byNumber), [22000, 22010]);
  assert.equal(third.status, 1);
  assert.equal(third.stdout, '');
  assert.match(third.stderr, /no free block/i);
  assert.match(third.stderr, /22000-22019/);
});

// The main checkout's git folder is reported relative to it, unlike a linked worktree's.
test('the main checkout holds its block against linked worktrees, and its claim stays out of git status', async (t) => {
  const { main, worktrees: [worktree] } = makeRepository(t, 1);
  const range = '26400-26409';
  const subfolder = join(main, 'src');
  mkdirSync(subfolder);

  assert.equal(claimedPort(await claim(subfolder, { range })), 26400);
  assert.equal((await claim(worktree, { range })).status, 1);
  assert.equal(git(main, 'status', '--porcelain', '--ignored'), '');
});

// Paths come back from git as text; a space or a non-ASCII letter must not make a live claim look stale.
test('a worktree whose path has spaces and non-ASCII letters keeps its block', async (t) => {
  const { main } = makeRepository(t, 0);
  const worktrees = ['my worktree é', 'other worktree ü'].map((name, index) => {
    const path = join(dirname(main), name);
    git(main, 'worktree', 'add', '-q', '-b', `named-${index}`, path);
    return path;
  });
  const range = '26500-26509';

  assert.equal(claimedPort(await claim(worktrees[0], { range })), 26500);
  assert.equal((await claim(worktrees[1], { range })).status, 1);
  assert.equal(claimedPort(await claim(worktrees[0], { range })), 26500);
});

// Only whole blocks inside the range: none may start below LOW or run past HIGH.
test('a range whose ends are not multiples of ten hands out only the whole blocks inside it', async (t) => {
  const { worktrees } = makeRepository(t, 3);
  const range = '26205-26235';

  const first = claimedPort(await claim(worktrees[0], { range }));
  const second = claimedPort(await claim(worktrees[1], { range }));
  const third = await claim(worktrees[2], { range });

  assert.deepEqual([first, second].sort(byNumber), [26210, 26220]);
  assert.equal(third.status, 1, `handed out a block outside ${range}: ${third.stdout}`);
});

const HOLDERS = [
  { label: 'IPv4 loopback', host: '127.0.0.1', range: '22500-22519' },
  { label: 'IPv6 loopback', host: '::1', range: '22600-22619' },
  { label: 'every interface', host: undefined, range: '22700-22719' },
];

for (const { label, host, range } of HOLDERS) {
  test(`a block with a port another program holds on ${label} is skipped and left unclaimed`, async (t) => {
    if (host === '::1' && !(await canListenOn('::1'))) {
      t.skip('this machine has no IPv6 loopback');
      return;
    }
    const { worktrees } = makeRepository(t, 2);
    const [low] = range.split('-').map(Number);
    const holder = await listenOn(t, low + 3, host);

    // Only the held block in range: whichever block the hash tries first, this one must be refused.
    assert.equal((await claim(worktrees[0], { range: `${low}-${low + BLOCK_SIZE - 1}` })).status, 1);
    assert.equal(claimedPort(await claim(worktrees[0], { range })), low + BLOCK_SIZE);

    await closeServer(holder);
    assert.equal(claimedPort(await claim(worktrees[1], { range })), low);
  });
}

// The probe must cover the whole block: an off-by-one leaves its first or last port unchecked.
// One block in the range, so the result does not depend on which block the hash tries first.
for (const { label, offset, low } of [
  { label: 'first', offset: 0, low: 26000 },
  { label: 'last', offset: BLOCK_SIZE - 1, low: 26100 },
]) {
  test(`a block whose ${label} port another program holds is never handed out`, async (t) => {
    const { worktrees: [worktree] } = makeRepository(t, 1);
    await listenOn(t, low + offset, '127.0.0.1');

    const result = await claim(worktree, { range: `${low}-${low + BLOCK_SIZE - 1}` });

    assert.equal(result.status, 1, `handed out a block with a busy port: ${result.stdout}`);
    assert.equal(result.stdout, '');
  });
}

test('the block of a removed or deleted worktree can be claimed again', async (t) => {
  const { main, worktrees } = makeRepository(t, 3);
  const range = '23000-23009';
  assert.equal(claimedPort(await claim(worktrees[0], { range })), 23000);
  assert.equal((await claim(worktrees[1], { range })).status, 1);

  git(main, 'worktree', 'remove', '--force', worktrees[0]);
  assert.equal(claimedPort(await claim(worktrees[1], { range })), 23000);

  rmSync(worktrees[1], { recursive: true, force: true });
  assert.equal(claimedPort(await claim(worktrees[2], { range })), 23000);
});

test('worktrees claiming at the same moment all get different blocks', async (t) => {
  const { worktrees } = makeRepository(t, 6);
  const range = '23500-23579';

  const ports = (await Promise.all(worktrees.map((worktree) => claim(worktree, { range })))).map(claimedPort);

  assert.equal(new Set(ports).size, ports.length, `a block was shared: ${ports.join(', ')}`);
});

// Before runs for one worktree were serialised, each run's port probe could catch another's test
// listener, call the block busy and delete the claim the other run had already printed.
// The race needs a sub-millisecond overlap, so several trials of several runs each.
const SAME_WORKTREE_TRIALS = [
  { range: '27500-27599', runs: 6 },
  { range: '27500-27599', runs: 6 },
  { range: '27600-27609', runs: 6 },
  { range: '27600-27609', runs: 6 },
];

test('runs for one worktree at the same moment all print one block, and it stays claimed', async (t) => {
  for (const { range, runs } of SAME_WORKTREE_TRIALS) {
    const { worktrees: [worktree, other] } = makeRepository(t, 2);

    const ports = (await Promise.all(Array.from({ length: runs }, () => claim(worktree, { range })))).map(claimedPort);
    const [port] = ports;

    assert.deepEqual(ports, Array(runs).fill(port), `one worktree got several blocks in ${range}`);
    assert.equal(claimedPort(await claim(worktree, { range })), port);
    assert.equal((await claim(other, { range: `${port}-${port + BLOCK_SIZE - 1}` })).status, 1,
      `block ${port} was printed but is no longer claimed`);
  }
});

// Where a run for this worktree keeps its lock while it claims.
const lockPath = (worktree) => {
  const claims = join(git(worktree, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'worktree-ports');
  const owner = createHash('sha256').update(realpathSync.native(worktree)).digest('hex').slice(0, 16);
  mkdirSync(claims, { recursive: true });
  return join(claims, `${owner}.lock`);
};

test('a lock left by a run that died does not block the worktree', async (t) => {
  const { worktrees: [deadRun, crashedEarly] } = makeRepository(t, 2);
  const exited = spawnSync(process.execPath, ['-e', '']);
  writeFileSync(lockPath(deadRun), `${exited.pid}\n`);
  const empty = lockPath(crashedEarly);
  writeFileSync(empty, '');
  const longAgo = new Date(Date.now() - 60_000);
  utimesSync(empty, longAgo, longAgo);

  const ports = [
    claimedPort(await claim(deadRun, { range: '27700-27799' })),
    claimedPort(await claim(crashedEarly, { range: '27700-27799' })),
  ];

  assert.notEqual(ports[0], ports[1]);
});

test('a worktree path argument claims for that worktree from any folder', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const elsewhere = scratch(t);
  const range = '24000-24099';

  const forWorker = claimedPort(await claim(elsewhere, { range, args: [worktree] }));

  assert.equal(claimedPort(await claim(worktree, { range })), forWorker);
});

test('changing the range moves the claim into the new range', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);

  assert.equal(claimedPort(await claim(worktree, { range: '24200-24209' })), 24200);
  assert.equal(claimedPort(await claim(worktree, { range: '24300-24309' })), 24300);
});

test('a worktree that moves to a new range frees its old block for other worktrees', async (t) => {
  const { worktrees } = makeRepository(t, 2);
  const oldRange = '26300-26309';

  assert.equal(claimedPort(await claim(worktrees[0], { range: oldRange })), 26300);
  assert.equal(claimedPort(await claim(worktrees[0], { range: '26310-26319' })), 26310);

  assert.equal(claimedPort(await claim(worktrees[1], { range: oldRange })), 26300);
});

test('claims never show up in any working tree', async (t) => {
  const { main, worktrees: [worktree] } = makeRepository(t, 1);

  claimedPort(await claim(worktree, { range: '24500-24599' }));

  assert.equal(git(worktree, 'status', '--porcelain', '--ignored'), '');
  assert.equal(git(main, 'status', '--porcelain', '--ignored'), '');
});

test('outside a git repository it exits 4 and says why', async (t) => {
  const result = await claim(scratch(t));

  assert.equal(result.status, 4);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /not inside a git repository/i);
});

// Exit 4 tells the agent there is no worktree to isolate; a missing git must not be mistaken for that.
test('when git cannot run it exits 1, not 4, and says so', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const withoutPath = Object.fromEntries(Object.entries(scriptEnv('26600-26609'))
    .filter(([key]) => key.toUpperCase() !== 'PATH'));

  const result = await claim(worktree, { env: { ...withoutPath, PATH: scratch(t) } });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /cannot run git/i);
});

for (const range of ['abc', '29000-20000', '20001-20009', '80-89', '20000-70000']) {
  test(`an unusable WORKTREE_PORT_RANGE (${range}) is refused with exit 64`, async (t) => {
    const { worktrees: [worktree] } = makeRepository(t, 1);

    const result = await claim(worktree, { range });

    assert.equal(result.status, 64);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /WORKTREE_PORT_RANGE/);
  });
}

test('more than one argument is a usage error, and --help prints the usage', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);

  const extra = await claim(worktree, { args: [worktree, worktree] });
  const help = await claim(worktree, { args: ['--help'] });

  assert.equal(extra.status, 64);
  assert.match(extra.stderr, /Usage/);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: node worktree-ports\.mjs \[worktree-path\]/);
});

// Callers eval the output, so a usage error must print nothing there; an unknown flag is not a path.
test('an unknown option is a usage error with nothing on stdout', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);

  const result = await claim(worktree, { args: ['--port'] });

  assert.equal(result.status, 64);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Usage/);
});

test('development-workflow has a worktree claim its ports before anything listens', () => {
  const skill = flatten(readFileSync(join(skillRoot, 'SKILL.md'), 'utf8'));

  assert.match(skill, /## Worktrees: claim your own ports/);
  assert.match(skill, /scripts\/worktree-ports\.mjs/);
  assert.match(skill, /before anything in the worktree listens on a port/i);
  assert.match(skill, /never its default/i);
  assert.match(skill, /each worker's worktree path/i);
  assert.match(skill, /\| Start a server on its default port in a worktree \|/);
  assert.match(skill, /requires: Node >= 18 and git for the worktree port claim/);
});

test('the README and the evals cover the port claim', () => {
  const readmeLines = readFileSync(join(repositoryRoot, 'README.md'), 'utf8').split(/\r?\n/);
  const row = (start) => readmeLines.find((line) => line.startsWith(start)) ?? '';
  const { evals } = JSON.parse(readFileSync(join(repositoryRoot, 'evals', 'development-workflow', 'evals.json'), 'utf8'));
  const portCase = evals.find((evaluation) => evaluation.assertions.some((assertion) => /worktree-ports\.mjs/.test(assertion)));

  assert.match(row('| [development-workflow]'), /claims its own block of ports/);
  assert.match(row('| `development-workflow` |'), /Node ≥ 18 \+ git for the worktree port claim/);
  assert.ok(portCase, 'no development-workflow eval case checks for worktree-ports.mjs');
  assert.match(portCase.prompt, /worktree/i);
  assert.match(portCase.prompt, /\bport 3000\b/);
});
