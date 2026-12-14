import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { constants, existsSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';

const BLOCK_ID = 'matanelgordon-skills:get-the-job-done';
const END_MARKER = `<!-- ${BLOCK_ID}:end -->`;
const START_TOKEN = `${BLOCK_ID}:start`;
const END_TOKEN = `${BLOCK_ID}:end`;

const normalizeEol = (text) => text.replaceAll('\r\n', '\n');
const hash = (text) => createHash('sha256').update(normalizeEol(text)).digest('hex');
const canonicalBody = (text) => `${normalizeEol(text).trimEnd()}\n`;
const count = (text, token) => text.split(token).length - 1;
const detectEol = (text) => text.includes('\r\n') ? '\r\n' : '\n';
const withEol = (text, eol) => normalizeEol(text).replaceAll('\n', eol);

const backupStamp = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');

async function nextBackupPath(dest, now) {
  const base = `${dest}.backup-${backupStamp(now)}`;
  let candidate = base;
  let suffix = 2;
  while (existsSync(candidate)) candidate = `${base}-${suffix++}`;
  return candidate;
}

async function readRegularFile(path) {
  let stat;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'missing', text: '' };
    throw error;
  }
  if (stat.isSymbolicLink()) return { state: 'foreign-link', text: null, stat };
  if (!stat.isFile()) return { state: 'foreign-path', text: null, stat };
  if (stat.nlink > 1) return { state: 'foreign-hardlink', text: null, stat };
  return { state: 'file', text: await readFile(path, 'utf8'), stat };
}

const sameSnapshot = (left, right) => {
  if (left.state !== right.state) return false;
  if (left.state === 'missing') return true;
  return left.state === 'file'
    && left.text === right.text
    && left.stat.dev === right.stat.dev
    && left.stat.ino === right.stat.ino
    && left.stat.mode === right.stat.mode
    && left.stat.nlink === right.stat.nlink;
};

function parseBlock(text) {
  const starts = count(text, START_TOKEN);
  const ends = count(text, END_TOKEN);
  if (starts === 0 && ends === 0) return { state: 'absent' };
  if (starts !== 1 || ends !== 1) return { state: 'malformed-block' };

  const begin = new RegExp(`<!-- ${BLOCK_ID}:start sha256=([a-f0-9]{64}) pad=([0-2]) -->(\\r?\\n)`);
  const match = begin.exec(text);
  if (!match) return { state: 'malformed-block' };
  const start = match.index;
  const bodyStart = start + match[0].length;
  const end = text.indexOf(END_MARKER, bodyStart);
  if (end < bodyStart) return { state: 'malformed-block' };
  const blockEnd = end + END_MARKER.length;
  const eol = match[3];
  if (blockEnd < text.length && !text.startsWith(eol, blockEnd)) {
    return { state: 'malformed-block' };
  }

  const pad = Number(match[2]);
  const paddingLength = pad * eol.length;
  if (start < paddingLength || text.slice(start - paddingLength, start) !== eol.repeat(pad)) {
    return { state: 'malformed-block' };
  }
  const body = text.slice(bodyStart, end);
  const normalizedBody = normalizeEol(body);
  return {
    state: hash(normalizedBody) === match[1] ? 'owned' : 'edited-block',
    markerHash: match[1],
    body,
    normalizedBody,
    pad,
    paddingLength,
    eol,
    start,
    bodyStart,
    end,
    blockEnd,
  };
}

const renderBlock = (body, pad, eol) => {
  const digest = hash(body);
  return `${eol.repeat(pad)}<!-- ${BLOCK_ID}:start sha256=${digest} pad=${pad} -->${eol}${withEol(body, eol)}${END_MARKER}`;
};

const paddingFor = (text, eol) => {
  if (!text || text.endsWith(eol.repeat(2))) return 0;
  return text.endsWith(eol) ? 1 : 2;
};

const pathLexicallyExists = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
};

/** Resolve agent-owned configuration roots without assuming HOME-local defaults. */
export function agentHomes(home, env = {}) {
  return {
    claude: env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
    codex: env.CODEX_HOME || join(home, '.codex'),
    copilot: env.COPILOT_HOME || join(home, '.copilot'),
    tabnine: join(home, '.tabnine'),
  };
}

/** Native persistent-instruction locations for agents with a documented surface. */
export function harnessTargets(home, root, env = {}) {
  const homes = agentHomes(home, env);
  const shared = join(root, 'harnesses', 'get-the-job-done.md');
  const codexBase = join(homes.codex, 'AGENTS.md');
  const codexOverride = join(homes.codex, 'AGENTS.override.md');
  const codexDest = pathLexicallyExists(codexOverride) ? codexOverride : codexBase;
  const copilotDest = join(homes.copilot, 'copilot-instructions.md');
  return [
    {
      platform: 'claude',
      label: 'Claude Code completion harness',
      strategy: 'file',
      source: shared,
      dest: join(homes.claude, 'rules', 'get-the-job-done.md'),
    },
    {
      platform: 'codex',
      label: 'OpenAI Codex completion harness',
      strategy: 'managed-block',
      source: shared,
      dest: codexDest,
      managedDests: [codexDest, codexDest === codexBase ? codexOverride : codexBase],
    },
    {
      platform: 'copilot',
      label: 'GitHub Copilot completion harness',
      strategy: 'managed-block',
      source: shared,
      dest: copilotDest,
      managedDests: [copilotDest],
    },
    {
      platform: 'tabnine',
      label: 'Tabnine completion harness',
      strategy: 'file',
      source: shared,
      dest: join(homes.tabnine, 'guidelines', 'get-the-job-done.md'),
    },
  ];
}

export async function classifyManagedBlock({ source, dest }) {
  const [sourceText, destination] = await Promise.all([
    readFile(source, 'utf8'),
    readRegularFile(dest),
  ]);
  if (destination.state === 'missing') return { state: 'absent' };
  if (destination.state !== 'file') return { state: destination.state };
  const parsed = parseBlock(destination.text);
  if (parsed.state !== 'owned') return { ...parsed, text: destination.text };
  const expected = canonicalBody(sourceText);
  return {
    ...parsed,
    state: parsed.normalizedBody === expected ? 'owned-block' : 'stale-owned-block',
    text: destination.text,
  };
}

async function conflictDecision(onConflict, details) {
  return typeof onConflict === 'function' ? onConflict(details) : onConflict;
}

/**
 * Replace one regular file without exposing a partially written destination.
 * Every rewrite of a pre-existing personal-instructions file gets a backup.
 */
async function replaceRegularFile({ dest, snapshot, text, now, backupExisting = true }) {
  await mkdir(dirname(dest), { recursive: true });
  let backup;
  if (snapshot.state === 'file' && backupExisting) {
    backup = await nextBackupPath(dest, now);
    await copyFile(dest, backup, constants.COPYFILE_EXCL);
    await chmod(backup, snapshot.stat.mode & 0o7777);
  }

  let temp;
  if (text !== null) {
    temp = join(dirname(dest), `.${randomUUID()}.matanelgordon-skills.tmp`);
    await writeFile(temp, text, {
      encoding: 'utf8',
      flag: 'wx',
      mode: snapshot.state === 'file' ? snapshot.stat.mode & 0o7777 : 0o666,
    });
    if (snapshot.state === 'file') await chmod(temp, snapshot.stat.mode & 0o7777);
  }

  try {
    const current = await readRegularFile(dest);
    if (!sameSnapshot(snapshot, current)) {
      return { status: 'conflict', previousState: 'concurrent-edit', ...(backup ? { backup } : {}) };
    }

    if (snapshot.state === 'missing') {
      await link(temp, dest);
      return { status: 'written' };
    }
    if (text === null) {
      await rm(dest, { force: false });
      return { status: 'written', backup };
    }
    await rename(temp, dest);
    temp = null;
    return { status: 'written', backup };
  } catch (error) {
    if (snapshot.state === 'missing' && error?.code === 'EEXIST') {
      return { status: 'conflict', previousState: 'concurrent-edit' };
    }
    throw error;
  } finally {
    if (temp) await rm(temp, { force: true });
  }
}

/** Add or update only this repository's hash-owned persistent-instruction block. */
export async function installManagedBlock({
  source,
  dest,
  onConflict = 'skip',
  now = new Date(),
}) {
  const sourceText = await readFile(source, 'utf8');
  const body = canonicalBody(sourceText);
  const destination = await readRegularFile(dest);
  if (!['missing', 'file'].includes(destination.state)) {
    return { status: 'conflict', previousState: destination.state };
  }

  const original = destination.text;
  const parsed = parseBlock(original);
  if (parsed.state === 'malformed-block') {
    return { status: 'conflict', previousState: parsed.state };
  }
  if (parsed.state === 'edited-block') {
    const decision = await conflictDecision(onConflict, { ...parsed, source, dest, kind: 'managed-block' });
    if (decision !== 'backup') return { status: 'conflict', previousState: parsed.state };
  }

  let next;
  let status;
  let previousState;
  if (['owned', 'edited-block'].includes(parsed.state)) {
    if (parsed.state === 'owned' && parsed.normalizedBody === body) {
      return { status: 'unchanged', previousState: 'owned-block' };
    }
    const replacement = renderBlock(body, parsed.pad, parsed.eol);
    next = `${original.slice(0, parsed.start - parsed.paddingLength)}${replacement}${original.slice(parsed.blockEnd)}`;
    status = 'updated';
    previousState = parsed.state === 'owned' ? 'stale-owned-block' : parsed.state;
  } else {
    const eol = detectEol(original);
    const pad = paddingFor(original, eol);
    next = `${original}${renderBlock(body, pad, eol)}`;
    status = 'installed';
    previousState = 'absent';
  }

  const written = await replaceRegularFile({ dest, snapshot: destination, text: next, now });
  if (written.status === 'conflict') return written;
  return { status, previousState, ...(written.backup ? { backup: written.backup } : {}) };
}

/** Remove only this repository's block, restoring the surrounding file bytes. */
export async function uninstallManagedBlock({
  source,
  dest,
  onConflict = 'skip',
  now = new Date(),
}) {
  const [sourceText, destination] = await Promise.all([
    readFile(source, 'utf8'),
    readRegularFile(dest),
  ]);
  if (destination.state === 'missing') return { status: 'absent' };
  if (destination.state !== 'file') return { status: 'conflict', previousState: destination.state };

  const parsed = parseBlock(destination.text);
  if (parsed.state === 'absent') return { status: 'absent' };
  if (parsed.state === 'malformed-block') return { status: 'conflict', previousState: parsed.state };
  const expected = canonicalBody(sourceText);
  const previousState = parsed.state === 'owned'
    ? (parsed.normalizedBody === expected ? 'owned-block' : 'stale-owned-block')
    : parsed.state;
  if (parsed.state === 'edited-block') {
    const decision = await conflictDecision(onConflict, {
      ...parsed,
      text: destination.text,
      source,
      dest,
      kind: 'managed-block',
    });
    if (decision !== 'backup') return { status: 'conflict', previousState };
  }

  const remaining = `${destination.text.slice(0, parsed.start - parsed.paddingLength)}${destination.text.slice(parsed.blockEnd)}`;
  const written = await replaceRegularFile({
    dest,
    snapshot: destination,
    text: remaining === '' ? null : remaining,
    now,
    backupExisting: remaining !== '' || parsed.state === 'edited-block',
  });
  if (written.status === 'conflict') return written;
  return { status: 'removed', previousState, backup: written.backup };
}
