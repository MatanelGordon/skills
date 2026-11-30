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
 * It copies, never links: Windows needs junctions for folder links, and the evaluators copy a
 * skill into a container where a link would point at nothing. Each staged skill is replaced
 * whole, so nothing deleted at the source lingers. With no names, .tmp/eval/ is rebuilt from
 * scratch with every skill and agent.
 *
 *   node install/stage-evals.mjs [--root DIR] [name ...]
 */
import { lstatSync } from 'node:fs';
import { copyFile, cp, mkdir, readdir, rm } from 'node:fs/promises';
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
      problems.push(`${name}: evals/${name}/ is missing, so there is no eval set to stage`);
    }
    if (kindAt(join(root, 'skills', name, 'evals')) !== 'missing') {
      problems.push(`${name}: skills/${name}/evals exists; eval sets live in evals/${name}/ (move it there, or delete it if it only holds leftovers)`);
    }
  }
  for (const name of agents) {
    if (kindAt(join(root, 'evals', AGENT_EVALS_FOLDER, `${name}.evals.json`)) !== 'file') {
      problems.push(`${name}: evals/${AGENT_EVALS_FOLDER}/${name}.evals.json is missing`);
    }
  }
  return problems;
}

const COPY_OPTIONS = Object.freeze({ recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });

async function stageSkill(root, stageRoot, name) {
  const destination = join(stageRoot, 'skills', name);
  await rm(destination, { recursive: true, force: true });
  await cp(join(root, 'skills', name), destination, COPY_OPTIONS);
  await cp(join(root, 'evals', name), join(destination, 'evals'), COPY_OPTIONS);
  return { kind: 'skill', name, path: destination };
}

async function stageAgent(root, stageRoot, name) {
  const destination = join(stageRoot, 'agents');
  await mkdir(destination, { recursive: true });
  const sources = [
    [join(root, 'agents', `${name}.md`), join(destination, `${name}.md`)],
    [join(root, 'evals', AGENT_EVALS_FOLDER, `${name}.evals.json`), join(destination, `${name}.evals.json`)],
  ];
  for (const [source, target] of sources) {
    await rm(target, { force: true });
    await copyFile(source, target);
  }
  return { kind: 'agent', name, path: destination };
}

/**
 * Stage the named skills and agents (all of them when `names` is empty) under <root>/.tmp/eval.
 * Returns { staged: [{ kind, name, path }], problems }. Every requested unit is checked before
 * anything is written, so a problem leaves the staging folder as it was.
 */
export async function stageEvals({ root = DEFAULT_ROOT, names = [] } = {}) {
  const absoluteRoot = resolve(root);
  const selected = select(await repositoryUnits(absoluteRoot), names);
  const problems = problemsWith(absoluteRoot, selected);
  if (problems.length > 0) return { staged: [], problems };

  const stageRoot = join(absoluteRoot, ...STAGE_PATH);
  if (names.length === 0) {
    await rm(join(stageRoot, 'skills'), { recursive: true, force: true });
    await rm(join(stageRoot, 'agents'), { recursive: true, force: true });
  }
  const staged = [];
  for (const name of selected.skills) staged.push(await stageSkill(absoluteRoot, stageRoot, name));
  for (const name of selected.agents) staged.push(await stageAgent(absoluteRoot, stageRoot, name));
  return { staged, problems: [] };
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
