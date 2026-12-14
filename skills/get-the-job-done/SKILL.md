---
name: get-the-job-done
description: >
  Use when the user disputes that work is done ('you said it was done, but...', 'your
  wrap-up missed X'), asks if it was really tested, says stop recapping and finish, or
  wants to skip a failing check or call a requirement optional. Also at the start of
  sizeable work and before you report done.
license: MIT
metadata:
  author: Matanel Gordon
  inspired_by: https://github.com/Leonxlnx/unlazy
  source: https://github.com/MatanelGordon/skills
---

# Get the job done

The failure this exists for is not refusing to work. It is work that **looks**
finished: the done report at eighty percent, the scope that quietly shrank to
what was easy, the confident summary containing a number nobody checked, the long
session that drifted from building into describing what it had built.

*The anti-premature-completion framing and the gates-as-files idea are borrowed
from [the unlazy skill](https://github.com/Leonxlnx/unlazy), MIT. The format
here, the checker, and the deliberate omission of a Stop hook are new. Nothing
about this skill is endorsed by its author.*

---

## The rule

**Prove, don't promise.** A completion claim is worth exactly as much as the
command that re-establishes it. If you cannot name the command, you do not know
the thing is true — you remember that it was true once.

This is the same instinct as refusing to trust a subagent's `DONE`: a claim is
not evidence. Applied to yourself, it means the last thing you do before
reporting is re-run the checks, not re-read your own notes.

## At task start

Preserve the **original request** before paraphrases and implementation detail
start replacing it in memory. Add later user amendments without erasing the
original constraints. For work with real acceptance criteria, convert each
observable outcome into a gate before implementation. For a trivial edit, keep
the original request in view and skip the gates file; proportionality still
applies even when an always-on harness loaded this skill.

## GATES.md

A gate is a claim plus the command that proves it:

```md
# Gates: import pipeline

- [ ] Malformed CSV is rejected with a row number, not a stack trace
      CHECK: npm test -- test/import/malformed.spec.ts
- [ ] No debug logging reaches the bundle
      CHECK: ! grep -rn "console.debug" src/
- [x] Re-importing the same file is idempotent
      CHECK: ./scripts/verify-idempotent.sh fixtures/orders.csv
      EVIDENCE: 2026-08-22, exit 0, 0 duplicate rows on second run
```

Rules that make it work:

1. **Every gate has a CHECK, and the CHECK is a command.** A checkbox with prose
   underneath is a wish. The checker treats a missing CHECK as a failure, not as
   a pass, because an unverifiable claim is the exact thing being guarded against.
2. **The box is a claim; the CHECK is the proof.** Ticking it asserts you ran it.
   Re-running is what makes the assertion worth anything.
3. **Write gates before the work, not after.** Gates written afterwards describe
   what you happened to do. Gates written first describe what done means, which
   is the only version that can catch a narrowed scope.
4. **A gate names an observable outcome**, not an activity. "Wrote tests for the
   parser" is activity. "Malformed input is rejected with a row number" is an
   outcome, and you can tell whether it holds.

Task gates live beside the plan (`.plan/<name>/gates/<leaf>.md`) or in a root
`GATES.md` while the work is in flight, and are committed — a bar only you can
see holds nobody else to it. Standing invariants stay in the root `GATES.md` and
belong in CI.

Format details, where gates live, patterns for hard-to-check claims, and how to
gate things with no natural command: [references/gates.md](references/gates.md).

## Run the checker

The checker ships with this skill, which lives in whichever agent's skills
directory installed it — not in the repo you are working on. Locate it once:

```bash
CLAUDE_SKILLS_ROOT="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
CODEX_SKILLS_ROOT="${CODEX_HOME:-$HOME/.codex}"
COPILOT_SKILLS_ROOT="${COPILOT_HOME:-$HOME/.copilot}"
SK=$(ls -d "$CLAUDE_SKILLS_ROOT"/skills/get-the-job-done "$CODEX_SKILLS_ROOT"/skills/get-the-job-done \
        "$COPILOT_SKILLS_ROOT"/skills/get-the-job-done "$HOME"/.agents/skills/get-the-job-done \
        "$HOME"/.tabnine/agent/skills/get-the-job-done 2>/dev/null | head -1)

"$SK/scripts/gate-check.sh"                      # ./GATES.md, then ./gates/*.md
"$SK/scripts/gate-check.sh" path/to/GATES.md
"$SK/scripts/gate-check.sh" --only 'idempotent'  # one gate while iterating
"$SK/scripts/gate-check.sh" --timeout 300        # slow suites (default 120s)
"$SK/scripts/gate-check.sh" --quiet              # exit code only, for CI
"$SK/scripts/gate-check.sh" --json               # machine-readable
```

Gate files are read relative to the **current directory**, so run it from the
repo root (or the worktree) whose gates you are checking.

| Exit | Meaning |
|---|---|
| `0` | Every gate ran and passed |
| `1` | A gate failed, **or a ticked box turned out to be false** |
| `2` | No gates found, or a gate the checker refuses to trust |
| `40` | No readable gates file |
| `64` | Bad usage |

`REFUSED` is the label for anything unverifiable: a claim with no CHECK, an
empty CHECK, two CHECKs under one box, a typo'd checkbox. All of them exit `2`,
and `2` wins over `1` — an ambiguous file is a worse state than a failing gate,
because you cannot tell what it was supposed to prove.

**An empty gates file exits `2`, not `0`.** A checker that reports success over
zero gates is worse than no checker, because it manufactures the false confidence
the whole skill exists to prevent.

The `STALE` result is the one worth watching for: a box ticked earlier whose
check now fails. That is either a regression, or a box that was ticked on a
promise rather than a run. Both are worth knowing before you report.

### Two deliberate design decisions

**The checker never writes.** It does not tick boxes and does not record
evidence. That is what makes it safe to run from several agents in parallel
worktrees simultaneously — a checker that mutates the file it checks needs
locking, and locking that is subtly wrong corrupts the one artifact you trust.
Verified: six concurrent runs over one gates file leave it byte-identical and
return identical results.

So ticking the box and writing its `EVIDENCE:` line is your job, done after a run
you watched. That is not an oversight to automate away: a tick you place
deliberately is a claim someone made, which is the thing `STALE` can later
contradict. A tick the checker placed itself would only ever mean "the check
passed when it passed", which is what the checker already tells you.

**There is no hook that blocks you from finishing.** Enforcement that can
physically prevent a turn from ending is tempting and is the wrong trade: a
blocker you cannot cleanly remove is a worse failure than the premature "done" it
was meant to catch, because it fails closed on every future task. This skill is
discipline plus a checker you run. If it needs to be mandatory in a repo, put
`gate-check.sh` in CI, where a bad gate blocks a merge instead of a person.

## Decompose until leaves are checkable

Split work until each leaf is something you could gate: one coherent deliverable,
one outcome, one gates file. Layers above a leaf are decomposition and
integration — no real work happens there, so nothing there is "done" until its
leaves are.

Two things worth doing before any fan-out: fix the **contracts** (interfaces,
data ownership, naming, error conventions), and give each leaf a **fresh
context**. A leaf reasoned about in a context already full of four other leaves
gets the leftovers.

**Depth does not multiply effort.** It is tempting to believe that splitting a
task deeper makes an agent work proportionally harder. Measurement says
otherwise — the unlazy author's own six-run test found models treat depth as a
thoroughness dial and largely ignore the arithmetic, with a six-layer tree
costing roughly 1.0–1.5× a three-layer one rather than eight times. So decompose
for **structure and checkability**, which genuinely helps, and get the effort
guarantee from per-leaf gates instead, which is where it can actually be
enforced — the same author measures gate discipline moving effort 1.6–3.9× on
baseline tasks, the thing depth alone did not do.

## Alongside `deep-plan` and `parallel-build`

`deep-plan` already produces the raw material: verbatim critical-path test
commands, an edge-case table with a status per row, and a coverage statement.
**Those are gates that have not been written down as gates yet.** Converting them
costs almost nothing and turns a plan's acceptance criteria into something
runnable. Each edge-case row marked *covered* becomes one gate; each row marked
*unknown* is the gate you would otherwise have forgotten.

For `parallel-build`, the natural placement is one gates file per agent, checked
before its branch merges rather than after everything lands. An agent reporting
`DONE` is a claim; `gate-check.sh` run in its worktree is the evidence. This
composes with that skill's existing rule to run critical-path tests yourself at
the merge — gates make "the tests" a specific, enumerated list instead of a
habit. The checker never writes, so several agents can check their own worktrees
at once.

Neither skill is required. This one works standalone on any task big enough that
you might otherwise stop early.

## Removing or renaming something

Deleting or renaming a skill, file, script, flag, command or name is half a
change. The other half is everything that still names it, and the diff does not
show it: a README row, a line in another skill, the text inside an SVG, an eval
case, a test, a CI step, the installer, a link installed months ago, a line in
the user's own rules. None of it fails when you remove the thing. It fails
later, for someone else.

So the sweep is a gate, written before the removal like any other:

```md
- [ ] Nothing outside history files names `old-name`
      CHECK: git grep --untracked -nIw -e 'old-name' -- . ':!*CHANGELOG.md' ':!.plan/' ':!.adr/' ':!GATES.md' ':!gates/'; test $? -eq 1
- [ ] No installed link into this repo points at nothing
      CHECK: ! find -H ~/.claude/skills ~/.codex/skills ~/.copilot/skills ~/.agents/skills ~/.tabnine/agent/skills ~/.claude/agents -maxdepth 1 -type l -lname "$(pwd -P)/*" ! -exec test -e {} \; -print 2>/dev/null | grep .
```

Search every spelling (the name, its path, its slash command, its title) in
three places:

- **The repo:** code, docs, README tables, text in SVG and other images, eval
  cases, tests, other skills and agents, CI, the installer. History files (a
  changelog, plans, decision records) record what was true then and keep the
  old name.
- **Installed copies, links and callers:** every folder the installer writes
  (for skills `~/.claude/skills`, `~/.codex/skills`, `~/.copilot/skills`,
  `~/.agents/skills`, `~/.tabnine/agent/skills`, `~/.claude/agents`), and the
  scripts, aliases and scheduled jobs that call it.
- **The user's own files:** rules, `CLAUDE.md` and `AGENTS.md`, memory folders.

Every hit gets one of two outcomes, and the report says which, hit by hit:

- **Fixed in this change**, when it is in the repo: the row deleted, the
  reference renamed, the CI step removed.
- **Handed to the user**, when you may not edit it: its path and the one action
  that clears it ("`~/.claude/rules/x.md:12` names it: delete the line").

"Will dangle" and "will fail" are not outcomes. They are hits nobody dealt
with, in your own report or in someone else's, and so is a removal reported
with no sweep at all.

## Drift: when you have stopped working

Long runs fail by turning into narration. Signals, in rough order of severity:

- You are writing about the work more than doing it.
- You are restating what you already did instead of starting the next thing.
- The remaining items are the hard ones and you keep re-planning them.
- You are polishing something already passing its gate.
- You are about to write "should be straightforward" about work you have not done.

The recovery is mechanical: name the single next unchecked gate, and do only that.

## Forgotten-work sweep

`gate-check.sh` proves only what somebody remembered to put in `GATES.md`. A
perfectly green gates file can coexist with a forgotten requirement, caller,
document, migration, or untracked file. Before any completion claim, run a
second proof with **two separate passes**:

### Pass 1 — contract reconciliation

Re-read the original request and every user amendment. Make a one-to-one ledger
of its deliverables, constraints, negative requirements, and promised follow-up.
For each item, point to shipped evidence, a passing gate, or an explicit user-
accepted deferral. Also reconcile the plan, reviewer findings, subagent reports,
and every unchecked or waived item. A sentence in the final summary is not
evidence that the work exists.

### Pass 2 — artifact and delivery sweep

For repository-changing work, inspect the final `git status` and diff, including
untracked files, then trace each changed public surface outward. Check the
applicable callers, exports, docs/examples, configuration, CI, migrations,
generated assets, packaging, release metadata, and platform variants. Search
the changed scope for temporary markers or disabled proof such as `TODO`,
`FIXME`, placeholders, focused/skipped tests, and `|| true`; judge each hit in
context instead of banning those strings globally.

For non-repository work, inspect the actual artifact, output, or external state
that is supposed to have changed and its applicable delivery surface. Do not run
Git checks merely because the always-on harness loaded this skill. On a trivial
task the two passes can be compact — re-read the exact ask, then inspect the one
changed artifact — but they remain two distinct checks.

Both passes must be independently clean. If either pass finds an omission,
write or amend the missing gate when the work is gate-sized, do the work, rerun
the affected checks, and then restart at **Pass 1** and continue through **Pass
2**. Rechecking only the pass that found the omission is incomplete. Do not
convert a newly discovered omission into a caveat and call the task done. If the
omission cannot be completed within the user's authority or scope, name it
precisely and ask for the decision; it remains not done until the user accepts
the deferral.

## Before you report done

1. If the task has gates, re-run `gate-check.sh`. Not from memory — actually run
   it. Do not create a gates file after a trivial task merely to satisfy this list.
2. Any `FAIL`, `TIMEOUT`, `STALE`, or `REFUSED` means not done. Say which,
   plainly, and name the gates rather than the count.
3. Compare what shipped against the **original** ask, not your latest summary of
   it. Paraphrase drift is how scope quietly shrinks.
4. Run both passes of the forgotten-work sweep. A finding reopens the task; after
   fixing it, repeat both passes.
5. State only user-accepted deferrals and confirmed non-goals. Anything else
   discovered but unshipped remains a defect and keeps the task open.
6. If anything was removed or renamed, the sweep gate passes, and every hit you
   could not fix is in the report with its path.

## Anti-patterns

| Anti-pattern | Why it fails |
|---|---|
| Reporting done without re-running the checks | You are reporting a memory, not a state. |
| A gate with no CHECK | An unverifiable claim, which is what this guards against. |
| Ticking a box because the work "should" pass | The tick asserts you ran it. Run it. |
| Writing gates after the work | They describe what you did, so they cannot catch a narrowed scope. |
| Gates that name activity, not outcome | "Wrote tests" is true even when the tests assert nothing. |
| Treating an empty gates file as a pass | Manufactures exactly the false confidence being guarded against. |
| A checker that ticks its own boxes | Needs locking, corrupts under parallel agents, and marks its own homework. |
| A hook that blocks the turn from ending | Fails closed on every future task; worse than the problem. |
| Splitting deeper to force more effort | Measured not to work. Split for checkability instead. |
| Deciding a failing gate was "not really required" | Renegotiating the bar at the moment it binds is how eighty percent becomes done. |
| Reporting pass rates instead of failures | "9 of 11 gates pass" buries which two, and the two are the message. |
| Removing something and reporting that its references "will dangle" | Naming the damage is not dealing with it. Sweep, fix, and list what you could not fix. |
| A grep of the repo as the whole sweep | Installed links and the user's own rules name it too, and a repo grep reaches neither. |
| Treating green gates as proof that nothing was forgotten | Gates cannot cover a requirement nobody wrote down. Reconcile the request, then sweep the repository and delivery surface. |
| Listing a newly found omission only in the final summary | Discovery reopens the task. Fix it and rerun both passes, or obtain an explicit deferral. |
