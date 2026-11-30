#!/usr/bin/env node
/**
 * Stage skills with their eval sets, for the external evaluators.
 *
 * A skill's eval set lives in evals/<name>/ at the repository root, so an installed skill
 * carries none. SkillEvaluator and agent-skills-eval expect it inside the skill, at
 * <skill>/evals/, with every `files` path written from the skill folder. This rebuilds that
 * layout under .tmp/eval/ (git-ignored):
 *
 *   .tmp/eval/skills/<name>/          skills/<name>/ plus evals/<name>/ copied in as evals/
 *   .tmp/eval/agents/<name>.md        agents/<name>.md beside evals/agents/<name>.evals.json
 *
 * It copies, never links, and a link at the source is copied as what it points at: Windows
 * needs junctions for folder links, and the evaluators copy a skill into a container where a
 * link would point at nothing. Everything is built in a partial folder first and moved into
 * place only once every copy has succeeded, with what it replaces moved aside rather than
 * deleted, so a failure leaves .tmp/eval/ as it was. One stage runs at a time on a machine
 * (.tmp/eval.lock holds the process id, so it does not reach across containers that share the
 * folder). Each staged skill is replaced whole, so nothing deleted at the source lingers. With
 * no names, .tmp/eval/skills/ and .tmp/eval/agents/ are replaced with every skill and agent.
 * Agents are staged in the old agents/ layout for any tool that reads it; neither external
 * evaluator loads agents today.
 * A staged copy is disposable: send evaluator output somewhere else.
 *
 *   node install/stage-evals.mjs [--root DIR] [name ...]
 */
import { lstatSync } from 'node:fs';
import { copyFile, cp, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntryPoint } from './entry-point.mjs';
import { AGENT_EVALS_FOLDER } from './normalize-evals.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const STAGE_PATH = ['.tmp', 'eval'];
const EXIT_PROBLEMS = 1;
const EXIT_USAGE = 2;

export class StageUsageError extends Error {}

const kindAt = (path) => {
  try {
    const stats = lstatSync(path);
    return stats.isDirectory() ? 'dir' : stats.isFile() ? 'file' : 'other';
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return 'missing';
    throw error;
  }
};

async function namesIn(folder, pick) {
  if (kindAt(folder) !== 'dir') return [];
  return (await readdir(folder, { withFileTypes: true })).map(pick).filter(Boolean).sort();
}

/** Skill folders (with a SKILL.md) and agent names (from agents/<name>.md) in the repository. */
async function repositoryUnits(root) {
  const skills = await namesIn(join(root, 'skills'), (entry) => (
    entry.isDirectory() && kindAt(join(root, 'skills', entry.name, 'SKILL.md')) === 'file' ? entry.name : null
  ));
  const agents = await namesIn(join(root, 'agents'), (entry) => (
    entry.isFile() && entry.name.endsWith('.md') ? entry.name.slice(0, -'.md'.length) : null
  ));
  return { skills, agents };
}

/** Which skills and agents `names` asks for; no names means all of them. Throws on a name that is neither. */
function select(units, names) {
  if (names.length === 0) return units;
  const unknown = names.filter((name) => !units.skills.includes(name) && !units.agents.includes(name));
  if (unknown.length > 0) {
    throw new StageUsageError(`not a skill or agent in this repository: ${unknown.join(', ')}`);
  }
  return {
    skills: units.skills.filter((name) => names.includes(name)),
    agents: units.agents.filter((name) => names.includes(name)),
  };
}

function problemsWith(root, { skills, agents }) {
  const problems = [];
  for (const name of skills) {
    if (kindAt(join(root, 'evals', name)) !== 'dir') {
      problems.push(`${name}: evals/${name}/ is missing or not a real folder, so there is no eval set to stage`);
    }
    if (kindAt(join(root, 'skills', name, 'evals')) !== 'missing') {
      problems.push(`${name}: skills/${name}/evals exists; eval sets live in evals/${name}/ (move it there, or delete it if it only holds leftovers)`);
    }
  }
  if (agents.length > 0 && kindAt(join(root, 'evals', AGENT_EVALS_FOLDER)) !== 'dir') {
    return [...problems, `evals/${AGENT_EVALS_FOLDER}/ is missing or not a real folder, so there are no agent eval sets to stage`];
  }
  for (const name of agents) {
    if (kindAt(join(root, 'evals', AGENT_EVALS_FOLDER, `${name}.evals.json`)) !== 'file') {
      problems.push(`${name}: evals/${AGENT_EVALS_FOLDER}/${name}.evals.json is missing`);
    }
  }
  return problems;
}

// dereference: a link is copied as the file or folder it points at, never as a link.
const COPY_OPTIONS = Object.freeze({ recursive: true, errorOnExist: true, force: false, dereference: true });
const agentFiles = (name) => [`${name}.md`, `${name}.evals.json`];

/** Copy every selected unit into `buildRoot`, laid out as .tmp/eval/ will be. Throws on the first failed copy. */
async function build(root, buildRoot, { skills, agents }) {
  for (const name of skills) {
    const destination = join(buildRoot, 'skills', name);
    await cp(join(root, 'skills', name), destination, COPY_OPTIONS);
    await cp(join(root, 'evals', name), join(destination, 'evals'), COPY_OPTIONS);
  }
  if (agents.length > 0) await mkdir(join(buildRoot, 'agents'), { recursive: true });
  for (const name of agents) {
    const [definition, evalSet] = agentFiles(name);
    await copyFile(join(root, 'agents', definition), join(buildRoot, 'agents', definition));
    await copyFile(join(root, 'evals', AGENT_EVALS_FOLDER, evalSet), join(buildRoot, 'agents', evalSet));
  }
}

/** Rename `from` to `to` for every pair, in order; on a failure, undo the ones done and rethrow. */
async function renameAll(pairs) {
  const done = [];
  try {
    for (const [from, to] of pairs) {
      await rename(from, to);
      done.push([from, to]);
    }
  } catch (error) {
    for (const [from, to] of done.reverse()) {
      await rename(to, from).catch(() => { error.rollbackFailed = true; });
    }
    throw error;
  }
}

/**
 * Move what `build` made into .tmp/eval/. Each unit it replaces (everything, when `everything`) is
 * first moved aside into the build folder, not deleted, so a failure part way puts it back.
 */
async function moveIntoPlace(buildRoot, stageRoot, { skills, agents }, everything) {
  const aside = join(buildRoot, '.replaced');
  await mkdir(join(aside, 'skills'), { recursive: true });
  await mkdir(join(aside, 'agents'), { recursive: true });
  await mkdir(stageRoot, { recursive: true });
  const swap = (newPath, stagedPath, asidePath) => [
    ...(kindAt(stagedPath) === 'missing' ? [] : [[stagedPath, asidePath]]),
    ...(kindAt(newPath) === 'missing' ? [] : [[newPath, stagedPath]]),
  ];
  const pairs = [];
  if (everything) {
    for (const folder of ['skills', 'agents']) {
      pairs.push(...swap(join(buildRoot, folder), join(stageRoot, folder), join(aside, folder, folder)));
    }
  } else {
    if (skills.length > 0) await mkdir(join(stageRoot, 'skills'), { recursive: true });
    if (agents.length > 0) await mkdir(join(stageRoot, 'agents'), { recursive: true });
    for (const name of skills) {
      pairs.push(...swap(join(buildRoot, 'skills', name), join(stageRoot, 'skills', name), join(aside, 'skills', name)));
    }
    for (const file of agents.flatMap(agentFiles)) {
      pairs.push(...swap(join(buildRoot, 'agents', file), join(stageRoot, 'agents', file), join(aside, 'agents', file)));
    }
  }
  await renameAll(pairs);
}

// This process counts as alive: a lock holding its id is a stage it is running now.
const isAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

const LOCK_ATTEMPTS = 3;

/**
 * Take .tmp/eval.lock, holding this process's id. A lock whose process is gone is taken over; an
 * empty one is being written by a stage that is starting, so it counts as held. Returns false
 * while another stage is running.
 */
async function takeLock(lockPath) {
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    try {
      const handle = await open(lockPath, 'wx');
      try {
        await handle.writeFile(String(process.pid));
      } catch (error) {
        await rm(lockPath, { force: true }); // an empty lock would count as held forever
        throw error;
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    let holder;
    try {
      holder = (await readFile(lockPath, 'utf8')).trim();
    } catch (error) {
      if (error.code === 'ENOENT') continue; // released in between: try again
      throw error;
    }
    if (holder === '' || isAlive(Number(holder))) return false;
    await rm(lockPath, { force: true });
  }
  return false;
}

/** Partial folders left by a run that was interrupted: those whose process is gone. */
async function removeLeftovers(tmpRoot) {
  const prefix = `${STAGE_PATH[STAGE_PATH.length - 1]}.partial-`;
  for (const entry of await readdir(tmpRoot)) {
    if (!entry.startsWith(prefix) || isAlive(Number(entry.slice(prefix.length)))) continue;
    await rm(join(tmpRoot, entry), { recursive: true, force: true });
  }
}

/** The staging folders must each be a real folder or absent; anything else is never built over. */
function stagingProblems(absoluteRoot, stageRoot) {
  const places = [join(absoluteRoot, STAGE_PATH[0]), stageRoot, join(stageRoot, 'skills'), join(stageRoot, 'agents')];
  return places
    .filter((place) => !['dir', 'missing'].includes(kindAt(place)))
    .map((place) => `${relative(absoluteRoot, place)} is not a folder; remove it and stage again`);
}

const failureMessage = (absoluteRoot, error, buildRoot) => {
  const where = error.path ? ` at ${relative(absoluteRoot, error.path)}` : '';
  const outcome = error.rollbackFailed
    ? `${STAGE_PATH.join('/')}/ may be incomplete, and what it replaced is kept in ${relative(absoluteRoot, buildRoot)}; copy out anything you need from it, then stage again`
    : `${STAGE_PATH.join('/')}/ was left as it was`;
  return `could not stage (${error.code ?? error.message}${where}); ${outcome}`;
};

/**
 * Stage the named skills and agents (all of them when `names` is empty) under <root>/.tmp/eval.
 * Returns { staged: [{ kind, name, path }], problems }. Every requested unit is checked, then
 * copied into a partial folder, and only then moved into place, with whatever it replaces moved
 * aside first: a problem or a failure at any step leaves .tmp/eval/ as it was. One stage runs at a
 * time (.tmp/eval.lock). Throws StageUsageError for a root with no skills/ or an unknown name.
 */
export async function stageEvals({ root = DEFAULT_ROOT, names = [] } = {}) {
  const absoluteRoot = resolve(root);
  if (kindAt(join(absoluteRoot, 'skills')) !== 'dir') throw new StageUsageError(`no skills/ folder under ${absoluteRoot}`);
  const selected = select(await repositoryUnits(absoluteRoot), names);
  const stageRoot = join(absoluteRoot, ...STAGE_PATH);
  const problems = [...problemsWith(absoluteRoot, selected), ...stagingProblems(absoluteRoot, stageRoot)];
  if (problems.length > 0) return { staged: [], problems };

  const tmpRoot = join(absoluteRoot, STAGE_PATH[0]);
  const lockPath = `${stageRoot}.lock`;
  await mkdir(tmpRoot, { recursive: true });
  if (!(await takeLock(lockPath))) {
    return { staged: [], problems: [`another eval:stage is running (${relative(absoluteRoot, lockPath)}); wait for it, or delete the lock if no stage is running`] };
  }
  const buildRoot = `${stageRoot}.partial-${process.pid}`;
  let keepBuild = false;
  try {
    await removeLeftovers(tmpRoot);
    await build(absoluteRoot, buildRoot, selected);
    await moveIntoPlace(buildRoot, stageRoot, selected, names.length === 0);
  } catch (error) {
    keepBuild = Boolean(error.rollbackFailed);
    return { staged: [], problems: [failureMessage(absoluteRoot, error, buildRoot)] };
  } finally {
    if (!keepBuild) await rm(buildRoot, { recursive: true, force: true }).catch(() => {});
    await rm(lockPath, { force: true });
  }
  return {
    staged: [
      ...selected.skills.map((name) => ({ kind: 'skill', name, path: join(stageRoot, 'skills', name) })),
      ...selected.agents.map((name) => ({ kind: 'agent', name, path: join(stageRoot, 'agents') })),
    ],
    problems: [],
  };
}

export function parseArgs(args) {
  const options = { root: DEFAULT_ROOT, names: [] };
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (token === '--root') {
      if (index + 1 >= args.length) throw new StageUsageError('--root requires a folder');
      options.root = args[++index];
    } else if (token.startsWith('-')) {
      throw new StageUsageError(`unknown flag '${token}'`);
    } else {
      options.names.push(token);
    }
  }
  return options;
}

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function report(root, staged) {
  const shown = (path) => relative(process.cwd(), path) || '.';
  const skills = staged.filter((unit) => unit.kind === 'skill');
  const agents = staged.filter((unit) => unit.kind === 'agent');
  const stageRoot = join(resolve(root), ...STAGE_PATH);
  console.log(`staged ${count(skills.length, 'skill')} and ${count(agents.length, 'agent')} in ${shown(stageRoot)}`);
  if (skills.length > 0) {
    const skillsRoot = shown(join(stageRoot, 'skills'));
    console.log(`  skills: ${skills.map((unit) => unit.name).join(', ')}`);
    console.log(`  SkillEvaluator:    skillevaluator tier3 evaluate ${join(skillsRoot, skills[0].name)} ...`);
    console.log(`  agent-skills-eval: npx agent-skills-eval ${skillsRoot} --include ${skills[0].name} ...`);
  }
  if (agents.length > 0) console.log(`  agents: ${agents.map((unit) => unit.name).join(', ')} in ${shown(join(stageRoot, 'agents'))}`);
}

async function main() {
  let options;
  let result;
  try {
    options = parseArgs(process.argv.slice(2));
    result = await stageEvals(options);
  } catch (error) {
    if (!(error instanceof StageUsageError)) throw error;
    console.error(error.message);
    console.error('Usage: node install/stage-evals.mjs [--root DIR] [skill-or-agent ...]   (npm run eval:stage -- [name ...])');
    process.exitCode = EXIT_USAGE;
    return;
  }
  if (result.problems.length > 0) {
    for (const problem of result.problems) console.error(`  ✖ ${problem}`);
    console.error('Nothing was staged.');
    process.exitCode = EXIT_PROBLEMS;
    return;
  }
  report(options.root, result.staged);
}

const invokedDirectly = isEntryPoint(import.meta.url);
if (invokedDirectly) await main();
