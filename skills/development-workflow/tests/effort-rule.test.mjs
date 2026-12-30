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
  assert.match(skill, /\| The gate itself: [^|]*\| `high` at least and your session's level if that is higher; `xhigh` for a plan \|/);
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

test('stage 4 snapshots production before and after the worker, and the skill defines four exact commands', async () => {
  const workflow = flatten(await read('skills', 'development-workflow', 'SKILL.md'));
  const hardening = await read('skills', 'test-hardening', 'SKILL.md');
  const agent = flatten(await read('agents', 'test-hardener.md'));

  assert.match(workflow, /hand it to the `test-hardener` agent where it is installed/);
  assert.match(workflow, /take the production snapshot defined in `test-hardening` and keep its `HEAD`,/);
  assert.match(workflow, /and copy the test and fixture paths aside, dispatch, take the snapshot again/);
  assert.match(workflow, /every removed or changed line of an existing test and every added skip marker needs a reason/);
  assert.match(workflow, /a changed `conftest\.py` or helper is not a test/);
  assert.match(workflow, /Only then integrate the additions/);
  assert.match(hardening, /^## Production snapshot$/m);
  const commands = /```bash\r?\n([\s\S]*?)\r?\n```/.exec(hardening.slice(hardening.indexOf('## Production snapshot')))?.[1].split(/\r?\n/);
  assert.deepEqual(commands, [
    'git rev-parse HEAD',
    "git status --porcelain --untracked-files=all -- . ':!<tests>'",
    "git diff HEAD -- . ':!<tests>' | git hash-object --stdin",
    "git ls-files -o --exclude-standard -- . ':!<tests>' | git hash-object --stdin-paths",
  ]);
  assert.doesNotMatch(hardening, /sha256sum|xargs/);
  assert.match(agent, /Never commit, push, stash, reset, switch branches or touch the index/);
});

test('a subagent\'s effort field is a default, so the rule says when to pass effort at the spawn call', async () => {
  const skill = flatten(await read('skills', 'development-workflow', 'SKILL.md'));

  assert.match(skill, /it is a default, not a floor/);
  assert.match(skill, /`CLAUDE_CODE_SUBAGENT_EFFORT`/);
  assert.match(skill, /pass `effort` in the spawn call/);
  assert.match(skill, /`plan-reviewer` and `code-archaeologist` set none/);
  for (const agent of ['plan-reviewer', 'code-archaeologist']) {
    const front = frontmatter(await read('agents', `${agent}.md`));
    assert.equal(field(front, 'effort'), undefined, `${agent} sets no effort, as the rule says`);
  }
});

test('the README counts every agent that agents/ holds', async () => {
  const count = (await readdir(join(repositoryRoot, 'agents'))).filter((name) => name.endsWith('.md')).length;
  const readme = await read('README.md');
  const words = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

  assert.match(readme, new RegExp(`${count} subagents`));
  assert.match(readme, new RegExp(`${words[count]} original subagents live in`));
  assert.match(readme, new RegExp(`plus the ${words[count].toLowerCase()} agents`));
  assert.match(readme, new RegExp(`links all ${words[count].toLowerCase()} into`));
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
