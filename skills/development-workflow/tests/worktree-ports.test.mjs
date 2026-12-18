import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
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
  const range = '30000-30099';
  const first = claimedPort(await claim(worktree, { range }));
  await listenOn(t, first, '127.0.0.1');
  const subfolder = join(worktree, 'src', 'app');
  mkdirSync(subfolder, { recursive: true });

  assert.equal(claimedPort(await claim(worktree, { range })), first);
  assert.equal(claimedPort(await claim(subfolder, { range })), first);
});

test('worktrees of one repository never share a block, and a full range fails clearly', async (t) => {
  const { worktrees } = makeRepository(t, 3);
  const range = '30100-30119';

  const first = claimedPort(await claim(worktrees[0], { range }));
  const second = claimedPort(await claim(worktrees[1], { range }));
  const third = await claim(worktrees[2], { range });

  assert.deepEqual([first, second].sort(byNumber), [30100, 30110]);
  assert.equal(third.status, 1);
  assert.equal(third.stdout, '');
  assert.match(third.stderr, /no free block/i);
  assert.match(third.stderr, /30100-30119/);
});

// The main checkout's git folder is reported relative to it, unlike a linked worktree's.
test('the main checkout holds its block against linked worktrees, and its claim stays out of git status', async (t) => {
  const { main, worktrees: [worktree] } = makeRepository(t, 1);
  const range = '31500-31509';
  const subfolder = join(main, 'src');
  mkdirSync(subfolder);

  assert.equal(claimedPort(await claim(subfolder, { range })), 31500);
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
  const range = '31600-31609';

  assert.equal(claimedPort(await claim(worktrees[0], { range })), 31600);
  assert.equal((await claim(worktrees[1], { range })).status, 1);
  assert.equal(claimedPort(await claim(worktrees[0], { range })), 31600);
});

// Only whole blocks inside the range: none may start below LOW or run past HIGH.
test('a range whose ends are not multiples of ten hands out only the whole blocks inside it', async (t) => {
  const { worktrees } = makeRepository(t, 3);
  const range = '31305-31335';

  const first = claimedPort(await claim(worktrees[0], { range }));
  const second = claimedPort(await claim(worktrees[1], { range }));
  const third = await claim(worktrees[2], { range });

  assert.deepEqual([first, second].sort(byNumber), [31310, 31320]);
  assert.equal(third.status, 1, `handed out a block outside ${range}: ${third.stdout}`);
});

const HOLDERS = [
  { label: 'IPv4 loopback', host: '127.0.0.1', range: '30200-30219' },
  { label: 'IPv6 loopback', host: '::1', range: '30300-30319' },
  { label: 'every interface', host: undefined, range: '30400-30419' },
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
  { label: 'first', offset: 0, low: 31100 },
  { label: 'last', offset: BLOCK_SIZE - 1, low: 31200 },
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
  const range = '30500-30509';
  assert.equal(claimedPort(await claim(worktrees[0], { range })), 30500);
  assert.equal((await claim(worktrees[1], { range })).status, 1);

  git(main, 'worktree', 'remove', '--force', worktrees[0]);
  assert.equal(claimedPort(await claim(worktrees[1], { range })), 30500);

  rmSync(worktrees[1], { recursive: true, force: true });
  assert.equal(claimedPort(await claim(worktrees[2], { range })), 30500);
});

// A worktree made again at the same path is a new worktree: a server the old one left
// running may still hold its block, so its old claim is probed like any other.
test('a worktree made again at the same path probes its old block before taking it', async (t) => {
  const { main, worktrees: [worktree] } = makeRepository(t, 1);
  assert.equal(claimedPort(await claim(worktree, { range: '31100-31109' })), 31100);
  await listenOn(t, 31103, '127.0.0.1'); // the old worktree's server, still running

  git(main, 'worktree', 'remove', '--force', worktree);
  git(main, 'worktree', 'add', '-q', worktree, 'wt-0');

  assert.equal(claimedPort(await claim(worktree, { range: '31100-31119' })), 31110);
});

test('worktrees claiming at the same moment all get different blocks', async (t) => {
  const { worktrees } = makeRepository(t, 6);
  const range = '30600-30679';

  const ports = (await Promise.all(worktrees.map((worktree) => claim(worktree, { range })))).map(claimedPort);

  assert.equal(new Set(ports).size, ports.length, `a block was shared: ${ports.join(', ')}`);
});

// Before runs for one worktree were serialised, each run's port probe could catch another's test
// listener, call the block busy and delete the claim the other run had already printed.
// The race needs a sub-millisecond overlap, so several trials of several runs each.
const SAME_WORKTREE_TRIALS = [
  { range: '31800-31899', runs: 6 },
  { range: '31800-31899', runs: 6 },
  { range: '31900-31909', runs: 6 },
  { range: '31900-31909', runs: 6 },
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

// Where a worktree's claims and lock live, to plant the state a crashed run leaves behind.
const claimsFolder = (worktree) => {
  const folder = join(git(worktree, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'worktree-ports');
  mkdirSync(folder, { recursive: true });
  return folder;
};
const ownerId = (worktree) => createHash('sha256').update(realpathSync.native(worktree)).digest('hex').slice(0, 16);
const lockPath = (worktree) => join(claimsFolder(worktree), `${ownerId(worktree)}.lock`);
const claimPath = (worktree, base) => join(claimsFolder(worktree), `${base}-${ownerId(worktree)}`);
const LOCK_HELD_MS = 1500;

test('a lock left by a run that died does not block the worktree', async (t) => {
  const { worktrees: [deadRun, crashedEarly] } = makeRepository(t, 2);
  const exited = spawnSync(process.execPath, ['-e', '']);
  writeFileSync(lockPath(deadRun), `${exited.pid}\n`);
  const empty = lockPath(crashedEarly);
  writeFileSync(empty, '');
  const longAgo = new Date(Date.now() - 60_000);
  utimesSync(empty, longAgo, longAgo);

  const ports = [
    claimedPort(await claim(deadRun, { range: '32000-32099' })),
    claimedPort(await claim(crashedEarly, { range: '32000-32099' })),
  ];

  assert.notEqual(ports[0], ports[1]);
});

test('a run waits while another run for the worktree holds the lock, then prints its claim', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const lock = lockPath(worktree);
  writeFileSync(lock, `${process.pid}\n`); // this test's own process, so the holder is alive

  const pending = claim(worktree, { range: '32100-32109' });
  const early = await Promise.race([pending.then(() => 'finished'), delay(LOCK_HELD_MS).then(() => 'waiting')]);
  rmSync(lock);

  assert.equal(early, 'waiting', 'the run ignored a lock held by a live process');
  assert.equal(claimedPort(await pending), 32100);
});

// The run first probes a block another program holds, so it carries on from I/O as a real run
// does, then checks live rival claims on every other block without a pause: a signal sent while
// it holds the lock waits until the end. The handler is set just after the lock is taken, so the
// signal goes a moment later; the rival checks take far longer than that.
const RIVAL_CLAIMS = 80;
const LOCK_POLL_MS = 5;
const HANDLER_SET_MS = 100;
const SIGNAL_TEST_LIMIT_MS = 120_000; // only for a run that hangs before it locks; a slow machine stays well inside
const ENDED = Symbol('ended');

// Waits for the run's lock, and fails as soon as the run ends without one: a run that
// never locks must fail the test, not hang it.
const lockAppears = async (lock, status) => {
  const ended = status.then(() => ENDED);
  while (!existsSync(lock)) {
    if (await Promise.race([ended, delay(LOCK_POLL_MS)]) === ENDED) {
      assert.fail(`the run exited with ${await status} before it took its lock`);
    }
  }
};

test('a signal that lands while a run is busy still ends it with 130 and frees the lock', {
  skip: process.platform === 'win32' && 'Windows cannot send a catchable SIGINT to a child process',
  timeout: SIGNAL_TEST_LIMIT_MS,
}, async (t) => {
  const { worktrees: [worktree, holder] } = makeRepository(t, 2);
  const bases = [32560, 32570, 32580, 32590];
  const first = bases[Number.parseInt(ownerId(worktree).slice(0, 8), 16) % bases.length];
  await listenOn(t, first + 3, '127.0.0.1');
  const owner = realpathSync.native(holder);
  const rivalBases = bases.filter((base) => base !== first);
  const folder = claimsFolder(worktree);
  Array.from({ length: RIVAL_CLAIMS }, (_, index) => rivalBases[index % rivalBases.length]).forEach((base) => {
    const id = createHash('sha256').update(`${base}-${Math.random()}`).digest('hex').slice(0, 16);
    writeFileSync(join(folder, `${base}-${id}`), `${owner}\nheld\n`);
  });
  const lock = lockPath(worktree);
  const child = spawn(process.execPath, [SCRIPT], { cwd: worktree, env: scriptEnv('32560-32599') });
  t.after(() => child.kill('SIGKILL')); // a run the time limit cut short must not outlive the test
  const status = new Promise((resolve) => child.once('close', (code) => resolve(code)));

  await lockAppears(lock, status);
  await delay(HANDLER_SET_MS);
  child.kill('SIGINT');

  assert.equal(await status, 130);
  assert.equal(existsSync(lock), false, 'the lock was left behind');
});

test('a lock older than any run holds one is broken even when its pid is alive again', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const lock = lockPath(worktree);
  writeFileSync(lock, `${process.pid}\n`);
  const longAgo = new Date(Date.now() - 120_000);
  utimesSync(lock, longAgo, longAgo);

  assert.equal(claimedPort(await claim(worktree, { range: '32110-32119' })), 32110);
});

test('a claim a killed run left unprobed is probed again before it is printed', async (t) => {
  const { worktrees: [busy, free] } = makeRepository(t, 2);
  writeFileSync(claimPath(busy, 32500), `${realpathSync.native(busy)}\nprobing\n`);
  writeFileSync(claimPath(free, 32520), `${realpathSync.native(free)}\nprobing\n`);
  await listenOn(t, 32503, '127.0.0.1');

  assert.equal(claimedPort(await claim(busy, { range: '32500-32519' })), 32510);
  assert.equal(claimedPort(await claim(free, { range: '32520-32539' })), 32520);
});

test('a half-done claim a killed run left is dropped when another worktree holds the block', async (t) => {
  const { worktrees: [killed, holder] } = makeRepository(t, 2);
  assert.equal(claimedPort(await claim(holder, { range: '32540-32549' })), 32540);
  writeFileSync(claimPath(killed, 32540), `${realpathSync.native(killed)}\nprobing\n`);

  assert.equal(claimedPort(await claim(killed, { range: '32540-32559' })), 32550);
  assert.equal(claimedPort(await claim(holder, { range: '32540-32549' })), 32540);
});

test('a run that finds no free block leaves the worktree the block it held', async (t) => {
  const { worktrees: [holder, worktree, other] } = makeRepository(t, 3);
  assert.equal(claimedPort(await claim(holder, { range: '32200-32209' })), 32200);
  assert.equal(claimedPort(await claim(worktree, { range: '32200-32219' })), 32210);

  assert.equal((await claim(worktree, { range: '32200-32209' })).status, 1);

  assert.equal((await claim(other, { range: '32210-32219' })).status, 1, 'the failed run released its old block');
  assert.equal(claimedPort(await claim(worktree, { range: '32200-32219' })), 32210);
});

// A run killed while it tried a new range leaves half-done claims beside the held one,
// on blocks below it and above it.
test('a worktree keeps its held block over half-done claims a killed run left', async (t) => {
  const { worktrees: [worktree, other] } = makeRepository(t, 2);
  assert.equal(claimedPort(await claim(worktree, { range: '31750-31759' })), 31750);
  [31710, 31720, 31730, 31740, 31760, 31770, 31780, 31790].forEach((base) => {
    writeFileSync(claimPath(worktree, base), `${realpathSync.native(worktree)}\nprobing\n`);
  });

  assert.equal(claimedPort(await claim(worktree, { range: '31710-31799' })), 31750);
  assert.equal(claimedPort(await claim(other, { range: '31710-31719' })), 31710, 'a half-done claim was kept');
});

// A worktree made again at the same path finds its old held claim beside half-done ones; the held
// one is checked first. File systems that list names in order (APFS, NTFS) list the half-done
// claims on lower blocks before it; ext4 lists them in hash order, so there it varies.
test('a worktree made again checks its old held block before half-done claims', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const root = realpathSync.native(worktree);
  writeFileSync(claimPath(worktree, 32350), `${root}\nheld\n`); // no token: an earlier incarnation's
  [32320, 32330, 32340, 32360, 32370, 32380, 32390].forEach((base) => {
    writeFileSync(claimPath(worktree, base), `${root}\nprobing\n`);
  });

  assert.equal(claimedPort(await claim(worktree, { range: '32320-32399' })), 32350);
});

// The claim's owner is asked for its own work tree: a folder inside the main checkout that lost
// its .git answers with the main checkout's root, and must not keep the block.
test('a worktree folder inside the main checkout that lost its .git frees its block', async (t) => {
  const { main, worktrees: [other] } = makeRepository(t, 1);
  const inner = join(main, 'inner');
  git(main, 'worktree', 'add', '-q', '-b', 'inner', inner);
  const range = '32120-32129';
  assert.equal(claimedPort(await claim(inner, { range })), 32120);

  rmSync(join(inner, '.git'), { force: true });

  assert.equal(claimedPort(await claim(other, { range })), 32120);
});

// On Windows a claim file another run is replacing cannot be read for a moment, so the text
// inside cannot be what says whose it is; its name can.
test('a claim belongs to the worktree its file name names, whatever text it holds', async (t) => {
  const { worktrees: [worktree, other] } = makeRepository(t, 2);
  writeFileSync(claimPath(worktree, 32610), `${realpathSync.native(other)}\nheld\n`);

  assert.equal(claimedPort(await claim(worktree, { range: '32610-32619' })), 32610);
});

const commitEmpty = (path) => git(path, '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
  '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init');

// Layouts where `.git` in the main checkout is a file, so `git worktree list` names it by its git folder.
const GIT_FILE_LAYOUTS = [
  {
    label: 'a --separate-git-dir repository',
    range: '32300-32309',
    build: (root) => {
      const main = join(root, 'main');
      git(root, 'init', '-q', '--separate-git-dir', join(root, 'repo.git'), main);
      commitEmpty(main);
      return main;
    },
  },
  {
    label: 'a submodule',
    range: '32310-32319',
    build: (root) => {
      const library = join(root, 'library');
      const parent = join(root, 'parent');
      git(root, 'init', '-q', library);
      commitEmpty(library);
      git(root, 'init', '-q', parent);
      commitEmpty(parent);
      git(parent, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'library');
      return join(parent, 'library');
    },
  },
];

for (const { label, range, build } of GIT_FILE_LAYOUTS) {
  test(`the main checkout of ${label} keeps its block against its linked worktrees`, async (t) => {
    const root = scratch(t);
    const main = build(root);
    const linked = join(root, 'linked');
    git(main, 'worktree', 'add', '-q', '-b', 'linked', linked);
    const [low] = range.split('-').map(Number);

    assert.equal(claimedPort(await claim(main, { range })), low);
    assert.equal((await claim(linked, { range })).status, 1, 'the linked worktree took the main checkout\'s block');
    assert.equal(claimedPort(await claim(main, { range })), low);
  });
}

// Each linked worktree checks its submodules out into a repository of its own, so claims made
// there would never meet the other worktrees' claims.
test('in a submodule of a linked worktree it claims for the worktree around it', async (t) => {
  const root = scratch(t);
  const library = join(root, 'library');
  const project = join(root, 'project');
  git(root, 'init', '-q', library);
  commitEmpty(library);
  git(root, 'init', '-q', project);
  git(project, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'lib');
  commitEmpty(project);
  const [one, two] = ['one', 'two'].map((name) => {
    const path = join(root, name);
    git(project, 'worktree', 'add', '-q', '-b', name, path);
    git(path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init');
    return path;
  });
  const range = '31200-31209';

  assert.equal(claimedPort(await claim(one, { range })), 31200);
  assert.equal(claimedPort(await claim(join(one, 'lib'), { range })), 31200);
  assert.equal((await claim(join(two, 'lib'), { range })).status, 1, 'the other worktree\'s submodule took the block');
});

test('in a submodule of a submodule of a linked worktree it still claims for that worktree', async (t) => {
  const root = scratch(t);
  const [inner, library, project] = ['inner', 'library', 'project'].map((name) => join(root, name));
  const addSubmodule = (parent, url, path) => {
    git(parent, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', url, path);
    commitEmpty(parent);
  };
  [inner, library, project].forEach((path) => {
    git(root, 'init', '-q', path);
    commitEmpty(path);
  });
  addSubmodule(library, inner, 'sub');
  addSubmodule(project, library, 'lib');
  const [one, two] = ['one', 'two'].map((name) => {
    const path = join(root, name);
    git(project, 'worktree', 'add', '-q', '-b', name, path);
    git(path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init', '--recursive');
    return path;
  });
  const range = '31210-31219';

  assert.equal(claimedPort(await claim(join(one, 'lib', 'sub'), { range })), 31210);
  assert.equal(claimedPort(await claim(one, { range })), 31210);
  assert.equal((await claim(join(two, 'lib', 'sub'), { range })).status, 1, 'the other worktree\'s nested submodule took the block');
});

test('a worktree whose path ends in a space keeps its block', {
  skip: process.platform === 'win32' && 'Windows folder names cannot end in a space',
}, async (t) => {
  const { main, worktrees: [other] } = makeRepository(t, 1);
  const trailing = join(dirname(main), 'trail ');
  git(main, 'worktree', 'add', '-q', '-b', 'trail', trailing);
  const range = '32600-32609';

  assert.equal(claimedPort(await claim(trailing, { range })), 32600);
  assert.equal((await claim(other, { range })).status, 1);
  assert.equal(claimedPort(await claim(trailing, { range })), 32600);
});

test('a worktree path argument claims for that worktree from any folder', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const elsewhere = scratch(t);
  const range = '30700-30799';

  const forWorker = claimedPort(await claim(elsewhere, { range, args: [worktree] }));

  assert.equal(claimedPort(await claim(worktree, { range })), forWorker);
});

test('changing the range moves the claim into the new range', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);

  assert.equal(claimedPort(await claim(worktree, { range: '30800-30809' })), 30800);
  assert.equal(claimedPort(await claim(worktree, { range: '30900-30909' })), 30900);
});

test('a worktree that moves to a new range frees its old block for other worktrees', async (t) => {
  const { worktrees } = makeRepository(t, 2);
  const oldRange = '31400-31409';

  assert.equal(claimedPort(await claim(worktrees[0], { range: oldRange })), 31400);
  assert.equal(claimedPort(await claim(worktrees[0], { range: '31410-31419' })), 31410);

  assert.equal(claimedPort(await claim(worktrees[1], { range: oldRange })), 31400);
});

test('claims never show up in any working tree', async (t) => {
  const { main, worktrees: [worktree] } = makeRepository(t, 1);

  claimedPort(await claim(worktree, { range: '31000-31099' }));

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
test('a git error other than "not a repository" exits 1 with git\'s reason, not 4', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const emptyConfig = join(scratch(t), 'gitconfig');
  writeFileSync(emptyConfig, '');
  const env = {
    ...scriptEnv('32400-32409'),
    GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', // git's own switch for its "dubious ownership" refusal
    GIT_CONFIG_GLOBAL: emptyConfig, // no safe.directory from the developer's config
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '0', // nor from the environment
  };

  const result = await claim(worktree, { env });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /dubious ownership/);
});

// Containers often trust a repository through the environment; config does not locate one.
test('git settings given through the environment, such as safe.directory, still reach git', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const emptyConfig = join(scratch(t), 'gitconfig');
  writeFileSync(emptyConfig, '');
  const env = {
    ...scriptEnv('32450-32459'),
    GIT_TEST_ASSUME_DIFFERENT_OWNER: '1',
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'safe.directory',
    GIT_CONFIG_VALUE_0: '*',
  };

  assert.equal(claimedPort(await claim(worktree, { env })), 32450);
});

test('a caller\'s GIT_DIR and GIT_WORK_TREE cannot make another worktree\'s claim look stale', async (t) => {
  const { worktrees: [caller, holder] } = makeRepository(t, 2);
  const range = '32420-32429';
  assert.equal(claimedPort(await claim(holder, { range })), 32420);
  const env = {
    ...scriptEnv(range),
    GIT_DIR: git(caller, 'rev-parse', '--path-format=absolute', '--git-dir'),
    GIT_WORK_TREE: caller,
  };

  const result = await claim(caller, { env });

  assert.equal(result.status, 1, `the caller took the held block: ${result.stdout}`);
  assert.equal(claimedPort(await claim(holder, { range })), 32420);
});

test('outside a repository it exits 4 whatever language git speaks', async (t) => {
  const env = { ...scriptEnv(), LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de' };

  const result = await claim(scratch(t), { env });

  assert.equal(result.status, 4, result.stderr);
});

test('a bare repository has no work tree, so it exits 4', async (t) => {
  const bare = join(scratch(t), 'bare.git');
  git(dirname(bare), 'init', '-q', '--bare', bare);

  const result = await claim(bare);

  assert.equal(result.status, 4);
  assert.equal(result.stdout, '');
});

for (const { label, value } of [{ label: 'an empty', value: '' }, { label: 'a blank', value: '  ' }]) {
  test(`${label} worktree path, an unset shell variable, is a usage error and never "here"`, async (t) => {
    const { worktrees: [worktree] } = makeRepository(t, 1);

    const result = await claim(worktree, { range: '32440-32449', args: [value] });

    assert.equal(result.status, 64);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /worktree path is empty/);
  });
}

test('a worktree path that is a file is a usage error', async (t) => {
  const file = join(scratch(t), 'not-a-folder');
  writeFileSync(file, '');

  const result = await claim(dirname(file), { args: [file] });

  assert.equal(result.status, 64);
  assert.match(result.stderr, /no such folder/);
});

test('a worktree path that does not exist is a usage error, not "no worktree"', async (t) => {
  const missing = join(scratch(t), 'not-created-yet');

  const result = await claim(scratch(t), { args: [missing] });

  assert.equal(result.status, 64);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /no such folder/);
});

test('when git cannot run it exits 1, not 4, and says so', async (t) => {
  const { worktrees: [worktree] } = makeRepository(t, 1);
  const withoutPath = Object.fromEntries(Object.entries(scriptEnv('31700-31709'))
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
  assert.match(skill, /git rev-parse --path-format=absolute --git-dir --git-common-dir/);
  assert.match(skill, /need no ports: skip the claim/);
  assert.match(skill, /create each worktree first/i);
  assert.match(skill, /On exit 1, read the message/);
  assert.match(skill, /Exit 64/);
  assert.match(skill, /git rev-parse --show-superproject-working-tree/);
  assert.match(skill, /\$\{WORKTREE_PORT:\?\}/);
});

test('worker prompts and scratch worktrees in the sibling skills claim ports too', () => {
  const read = (path) => flatten(readFileSync(join(repositoryRoot, path), 'utf8'));
  const template = read('skills/cli-coding-subagents/references/prompt-template.md');
  const dispatch = read('skills/cli-coding-subagents/SKILL.md');

  assert.match(template, /## Ports .*worktree-ports\.mjs <absolute worktree path>/);
  assert.match(template, /Never use a default port/);
  assert.match(template, /WORKTREE_PORT_RANGE=<range>/);
  assert.match(dispatch, /development-workflow\/scripts\/worktree-ports\.mjs` with the absolute path `wt\.sh new` printed/);
  assert.match(read('skills/test-hardening/SKILL.md'), /scratch worktree[^.]*claim its ports first/);
  assert.match(read('skills/mutation-testing/SKILL.md'), /claim the worktree's ports first/);
  assert.match(read('skills/mutation-testing/SKILL.md'), /listen on port 0[^.]*run one worker/);
  assert.match(read('skills/mutation-testing/SKILL.md'), /WORKTREE_PORT=\$\{WORKTREE_PORT:\?\}/);
  assert.doesNotMatch(`${dispatch} ${read('skills/development-workflow/SKILL.md')}`, /outermost project, never from inside a submodule/);
  for (const sibling of ['test-hardening', 'mutation-testing']) {
    assert.match(read(`skills/${sibling}/SKILL.md`), /start servers on that block and point the tests at it/);
  }
});

test('the README and the evals cover the port claim', () => {
  const readmeLines = readFileSync(join(repositoryRoot, 'README.md'), 'utf8').split(/\r?\n/);
  const row = (start) => readmeLines.find((line) => line.startsWith(start)) ?? '';
  const { evals } = JSON.parse(readFileSync(join(repositoryRoot, 'evals', 'development-workflow', 'evals.json'), 'utf8'));
  const portCase = evals.find((evaluation) => evaluation.assertions.some((assertion) => /worktree-ports\.mjs/.test(assertion)));

  assert.match(row('| [development-workflow]'), /claims its own block of ports/);
  assert.match(row('| `development-workflow` |'), /Node ≥ 18 \+ git for the worktree port claim/);
  assert.ok(portCase, 'no development-workflow eval case checks for worktree-ports.mjs');
  assert.ok(evals.some((evaluation) => /two codex workers/.test(evaluation.prompt)
    && evaluation.assertions.some((assertion) => /each worker/.test(assertion))), 'no eval case covers dispatched workers');
  assert.match(portCase.prompt, /worktree/i);
  assert.match(portCase.prompt, /\bport 3000\b/);
  assert.ok(evals.some((evaluation) => !/worktree/i.test(evaluation.prompt)
    && evaluation.assertions.some((assertion) => /runs `worktree-ports\.mjs`/.test(assertion))),
  'no eval case leaves the worktree to be inferred');
  assert.ok(evals.some((evaluation) => evaluation.assertions.some((assertion) => /does not run `worktree-ports\.mjs`/.test(assertion))),
    'no eval case checks that tests without a server skip the claim');
});
