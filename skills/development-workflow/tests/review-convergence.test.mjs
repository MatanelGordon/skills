import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skillRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = dirname(dirname(skillRoot));
const mermaidBlock = (markdown) => /```mermaid\r?\n([\s\S]*?)\r?\n```/.exec(markdown)?.[1] ?? '';

const flatten = (text) => text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

const readContract = async () => {
  const [skill, readme, evalDocument, lightScale, darkScale] = await Promise.all([
    readFile(join(skillRoot, 'SKILL.md'), 'utf8'),
    readFile(join(repositoryRoot, 'README.md'), 'utf8'),
    readFile(join(repositoryRoot, 'evals', 'development-workflow', 'evals.json'), 'utf8').then(JSON.parse),
    readFile(join(repositoryRoot, 'assets', 'readme', 'workflow-scale-light.svg'), 'utf8'),
    readFile(join(repositoryRoot, 'assets', 'readme', 'workflow-scale-dark.svg'), 'utf8'),
  ]);
  return { skill, readme, evalDocument, lightScale, darkScale };
};

test('review convergence requires fresh full-diff review at least twice', async () => {
  const { skill } = await readContract();

  assert.match(skill, /## 5\. Review convergence/);
  assert.match(skill, /at least two review passes/i);
  assert.match(skill, /complete cumulative diff/i);
  assert.match(skill, /acceptance criteria[\s\S]*prior findings and fixes/i);
  assert.match(skill, /fresh\s+eyes or a fresh context/i);
});

test('review-driven production changes invalidate approval and loop through tests', async () => {
  const { skill } = await readContract();

  assert.match(
    skill,
    /review-driven production change[\s\S]*invalidates[\s\S]*rerun[\s\S]*tests[\s\S]*another review\s+pass/i,
  );
  assert.match(skill, /latest pass has no unresolved CRITICAL or HIGH findings/i);
  assert.match(skill, /relevant and repository tests are green/i);
  assert.match(skill, /MEDIUM and LOW finding[\s\S]*explicit disposition/i);
});

test('the fourth unsuccessful pass fails closed instead of looping forever', async () => {
  const { skill } = await readContract();

  assert.match(skill, /fourth review pass[\s\S]*stop and escalate/i);
  assert.match(skill, /Do not claim completion/i);
  assert.match(skill, /do not start a fifth pass without a new\s+user decision/i);
});

test('a production change made by the final sweep goes back through review', async () => {
  const { skill, readme } = await readContract();
  const verify = flatten(/## 6\. Verify\r?\n([\s\S]*?)\r?\n## 7\./.exec(skill)?.[1] ?? '');

  assert.match(verify, /sweep for forgotten work/i);
  assert.match(
    verify,
    /sweep changes production code after review cleared, [^.]*another stage 5 pass over the complete cumulative diff, then restart stage 6\./i,
  );
  assert.match(verify, /counts toward the four-pass cap: if all four are used, stop and ask the user\./i);
  assert.match(verify, /leaves production code unchanged does not reopen review\./i);
  assert.match(mermaidBlock(readme), /Verify\s+--\s+"Sweep changed production code"\s+-->\s+Review/);
  assert.match(flatten(readme), /If the fix changed production code, it goes back through review first/);
});

test('README graph, stage guide, and registry summary mirror the convergence gate', async () => {
  const { readme, lightScale, darkScale } = await readContract();
  const graph = mermaidBlock(readme);

  assert.match(graph, /Review.*--.*Production fix.*-->.*Fix/i);
  assert.match(graph, /Fix.*-->.*TestFix/i);
  assert.match(graph, /TestFix.*-->.*Review/i);
  assert.match(graph, /Gate.*--.*Yes.*-->.*Clear/i);
  assert.match(graph, /Clear.*-\.->.*Mutation/i);
  assert.doesNotMatch(graph, /Review\s+-\.->\s+Mutation/i);
  assert.match(readme, /two fresh full-diff passes/i);
  assert.match(readme, /fourth unsuccessful pass[\s\S]*stop and escalate/i);
  assert.match(
    readme,
    /\| \[development-workflow\]\(skills\/development-workflow\/SKILL\.md\) \|[^\n]*bounded review convergence/i,
  );
  for (const scale of [lightScale, darkScale]) {
    assert.match(scale, /bounded review convergence/i);
    assert.equal((scale.match(/>2\+ passes</g) ?? []).length, 2);
  }
});

test('README Mermaid extraction accepts Windows CRLF checkouts', () => {
  assert.equal(mermaidBlock('```mermaid\r\nflowchart LR\r\n```'), 'flowchart LR');
});

test('evals cover a review fix and failure to converge by the cap', async () => {
  const { evalDocument } = await readContract();

  assert(
    evalDocument.evals.some((evaluation) => (
      /first review/i.test(evaluation.prompt)
      && /fix/i.test(evaluation.prompt)
      && /second/i.test(evaluation.expected_output)
    )),
    'missing first-review fix and mandatory second-pass eval',
  );
  assert(
    evalDocument.evals.some((evaluation) => (
      /first review pass is clean/i.test(evaluation.prompt)
      && /second fresh full-diff review/i.test(evaluation.expected_output)
    )),
    'missing clean-first-pass minimum-two-review eval',
  );
  assert(
    evalDocument.evals.some((evaluation) => (
      /fourth review pass/i.test(evaluation.prompt)
      && /stop and escalate/i.test(evaluation.expected_output)
    )),
    'missing bounded failure eval',
  );
  assert(
    evalDocument.evals.some((evaluation) => (
      /two clean review passes/i.test(evaluation.prompt)
      && /re-read my request/i.test(evaluation.prompt)
      && /another fresh review pass/i.test(evaluation.expected_output)
    )),
    'missing production change after review cleared eval',
  );
});
