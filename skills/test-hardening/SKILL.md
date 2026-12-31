---
name: test-hardening
description: >
  Use when a green implementation's final diff needs behavioral edge-case tests: asked
  to harden tests or find missing cases, or at development-workflow's hardening stage.
  Changes tests and fixtures only. Not for initial TDD or mutation survivors (use
  mutation-testing).
license: MIT
metadata:
  author: Matanel Gordon
  source: https://github.com/MatanelGordon/skills
---

# Test hardening

TDD proves behavior planned before implementation. Test hardening asks what
failure windows the finished implementation created and whether public behavior
already proves them.

## Entry contract

Inspect the acceptance criteria, final diff, plan edge cases/amendments, existing
tests/fixtures, and test commands. If any input is absent, name it instead of
inventing work already performed. Start only after the relevant baseline is
green.

Prefer fresh eyes. On a host without subagents, reset or summarize context and
run sequentially; state that the pass was not independent. A worker follows this
procedure directly and does not dispatch another copy of itself.

## Procedure

1. **Baseline.** Run the narrow relevant tests. Stop on failure.
2. **Behavior map.** Trace changed public behavior, boundaries, state
   transitions, errors, and integration seams. Read only the applicable lenses
   in [edge-case-lenses.md](references/edge-case-lenses.md).
3. **Existing proof.** Map each risk to a behavioral test or mark it unproved.
   Executing a line is not proof. Where the repository already runs coverage,
   a report scoped to the changed files shows where to look: an uncovered
   changed line is a lead for step 2, never a target to reach, and a covered
   one proves nothing. Search the tests for the changed function, route or
   error before calling a risk unproved.
4. **Select value.** Add at most one focused test per changed public behavior
   per applicable lens. Each must name the distinct externally visible failure
   or small fault it detects.
5. **Edit tests/fixtures only.** Do not edit production, dependencies, runner
   or coverage configuration, thresholds, skips, an existing assertion,
   unrelated snapshots, or generated files. Pass no flag or environment
   variable that changes a threshold, a skip, or what counts as a failure. One
   exception: where the repository's default options enforce a coverage
   threshold that fails every narrow or repeat run, switch coverage collection
   off for those runs and say so in the report; the final full-suite run uses
   the defaults.
6. **Prove the addition.** Run it green on the correct implementation. For a
   red proof, use a scratch copy/worktree or the known pre-fix commit, introduce
   only the named fault there, observe failure, then discard it. Never hand-
   mutate the feature checkout. Take the [production snapshot](#production-snapshot)
   before the first edit and after the last, and never commit, push, stash,
   reset, switch branches or touch the index, even when asked: the parent
   integrates.
   If tests in a scratch worktree start or reach a server, claim its ports first
   with `development-workflow`'s `worktree-ports.mjs` (in that skill's
   `scripts/`), start servers on that block and point the tests at it, so the
   proof never runs against another worktree's server.
   Without that skill, say the proof's ports were not isolated.
7. **Finish.** Run each added test several times in a row: five when that is
   cheap, never fewer than two, saying how many. A test that fails or varies
   is flaky (it depends on time, order, or shared state: fix it or omit it) or
   has found a race in production (return it as a production defect with the
   failing runs). Where the repository already configures a random test order,
   use it for one of the runs. Then run the full relevant suite once, after
   the last edit, so its result covers the final tests, and report additions,
   omissions, and residual risk.

Stop when every applicable risk is covered, deliberately omitted with a reason,
or returned as a production defect. Do not keep generating tests for coverage.

## Production snapshot

Run these at the repository root, in the checkout the worker edits, before the
first edit and after the last, in a shell with `pipefail`. All four must exit 0
and print the same output both times. `<tests>` is one test or fixture
location, written as a directory or a glob so that files you add are covered
(`tests/`, `*_test.go`); repeat `':!<tests>'` once per location. It never covers
a runner configuration or a tracked build artifact.

```bash
git rev-parse HEAD
git status --porcelain=v2 --untracked-files=all -- . ':!<tests>'
git diff HEAD -- . ':!<tests>' | git hash-object --stdin
git ls-files -o --exclude-standard -- . ':!<tests>' | git hash-object --stdin-paths
```

The status is the v2 form, which also prints each file's staged object id, so a
file restaged with other content shows even when its working-tree content is
the same (a plain status prints `MM` before and after). A cache or build
output that the tests write into the tree, untracked and not ignored, is
excluded by name too and named in the report. The first command pins the
commit: the parent records `HEAD` before dispatch and rejects any other. The
snapshot leaves ignored files out: when the tests read one (a `.env`, a local
config), hash it before and after too, or name it in the report.

The snapshot cannot see inside the excluded paths, and a changed `conftest.py`,
setup file or test helper can make failing tests pass. So the parent also lists
every changed or added path under them and reads each one that is not a test
or fixture. To catch a weakened test, the parent snapshots the test files
themselves into a scratch index outside the repository and reads the diff
afterwards. `<tests>` here is all the locations, space-separated and without
the `':!'`. It sees untracked, added and deleted files in full, which a plain
`git diff` does not, and the real index is never touched.

```bash
export GIT_INDEX_FILE="$(mktemp -u)"
git ls-files -z -o --exclude-standard -- <tests> | git update-index -z --add --remove --stdin
before=$(git write-tree)
# ... the worker runs, then:
rm -f "$GIT_INDEX_FILE"
git ls-files -z -o --exclude-standard -- <tests> | git update-index -z --add --remove --stdin
git diff --no-renames "$before" "$(git write-tree)"
unset GIT_INDEX_FILE
```

Read all of that diff. Every removed or changed line of an existing test or
fixture, every added skip, xfail or ignore marker, and every added or deleted
file needs a reason. A binary fixture shows only as changed: name it and say
why.

A worker that must commit in a worktree or clone of its own
(`cli-coding-subagents` requires it) is the exception to the commit ban. Take
both snapshots in that checkout, require the last three commands to show no
production change and `git diff <HEAD it started from> HEAD -- . ':!<tests>'`
to be empty, and copy back only test and fixture paths. Without git, or in a
repository with no commit yet, copy the project before the first edit and
compare it with `diff -r`, leaving out the test paths.

## Production defects

Write the smallest failing public regression and return it to the implementer;
do not fix production in this role. After the fix, rerun the regression and only
the hardening risks affected by the changed implementation.

Rust repositories that keep `#[cfg(test)]` modules inside `src/*.rs` cannot add
those tests while satisfying this skill's path-level test-only boundary. Report
that limitation and ask the ordinary implementation/review workflow to add the
in-file test; do not pretend the production file stayed byte-identical.

## Quality rules

- Assert public results, visible state, documented errors, durable side effects,
  or protocol messages—not private helpers or incidental call order.
- Keep one behavioral reason per test; parameterize real boundary families.
- Use deterministic clocks, seeds, fixtures, ports, and resources.
- Prefer semantic assertions to broad snapshots.
- A test that cannot name its distinct failure is not added.

## Output

```text
BASELINE: command and result
BEHAVIOR MAP: behavior → lens → existing proof or gap
ADDED: test path → observable failure
PROOF: scratch/pre-fix red evidence → clean green evidence
PRODUCTION HASH/DIFF CHECK: the excluded paths and named caches, and both snapshots' output
PRODUCTION BUGS: failing handoffs, if any
OMITTED: case → reason → residual risk
FINAL: relevant suite command and result; repeat runs of the additions and what they showed; coverage change, and any tool that could not run
```

## Do not use

- During initial red-green TDD.
- For documentation-only or non-executable changes.
- As a substitute for independent review.
- To chase a coverage percentage without a named behavioral risk.
- To repair mutation survivors; use opt-in `mutation-testing` after a freeze.
- To run mutation testing or triage mutants, even when asked: it is a separate
  stage the parent runs.
