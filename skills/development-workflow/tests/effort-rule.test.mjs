import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skillRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = dirname(dirname(skillRoot));
const read = (...parts) => readFile(join(repositoryRoot, ...parts), 'utf8');
const frontmatter = (text) => /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
const flatten = (text) => text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
const field = (front, name) => new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(front)?.[1]?.trim();

test('the effort rule never lowers a gate and keeps code and tests at high or above', async () => {
  const skill = flatten(await read('skills', 'development-workflow', 'SKILL.md'));

  assert.match(skill, /## Effort when you delegate/);
  assert.match(skill, /A stage you run yourself runs at your session's effort/);
  assert.match(skill, /\| The gate itself: [^|]*\| The session's level or higher; never lower \|/);
  assert.match(skill, /\| Production code or tests that others will rely on \| `high` at least \|/);
  assert.match(skill, /\| Checked by a command or by a later gate: [^|]*\| `medium` or lower \|/);
  assert.match(skill, /When two rows fit, take the higher/);
});

test('test-hardener runs at high, preloads test-hardening and cannot dispatch another agent', async () => {
  const text = await read('agents', 'test-hardener.md');
  const front = frontmatter(text);

  assert.equal(field(front, 'name'), 'test-hardener');
  assert.ok(['high', 'xhigh', 'max'].includes(field(front, 'effort')), `effort is ${field(front, 'effort')}`);
  assert.match(front, /^skills:\s*\r?\n\s+- test-hardening\s*$/m);
  const tools = (field(front, 'tools') ?? '').split(',').map((tool) => tool.trim());
  assert.ok(tools.length > 0 && tools.every(Boolean), 'tools is a comma-separated list');
  for (const forbidden of ['Agent', 'Task', 'Skill']) {
    assert.ok(!tools.includes(forbidden), `${forbidden} is not a tool of the hardener`);
  }
  const body = flatten(text.slice(text.indexOf('\n---', 4)));
  assert.match(body, /Tests and fixtures only/);
  assert.match(body, /Never dispatch another agent/);
  assert.match(body, /No mutation testing and no mutant triage/);
  assert.match(body, /No numeric targets/);
});

test('test-hardener ships an eval set for its boundaries', async () => {
  const set = JSON.parse(await read('evals', 'agents', 'test-hardener.evals.json'));
  const prompts = set.evals.map((entry) => entry.prompt).join('\n');

  assert.equal(set.agent_name, 'test-hardener');
  assert.ok(set.evals.length >= 6, `${set.evals.length} cases`);
  assert.match(prompts, /Coverage on .* 90%/s);
  assert.match(prompts, /mutation testing/i);
  assert.match(prompts, /did not attach the diff/);
});

test('stage 4 hands hardening to the agent and checks its report', async () => {
  const skill = flatten(await read('skills', 'development-workflow', 'SKILL.md'));

  assert.match(skill, /hand it to the `test-hardener` agent where it is installed/);
  assert.match(skill, /no non-test path changed/);
  assert.match(skill, /no existing test removed or weakened/);
});

test('the README counts every agent that agents/ holds', async () => {
  const count = (await readdir(join(repositoryRoot, 'agents'))).filter((name) => name.endsWith('.md')).length;
  const readme = await read('README.md');
  const words = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

  assert.match(readme, new RegExp(`${count} subagents`));
  assert.match(readme, new RegExp(`${words[count]} original subagents live in`));
  for (const name of ['hero-light', 'hero-dark', 'install-flow-light', 'install-flow-dark']) {
    const svg = await read('assets', 'readme', `${name}.svg`);
    assert.match(svg, new RegExp(`\\d+ skills and ${count} agents`), name);
  }
});
