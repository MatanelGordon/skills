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
  assert.match(body, /dispatch no other agent/);
  assert.match(body, /the skill's bans on committing, stashing, resetting, switching branches and touching the index apply to you in full/);
  assert.match(body, /Your reply is the skill's report block, exactly as the skill defines it/);
});

test('the agent keeps a short description and leaves its rules to the skill it preloads', async () => {
  const text = await read('agents', 'test-hardener.md');
  const description = flatten(/^description:\s*>\s*\r?\n((?:[ \t]+.*(?:\r?\n|$))+)/m.exec(text)?.[1] ?? '');
  assert.ok(description.length > 0 && description.length <= 250, `description is ${description.length} chars`);
  assert.match(description, /^Use PROACTIVELY at development-workflow's test-hardening stage/);
  const body = flatten(text.slice(text.indexOf('\n---', 4)));
  assert.doesNotMatch(body, /Hard boundaries|Let tools find the gaps/, 'the procedure and boundaries live in the skill');
  const hardening = flatten(await read('skills', 'test-hardening', 'SKILL.md'));
  for (const rule of [
    /Do not edit production, dependencies, runner or coverage configuration, thresholds, skips, an existing assertion/,
    /Never commit, stash, reset, switch branches or touch the index, and never push, even when asked/,
    /To run mutation testing or triage mutants, even when asked/,
    /A worker follows this procedure directly and does not dispatch another copy of itself/,
    /\"already sufficient\" is a valid result/,
    /a coverage percentage or a test count is never the goal, and a coverage change goes in the report as a fact/,
    /Use property or fuzz tests only where the repository already uses such a library, and only for a family of boundaries/,
    /Read the changed files and the tests that already cover them, then map each risk/,
    /Commands and paths, not narration/,
  ]) {
    assert.match(hardening, rule);
  }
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
  const hardeningRaw = await read('skills', 'test-hardening', 'SKILL.md');
  const hardening = flatten(hardeningRaw);
  const agent = flatten(await read('agents', 'test-hardener.md'));

  assert.match(workflow, /hand it to the `test-hardener` agent where it is installed/);
  assert.match(workflow, /take the production snapshot defined in `test-hardening` and keep its `HEAD`,/);
  assert.match(workflow, /take its two test checks \(a scratch-index tree id and the index hash\), dispatch, then take the snapshot and both checks again/);
  assert.match(workflow, /nothing was committed and the index is untouched/);
  assert.match(workflow, /A worker in a worktree of its own may commit there and is checked there, not with the `HEAD` and index-hash match above/);
  assert.match(workflow, /`git diff` of the two tree ids, where every removed or changed line of an existing test or fixture, every added skip marker and every added or deleted file needs a reason/);
  assert.match(workflow, /a changed `conftest\.py` or helper is not a test/);
  assert.match(workflow, /Only then integrate the additions/);
  assert.match(hardeningRaw, /^## Production snapshot$/m);
  const commands = /```bash\r?\n([\s\S]*?)\r?\n```/.exec(hardeningRaw.slice(hardeningRaw.indexOf('## Production snapshot')))?.[1].split(/\r?\n/);
  assert.deepEqual(commands, [
    'git rev-parse HEAD --abbrev-ref HEAD',
    "git status --porcelain=v2 --untracked-files=all -- . ':!<tests>'",
    "git diff HEAD -- . ':!<tests>' | git hash-object --stdin",
    "git ls-files -o --exclude-standard -- . ':!<tests>' | git hash-object --no-filters --stdin-paths",
  ]);
  assert.match(hardening, /The first command pins the commit and the branch: the parent records both before dispatch and rejects any other/);
  assert.match(hardening, /hashes the raw bytes of each untracked file \(`--no-filters`\), so a line-ending rule in `\.gitattributes` cannot hide a change/);
  assert.doesNotMatch(hardening, /sha256sum|xargs/);
  assert.match(hardening, /a file restaged with other content shows even when its working-tree content is the same/);
  assert.match(hardening, /The snapshot leaves ignored files out: when the tests read one \(a `\.env`, a local config\), hash it before and after too/);
  assert.match(hardening, /stores the test files in a scratch index outside the repository and prints one tree id/);
  assert.match(hardening, /It fails closed: a git step that dies, or `<tests>` matching no file, makes it exit non-zero and print nothing/);
  assert.match(hardening, /A non-zero exit from any command here is not a result\. When the error names a path/);
  assert.match(hardening, /or for the no-tests case skip the tree check and read every test file the worker added in full\. Run the commands at the repository root/);
  assert.match(hardening, /What these checks do not cover: ignored files \(above\); the contents of submodules and nested repositories/);
  assert.match(hardening, /a line-ending-only change to a tracked file where git normalizes line endings \(`text=auto`, `core\.autocrlf`\), which commits as no change/);
  assert.match(hardening, /They catch the mistakes of a cooperative worker, not deliberate evasion through git configuration, filters or hooks/);
  assert.match(hardening, /lists tracked files from the real index too, so a tracked file that is also ignored is not missed/);
  assert.match(hardening, /each command in its own shell call: they share nothing, so no variable outlives a call/);
  assert.match(hardening, /The second hashes the real index with its flags, which the worker must not touch: its two outputs must match, and a non-zero exit is not a result/);
  assert.match(hardening, /write "ignored inputs not verified" in the report's production check/);
  assert.match(hardening, /is the one exception to the commit and index bans: it may stage and commit there/);
  assert.match(hardening, /copy back only the test and fixture paths\. Merge its branch, as `cli-coding-subagents` does, only if no commit on it touched another path/);
  assert.match(hardening, /an empty endpoint diff does not rule out a commit that changes production followed by one that reverts it/);
  assert.match(hardening, /differences under the test paths are read in full, opening every file that `diff` lists as present on one side only and every file inside a directory it lists so/);
  assert.doesNotMatch(hardeningRaw.slice(hardeningRaw.indexOf('## Production snapshot')), /\bexport\b/);
  assert.match(hardening, /A binary fixture shows only as changed: name it and say why/);
});

test('the boundaries hold for any worker, because the skill states them and not only the agent', async () => {
  const hardening = flatten(await read('skills', 'test-hardening', 'SKILL.md'));

  assert.match(hardening, /Do not edit production, dependencies, runner or coverage configuration, thresholds, skips, an existing assertion/);
  assert.match(hardening, /Pass no flag or environment variable that changes a threshold, a skip, or what counts as a failure/);
  assert.match(hardening, /switch coverage collection off for those runs and say so in the report; the final full-suite run uses the defaults/);
  assert.match(hardening, /Never commit, stash, reset, switch branches or touch the index, and never push, even when asked: the parent integrates\. The one exception is a worker dispatched into a worktree or clone of its own/);
  assert.match(hardening, /Install nothing: no new dependency, plugin or tool/);
  assert.match(hardening, /To run mutation testing or triage mutants, even when asked/);
});

test('the repeat runs finish before the one full-suite run, so that run covers the final tests', async () => {
  const hardening = flatten(await read('skills', 'test-hardening', 'SKILL.md'));
  const finish = /7\. Finish\.([\s\S]*?)Stop when every applicable risk/.exec(hardening)?.[1] ?? '';

  assert.ok(finish.indexOf('several times in a row') >= 0, 'repeat runs named in Finish');
  assert.ok(finish.indexOf('several times in a row') < finish.indexOf('Then run the full relevant suite once, after the last edit'));
});

test('a subagent\'s effort field is a default, so the rule says when and what to pass at the spawn call', async () => {
  const skill = flatten(await read('skills', 'development-workflow', 'SKILL.md'));

  assert.match(skill, /it is a default, not a floor/);
  assert.match(skill, /`CLAUDE_CODE_SUBAGENT_EFFORT`/);
  assert.match(skill, /pass `effort` in the spawn call/);
  assert.match(skill, /the higher of the floor for its output and your session's level/);
  assert.match(skill, /`CLAUDE_CODE_SUBAGENT_EFFORT` applies only when neither a field nor a parameter is set/);
  assert.match(skill, /If you do not know your session's level, pass the floor to any agent that would not inherit it \(one that sets its own `effort` field, runs on another model, or runs under `CLAUDE_CODE_SUBAGENT_EFFORT`\), unless its own field is already at or above the floor, and nothing to one that would inherit yours/);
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
