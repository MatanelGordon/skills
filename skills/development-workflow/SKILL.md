---
name: development-workflow
description: >
  Use when implementing a feature, bug fix, or refactor, or when a change should
  be reviewed through a pull request. Scales one pipeline to the change:
  research, plan, test-first, test hardening, bounded review convergence, verify,
  why-commit. Mutation testing is opt-in.
license: MIT
metadata:
  author: Matanel Gordon
  source: https://github.com/MatanelGordon/skills
  depends: research-first, confidence-ranker, deep-plan, test-hardening, mutation-testing, adr
  requires: Node >= 18 and git for the worktree port claim
---

# Development workflow

Code is the fourth step, not the first. Earlier stages are cheaper places to
find a reused solution, a missing seam, or a test that cannot fail.

```text
0 research → 1 plan → 2 test-first → 3 implement → 4 test-harden
                                                   5 review ⇄ fix/test
                                              (2+ passes, 4-pass cap)
                                                     ↓ optional mutate
                                              6 verify → 7 commit
```

In opt-in **pull-request review mode**, a draft pull request goes up after test
hardening and before review, and nothing merges without the user's explicit
permission.

## Mandatory core

For every change:

1. **Inspect** relevant code, tests, and current behavior.
2. **Define done** as an observable outcome and named check.
3. **Implement** the smallest coherent change in scope.
4. **Verify** with the named checks and final diff.
5. **Report omissions** and anything unverified.

Optional stages scale with risk. A trivial edit compresses this core to seconds.

## 0. Research and reuse

Run `research-first`: inspect the ecosystem registry, GitHub prior art, and the
codebase. Prefer a proven solution that covers about 80% or more of the need.
Use `confidence-ranker` for uncertain claims that control consequential work.

## 1. Plan

For work wider than a couple of files, run `deep-plan`: clarify the goal and
success signal, inspect real code, assign disjoint file ownership, enumerate
edge cases, and quote test commands. Consult targeted history and repository
decision records. Big enough to split? `parallel-build` may execute the plan.

Small changes still get a short plan in the conversation.

If the change will enter review convergence, settle **pull-request review mode**
(below) with the plan: ask once, "Review this through a pull request?", unless
the answer was already given.

## Worktrees: claim your own ports

A worktree isolates files, not ports. Another agent may be running the same
project in the worktree beside yours, on the same default ports. Then one
server fails to start, or your test passes against the other worktree's
server, on code that is not yours.

You are in a linked worktree when
`git rev-parse --path-format=absolute --git-dir --git-common-dir` prints two
different paths. In a submodule, ask from the outermost project: while
`git rev-parse --show-superproject-working-tree` prints a folder, move there
and ask again (the script makes the same move). That includes the worktrees your stages create: a worker's,
and the scratch worktrees of test hardening and mutation testing. There, claim
a block of ports before anything in the worktree listens on a port: a dev
server, an API, a database, a test web server, a debugger. Tests that start no
server and reach none need no ports: skip the claim.

```bash
node <this skill's folder>/scripts/worktree-ports.mjs   # run inside the worktree
# WORKTREE_PORT=24310
# WORKTREE_PORT_COUNT=10
```

This skill's folder is the one holding this `SKILL.md`, for example
`~/.claude/skills/development-workflow`. The worktree gets ten ports from
`WORKTREE_PORT` up: the same block on every run, held by no other worktree of
the repository, every port free when claimed.

Write the printed number into the commands that follow. A command that reads
it from the shell must fail without it: run
`eval "$(node <this skill's folder>/scripts/worktree-ports.mjs)"` in the same
shell, then use `${WORKTREE_PORT:?}`. A new shell starts without the variable,
and many servers take an empty port as their default.

1. Start each service on a port from the block through a `PORT` variable or a
   `--port` flag on its command, or an env file git ignores (check with
   `git check-ignore`), never its default. Do not commit the ports.
2. Point every test, browser check and request at those same ports.
3. A hardcoded port with no override cannot run beside other worktrees: run
   that step while nothing else does, or, when it is in scope, make the port
   configurable and keep the old value as its default.
4. To hand work to workers in their own worktrees, create each worktree first,
   then run the script with each worker's worktree path as its argument (the
   absolute path, not a shell variable set in an earlier command), and put that
   block in the worker's prompt (the Ports section of `cli-coding-subagents`'
   prompt template).

On exit 1, read the message. "No free block" means widen the range with
`WORKTREE_PORT_RANGE=LOW-HIGH` (default `20000-29999`); then set the same range
on every later run, and for every worker. A stuck lock names the file to delete
if no other run is going. Anything else is a git or file error to fix, and
widening will not help. Exit 4: the folder is not in a git work tree, so there
is nothing to isolate. Exit 64: a bad argument, path or range.

## 2. Tests first

1. **RED:** write the smallest behavior test and watch it fail for the reason
   being fixed.
2. **GREEN:** implement the minimum that passes.
3. **REFACTOR:** clean up and rerun.

Aim for meaningful coverage of changed code: logic unit tests, integration at
seams, and end-to-end tests for critical flows. Suspect implementation before a
later-failing test; change a test only when its contract was wrong.

## 3. Implement

Follow the plan and record amendments when reality changes it. Match repository
conventions. Commit at coherent green points when commits are in scope.

## 4. Test hardening — default for executable features

After planned behavior is green, use `test-hardening` with the acceptance
criteria, final diff, plan edge cases, and existing tests. It adds bounded,
observable test/fixture coverage only. A production defect returns as a failing
regression. On Claude Code, hand it to the `test-hardener` agent where it is
installed: it preloads the skill, uses the repository's own coverage and
repeat-run tooling to find gaps, and returns the skill's report. If it reports
the skill missing, or the agent is not installed, a fresh worker follows the
skill. A host without subagents runs the same protocol after a context reset
and reports that independent eyes were unavailable.

Check the worker's report yourself rather than trusting it, in this order:
take the production snapshot defined in `test-hardening` and keep its `HEAD`,
take its two test checks (a scratch-index tree id and the index hash), dispatch,
then take the snapshot and both checks again. The snapshot and the index hash
must print the same as before, so no non-test path changed, nothing was
committed and the index is untouched. Then read what they cannot see: the
changed paths under the test paths (a changed `conftest.py` or helper is not a
test), and `git diff` of the two tree ids, where every removed or changed line
of an existing test or fixture, every added skip marker and every added or
deleted file needs a reason. Confirm the suite is green. Only then integrate
the additions and record the frozen green commit. A worker in a worktree of its
own may commit there and is checked there, not with the `HEAD` and index-hash match above:
its production diff against where it started must be empty, and then you copy
back the test paths or, if no commit on it touched another path, merge its branch,
as `test-hardening` says.

## Pull-request review mode — opt-in

The user reads the change on GitHub while review runs. The mode applies to any
change that enters review convergence in a repository with a GitHub remote.

**Ask once, with the plan:** "Review this through a pull request?" Ask before
implementation starts, or before the first review pass if that moment has
passed. An answer the user already gave, in the conversation, the task brief,
or standing instructions to the agent, counts: do not ask again. Approving the
plan is not a yes, a repository's contribution policy (CONTRIBUTING.md and the
like) is not an answer, and an answer covers only the changes it was given for.

**No answer means no.** In a live session, ask and wait: the user's next reply
is the answer, and a reply that does not answer the question is a no. Where
nobody can answer (an unattended or non-interactive run), do not wait: the
mode is off. With the mode off, say so when you decide it and again in the
final report, review locally as stage 5 describes, and push nothing the user
has not asked for, at any stage. A push and a pull request are visible to
others and cannot be unsent; local commits can still become a pull request
later.

When the mode is on:

1. **Branch first.** A yes puts commits in scope. From then on, work on a
   branch, never on the base branch; work already on the base branch moves to
   a new branch, and only that branch is pushed.
2. **Open after test hardening and before the first review pass** (after
   implementation when hardening is skipped). Check the diff for secrets, push
   the branch, and open a draft pull request against the base branch:
   `gh pr create --draft --base <base-branch> --title "<commit-form subject>"
   --body-file <file>`, the body saying what changed, why, and how to review
   it. Give the user the URL. If the push or the pull request fails, report
   the error and wait; do not review as if it existed.
3. **Review on the pull request.** Stage 5 applies unchanged: its complete
   cumulative diff is the pull request diff. Each review fix is a new pushed
   commit, with no amend, rebase, or force-push, so the user can follow it.
4. **After stage 6.** Stage 7's rules apply to every commit pushed here.
   Only after stage 6 passes, update the body with the results and anything
   unverified, mark it ready (`gh pr ready`), and stop there. Report that it
   is unmerged and that merging waits for the user's permission. A four-pass
   escalation leaves it a draft.

**Never merge the pull request or enable auto-merge without the user's explicit
permission for that pull request, and never push to the base branch unless the
user's instructions say to.** Agreeing to the mode is not permission to merge,
and passing checks are not either.

## 5. Review convergence, with mutation testing only when justified

Every non-trivial change passes a bounded review convergence gate. Run **at
least two review passes**, even when the first is clean. Each pass must use fresh
eyes or a fresh context and review the **complete cumulative diff** against the
acceptance criteria, relevant tests, and all prior findings and fixes. Prefer a
different subagent, platform reviewer, or `parallel-build` reviewer for each
pass. If none exists, reset context before each self-review and state that truly
independent eyes were unavailable.

For each pass:

1. Record every finding with severity and a concrete disposition.
2. Fix accepted findings and rerun the affected tests. CRITICAL and HIGH
   findings block completion; every MEDIUM and LOW finding needs an explicit
   disposition, even when deferred or rejected with rationale.
3. Any **review-driven production change** invalidates prior approval. Rerun the
   relevant tests, then submit the complete cumulative diff to another review
   pass. Never review only the latest patch or assume the fix is correct because
   it addressed the previous finding.

The gate opens only after all of these are true:

- at least two review passes are complete;
- the latest pass has no unresolved CRITICAL or HIGH findings;
- relevant and repository tests are green; and
- every MEDIUM and LOW finding has an explicit disposition.

The loop has a hard cap of four total passes. If the fourth review pass still
finds a blocking issue, leaves a gate condition unmet, or requires another
production change, stop and escalate the unresolved findings and residual risk
to the user. Do not claim completion and do not start a fifth pass without a new
user decision.

Mutation testing is separate and opt-in. Run `mutation-testing` only when:

- the user explicitly requests it; or
- a compatible engine is already configured **and** the scoped run fits an
  approved budget **and** the change affects plan-marked critical decision
  logic where stronger sensitivity evidence is worth the cost.

Skip it for ordinary low-risk features, unsupported ecosystems/runners, slow
unscopable suites, prototypes, generated code, or when isolation/setup cost
outweighs the decision value. Record the reason; skipping is a valid outcome.
When selected, discovery may overlap review, but test remediation waits for
review clearance. Follow `mutation-testing` for worktree/clone fallbacks and
its single definition of actionable, equivalent, excluded, and incomplete.

## 6. Verify

Always rerun the clean relevant/repository suites and inspect the final diff.
If mutation testing was selected, rerun affected targeted proofs and the agreed
scoped engine command after test import.

Then sweep for forgotten work: compare the result with every item in the
original request and its amendments, and check what ships with the change. If
the sweep changes **production code** after review cleared, no reviewer has seen
that code: rerun the affected tests and run another stage 5 pass over the
complete cumulative diff, then restart stage 6. The pass counts toward the
four-pass cap: if all four are used, stop and ask the user. A fix that leaves
production code unchanged does not reopen review.

An optional mutation result marked `FINAL: incomplete` is reported to the user
for a decision and is not presented or committed as a completed mutation stage.
It does not retroactively turn clean tests or review into failures; the user may
accept the residual risk, rerun/narrow the scope, or stop the optional stage.

## 7. Commit and record

Commit messages explain why: use a conventional subject and a body naming the
trigger, constraint, or rejected alternative. Durable one-way architecture
calls belong in the repository's decision-record convention when it has one.

## Proportionality

| Change | Default pipeline | Mutation testing |
|---|---|---|
| Typo, rename, comment | Mandatory core only | Skip |
| Small bug fix | Reproducing red test → fix → verify → why-commit; add review convergence when non-trivial or risk-bearing | Only if explicitly requested/critical |
| Feature or refactor | Research → plan → TDD → implement → harden → review convergence → verify → commit | Consider by the risk/value rule |
| Multi-seam/multi-day | Full default pipeline with review convergence, usually deep-plan + parallel-build | Consider per critical slice |

Skipping a stage can be right; skipping silently is drift. State the skipped
stage, reason, and residual risk in one sentence.

## Effort when you delegate

Reasoning effort is set where work is handed off: in a subagent's definition,
in a spawn call, or in a CLI worker's flag. A stage you run yourself runs at
your session's effort, so no instruction here can lower it. Choose by who
checks the output:

| The output is | Effort |
|---|---|
| The gate itself: a plan, a review verdict, a "safe to delete" call, whether a mutant is equivalent | `high` at least and your session's level if that is higher; `xhigh` for a plan |
| Production code or tests that others will rely on | `high` at least |
| Checked by a command or by a later gate: a search fan-out for prior art, wiring a changelog entry, CI polling | May drop to `medium` or `low` |

Where another skill names the effort for its own work, that wins when it is
higher, and this table never lowers it: `deep-plan` needs `xhigh`, and
`cli-coding-subagents` gives every CLI worker `high` or `xhigh`, docs and wiring
included, and again when a codex worker is resumed. This table decides what
those leave open, mostly Claude subagents. When two rows fit, take the higher. A
saving that nothing measured does not justify going below the floor, because a
missed defect shows nowhere.

A subagent's `effort` field replaces the session's level in both directions: it
is a default, not a floor. One without the field runs at the session's level
only on the session's own model and while `CLAUDE_CODE_SUBAGENT_EFFORT` is
unset. When its effective level is below the floor for its output (or, for a
gate, below your session's level), or when you cannot tell what level it will
run at, pass `effort` in the spawn call (Claude Code 2.1.292 or later), which
overrides the field: the higher of the floor for its output and your session's
level. `CLAUDE_CODE_SUBAGENT_EFFORT` applies only when neither a field nor a
parameter is set. If you do not know your session's level, pass the floor to any
agent that would not inherit it (one that sets its own `effort` field, runs on
another model, or runs under `CLAUDE_CODE_SUBAGENT_EFFORT`), unless its own field
is already at or above the floor, and nothing to one that would inherit yours,
which a floor could lower; say in your report that you could not compare.
`plan-reviewer` and `code-archaeologist` set none.
`CLAUDE_CODE_EFFORT_LEVEL`, when set, overrides all of it, and Claude Code runs
a level the model does not support at the nearest lower one; when the
environment keeps a worker below its floor, say so in your report.
`test-hardener` is defined at `high`.

## Anti-patterns

| Don't | Why |
|---|---|
| Code before inspecting/researching | Reimplements existing work and misses local constraints |
| Write tests only after code | They may merely describe what the implementation happens to do |
| Approve a review-driven fix without re-review | The fix can be incomplete or create a new defect |
| Ship production code the final sweep added without another review pass | Review cleared a diff that did not contain it |
| Review only the last patch | Review approval applies to the complete cumulative diff |
| Start a server on its default port in a worktree | Another worktree uses the same default: one server fails to start, or a test passes against code that is not yours |
| Loop past the fourth unsuccessful review | Unbounded review hides an unresolved delivery decision |
| Run mutation testing on every feature | Cost and setup can exceed the evidence value |
| Call incomplete mutation evidence complete | A score cannot cover unrun work or a failed harness |
| Merge a mutation worktree | Candidate history can contain deliberately faulty production |
| Hide a skipped stage | Downstream reviewers cannot judge residual risk |
| Merge a pull request without the user's permission for it, or push to the base branch when the user has not said to | Shipping is the user's decision; the agent's own checks cannot make it |
