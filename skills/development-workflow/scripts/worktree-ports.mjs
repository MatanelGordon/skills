#!/usr/bin/env node
/**
 * Claims a block of ten TCP ports for one git worktree, so agents working in
 * parallel worktrees of the same repository never start servers on the same
 * port, and a test never reaches another worktree's server.
 *
 * Usage: node worktree-ports.mjs [worktree-path]   (default: the current folder)
 * Prints WORKTREE_PORT=<first port of the block> and WORKTREE_PORT_COUNT=10.
 *
 * The same worktree gets the same block on every run. No other worktree of the
 * repository holds it, and every port in it was free when it was claimed. The
 * block of a removed or deleted worktree can be claimed again; a worktree made
 * again at the same path is probed like a new one. Inside a submodule of a
 * linked worktree, the claim is made for that worktree. A worktree made from a
 * submodule itself (`git worktree add` run inside it) claims from that
 * submodule's own pool, apart from the project's worktrees, so it can draw a
 * block one of them holds. Claims live in the repository's git folder, so no
 * working tree shows them.
 *
 * WORKTREE_PORT_RANGE=LOW-HIGH bounds the blocks. The default, 20000-29999,
 * sits below the range every common OS hands out for outgoing connections.
 *
 * Exit: 0 claimed · 1 no free block, a git or file error, or another run for
 * the worktree is stuck (stderr says which) · 4 not inside a git work tree ·
 * 64 bad usage, path or range
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer } from 'node:net';
import { constants } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const BLOCK_SIZE = 10;
const DEFAULT_RANGE = '20000-29999';
const LOWEST_PORT = 1024;
const HIGHEST_PORT = 65535;
const CLAIMS_FOLDER = 'worktree-ports';
const INCARNATION_FILE = 'worktree-ports-id';
const OWNER_ID_LENGTH = 16;
const CLAIM_NAME = new RegExp(`^(\\d+)-([0-9a-f]{${OWNER_ID_LENGTH}})$`);
const HELD = 'held';
const PROBING = 'probing';
const CONTENDED_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 25;
const PROBE_TIMEOUT_MS = 1000;
const LOCK_POLL_MS = 20;
const BUSY_READ_WAIT_MS = 1000;
const LOCK_WAIT_MS = 30000;
const UNWRITTEN_LOCK_MS = 5000;
const ABANDONED_LOCK_MS = 60000;
const RELEASE_SIGNALS = Object.freeze(['SIGINT', 'SIGTERM']);
const WINDOWS_BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const EXIT = Object.freeze({ FAILED: 1, NOT_A_WORK_TREE: 4, USAGE: 64 });
// What `git rev-parse --local-env-vars` lists, less the config settings: set by a hook or a
// caller, they would aim every git call at the caller's repository and make other worktrees'
// live claims look stale. Config, such as a safe.directory a container sets, locates nothing.
const REPOSITORY_GIT_VARIABLES = new Set([
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_OBJECT_DIRECTORY', 'GIT_DIR', 'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_INDEX_FILE', 'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_COMMON_DIR',
]);
// LC_ALL=C keeps git's messages in English, which is how "not a git repository" is recognised.
const GIT_ENV = Object.freeze({
  ...Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !REPOSITORY_GIT_VARIABLES.has(name.toUpperCase()))),
  LC_ALL: 'C',
});
const BUSY = Symbol('busy');

const USAGE = `Usage: node worktree-ports.mjs [worktree-path]

Claims ten ports for the worktree (default: the current folder) and prints:
  WORKTREE_PORT=<first port>
  WORKTREE_PORT_COUNT=${BLOCK_SIZE}
Set WORKTREE_PORT_RANGE=LOW-HIGH to change the range (default ${DEFAULT_RANGE}).
`;

class ExitError extends Error {
  constructor(exitCode, message) {
    super(message);
    this.exitCode = exitCode;
  }
}

// Windows refuses to open a file another process is deleting or holds: wait and look again.
const isWindowsBusy = (error) => process.platform === 'win32' && WINDOWS_BUSY_CODES.has(error.code);
const isGone = (error) => error.code === 'ENOENT' || isWindowsBusy(error);
const withoutNewline = (text) => text.replace(/\r?\n$/, '');

const parseArguments = (args) => {
  if (args.includes('-h') || args.includes('--help')) return { isHelp: true };
  if (args.length > 1 || args.some((arg) => arg.startsWith('-'))) {
    throw new ExitError(EXIT.USAGE, `expected at most one worktree path\n${USAGE}`);
  }
  // An empty argument is a shell variable that was never set, such as "$WT" from an earlier
  // shell. Read as "here", it would hand a worker the caller's own block.
  if (args.length === 1 && args[0].trim() === '') {
    throw new ExitError(EXIT.USAGE, `the worktree path is empty (an unset shell variable?): pass the worktree's absolute path\n${USAGE}`);
  }
  const start = resolve(args[0] ?? process.cwd());
  if (!existsSync(start) || !statSync(start).isDirectory()) throw new ExitError(EXIT.USAGE, `no such folder: ${start}`);
  return { isHelp: false, start };
};

/** The aligned blocks inside LOW-HIGH. Aligned, so every range shares one grid of blocks. */
const parseRange = (text) => {
  const match = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(text);
  const low = match ? Number(match[1]) : Number.NaN;
  const high = match ? Number(match[2]) : Number.NaN;
  const first = Math.ceil(low / BLOCK_SIZE) * BLOCK_SIZE;
  const count = Math.floor((high - first + 1) / BLOCK_SIZE);
  if (!(low >= LOWEST_PORT && high <= HIGHEST_PORT && count >= 1)) {
    throw new ExitError(EXIT.USAGE, `WORKTREE_PORT_RANGE must be LOW-HIGH inside ${LOWEST_PORT}-${HIGHEST_PORT}`
      + ` and hold at least one block of ${BLOCK_SIZE} ports starting at a multiple of ${BLOCK_SIZE}: "${text}"`);
  }
  return { text: `${low}-${high}`, bases: Array.from({ length: count }, (_, index) => first + index * BLOCK_SIZE) };
};

const git = (cwd, args) => {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV });
  if (result.error) throw new ExitError(EXIT.FAILED, `cannot run git: ${result.error.message}`);
  return result;
};

// The native call expands Windows short names and macOS /var links, so paths from git compare equal.
const canonical = (path) => realpathSync.native(path);

const isOutsideWorkTree = (stderr) => /not a git repository|must be run in a work tree/i.test(stderr);

/** The work tree's root and its repository's common git folder, both canonical. Asked from the root, which every git version resolves a relative common folder against. */
const gitLocation = (path) => {
  const top = git(path, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return { error: top.stderr.trim() };
  const root = canonical(withoutNewline(top.stdout));
  const commonFolder = git(root, ['rev-parse', '--git-common-dir']);
  if (commonFolder.status !== 0) return { error: commonFolder.stderr.trim() };
  return { root, common: canonical(resolve(root, withoutNewline(commonFolder.stdout))) };
};

const gitFolder = (root) => {
  const result = git(root, ['rev-parse', '--git-dir']);
  if (result.status !== 0) throw new ExitError(EXIT.FAILED, `git rev-parse failed in ${root}: ${result.stderr.trim()}`);
  return canonical(resolve(root, withoutNewline(result.stdout)));
};

const locationAt = (path) => {
  const { root, common, error } = gitLocation(path);
  if (error !== undefined && isOutsideWorkTree(error)) {
    throw new ExitError(EXIT.NOT_A_WORK_TREE, `not inside a git repository's work tree: ${path}`);
  }
  if (error !== undefined) throw new ExitError(EXIT.FAILED, `git rev-parse failed in ${path}: ${error}`);
  return { root, common, gitDir: gitFolder(root), folder: join(common, CLAIMS_FOLDER) };
};

const superproject = (root) => {
  const result = git(root, ['rev-parse', '--show-superproject-working-tree']);
  const path = result.status === 0 ? withoutNewline(result.stdout) : '';
  return path === '' ? null : canonical(path);
};

const outermost = (root) => {
  const parent = superproject(root);
  return parent === null ? root : outermost(parent);
};

/**
 * Each linked worktree checks its submodules out into repositories of its own,
 * whose claims would never meet the other worktrees' claims. Inside one, the
 * claim is made for the linked worktree around it.
 */
const locate = (start) => {
  const here = locationAt(start);
  const outer = outermost(here.root);
  if (outer === here.root) return here;
  const around = locationAt(outer);
  return around.gitDir === around.common ? here : around;
};

/**
 * A claim stays live while its owner is a work tree of this repository. Asked
 * of the owner itself, because `git worktree list` names the main checkout by
 * its git folder when `.git` is a file (submodules, --separate-git-dir). Any
 * answer other than "gone" keeps the claim: a block lost to a stale claim costs
 * little, a live claim judged stale hands its block to a second worktree.
 */
const isLiveOwner = (owner, common) => {
  if (!existsSync(owner)) return false;
  try {
    const found = gitLocation(owner);
    if (found.error !== undefined) return !isOutsideWorkTree(found.error);
    return found.root === owner && found.common === common;
  } catch (error) {
    if (error.code === 'ENOENT') return false; // removed while we looked
    throw error;
  }
};

const ownerId = (root) => createHash('sha256').update(root).digest('hex').slice(0, OWNER_ID_LENGTH);

const newIncarnation = (path) => {
  const token = randomBytes(8).toString('hex');
  writeFileSync(path, `${token}\n`);
  return token;
};

/**
 * A worktree removed and made again at the same path gets a new git folder, so a
 * token kept in it tells the two apart: a claim made under another token is the
 * old worktree's, and a server the old worktree left may still hold its block.
 * Called under the worktree's lock, so no other run writes the token. A token
 * another program holds open (Windows) is waited for, never replaced: a new one
 * would make the worktree's own server look like a stranger on its block.
 */
const incarnationOf = async (gitDir) => {
  const path = join(gitDir, INCARNATION_FILE);
  const deadline = Date.now() + BUSY_READ_WAIT_MS;
  for (let saved = readText(path); ; saved = readText(path)) {
    if (saved !== BUSY) return saved && saved.trim() !== '' ? saved.trim() : newIncarnation(path);
    if (Date.now() > deadline) {
      throw new ExitError(EXIT.FAILED, `cannot read ${path} (EPERM, EACCES or EBUSY for over a second):`
        + ' another program keeps it open, or this user may not read it');
    }
    await sleep(LOCK_POLL_MS);
  }
};

const readText = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (isWindowsBusy(error)) return BUSY;
    throw error;
  }
};

/**
 * A claim file `<first port>-<owner id>` holds the owner's path, `probing` or `held`, and
 * the owner's incarnation. Its name says whose it is. One that is there but cannot be read
 * yet has no known path, so another worktree's counts as a live rival.
 */
const readClaim = (folder, name) => {
  const match = CLAIM_NAME.exec(name);
  const text = match ? readText(join(folder, name)) : null;
  const claim = match ? { name, base: Number(match[1]), ownerId: match[2] } : null;
  if (text === BUSY) return [{ ...claim, owner: null, isHeld: false, incarnation: null }];
  if (!text) return [];
  const [owner, state, incarnation] = text.split('\n');
  return owner ? [{ ...claim, owner, isHeld: state === HELD, incarnation: incarnation || null }] : [];
};

const readClaims = (folder) => readdirSync(folder).flatMap((name) => readClaim(folder, name));

const removeClaim = (folder, name) => rmSync(join(folder, name), { force: true });

// Written whole, then renamed into place, so a reader never sees a half-written claim.
const writeClaim = ({ root, folder, incarnation }, base, state) => {
  const temporary = join(folder, `.tmp-${randomBytes(8).toString('hex')}`);
  const name = `${base}-${ownerId(root)}`;
  writeFileSync(temporary, `${root}\n${state}\n${incarnation}\n`);
  renameSync(temporary, join(folder, name));
  return name;
};

/** Other worktrees' live claims on a block. Claims whose worktree is gone are removed. */
const rivalClaims = ({ root, common, folder }, base) => {
  const others = readClaims(folder).filter((claim) => claim.base === base && claim.ownerId !== ownerId(root));
  const liveness = others.map((claim) => ({ claim, isLive: claim.owner === null || isLiveOwner(claim.owner, common) }));
  liveness.filter(({ isLive }) => !isLive).forEach(({ claim }) => removeClaim(folder, claim.name));
  return liveness.filter(({ isLive }) => isLive).map(({ claim }) => claim);
};

const answersOn = (host, port) => new Promise((resolvePromise) => {
  const socket = connect({ host, port });
  const finish = (isAnswering) => {
    socket.destroy();
    resolvePromise(isAnswering);
  };
  socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(true)); // a port that hangs is not safe to take
  socket.once('connect', () => finish(true));
  socket.once('error', () => finish(false));
});

const canBind = (port) => new Promise((resolvePromise) => {
  const server = createServer();
  server.once('error', () => resolvePromise(false));
  server.listen({ port, exclusive: true }, () => server.close(() => resolvePromise(true)));
});

// Probes before binding: a probe must never reach our own test listener. Binding
// every interface misses a loopback-only listener on some systems; the probes do not.
const isPortFree = async (port) => {
  const answers = await Promise.all([answersOn('127.0.0.1', port), answersOn('::1', port)]);
  if (answers.some(Boolean)) return false;
  return canBind(port);
};

const isBlockFree = async (base) => (
  await Promise.all(Array.from({ length: BLOCK_SIZE }, (_, index) => isPortFree(base + index)))
).every(Boolean);

/**
 * Lock-free between worktrees: write a `probing` claim, then look. A claimant
 * that sees a rival backs off, so two claims on one block never both stand.
 * Two that back off at once retry after a random pause, which breaks the tie.
 * The claim turns `held` only once every port has been probed free.
 */
const tryBlock = async (location, base) => {
  const { folder } = location;
  for (let attempt = 0; attempt < CONTENDED_ATTEMPTS; attempt += 1) {
    if (rivalClaims(location, base).length > 0) return false;
    const name = writeClaim(location, base, PROBING);
    if (rivalClaims(location, base).length === 0) {
      if (await isBlockFree(base)) {
        writeClaim(location, base, HELD);
        return true;
      }
      removeClaim(folder, name);
      return false;
    }
    removeClaim(folder, name);
    await sleep(1 + Math.random() * MAX_BACKOFF_MS);
  }
  return false;
};

// Starts at a block picked by the worktree's path, so the first choice is stable, then walks on.
const candidateOrder = (bases, root) => {
  const start = Number.parseInt(ownerId(root).slice(0, 8), 16) % bases.length;
  return bases.map((_, index) => bases[(start + index) % bases.length]);
};

const isCurrent = (claim, incarnation) => claim.isHeld && claim.incarnation === incarnation;

/**
 * The worktree's own block in this range: the one it holds, or else one it can
 * check. A `probing` claim was left by a run that died part-way, and a claim of
 * an earlier incarnation by a worktree since removed, so either counts only as
 * tryBlock would have let it: no live rival on the block, every port probed free.
 */
const keptBlock = async (location, ownInRange) => {
  const { folder, incarnation } = location;
  const current = ownInRange.find((claim) => isCurrent(claim, incarnation));
  if (current) return current.base;
  const heldFirst = [...ownInRange].sort((left, right) => Number(right.isHeld) - Number(left.isHeld));
  for (const claim of heldFirst) {
    if (rivalClaims(location, claim.base).length === 0 && await isBlockFree(claim.base)) {
      writeClaim(location, claim.base, HELD);
      return claim.base;
    }
    removeClaim(folder, claim.name);
  }
  return null;
};

const newBlock = async (location, range) => {
  for (const base of candidateOrder(range.bases, location.root)) {
    if (await tryBlock(location, base)) return base;
  }
  throw new ExitError(EXIT.FAILED, `no free block of ${BLOCK_SIZE} ports in ${range.text}: other worktrees`
    + ' hold them or other programs use them. Set WORKTREE_PORT_RANGE to a wider range.');
};

// Older claims of this worktree are released only once a block is in hand, so a
// failed run leaves the worktree holding what it held.
const claimBlock = async (place, range) => {
  const location = { ...place, incarnation: await incarnationOf(place.gitDir) };
  const { root, folder } = location;
  const own = readClaims(folder).filter((claim) => claim.ownerId === ownerId(root));
  const ownInRange = own.filter((claim) => range.bases.includes(claim.base));
  const base = (await keptBlock(location, ownInRange)) ?? (await newBlock(location, range));
  own.filter((claim) => claim.base !== base).forEach((claim) => removeClaim(folder, claim.name));
  return base;
};

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM'; // running, as another user
  }
};

/**
 * Left by a run that died holding it: its process is gone, or it is older than
 * any run holds a lock (a reused pid), or it names this very process (a reused
 * pid again: this run has not taken it). A lock with no pid yet is one being
 * written, unless it has stayed that way too long to be anything but a crash.
 */
const isAbandonedLock = (lock) => {
  try {
    const age = Date.now() - statSync(lock).mtimeMs;
    const pid = Number.parseInt(readFileSync(lock, 'utf8'), 10);
    if (age > ABANDONED_LOCK_MS) return true;
    if (!(pid > 0)) return age > UNWRITTEN_LOCK_MS;
    return pid === process.pid || !isRunning(pid);
  } catch (error) {
    if (isGone(error)) return false; // released, or busy, while we looked
    throw error;
  }
};

// Moved aside, not deleted: only one run can move a given file, and a run that
// moved a lock another run had just taken puts it back.
const breakLock = (lock) => {
  const moved = `${lock}.${randomBytes(6).toString('hex')}`;
  try {
    renameSync(lock, moved);
  } catch (error) {
    if (isGone(error)) return;
    throw error;
  }
  if (!isAbandonedLock(moved)) {
    try {
      linkSync(moved, lock);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  rmSync(moved, { force: true });
};

// The lock holds this run's pid and a token of its own.
const tryLock = (lock, token) => {
  try {
    writeFileSync(lock, `${process.pid}\n${token}\n`, { flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST' || isWindowsBusy(error)) return false;
    throw error;
  }
};

// Removes the lock only while it is still this run's: a run suspended past the age limit
// may find its lock broken and taken by another run, which it must not remove.
const releaseLock = (lock, token) => {
  try {
    if (readFileSync(lock, 'utf8').split('\n')[1] === token) rmSync(lock, { force: true });
  } catch (error) {
    if (!isGone(error)) throw error;
  }
};

const releaseOnSignals = (lock, token) => RELEASE_SIGNALS.map((signal) => {
  const release = () => {
    releaseLock(lock, token);
    process.exit(128 + constants.signals[signal]);
  };
  process.once(signal, release);
  return () => process.removeListener(signal, release);
});

/**
 * Runs for one worktree take turns; other worktrees never wait on it. Two runs
 * at once would probe the same ports together, each could take the other's
 * test listener for a busy port, and drop the claim the other had printed. A
 * run that waited finds the claim the first one made and prints it.
 */
const withWorktreeLock = async ({ root, folder }, action) => {
  mkdirSync(folder, { recursive: true });
  const lock = join(folder, `${ownerId(root)}.lock`);
  const token = randomBytes(8).toString('hex');
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (!tryLock(lock, token)) {
    if (isAbandonedLock(lock)) {
      breakLock(lock);
    } else if (Date.now() > deadline) {
      throw new ExitError(EXIT.FAILED, `another run for this worktree still holds ${lock}; if none is running, delete that file`);
    } else {
      await sleep(LOCK_POLL_MS);
    }
  }
  const unsubscribe = releaseOnSignals(lock, token);
  try {
    return await action();
  } finally {
    // A signal that came during the action is read on the loop's next turn: when the action
    // resumed from I/O, that is after the first immediate, so wait two before the handler goes.
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    unsubscribe.forEach((remove) => remove());
    releaseLock(lock, token);
  }
};

const main = async (args) => {
  const options = parseArguments(args);
  if (options.isHelp) {
    process.stdout.write(USAGE);
    return;
  }
  const range = parseRange(process.env.WORKTREE_PORT_RANGE || DEFAULT_RANGE);
  const location = locate(options.start);
  const base = await withWorktreeLock(location, () => claimBlock(location, range));
  process.stdout.write(`WORKTREE_PORT=${base}\nWORKTREE_PORT_COUNT=${BLOCK_SIZE}\n`);
};

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`worktree-ports: ${error.message}\n`);
  process.exitCode = error instanceof ExitError ? error.exitCode : EXIT.FAILED;
});
