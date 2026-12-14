#!/usr/bin/env node
/** Repository validator: structure, executable syntax, eval schemas, and release docs. */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync, lstatSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkRetiredSkills } from './retired-skill-references.mjs';
import { isEntryPoint } from './entry-point.mjs';
import { AGENT_EVALS_FOLDER, checkRepositoryEvals } from './normalize-evals.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ALLOWED_KEYS = new Set(['name', 'description', 'license', 'allowed-tools', 'metadata', 'compatibility']);
// Every agent that has the skills installed reads them as one list. Claude Code
// fits 8,000 characters of it at a 200K context window, and Codex falls back to
// 8,000 when it does not know the window size. Both cut descriptions past that.
const DESCRIPTION_MAX_CHARS = 300;
const SKILL_LIST_MAX_CHARS = 8000;

const has = (cmd) => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0;
const HAVE = { bash: has('bash'), python3: has('python3') };

/** Fence balance with nesting: a longer fence opens inside a shorter one. */
function fencesBalanced(text) {
  const stack = [];
  for (const line of text.split('\n')) {
    const match = /^(`{3,})/.exec(line);
    if (!match) continue;
    const token = match[1];
    if (stack.length && token.length >= stack[stack.length - 1].length) stack.pop();
    else stack.push(token);
  }
  return stack.length === 0;
}

const idKeyCount = (text) => [...text.matchAll(/"id"\s*:/g)].length;
/** What is at `path` without following a link: null when nothing is, a dangling link included as something. */
const statsAt = (path) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
};
const occupied = (path) => statsAt(path) !== null;
const isFolder = (path) => statsAt(path)?.isDirectory() ?? false;
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const repositoryPath = (root, path) => relative(root, path).replaceAll('\\', '/');
const extractFrontmatter = (text) => (
  /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)?.[1]?.replace(/\r\n?/g, '\n')
);

/**
 * The description as one line, the way it is measured: a block scalar (`>`, `|`,
 * with or without chomping or a comment) or a plain value continued on indented
 * lines is joined with single spaces, and surrounding quotes are dropped.
 */
function readDescription(frontmatter) {
  const match = /^description:[ \t]*(.*)\n?((?:[ \t]+.*(?:\n|$)|[ \t]*\n)*)/m.exec(frontmatter);
  if (!match) return undefined;
  const head = match[1].trim();
  const continued = match[2].split('\n').map((line) => line.trim()).filter(Boolean);
  const isBlock = /^[>|][-+0-9]*(?:[ \t]+#.*)?$/.test(head);
  const text = (isBlock ? continued : [head, ...continued]).filter(Boolean).join(' ');
  const quoted = /^(["'])([\s\S]*)\1$/.exec(text);
  return (quoted ? quoted[2] : text) || undefined;
}

/** A skill's line in the list, in Codex's form: the longest, because it adds the file path. */
const skillListLine = (name, description) => `- ${name}: ${description} (file: r0/${name}/SKILL.md)\n`;

export async function validateRepository(root = DEFAULT_ROOT) {
  root = resolve(root);
  const skillsRoot = join(root, 'skills');
  const failures = [];
  const fail = (scope, message) => failures.push(`${scope}: ${message}`);

  if (!existsSync(skillsRoot)) {
    return { failures: ['repository: skills/ missing'], warnings: [], skills: [], agentCount: 0 };
  }

  const dirs = (await readdir(skillsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const names = new Set(dirs);

  const walk = async (skill, dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(skill, full);
        continue;
      }
      const ext = extname(entry.name);
      if (ext === '.md') {
        const text = await readFile(full, 'utf8');
        if (!fencesBalanced(text)) fail(skill, `${entry.name}: unbalanced code fences`);
        // eslint-disable-next-line no-control-regex
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
          fail(skill, `${entry.name}: literal control characters (write \\u001B, not ESC)`);
        }
      } else if (ext === '.sh' && HAVE.bash) {
        const result = spawnSync('bash', ['-n', full], { encoding: 'utf8' });
        if (result.status !== 0) fail(skill, `${entry.name}: bash -n → ${result.stderr.trim().split('\n')[0]}`);
      } else if (ext === '.mjs' || ext === '.js') {
        const result = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' });
        if (result.status !== 0) fail(repositoryPath(root, full), `node --check → ${result.stderr.trim().split('\n')[0]}`);
      } else if (ext === '.py' && HAVE.python3) {
        const result = spawnSync('python3', ['-m', 'py_compile', full], {
          encoding: 'utf8',
          env: { ...process.env, PYTHONPYCACHEPREFIX: join(root, '.pycache-validation') },
        });
        if (result.status !== 0) fail(skill, `${entry.name}: py_compile → ${result.stderr.trim().split('\n').pop()}`);
      }
    }
  };

  let skillListChars = 0;
  for (const dir of dirs) {
    const mdPath = join(skillsRoot, dir, 'SKILL.md');
    if (!existsSync(mdPath)) {
      fail(dir, 'SKILL.md missing');
      continue;
    }
    const text = await readFile(mdPath, 'utf8');
    const fm = extractFrontmatter(text);
    if (!fm) {
      fail(dir, 'no YAML frontmatter');
      continue;
    }
    const topKeys = [...fm.matchAll(/^([A-Za-z][\w-]*):/gm)].map((match) => match[1]);
    for (const key of topKeys) {
      if (!ALLOWED_KEYS.has(key)) fail(dir, `frontmatter key '${key}' — Claude Code rejects unknown keys`);
    }

    const name = /^name:\s*(.+)$/m.exec(fm)?.[1]?.trim();
    if (!name) fail(dir, 'missing name');
    else {
      if (name !== dir) fail(dir, `name '${name}' does not match directory`);
      if (!/^[a-z0-9-]+$/.test(name) || name.length > 64 || /^-|-$|--/.test(name)) {
        fail(dir, `name '${name}' breaks kebab-case rules`);
      }
    }

    const desc = readDescription(fm);
    if (!desc) fail(dir, 'missing description');
    else {
      skillListChars += skillListLine(dir, desc).length;
      if (desc.length > DESCRIPTION_MAX_CHARS) {
        fail(dir, `description ${desc.length} chars (max ${DESCRIPTION_MAX_CHARS}) — say when to use the skill first and cut the rest`);
      }
      if (/[<>]/.test(desc)) fail(dir, 'description contains angle brackets');
    }

    const depends = /^\s{2}depends:\s*(.+)$/m.exec(fm)?.[1] ?? '';
    for (const dependency of depends.split(',').map((value) => value.trim()).filter(Boolean)) {
      if (!names.has(dependency)) fail(dir, `depends on '${dependency}' which is not in this repo`);
    }
    const platform = /^\s{2}platform:\s*(.+)$/m.exec(fm)?.[1]?.trim();
    if (platform && !['darwin', 'linux', 'win32'].includes(platform)) fail(dir, `unknown platform '${platform}'`);

    await walk(dir, join(skillsRoot, dir));
    // Eval sets are repository code too: the same syntax checks as when they lived in the skill.
    const evalsDir = join(root, 'evals', dir);
    if (isFolder(evalsDir)) await walk(dir, evalsDir);
  }

  if (skillListChars > SKILL_LIST_MAX_CHARS) {
    fail('skills', `names, paths and descriptions total ${skillListChars} chars (max ${SKILL_LIST_MAX_CHARS}) — a longer skill list gets cut by the agent`);
  }

  // Eval sets live in evals/<skill>/ and evals/agents/, outside everything the installer and
  // the npm package deliver, and come back into a skill only in a staged copy (npm run eval:stage).
  for (const dir of dirs) {
    if (dir === AGENT_EVALS_FOLDER) fail(dir, `the name is reserved: evals/${AGENT_EVALS_FOLDER}/ holds the agents' eval sets`);
    if (occupied(join(skillsRoot, dir, 'evals'))) {
      fail(dir, `skills/${dir}/evals exists; eval sets live in evals/${dir}/ and are never installed (git mv skills/${dir}/evals evals/${dir}, or delete it if it only holds leftovers)`);
    }
    if (occupied(join(root, 'evals', dir)) && !isFolder(join(root, 'evals', dir))) {
      fail(dir, `evals/${dir} is not a folder; an eval set must be a real folder, not a file or a link`);
      continue;
    }
    const evalPath = join(root, 'evals', dir, 'evals.json');
    if (!existsSync(evalPath)) {
      fail(dir, `evals/${dir}/evals.json missing — every skill needs a verification suite`);
      continue;
    }
    let raw;
    let doc;
    try {
      raw = await readFile(evalPath, 'utf8');
      doc = JSON.parse(raw);
    } catch (error) {
      fail(dir, `evals.json: invalid JSON — ${error.message}`);
      continue;
    }
    if (doc.skill_name !== dir) fail(dir, `evals skill_name '${doc.skill_name}' does not match directory`);
    if (!Array.isArray(doc.evals) || doc.evals.length === 0) {
      fail(dir, 'evals array empty');
      continue;
    }
    if (idKeyCount(raw) !== doc.evals.length) fail(dir, 'evals.json: duplicate id key');
    const ids = new Set();
    for (const evaluation of doc.evals) {
      if (!evaluation.prompt?.trim()) fail(dir, `eval ${evaluation.id}: empty prompt`);
      if (!evaluation.expected_output?.trim()) fail(dir, `eval ${evaluation.id}: empty expected_output`);
      if (!Array.isArray(evaluation.expectations) || !evaluation.expectations.length) {
        fail(dir, `eval ${evaluation.id}: no expectations`);
      }
      if (ids.has(evaluation.id)) fail(dir, `duplicate eval id ${evaluation.id}`);
      ids.add(evaluation.id);
    }
  }

  const agentsRoot = join(root, 'agents');
  const agentEvalsRoot = join(root, 'evals', AGENT_EVALS_FOLDER);
  let agentCount = 0;
  if (existsSync(agentsRoot)) {
    for (const file of (await readdir(agentsRoot)).filter((name) => name.endsWith('.md'))) {
      agentCount++;
      const label = `agents/${file}`;
      const text = await readFile(join(agentsRoot, file), 'utf8');
      const fm = extractFrontmatter(text);
      if (!fm) {
        fail(label, 'no YAML frontmatter');
        continue;
      }
      const name = /^name:\s*(.+)$/m.exec(fm)?.[1]?.trim();
      if (name !== file.replace(/\.md$/, '')) fail(label, `name '${name}' does not match filename`);
      if (!/^description:/m.test(fm)) fail(label, 'missing description');
      if (!fencesBalanced(text)) fail(label, 'unbalanced code fences');
      const evalFile = file.replace(/\.md$/, '.evals.json');
      const evalPath = join(agentEvalsRoot, evalFile);
      if (!existsSync(evalPath)) {
        fail(label, `missing its eval set evals/${AGENT_EVALS_FOLDER}/${evalFile}`);
      } else {
        try {
          const raw = await readFile(evalPath, 'utf8');
          const doc = JSON.parse(raw);
          if (!Array.isArray(doc.evals) || !doc.evals.length) fail(label, 'agent evals empty');
          else if (idKeyCount(raw) !== doc.evals.length) fail(label, 'evals JSON has duplicate id key');
        } catch (error) {
          fail(label, `evals JSON invalid — ${error.message}`);
        }
      }
    }
    for (const file of (await readdir(agentsRoot)).filter((name) => name.endsWith('.evals.json'))) {
      fail(`agents/${file}`, `agent eval sets live in evals/${AGENT_EVALS_FOLDER}/ and are never shipped (git mv agents/${file} evals/${AGENT_EVALS_FOLDER}/)`);
    }
  }

  // An eval set whose skill or agent was removed or renamed is left behind in evals/.
  const evalsRoot = join(root, 'evals');
  if (isFolder(evalsRoot)) {
    for (const entry of await readdir(evalsRoot, { withFileTypes: true })) {
      if (entry.isFile() || entry.name === AGENT_EVALS_FOLDER || names.has(entry.name)) continue;
      fail(`evals/${entry.name}`, `no skill skills/${entry.name}/ for this eval set; move it with its skill or delete it`);
    }
  }
  if (occupied(agentEvalsRoot) && !isFolder(agentEvalsRoot)) {
    fail(`evals/${AGENT_EVALS_FOLDER}`, 'not a folder; the agents\' eval sets must be in a real folder, not a file or a link');
  }
  if (isFolder(agentEvalsRoot)) {
    for (const file of (await readdir(agentEvalsRoot)).filter((name) => name.endsWith('.evals.json')).sort()) {
      const agent = file.slice(0, -'.evals.json'.length);
      if (existsSync(join(agentsRoot, `${agent}.md`))) continue;
      fail(`evals/${AGENT_EVALS_FOLDER}/${file}`, `no agent agents/${agent}.md for this eval set; move it with its agent or delete it`);
    }
  }

  // The eval format standard (EVALS.md): errors stop an external runner from loading or
  // grading a file; warnings are shortfalls that do not.
  const evalFormat = await checkRepositoryEvals(root);
  for (const { scope, message } of evalFormat.errors) fail(scope, message);
  const warnings = evalFormat.warnings.map(({ scope, message }) => `${scope}: ${message}`);

  const readmePath = join(root, 'README.md');
  if (!existsSync(readmePath)) fail('README.md', 'missing');
  else {
    const readme = await readFile(readmePath, 'utf8');
    for (const dir of dirs) {
      const target = `skills/${dir}/SKILL.md`;
      const formattedName = new RegExp(`(?:\\*\\*|\\\`)${escapeRegex(dir)}(?:\\*\\*|\\\`)`);
      if (!readme.includes(target) && !formattedName.test(readme)) {
        fail('README.md', `missing registry entry for ${dir}`);
      }
    }
  }

  const packagePath = join(root, 'package.json');
  const changelogPath = join(root, 'CHANGELOG.md');
  if (!existsSync(packagePath)) fail('package.json', 'missing');
  if (!existsSync(changelogPath)) fail('CHANGELOG.md', 'missing');
  if (existsSync(packagePath) && existsSync(changelogPath)) {
    try {
      const pkg = JSON.parse(await readFile(packagePath, 'utf8'));
      const changelog = await readFile(changelogPath, 'utf8');
      const latest = /^##\s+(\d+\.\d+\.\d+)\b/m.exec(changelog)?.[1];
      if (latest !== pkg.version) {
        fail('CHANGELOG.md', `latest version '${latest ?? 'missing'}' does not match package.json ${pkg.version}`);
      }
      const lockPath = join(root, 'package-lock.json');
      if (existsSync(lockPath)) {
        const lock = JSON.parse(await readFile(lockPath, 'utf8'));
        if (lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version) {
          fail('package-lock.json', `version metadata does not match package.json ${pkg.version}`);
        }
      }
    } catch (error) {
      fail('release metadata', error.message);
    }
  }

  // A skill removed or renamed under skills/ must not still be named by a current file.
  const retired = await checkRetiredSkills(root, dirs);
  for (const { scope, message } of retired.problems) fail(scope, message);
  // Printed by the CLI only (`invokedDirectly` is set below, before any call), so a
  // run without git history says the check did not happen instead of passing quietly.
  if (retired.notice && invokedDirectly) console.error(`  ⚠ ${retired.notice}`);

  const installRoot = join(root, 'install');
  if (existsSync(installRoot)) {
    for (const file of ['install/index.mjs', 'install/validate.mjs', 'install/run-evals.mjs', 'install/entry-point.mjs', 'install/eval-format.mjs', 'install/normalize-evals.mjs', 'install/stage-evals.mjs']) {
      const path = join(root, file);
      if (!existsSync(path)) {
        fail(file, 'missing');
        continue;
      }
      const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' });
      if (result.status !== 0) fail(file, `node --check → ${result.stderr.trim().split('\n')[0]}`);
    }
  }

  const toolsRoot = join(root, 'tools');
  if (existsSync(toolsRoot)) {
    // Tools are executable repository code too; reuse the skill walker for
    // consistent JS/shell/Python syntax checks while excluding dependencies.
    await walk('tools', toolsRoot);
  }

  const harnessesRoot = join(root, 'harnesses');
  if (existsSync(harnessesRoot)) await walk('harnesses', harnessesRoot);

  return { failures, warnings, skills: dirs, agentCount };
}

const invokedDirectly = isEntryPoint(import.meta.url);
if (invokedDirectly) {
  const result = await validateRepository();
  for (const warning of result.warnings) console.error(`  ⚠ ${warning}`);
  for (const failure of result.failures) console.error(`  ✖ ${failure}`);
  if (result.failures.length) {
    console.error(`\n${result.failures.length} problem(s).`);
    process.exitCode = 1;
  } else {
    console.log(`✔ ${result.skills.length} skills + ${result.agentCount} agents valid (frontmatter, fences, scripts, dependencies, evals, docs)`);
  }
}
