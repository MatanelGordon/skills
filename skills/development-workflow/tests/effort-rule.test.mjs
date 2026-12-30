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
  assert.match(skill, /\| The gate itself: [^|]*\| `high` at least, and never below your session's level; `xhigh` for a plan \|/);
  assert.match(skill, /\| Production code or tests that others will rely on \| `high` at least \|/);
  assert.match(skill, /\| Checked by a command or by a later gate: [^|]*\| May drop to `medium` or `low` \|/);
  assert.match(skill, /When two rows fit, take the higher/);
});

test('the effort rule yields to deep-plan and cli-coding-subagents, which set their own', async () => {
  const skill = flatten(await read('skills', 'development-workflow', 'SKILL.md'));
  const deepPlan = await read('skills', 'deep-plan', 'SKILL.md');
  const invocation = await read('skills', 'cli-coding-subagents', 'references', 'invocation.md');

  assert.match(skill, /Where another skill names the effort for its own work, that wins when it is higher/);
  assert.match(skill, /`deep-plan` needs `xhigh`/);
  assert.match(skill, /`cli-coding-subagents` gives every CLI worker `high` or `xhigh`/);
  assert.match(deepPlan, /requires xhigh reasoning effort/);
  assert.match(invocation, /model_reasoning_effort="high"/);
});

test('test-hardener runs at high, preloads test-hardening and cannot dispatch another agent', async () => {
  const text = await read('agents', 'test-hardener.md');
  const front = frontmatter(text);

  assert.equal(field(front, 'name'), 'test-hardener');
  assert.ok(['high', 'xhigh', 'max'].includes(field(front, 'effort')), `effort is ${field(front, 'effort')}`);
  assert.match(front, /^skills:\s*\r?\n\s+- test-hardening\s*$/m);
  const tools = (field(front, 'tools') ?? '').split(',').map((tool) => tool.trim());
  assert.deepEqual(tools, ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write']);
  const body = flatten(text.slice(text.indexOf('\n---', 4)));
  assert.match(body, /Tests and fixtures only/);
  assert.match(body, /Never dispatch another agent/);
  assert.match(body, /Never run mutation testing or triage mutants, even when asked/);
  assert.match(body, /No numeric targets/);
});

test('test-hardener ships an eval set for its boundaries', async () => {
  const set = JSON.parse(await read('evals', 'agents', 'test-hardener.evals.json'));
  const prompts = set.evals.map((entry) => entry.prompt).join('\n');

  assert.equal(set.agent_name, 'test-hardener');
  assert.ok(set.evals.length >= 6, `${set.evals.length} cases`);
  assert.match(prompts, /requires 90%/);
  assert.match(prompts, /run mutation testing/);
  assert.match(prompts, /not attached the diff/);
});

test('stage 4 hands hardening to the agent and rechecks production with the skill\'s snapshot', async () => {
  const workflow = flatten(await read('skills', 'development-workflow', 'SKILL.md'));
  const hardening = await read('skills', 'test-hardening', 'SKILL.md');

  assert.match(workflow, /hand it to the `test-hardener` agent where it is installed/);
  assert.match(workflow, /Take the production snapshot from `test-hardening` step 6 before you dispatch and again after/);
  assert.match(workflow, /no existing test was removed or weakened/);
  assert.match(hardening, /git status --porcelain --untracked-files=all -- \. ':!<tests>'/);
  assert.match(hardening, /git diff HEAD -- \. ':!<tests>' \| sha256sum/);
  assert.match(hardening, /git ls-files -o --exclude-standard -z -- \. ':!<tests>' \| xargs -0 -r sha256sum/);
});

test('the README counts every agent that agents/ holds', async () => {
  const count = (await readdir(join(repositoryRoot, 'agents'))).filter((name) => name.endsWith('.md')).length;
  const readme = await read('README.md');
  const words = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

  assert.match(readme, new RegExp(`${count} subagents`));
  assert.match(readme, new RegExp(`${words[count]} original subagents live in`));
  for (const name of ['hero-light', 'hero-dark', 'install-flow-light', 'install-flow-dark']) {
    const svg = await read('assets', 'readme', `${name}.svg`);
    assert.match(svg, new RegExp(`\\d+ skills and ${count} agents`), `${name} description`);
  }
  for (const name of ['hero-light', 'hero-dark']) {
    const svg = await read('assets', 'readme', `${name}.svg`);
    assert.match(svg, new RegExp(`>${count}</text><text class="metric-label"[^>]*>AGENTS<`), `${name} metric`);
  }
  for (const name of ['install-flow-light', 'install-flow-dark']) {
    const svg = await read('assets', 'readme', `${name}.svg`);
    assert.match(svg, new RegExp(`\\d+ skills · ${count} agents<`), `${name} label`);
  }
});
