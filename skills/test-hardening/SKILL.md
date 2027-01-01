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
3. **Existing proof.** Read the changed files and the tests that already cover
   them, then map each risk to a behavioral test or mark it unproved.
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
   unrelated snapshots, or generated files. Install nothing: no new
   dependency, plugin or tool. Pass no flag or environment
   variable that changes a threshold, a skip, or what counts as a failure. One
   exception: where the repository's default options enforce a coverage
   threshold that fails every narrow or repeat run, switch coverage collection
   off for those runs and say so in the report; the final full-suite run uses
   the defaults.
6. **Prove the addition.** Run it green on the correct implementation. For a
   red proof, use a scratch copy/worktree or the known pre-fix commit, introduce
   only the named fault there, observe failure, then discard it. Never hand-
   mutate the feature checkout. Take the [production snapshot](#production-snapshot)
   before the first edit and after the last. Never commit, stash, reset, switch
   branches or touch the index, and never push, even when asked: the parent
   integrates. The one exception is a worker dispatched into a worktree or clone
   of its own, which may stage and commit there (see the snapshot section).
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
or returned as a production defect; "already sufficient" is a valid result. Do
not keep generating tests for coverage: a coverage percentage or a test count
is never the goal, and a coverage change goes in the report as a fact.

## Production snapshot

Run these at the repository root, in the checkout the worker edits, before the
first edit and after the last, in a shell with `pipefail`. All four must exit 0
and print the same output both times. `<tests>` is one test or fixture
location, written as a directory or a glob so that files you add are covered
(`tests/`, `*_test.go`); repeat `':!<tests>'` once per location. It never covers
a runner configuration or a tracked build artifact.

```bash
git rev-parse HEAD --abbrev-ref HEAD
git status --porcelain=v2 --untracked-files=all -- . ':!<tests>'
git diff HEAD -- . ':!<tests>' | git hash-object --stdin
git ls-files -o --exclude-standard -- . ':!<tests>' | git hash-object --no-filters --stdin-paths
```

The status is the v2 form, which also prints each file's staged object id, so a
file restaged with other content shows even when its working-tree content is
the same (a plain status prints `MM` before and after). A cache or build
output that the tests write into the tree, untracked and not ignored, is
excluded by name too and named in the report. The first command pins the
commit and the branch: the parent records both before dispatch and rejects any
other. The last hashes the raw bytes of each untracked file (`--no-filters`), so
a line-ending rule in `.gitattributes` cannot hide a change. The snapshot leaves ignored files out: when the tests read one (a `.env`, a local
config), hash it before and after too, and where you cannot, write "ignored
inputs not verified" in the report's production check.

The snapshot cannot see inside the excluded paths, and a changed `conftest.py`,
setup file or test helper can make failing tests pass. So the parent also lists
every changed or added path under them and reads each one that is not a test
or fixture. To catch a weakened test and a restaged one, it also takes the two
checks below before dispatch and again after the last edit, each command in its
own shell call: they share nothing, so no variable outlives a call. `<tests>`
here is all the locations, each quoted and space-separated, without the `':!'`
(`tests/ '*_test.go'`; an unquoted glob is expanded by the shell). The first
command stores the test files in a scratch index outside the repository and
prints one tree id. It fails closed: a git step that dies, or `<tests>`
matching no file, makes it exit non-zero and print nothing, and a run that
exits 0 without one id is not a result. It lists tracked files from the real index too, so a tracked file that
is also ignored is not missed, and it shows untracked, added and deleted files
in full, which a plain `git diff` does not. The second hashes the real index
with its flags, which the worker must not touch: its two outputs must match,
and a non-zero exit is not a result.
The tree ids are read back as literals. `git write-tree` leaves unreferenced
objects in the object database, which `git gc` removes.

```bash
( set -o pipefail; idx="$(mktemp -u "${TMPDIR:-/tmp}/idx.XXXXXX")" && { git ls-files -z -- <tests> && git ls-files -z -o --exclude-standard -- <tests>; } | GIT_INDEX_FILE="$idx" git update-index -z --add --remove --stdin && test -s "$idx" && GIT_INDEX_FILE="$idx" git write-tree; s=$?; rm -f "$idx"; exit $s )
( set -o pipefail; git ls-files -s -v | git hash-object --stdin )
git diff --no-renames --no-textconv --no-ext-diff <tree id before> <tree id after>
```

Read all of the last command's output. Every removed or changed line of an
existing test or fixture, every added skip, xfail or ignore marker, and every
added or deleted file needs a reason. A binary fixture shows only as changed:
name it and say why.

A non-zero exit from any command here is not a result. When the error names a
path (an untracked nested repository in production, a fixture file replaced by
a directory, a submodule that is not checked out), leave that path out by name,
rerun, review it by hand and name it in the report. When `<tests>` matches no
file (a typo, the wrong directory, or a repository with no tests yet), correct
it, or for the no-tests case skip the tree check and read every test file the
worker added in full. Run the commands at the repository root.

What these checks do not cover: ignored files (above); the contents of
submodules and nested repositories; the targets of symlinks that point outside
the tree; the mode of an untracked file; a line-ending-only change to a tracked file
where git normalizes line endings (`text=auto`, `core.autocrlf`), which commits
as no change; and the content of a file flagged
`assume-unchanged` or `skip-worktree` (the index hash shows a flag being set,
not later edits to a flagged file). They catch the mistakes of a cooperative
worker, not deliberate evasion through git configuration, filters or hooks.
Name in the report's production check which of these apply to the repository.

A worker that must commit in a worktree or clone of its own
(`cli-coding-subagents` requires it) is the one exception to the commit and
index bans: it may stage and commit there. Take both snapshots and both test
checks in that checkout, except that the index hash changes with its commits.
Require the last three snapshot commands to show no production change and
`git diff <HEAD it started from> HEAD -- . ':!<tests>'` to be empty. Then copy
back only the test and fixture paths. Merge its branch, as `cli-coding-subagents`
does, only if no commit on it touched another path
(`git log --format= --name-only <HEAD it started from>..HEAD -- . ':!<tests>'`
prints nothing): an empty endpoint diff does not rule out a commit that changes
production followed by one that reverts it. Without git, or in a repository with
no commit yet, copy the whole project before the first edit: afterwards
`diff -r` against the copy, leaving out the test paths and the named caches,
must show nothing, and the differences under the test paths are read in full,
opening every file that `diff` lists as present on one side only and every
file inside a directory it lists so.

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
  Use property or fuzz tests only where the repository already uses such a
  library, and only for a family of boundaries.
- Use deterministic clocks, seeds, fixtures, ports, and resources.
- Prefer semantic assertions to broad snapshots.
- A test that cannot name its distinct failure is not added.

## Output

Commands and paths, not narration.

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
