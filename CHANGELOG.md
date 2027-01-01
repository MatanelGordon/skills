# Changelog

## 1.28.0 — 2026-12-30

- New agent `test-hardener`: the worker for `development-workflow`'s
  test-hardening stage. It preloads the `test-hardening` skill, which holds the
  procedure, the boundaries (tests and fixtures only; no commit, push or index
  edit; no change to production, runner configuration or thresholds; no
  mutation testing even when asked; no coverage number as a goal), the quality
  rules and the report, so each lives in one place. The agent file is a short
  description and a short body: fresh eyes, its input, that it works in the
  parent's checkout and dispatches no other agent, and that its reply is the
  skill's report. It runs at `high` effort: the tools show where to look, but
  whether an assertion proves anything is a judgement, and no measurement yet
  supports less. Its eval set (9 cases) is in
  `evals/agents/test-hardener.evals.json`. The README, the two hero and two
  install-flow diagrams now count 3 agents. It needs the `test-hardening`
  skill installed: without it the agent says so and stops, and the workflow
  falls back to a fresh worker that follows the skill.
- `test-hardening` uses a coverage report only to find where to look (an
  uncovered changed line is a lead, never a target) and searches the tests
  before calling a risk unproved. Its boundaries now live in the skill, so a
  fallback worker holds them too: tests and fixtures only, nothing installed,
  no flag or environment variable that changes a threshold, a skip or what
  counts as a failure (one exception: coverage collection may be switched off
  for narrow and repeat runs where the default options enforce a threshold,
  and the report says so), never push and never run mutation testing, even
  when asked, and never commit, stash, reset, switch branches or touch the
  index, except that a worker dispatched into a checkout of its own, which
  `cli-coding-subagents` requires, may stage and commit there. Each
  added test runs several times in a row, five when that is cheap and never
  fewer than two, and those runs finish before the one full-suite run, so that
  run covers the final tests. A test that varies is either flaky (fixed or
  left out) or has found a race in production (returned as a defect). A new
  "Production snapshot" section replaces the vague hash check with four exact
  git commands, using only git, run at the repository root before the first
  edit and after the last: they must print the same output, so an edit, a new
  file, a changed untracked file, a restaged file, a commit of production
  code or a switch of branch all show (the status is the `--porcelain=v2`
  form, which prints the staged object ids; the untracked hash reads raw
  bytes, so a line-ending rule cannot hide a change). Ignored files the tests read are hashed too, or the
  report says "ignored inputs not verified". The snapshot cannot see inside
  the excluded test paths, so the parent also reads the changed paths there (a
  changed `conftest.py` is not a test) and takes two test checks before
  dispatch and after the last edit, each in its own shell call so that no
  variable outlives it: a tree id from a scratch index outside the repository
  (tracked, tracked-but-ignored and untracked test files, in full, so
  untracked, added, deleted and binary changes and added skip markers show)
  and a hash of the real index with its flags, which the worker must not
  touch. Both fail closed: a git step that dies, or test locations that match
  no file, gives a non-zero exit and no id, where a plain `;` chain printed the
  empty-tree id and exited 0, and the skill says what to do after a non-zero
  exit. It also says what the checks do not cover (ignored files, submodules
  and nested repositories, symlink targets, the mode of an untracked file,
  line-ending-only changes where git normalizes them, flagged files) and that they catch a cooperative worker's
  mistakes, not deliberate evasion. Without git, a copy and `diff -r`, with the
  named caches left out and the test paths' differences read in full. A test
  runs the commands in separate plain bash processes against a temporary
  repository, including the restaged-file, tracked-but-ignored, nested-glob,
  fail-closed (an outside pathspec, a submodule, no match, a subdirectory, an
  unreadable index), index-flag, line-ending and branch-switch cases, and the
  import check for a worker that commits: its branch is merged only when no
  commit on it touched a path outside the tests, since an empty endpoint diff
  hides a production edit that a later commit reverts, and three cases (11 to 13) join the
  skill's eval set. The report's FINAL line
  carries the repeat runs.
- `development-workflow`: stage 4 hands hardening to `test-hardener` where it
  is installed. The parent takes the production snapshot, keeps its `HEAD` and
  takes the two test checks before it dispatches, takes them again afterwards,
  requires the snapshot and the index hash to match, reads the diff of the two
  tree ids (every removed or changed line of an existing test or fixture,
  every added skip marker and every added or deleted file needs a reason),
  checks the suite is green, and only then integrates. A new section, "Effort
  when you delegate", sets effort by who checks the output: a gate (plan,
  review verdict, safe-to-delete call, mutant triage) stays at `high` or above
  and at the session's level if that is higher, a plan at `xhigh`; code and
  tests stay at `high` or above; only work a command or a later gate checks
  may drop to `medium` or `low`. `deep-plan`'s and `cli-coding-subagents`' own
  levels win where they are higher. A subagent's `effort` field is a default,
  not a floor, so the section says to pass `effort` at the spawn call, the
  higher of the floor and the session's level, when a gate or code would run
  below its floor or when the level cannot be told (`plan-reviewer` and
  `code-archaeologist` set none). `CLAUDE_CODE_SUBAGENT_EFFORT` applies only
  when neither a field nor a parameter is set; if the session's own level is
  unknown, the floor goes to any agent that would not inherit it (its own
  field unless that is already at or above the floor, another model, the
  variable) and nothing to one that would, and the report says so. `CLAUDE_CODE_EFFORT_LEVEL` overrides all of it. The rule
  covers delegated work only: this repository's skills carry no effort field
  (the validator rejects one), and a skill's text cannot change the effort of a
  stage the agent runs itself. Four new eval cases (20 to 23) check it, and a
  test pins the rule, the snapshot commands, the agent's `effort`, `skills` and
  tool list, and the agent counts in the README and diagrams.

## 1.27.0 — 2026-12-26

- New skill `functional-go`: the `functional-*` discipline in Go terms, in 200
  lines of mostly examples. Sealed interfaces for states, made exhaustive by
  `gochecksumtype`; typed errors and sentinels instead of `nil, nil` or
  matching error text; types that can only be built by parsing; slices and
  maps cloned at boundaries; `now` passed into logic. It adds no `Result[T]`
  and no helper library, because `(T, error)` already is errors as values.
  Every Go block in it compiles and passes `go vet` and the golangci-lint
  config it recommends, and deleting a `case` makes that config fail.
- README: record spf13/go-skills (Apache-2.0, Steve Francia). Its `go` skill is
  installed as independent copies for Claude Code, Codex and Copilot, pinned
  to `050ab39` with the license and attribution; `functional-go` builds on it.
- `functional-typescript` and `functional-python` descriptions are about a third
  shorter, so the 26-skill list fits its 8,000-character budget (it had 26
  characters free). They keep their trigger words and drop the "optional
  fields valid only together" and "Gives …" clauses. On the free Nemotron 30B,
  choosing from the full skill list, 3 attempts per eval prompt, positives went
  from 7/30 to 13/30 (TypeScript) and 2/27 to 10/27 (Python). The Python
  near-miss question now triggers the skill 2/3 times (0/3 before); the
  TypeScript one triggered 3/3 in both.

## 1.26.3 — 2026-12-21

- `impeccable-lite capture --browser <path>` now works when the browser is
  outside browser-capture's fixed search paths. The doctor check that runs
  before each capture was not given `--browser`, so it reported no browser and
  the capture never started; it now checks the same browser the capture uses.

## 1.26.2 — 2026-12-21

- README: record `in-your-own-words` from PSTACK (cursor/plugins, MIT, Lauren
  Tan), now installed as independent copies for Claude Code, Codex and Copilot,
  pinned to `6e5454d` with attribution. You run it as `/in-your-own-words`; it
  restates your goals and the problem you are solving. The Codex copy adds
  `agents/openai.yaml` so Codex never runs it on its own. Nothing is vendored.

## 1.26.1 — 2026-12-19

- `cli-coding-subagents`' wrapper check keeps its report when a daemon that a
  startup file detaches keeps writing into the check's temporary folder: the
  folder's removal can no longer fail the check, which used to fall back to
  `NOT CHECKED`. A new test pins that startup files never write into the
  project. The `pgrep` that tells whether a wrapped codex run has stopped no
  longer matches a worktree whose name starts with this one's.

## 1.26.0 — 2026-12-18

- `cli-coding-subagents`' pre-flight now asks the user's own shell (bash or
  zsh, run interactively and as a login shell, cut off after 8 seconds) whether
  `codex` or `copilot` is an alias or a function rather than the CLI itself,
  such as a wrapper that runs agents in a terminal multiplexer. Each one prints
  a `WRAPPED` line with the shell flags that found it, and the agent asks once
  whether workers launch through the wrapper or straight to the CLI;
  `CLI_SUBAGENTS_LAUNCH=direct` or `=wrapper` answers for good, and `direct`
  skips the check. The shell writes its answer to a file made for it, whose
  path is part of the question, so nothing its startup files print, set
  (zsh's CLOBBER off, as Prezto sets it) or leave running can bury, misdirect
  or delay it, and every process left in the check's session is stopped
  afterwards. A shell other than bash or zsh tells the agent to ask the user.
  Every dispatch line now starts with `command codex`, so a wrapper loaded into
  the agent's own shell never catches a worker by accident, and pre-flight's
  own calls skip wrappers too. `references/invocation.md` shows the launch
  through the wrapper and says resumes always launch directly; the worker's
  status file gains a `QUESTION:` line, since a wrapper can swallow the final
  report. `--json` lists wrappers under `wrappers` and `wrapper_check`; the
  exit code is unchanged.

## 1.25.1 — 2026-12-18

- `worktree-ports.mjs`: a SIGINT or SIGTERM that lands while a run is busy now
  ends it with 128+signal instead of being lost (the lock was always freed).
  On Windows, a token file another program holds open is waited for instead
  of replaced, so a worktree's own server never makes it give up its block.
  New tests pin the held-first order, the walk out of nested submodules and
  the owner check for a worktree folder that lost its `.git`.
- `mutation-testing` passes the block to the engine on its command line, and
  an engine running workers in parallel lets each server a test starts listen
  on port 0, or runs one worker: worker numbers are no guide, because
  StrykerJS numbers each restarted worker anew.
- Known limit, now written in the script's header: a worktree made from a
  submodule itself claims ports apart from the project's own worktrees, so the
  two can draw the same block (about 1 in 1000 for a pair).
- The signal test fails at once, instead of hanging, when the run ends before
  it takes its lock.

## 1.25.0 — 2026-12-18

- Added worktree port claims to `development-workflow`. In a linked git
  worktree, the agent first claims its own block of ten ports with
  `scripts/worktree-ports.mjs`, starts every service and points every test at
  those ports only, and gives each worker it dispatches a block of its own.
  Agents in parallel worktrees of one repository no longer collide on default
  ports, and no test passes against another worktree's server. A worktree keeps
  its block across runs, and every port is checked free when the block is
  claimed. Worktrees claim through files in the repository's git folder,
  written and then checked for rivals, so no working tree shows them; runs for
  one worktree take turns behind a lock file, so they all print the same block.
  A removed worktree frees its block, and a failed run keeps the block it had.
  A worktree made again at the same path probes its old block like a new one,
  and inside a submodule of a linked worktree the claim is made for that
  worktree. The idea follows Conductor's per-workspace port range, worktrunk's
  `hash_port` and wtdev; none of them is a dependency.
- `cli-coding-subagents`' prompt template gains a Ports section for workers
  whose task starts or tests a server, and `test-hardening` and
  `mutation-testing` claim ports for scratch worktrees whose tests reach a
  server.

## 1.24.1 — 2026-12-15

- Made the always-on `get-the-job-done` harness lighter. It now loads the skill
  once, only for sizeable work, and asks for the forgotten-work sweep before the
  agent reports done. The old text asked for the skill at the start of every task
  and again before every completion claim, up to about 8,600 tokens per task,
  which contradicted the skill's own "sizeable work" description.
  Re-run the installer to update the Codex and Copilot copies; linked Claude Code
  and Tabnine files follow `git pull`.

## 1.24.0 — 2026-12-14

- Added non-blocking, always-on `get-the-job-done` instruction harnesses for
  Claude Code, Codex, GitHub Copilot, and Tabnine. Claude and Tabnine use
  ownership-aware dedicated files. Codex and Copilot receive hash-owned blocks
  in their session-wide instruction files; Codex honors `AGENTS.override.md`
  precedence. Custom Claude, Codex, and Copilot configuration homes are honored.
  Rewrites are atomic, preserve CRLF and file modes, back up existing personal
  files, and fail closed on edited, malformed, linked, or hard-linked content.
- Added a two-pass forgotten-work sweep after ordinary gate verification. The
  first pass reconciles every original requirement and later amendment; the
  second inspects the applicable artifact and delivery surface — repository
  status/diff, callers, docs, configuration, CI, migrations, packaging, release
  metadata, platform variants, and temporary markers for code changes; the
  actual output or external state for other work. A finding reopens the task and
  both passes repeat after the fix.
- Closed a gap between that sweep and `development-workflow`'s review gate:
  production code changed by the sweep after review cleared now gets another
  review pass, within the same four-pass cap. When all four passes are used, the
  agent stops and asks the user.
- Added behavioral eval cases for green gates that omitted requirements and a
  green implementation that still contains focused tests, untracked delivery
  files, and TODO work. Installer integration tests cover native paths,
  idempotence, conflict preservation, backups, malformed markers, and clean
  uninstall, while package validation now includes the harness sources.
- `doctor`, `install` and `uninstall` treat a harness link like a skill link: one
  that points into this repository and whose target is gone is reported with
  the right fix, and pruned by the next install or uninstall.

## 1.23.1 — 2026-11-30

- **Eval sets moved out of the skills, into `evals/` at the repository root.**
  Every skill shipped its eval set inside it, so the installer delivered 344
  eval files (695 KB, whole fake projects among them) to everyone who installed
  a skill, and the npm package 346 (the agents' two as well). Each skill's eval
  set is now at `evals/<name>/` and each agent's at
  `evals/agents/<name>.evals.json`, moved with `git mv`, with not one byte
  changed. A copy install of every skill and agent drops from 452 files
  (1.67 MB) to 108 (0.98 MB); the npm package from 495 files (2.02 MB unpacked)
  to 151 (1.37 MB).
- **`npm run eval:stage -- [name...]`** rebuilds the layout the external
  evaluators read: `.tmp/eval/skills/<name>/` is the skill with its eval set
  copied back in as `evals/`, byte for byte what the skill folder held before
  this change, so `files` paths in the cases are unchanged. With no name it
  stages every skill and agent. It builds in a partial folder and moves the
  result into place only when every copy succeeded, putting back what it
  replaced if a move fails; it copies a link as what it points at, and runs one
  stage at a time on a machine. `/.tmp/` is git-ignored.
- `npm run validate`, `npm run normalize-evals` and `npm run eval` read the new
  layout directly. Validate now fails if an eval set is back inside a skill or
  beside an agent, if a set in `evals/` has no skill or agent of that name (left
  behind by a removal or a rename), or if a skill is named `agents`; it still
  syntax-checks code inside eval sets. A package test fails if the npm package
  would ship any eval file.
- `council`'s `verify-live-smoke` finds its scenario in a staged copy or in the
  repository checkout (which a symlinked install reaches), and an installed copy
  now says where the scenario is instead of failing on a missing file. Tests in
  `development-workflow`, `mutation-testing` and `visual-plan` read eval sets
  from `evals/`. `EVALS.md`, the README and `tools/planning-eval` describe the
  new layout and the staging step.

## 1.23.0 — 2026-11-24

One release for the improvement pull requests merged together on
`integration/skills-improvement`, plus the routing changes made on top of
them. Each pull request bumped the version on its own; their notes are kept
below, one section each, in merge order.

### Review convergence in `development-workflow` (#4, written as 1.22.2)

- Changed `development-workflow` review from a one-shot check into a bounded
  convergence gate: at least two fresh full-diff passes, mandatory re-review
  after review-driven production fixes, explicit severity dispositions, and a
  fail-closed stop after a fourth unsuccessful pass.
- Updated the README workflow graph, light/dark scale illustration, stage guide,
  and skill registry summary to show the review/fix/test loop, minimum pass
  count, and escalation path.
- Added deterministic policy regressions and agent eval cases for a clean first
  pass, an incomplete first review fix, and failure to converge by the four-pass
  cap.

### Pull-request review mode in `development-workflow` (#5, written as 1.22.3)

- Added an opt-in pull-request review mode to `development-workflow`. The skill
  asks once, with the plan, whether the change should be reviewed through a pull
  request. When the answer is yes it pushes the branch and opens a draft pull
  request after test hardening and before the first review pass, pushes each
  review fix as a new commit, and marks the pull request ready after
  verification. It never merges without explicit permission. With no answer the
  mode stays off, because a push cannot be unsent and a local branch can still
  become a pull request later.
- Rewrote the `development-workflow` description to lead with its trigger and
  fit in 300 characters.
- Added contract tests for the mode and four eval cases: asking, opening the
  pull request at the right moment, the unanswered default, and not merging.

### Short skill descriptions (#8)

- **Shortened every skill description to a routing line.** The 27 descriptions
  totalled 14,636 characters, and Claude Code and Codex fit about 8,000 in the
  skill list, so with every skill installed the descriptions were cut. In 25 of
  them the "use when" part was missing or ended after character 60, which is
  all some agents show. The 26 descriptions outside `development-workflow` now
  open with the trigger, hold at most 300 characters, and name what only that
  skill does; all 27 total 7,327. Only `description:` blocks changed. No skill
  body, reference, script or eval was touched.
- **The validator enforces both limits.** `npm run validate` fails a description
  over 300 characters and fails the collection once all descriptions together
  reach 7,500. Regression tests pin each boundary and that a folded description
  is measured after its lines are joined. The old 1,024-character check is gone:
  the new limit is stricter.
- The validator now reads a description in every YAML form. It used to read
  only `>` and `>-` blocks, so a `|` block, a plain value continued on the next
  lines, or an empty `description:` was measured wrongly and could pass any
  limit. No skill here used those forms.

### Eval format standard and loadable eval sets (#10)

- **Added an eval format standard, [EVALS.md](EVALS.md).** One `evals.json`
  shape now loads as committed in the repo runner, agent-skills-eval and
  SkillEvaluator. Two evaluation runs had shown that neither external tool
  graded a single assertion (they read `assertions`; the datasets had only
  `expectations`), and that three datasets could not be staged at all. The
  standard also sets rules for case count, case size, fixtures, container
  dependencies and assertion wording, with the tool behaviour and published
  guidance each rule rests on.
- **Added `npm run normalize-evals`.** It mirrors `expectations` and
  `assertions`, adds the `files` list a case was missing, moves inline text,
  `{path, content}` objects and misplaced fixtures to
  `evals/files/<case id>/`, and orders the keys. A second run changes nothing.
  It never overwrites a fixture that differs (compared byte for byte), never
  guesses between two lists that disagree, and never rewrites a file with a
  duplicated key. It places every fixture before it rewrites `evals.json` and
  removes a moved source only after, writing each fixture under a temporary
  name first, so an interrupted run is finished by rerunning it. A source it
  cannot remove is reported, not left silently.
- **`npm run validate` now enforces the format.** A case with no assertions, a
  fixture path that does not resolve, a fixture that is (or sits in) a
  symlink, is binary or over 64 KB, or has a name Windows rejects,
  `assertions` and `expectations` that differ, or a duplicated key fails
  validation. Fewer than six cases, no negative case, or a case with fewer
  than 2 or more than 5 assertions is printed as a warning.
- Normalised all 27 skill eval files and both agent eval files. Fixtures moved
  from `evals/fixtures/` to `evals/files/` in development-workflow,
  mutation-testing and test-hardening.

### visual-plan rework and slimmer functional-csharp (#7)

- **Rewrote `visual-plan` around two Markdown files.** It now writes a plan
  into `.plan/<name>/` as `plan.md` for the implementing agent, in
  `deep-plan`'s format and still owned by `deep-plan`, and `review.md` for the
  user: at most 500 words, with linked SVG diagrams, the questions that need
  the user's call (`Q1`, `Q2`), the choices already made and the risks. Open
  questions, with a recommendation and a default, sit under the plan's
  existing "Risks and unknowns" heading, so no second plan format exists; an
  answer is written back as `answered <date>: <answer>`. `SKILL.md` went from
  30,424 to 6,303 characters, and the Markdown an agent may load from 68,212
  to 12,650.
- Removed the hosted Agent-Native Plans workflow from `visual-plan`, with its
  four reference files and `agent-native-skill.json`. That text came from
  Builder.io's MIT-licensed `@agent-native/core` skill; the replacement is
  written from scratch and needs no connector or account. This also clears
  the two email-address findings and the unexpected-file finding from
  SkillEvaluator.
- Credited Builder.io in the README and in `visual-plan`'s frontmatter
  (`inspired_by`): versions up to 1.22.1 were based on the `visual-plan`
  skill in its MIT-licensed `@agent-native/core`.
- Added `visual-plan/scripts/check-review.mjs`, a dependency-free checker with
  50 tests: both files exist, the review links the plan, every linked SVG
  exists, parses as namespace-aware XML and refers to nothing outside itself,
  no SVG is pasted inline (GitHub strips it), the review is within its word
  budget, and every question and ADR in the plan appears in the review. The
  diagram rules in `references/diagrams.md` ask for one adaptive SVG per
  diagram, a format checked by rendering it in light and dark.
- **Slimmed `functional-csharp`** from 16,369 to 11,971 characters. The
  five rules keep their inline examples; the `Match` walkthrough, pattern
  matching, the ErrorOr chain, pipelines, the parameter-record example and the
  Decider code moved to `references/`, including a new `patterns.md`. The
  union section no longer repeats `references/unions.md`. Added one line the
  evals already tested for: mutation that never leaves a function is fine.
- **Updated `functional-csharp` for C# 15 on .NET 11** (released 10 November
  2026): mark a state hierarchy `closed`, or use `union` for one of several
  existing types, and the compiler checks the switch; the private-constructor
  hierarchy, the `UnreachableException` arm and `Match` stay as the advice for
  .NET 10 and earlier. Corrected two claims: `ImmutableList<T>` supports list
  patterns except a captured slice, and CS8509 fires on a switch expression
  without a `_` arm, not on every switch.
- **`deep-plan` now writes the review too.** After `plan.md` it writes
  `review.md` and `diagrams/` beside it, the `visual-plan` way, and puts every
  question only the user can settle on a `Q<n>` line under "Risks and
  unknowns", with a recommendation and a default. Its description is
  unchanged; a new eval case (11) checks for the review.
- **Plan files are never force-added.** `deep-plan` asks git first
  (`git check-ignore -q .plan/<name>/plan.md`): where `.plan/` is not
  ignored it commits `plan.md` with its change; where it is ignored it commits
  no plan files, uses no `git add -f` and no `.gitignore` edit, and says once
  that the plan stays local. `visual-plan` follows the same rule for
  `review.md` and `diagrams/`. A new `deep-plan` eval case (12) checks it.
- `visual-plan` ships its worked example, a review of the council plan with
  two diagrams, in `assets/examples/council-protocol-hardening/` instead of
  force-adding it under `.plan/`.
- Rewrote both skills' eval sets in the shared format: 12 cases for
  `functional-csharp` (the 4 existing ones, 7 for rules that moved or
  shrank, 1 negative) and 6 for `visual-plan` with fixtures, a container
  definition and a grader that prints each trial's files for the checker.

### One CLI-subagent skill, and parallel-build refocused on splitting work (#9)

- **Merged `openrouter-cli-subagent` into `cli-coding-subagents`.** One skill
  now covers running a coding worker through the codex, copilot or OpenRouter
  (`ori`) CLI. OpenRouter is a mode whose detail lives in
  `references/openrouter.md`, and the three `ori-*.sh` helpers moved into the
  merged skill's `scripts/`. SkillEvaluator had the two descriptions at 0.88
  similarity. The old directory is gone, so a link to it from an earlier
  install now dangles; `install-skills doctor` lists it.
- **Refocused `parallel-build` on how to split a job between workers:** which
  pieces are independent, who owns which files, what has to land first, how
  many run at once, and how the run is tracked and resumed. Parallel is the
  default for independent pieces. A quick split (an ownership table and one
  dispatch) covers pieces that share no file; the three-phase build keeps its
  precondition of an approved `deep-plan` plan. Everything about running a
  single worker now lives only in `cli-coding-subagents`.
- Workers get a git worktree automatically whenever the project is a git
  repository. `wt.sh` exits 4 outside one, and the skill says what to do then
  (in the new `references/worktrees.md`, with the `wt.sh` exit-code recovery).
- Both `SKILL.md` files stay under 16,000 characters, the read cap OpenClaw
  applies below 100K tokens of context; the old OpenRouter skill was 19,329.
- Added `wt.sh rundir <name>`: a place for the prompts, logs and status files
  of a run that has no plan directory, beside the worktrees and outside the
  repository (in the project's `.sa-runs/` when there is no git).
- `codex-session.py` reads the sessions of `$CODEX_HOME`, so a worker that ran
  under `ori codex` can be resumed.
- Fixed the documented `codex exec resume` command. codex-cli 0.170.0 rejects
  `--color never` after `resume`; it now comes before.
- Fixed `ori-codex-home.sh` replacing all three links on every run instead of
  leaving correct ones alone.
- The installed skill is located by one resolver block that accepts a copy
  only when all six helpers are executable. The shorter form used by two of the
  three skills took the first directory that existed.
- Added `skills/cli-coding-subagents/tests/scripts.test.mjs`: 23 tests over the
  helpers' exit codes, the capability and wallet checks, and the resolver block.
- Rewrote both eval sets in the eval standard. `parallel-build`'s cases were
  whole builds that no agent finished; each is now one step with its inputs
  supplied as fixtures.
- Both descriptions are under 300 characters (288 and 297, from 497, 827 and
  712) and start with their trigger.

### Planning-context evaluations for adr, bookkeeper, research-first and confidence-ranker (#6)

- **Evals that give `adr`, `bookkeeper`, `research-first` and
  `confidence-ranker` something to consult.** Their cases ran in an empty
  workspace: no decision record, no memory entry, no helper, no history. Both
  arms then scored the same and the result said nothing about the skills. Each
  of the four now carries a small repository under `evals/environment/fixture/`
  that the evaluation image builds into a git checkout and starts the agent
  in, with cases that ask for a plan which one fact in that repository must
  change: a decision record that rules out the obvious design, a memory entry
  naming the only runner a test passes on, a retry helper that already exists,
  two commit messages that explain code that looks removable, a config file
  that loads a "dead" module by name, a pinned version that contradicts the
  request.
- **Added `tools/planning-eval`.** It reads a finished SkillEvaluator Tier 3
  run folder and reports, per attempt and without a grader model, whether the
  skill was loaded, whether a tool call opened the place the fact lives in,
  and whether the final reply reflects the fact. `npm run test:planning-eval`
  runs its tests, which also check that no planted-fact prompt gives its fact
  away. CI runs them in the validate job.
- Rewrote the four eval sets in the eval format standard (`assertions` and
  `expectations` identical, `files: []`, a negative case marked
  `expected_skill: null`). Cases that only made sense in an empty repository
  are retired and their ids are not reused: `adr` 2 and 3, `bookkeeper` 2,
  `research-first` 2, `confidence-ranker` 1 and 3.
- **Measured, and no skill text changed.** On `nvidia/nemotron-3-nano-30b-a3b`
  as a Claude Code agent, none of the four skills changed the plan: installed,
  none loaded on a planning prompt (0 of 23 attempts); loaded by a slash
  command, they found the planted fact in 2 of 24 attempts, as often as the
  agent did without them. A body change was tried for each skill against its
  observed failure and measured the same way; none passed the bar set in
  advance, so none ships. Figures and raw output are in the pull request.

### Removal and rename sweeps (#12)

- **Removing or renaming something now includes sweeping for what still names
  it.** `get-the-job-done` gains a rule: a removal or rename is not done until
  a sweep gate passes (a search that must come back empty outside history
  files) and every hit is fixed or listed for the user with its path. The sweep
  covers the repo (README tables, SVG text, eval cases, tests, other skills,
  CI, the installer), installed copies and links in every agent folder, and the
  user's own rules and memory. "It will dangle" is named as an anti-pattern.
  Four new eval cases (16 to 19): a removal, a flag rename, an agent report
  with dangling leftovers, and a negative case.
- `npm run validate` now fails when a current file names a skill that used to
  be under `skills/` and is not any more: by path (`skills/name`,
  `../name/SKILL.md`) anywhere, and a hyphenated name in any form. A
  single-word name (the retired `rank`) counts only as a path or, in docs, a
  `[rank](…)` link, because `` `rank` `` and **rank** are ordinary words there;
  that is the one form the check misses. Retired names come from git
  history, so committed and uncommitted removals and the old side of a rename
  are all caught with no list to maintain. `CHANGELOG.md` files, `.plan/` and
  `.adr/` are exempt. CI now checks out with full history, which the check
  needs, and a shallow clone under CI is reported instead of passing silently.
  Where git history cannot be read (an export or tarball without `.git`, a
  repository with no commits), validate prints a warning that the check was
  skipped and why.
- `npm run install-skills` (and `uninstall`) prune links in the chosen agent
  folders that point into this repo's `skills/` or `agents/` and whose target
  is gone, printing each one. A real file or folder, a live link, a link
  elsewhere, and a target that exists but cannot be read are never touched.
  `doctor` now says so for such links. Running `install` from a branch that
  lacks a skill prunes that skill's link; installing again from the branch
  that has it restores it.

### Routing fixes

- **Folded `tui-builder` into `terminal-ux`.** A 30B model sent seven of
  tui-builder's own resize requests to terminal-ux: both skills covered Ink,
  resize and redraw. Its rules now live, unchanged, in
  `terminal-ux/references/full-screen-and-resize.md`, which terminal-ux points
  to for full-screen setup and resize bugs; its eight eval cases are
  terminal-ux cases 12 to 19; the two that were tui-builder's negative cases
  (a plain CI table, a `--json` flag for a pipeline CLI) are positive cases
  now, because plain CLI output is terminal-ux's own ground. The collection
  is 25 skills. A link to `tui-builder` from an earlier install now dangles;
  `npm run install-skills` prunes it (#12).
- **Rewrote five descriptions so the trigger a user would type comes first.**
  `functional-typescript` and `functional-python` now open with their
  language ("writing or changing TypeScript or JavaScript modules, domain
  models or error handling") and the code smells they address, instead of
  the generic verbs ("new modules", "handlers") that matched TypeScript
  trivia, a Python file and an Ink chart in an earlier routing test.
  `get-the-job-done` opens with the user's pushback ("you said it was done,
  but..."), not with "define runnable completion gates"; to fit 300
  characters it no longer names lowering a threshold. `bookkeeper` opens with
  facts to keep for next time and no longer names today-only state, which
  pulled such requests in. `terminal-ux` names the resize and full-screen
  symptoms itself. None points at a sibling skill. On a held-out routing set
  (a 30B model, 125 requests, 5 attempts) the four problem areas went:
  functional 0.34 to 0.52, done 0.26 to 0.29, memory 0.65 to 0.80, and
  terminal 0.52 to 0.46, down.

### Integration

- Ran `npm run normalize-evals` over the merged tree: the three
  `development-workflow` cases #4 added gained their `assertions`.
- The README's "Writing your own portable skill" now states the trigger-first
  rule and both description limits that `npm run validate` enforces.
- `EVALS.md` lists the files a skill may keep beside `evals.json`
  (`config.yml`, `grader.py`, `environment/`, `files/shared/`) and the
  per-case `trajectory_checks` key, and two tests pin that the normaliser and
  the validator leave them alone.
- **The validator's total limit now counts the whole skill list.** It replaces
  the 7,500-character limit on description text from #8, which left out the
  names and file paths agents also list, so a list over budget could pass.
  `npm run validate` now fails above 8,000 characters in Codex's form, the
  longer of the two.
- Removed the pointers to sibling skills from the descriptions of
  `confidence-ranker`, `council` and `ux`, which brings the list from 8,129 to
  7,974 characters. The routing figures above were measured before this change.
- Combined figures, which the notes of each pull request above predate: 25
  skills, and 6,620 description characters for all of them together.

## 1.22.1 — 2026-11-21

- Redesigned the README opening around an original light/dark hero, a concise
  three-part value story, and a scannable contents list while preserving the
  repository's existing facts, workflow, and installation guidance.
- Replaced the old workflow illustration with a standard Mermaid flowchart so
  the default path and optional mutation branch render natively on GitHub.
- Removed the obsolete scratch-workspace fixtures, exclusions, validator
  bypasses, package rules, and historical named references. Skill directories
  are all validated normally; package tests keep their own isolated fixture.
- Removed the separately installed upstream `pbakaus/impeccable` provider
  builds, helper agents, and local updater state from this machine. The registry
  now states the intended policy directly: interface work uses the checked-in
  `impeccable-lite` skill, not the upstream full package.
- Refreshed all 27 checked-in skills as symlinks for Claude Code, OpenAI Codex,
  and GitHub Copilot, plus both Claude subagents, so each agent follows this
  checkout without independent copies drifting.
- Fixed the `council` helper, the validator, the eval runner, the root test
  runner, and `install/index.mjs` printing nothing and exiting 0 when started
  through a symlink, which is how a symlink-installed `council` skill is
  reached and which made the test runner report success without running a
  test. They compared the path as typed with the resolved module path; they now
  compare real paths, with a regression test per entry point.
- Fixed `npm test` exiting 9 before running anything on older Node 18 releases
  such as 18.18.0, which reject `--test-concurrency=1` as a bad option. The
  runner now asks the running Node whether it supports the flag and otherwise
  starts one test file at a time itself, so the suite stays serial.

## 1.22.0 — 2026-11-20

- **Added `test-hardening`.** The default post-implementation pass adds bounded
  tests for observable edge cases, produces any hand-fault red proof in a
  scratch copy/worktree, and returns production defects as failing regressions.
- **Added opt-in `mutation-testing`.** Five pinned adapters cover Mutmut,
  Stryker.NET, cargo-mutants, Gremlins, and StrykerJS with honest engine-specific
  scope. Raw labels stay separate from native meaning and workflow decisions:
  no coverage is actionable, native exclusions/out-of-scope work are counted,
  and pending, unrun, red-baseline, harness, or exhausted-budget work is
  incomplete.
- Updated `development-workflow` to keep hardening and independent review in the
  default feature path while selecting mutation testing only by explicit request
  or for configured, scoped, budgeted critical logic. Hosts without subagents or
  worktrees get fresh-context and disposable-clone fallbacks.
- Replaced candidate-history replay with a fail-closed, direct-parent Git gate.
  It uses plumbing immune to diff/submodule UI configuration, rejects hidden
  production history and unsafe file types, and imports only reported test paths
  with `git restore`. `FINAL: incomplete` stops the optional mutation stage for
  the user's risk decision and is never presented or committed as complete.
- Added 18 focused protocol regressions plus a dependency-free real worktree
  smoke that rejects a production-changing candidate, restores a reviewed test,
  and observes that test fail against its named boundary fault. `npm test` now
  discovers all repository tests portably instead of maintaining file lists.
- Corrected PSTACK provenance to `cursor/plugins`, added Lauren Tan's MIT
  attribution, and added a scheduled/opt-in upstream blob drift check. No
  external skill or runtime is vendored.
- Added the repository `browser-capture` companion with an exact-pinned
  Puppeteer runtime while preserving a Node-built-ins fallback inside copied
  and npx-installed Impeccable Lite skills. Chrome, Chromium, and Edge are
  discovered locally; no browser or dependency is downloaded during capture.
- Enforced the offline boundary with a process-owned deny proxy, exact preview
  bypass, page interception, new-target denial, worker/frame observation, and a
  pre-seeded WebRTC UDP preference. Real-Chrome regressions cover popup,
  prerender/speculation, frames, dedicated/shared/service workers, WebSocket,
  WebRTC, immutable evidence, and negative controls for flags/interception.
- Made diagnostics durable and actionable: mobile viewport mismatch, slight
  overflow, missing same-origin assets, unexpected navigation, nested cleanup
  failures, browser validation, symlink invocation, process-tree signals, stale
  staging, and relocatable evidence paths are covered.
- Kept the npm package single-bin so `npx github:MatanelGordon/skills` invokes
  the installer. Capture remains an explicit repository command.
- Clarified browser-interaction routing: installed libraries cover shell-only
  work, real-account mutations require confirmation, DevTools daemon policy is
  verified and URL-bounded on every call, and UA testing is limited to owned or
  authorized targets with native/headed mode first and no stealth claims.
- Added the browser and Impeccable suites to CI and consolidated repository
  executable syntax validation without entering nested dependencies.

## 1.21.1 — 2026-11-20

- Simplified `impeccable-lite` from a fresh contradiction audit: visual
  judgment is now the trigger, precise/function-only work bypasses the skill,
  open-ended ceremony is conditional, and the offline runtime is explicit
  opt-in for locally servable HTML.
- Clarified that the skill grants no network authority, `.impeccable-lite/` is
  the only runtime-state exception, standalone audit/capture work without an
  agent, and full workflow completion requires an independent reviewer.
- Fixed new-page workflows so direction and build can advance before the HTML
  artifact exists. Builder packets now carry only the selected direction and
  refuse to run without structured, path-contained edit ownership.
- Collapsed the redundant review phase into `audit`: non-ship findings return
  directly to `build`, while completion validates the audit, one isolated
  desktop/mobile capture generation, and the reviewer's session-bound ship
  return together. These project-local checks detect stale or altered evidence;
  they do not attest authorship or resist a malicious project writer.
- Documented and tested policy-failed capture generations as diagnostic output,
  while operational failures still publish nothing. Removed dead canonical-leaf
  and Chrome-argument code left over from the pre-generation capture layout.
- Expanded the bounded offline audit to catch remote static module imports,
  `importScripts`, and script-assigned remote resource URLs.
- Recompute audit findings at every evidence gate, recognize focus/reduced-motion
  rules in directly linked CSS, accept common valid unquoted/implicit/nested
  HTML patterns, and flag focus suppression or fixed-width CSS without requiring
  custom focus styling. Builder ownership now rejects symlinked paths both when
  recorded and when a packet is generated.
- Prevent preview symlinks from exposing dotfiles or `node_modules`, consolidate
  path-containment and safe-directory code, and remove an undocumented duplicate
  capture CLI wrapper.
- Correct the repository-wide MIT statement with the perception reference's
  explicit CC BY-SA 4.0 exception in the README, package metadata, and root
  license notice.
- Added automatic version 2 session migration to the smaller version 3 audit
  boundary, preserving resumability across this patch release.
- Corrected runtime documentation to distinguish persistent project outputs
  from temporary browser files, name the transitions with enforced evidence,
  and scope focus/reduced-motion checks to HTML plus directly linked CSS.
- Shortened repeated perception/runtime policy text, made mixed MIT/CC BY-SA
  licensing explicit, and replaced a duplicate refinement eval with a negative
  function-only frontend trigger. Regression coverage now exercises the smaller
  state machine, structured ownership, diagnostic publication, and added remote
  script patterns.

## 1.21.0 — 2026-11-19

- **Added a perception-first reference to `impeccable-lite`.** Explicit PFD,
  cognitive-load, first-impression, felt-fluency, trust-formation,
  stated-versus-observed behavior, and decision-architecture tasks can now load
  one compact local lens without activating a second default workflow.
- The reference is an original adaptation informed by Stefan Kovalik / Aurochs'
  [Perception-First Design](https://github.com/skovalik/perception-first-design),
  pinned to `1704ff61c18872a66d969e860c9b6e45a8f50f16` and attributed under
  CC BY-SA 4.0. No upstream skill, framework, corpus, commands, scripts, or
  learning logs are vendored.
- Resolved overlap explicitly: the user brief, product truth, accessibility,
  surface mode, local-only execution, evidence-based severity, and bounded
  verification outrank broad PFD triggers, fixed conversion heuristics, numeric
  scores, mandatory logs, corpus loading, and repeated Ralph loops.
- Added four behavioral evals covering perception/trust diagnosis, small-work
  bypass, expert-tool derivation with brief/accessibility precedence, and
  descriptive cross-regional analysis with explicit cultural calibration.

## 1.20.2 — 2026-11-19

- Removed upstream `pbakaus/impeccable` from the README's external-skill
  recommendations, including its download command and provider-path caveats.
  The repository now directs interface work to its checked-in, offline
  `impeccable-lite` skill instead. Upstream inspiration and license credit stay
  in `impeccable-lite`'s provenance and historical changelog entries.
- Documented the fail-closed manual recovery step for the unlikely case where a
  hard crash leaves Impeccable Lite's stale-lock recovery mutex behind.

## 1.20.1 — 2026-11-19

- **Installer ownership is now checked before replacement.** Only links owned
  by this repository and explicitly marker-owned copies refresh automatically.
  Foreign links, unmarked copies (even when byte-identical), unrelated
  same-named content, and edited managed copies are preserved. Interactive
  installs can make a timestamped backup before replacement; noninteractive
  installs report conflicts and exit nonzero. Agent files use the same policy.
- **Command parsing is strict and tested.** Unknown or duplicate commands and
  flags fail before installation, `--all --yes` really targets every platform,
  and incompatible platform selections (including dependencies) are rejected.
- **Validation now covers behavior and release surfaces.** It rejects malformed
  skill directories, checks eval schemas, README coverage,
  changelog and lockfile versions, and caught/fixed a duplicate `adr` eval key.
- **Eval suites can run.** `install/run-evals.mjs` executes a selected skill eval
  through caller-supplied candidate and judge processes with timeouts and a
  machine-readable verdict. Installer, validator, eval-runner, and npm-package
  integration tests run in CI on Linux, macOS, and Windows across Node 18–22.
- **Published package contents are allowlisted.** Runtime installer, skills, and
  agents ship; `.github` and local scratch workspaces do not.
- **External-skill provenance was backfilled.** Attribution now covers 42
  Copilot copies and four Codex curated copies, and the README records upstream,
  license, revision limitations, normalization, and update caveats. Codex docs
  now acknowledge both `.agents/skills` and `.codex/skills` conventions.
- Regenerated lockfile release metadata at 1.20.1.

## 1.20.0 — 2026-11-19

- **New skill: `impeccable-lite`.** A compact design workflow for designing,
  redesigning, critiquing and polishing user-facing interfaces. Its optional
  self-hosted runtime uses Node.js built-ins only: explicit phase state, bounded
  direction/builder/reviewer packets, static offline and accessibility checks,
  a loopback preview, and desktop/mobile captures through installed Chromium.
  It has no downloaded binaries, hooks, updater, telemetry, external catalog,
  package install, Docker dependency or mandatory product/design documents.
- **Kept the useful design core:** the brief outranks taste; refinement preserves
  while redesign may replace; the surface's job determines its priorities; one
  coherent direction beats averaged safe styles; common AI-design habits are
  warnings rather than universal bans; verification is one batched inspection,
  one fix batch and at most one confirmation.
- **Credited, but did not vendor, upstream Impeccable.** The new skill is an
  independently written local distillation inspired by
  [pbakaus/impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0, Paul
  Bakaus). None of its 16 MB runtime, command system, detector, catalog, hooks,
  binaries or external-service machinery is copied into this repository.
- Eight behavioral evals cover established-product redesign, focused
  refinement, read-only critique, the no-network boundary, backend trigger
  exclusion, narrow manual training, optional runtime routing, and a fresh
  read-only review handoff.
- The offline runtime fails closed at its boundaries: symlink-safe output,
  exact-origin browser interception, self-only preview CSP, isolated capture
  generations, atomic lock ownership, content-hashed audit/capture staleness
  checks, session-bound reviewer evidence, phase gates, inert JSON prompt data, and
  bounded inspection of local JS/CSS dependencies.
- Thirty Node tests cover workflow transitions, prompt containment, path
  and server boundaries, audit rules, CLI integration, browser isolation,
  capture rollback, and real 390px CSS viewport evidence.
- Synchronized the stale package-lock version metadata with the package version.

## 1.19.1 — 2026-10-02

- **Registered [pbakaus/impeccable](https://github.com/pbakaus/impeccable)**
  (Apache-2.0) under "Good skills that live elsewhere" — frontend design
  guidance with 24 commands, 61 deterministic detector rules, and live browser
  iteration; a descendant of Anthropic's `frontend-design`. Installed globally
  (skill 4.5.0, engine 0.1.11) for Claude Code, Codex and Copilot, not vendored.
- **Recorded the install caveat worth knowing:** upstream's global provider
  dirs miss two of the three CLIs here — `copilot` resolves to
  `~/.github/skills/` (Copilot CLI reads `~/.copilot/skills/`) and `codex` to
  `~/.agents/skills/` (Codex 0.152.1 reads `$CODEX_HOME/skills`). Both are
  symlinked from the dirs the CLIs actually read, so `impeccable update` still
  updates one real copy each. Also: the installer writes a project hook
  manifest into the current directory unless `--no-hooks` is passed.

## 1.19.0 — 2026-09-02

- **New skill: `council`.** Convenes a mechanically selected subset of eight
  contrast-written personas to pressure-test consequential architectural
  decisions on a weak, closed-network, single-model harness.
- **Round 1 stays independent.** Members spawn in isolated contexts with a
  forced vote-and-falsifier format; a string-comparable convergence check sends
  only unanimous high-confidence results through a Devil's Advocate gate.
- **Round 2 resists conformity.** Responses are anonymized under freshly
  shuffled labels, the persona-to-label mapping is recorded before prompts are
  built, and every member must steelman an opposing response before updating
  or defending its vote.
- **The chairman discounts correlated agreement.** Matching reasons count as
  one voice, confidence is bucketed rather than numerically weighted, and an
  observable `WOULD CHANGE MY MIND` falsifier is the credibility signal.
- **Weak-harness failures close mechanically.** Three usable responses make a
  quorum, malformed casting-director output becomes `NONE NEEDED`, sequential
  isolated spawning replaces unavailable parallel spawning, and a harness
  with no sub-agents declines instead of simulating a council in one context.
- Six behavioral evals cover trigger boundaries, convergence and DA stopping,
  casting-director rejection, falsifier credibility, and the Hupert-Graph
  in-stack-fix calibration that prevents incremental rewrites from masquerading
  as several small missions.

## 1.18.1 — 2026-09-02

- **`rank` hardened against the failure modes documented in real rating
  systems** (NATO Admiralty critiques, GRADE, 2025 LLM-calibration research):
  - **Prose must match the tag.** Readers weight sentence assertiveness over
    labels — "retries cap at 3 `[GUESS]`" still lands as fact. Below TRACED,
    the doubt goes in the words too; new anti-pattern row to match.
  - **VERIFIED covers exactly what was run.** One probe verifies that
    scenario; the "always" generalization is a separate, lower-ranked claim
    (GRADE's indirectness downgrade, applied to code).
  - **Corroborated claims name their legs**: `[TRACED ×2: path + git log]` —
    the Admiralty Code's missing corroboration count, made visible.
  - **A busted rank is a finding.** Ranked claims that later prove wrong get
    recorded (bookkeeper/ADR) with the rank they carried — the calibration
    feedback loop these scales rot without.
  - New eval covering generalization and prose-hedging.
- **`rank` wired into the pipeline** — previously nothing referenced it:
  `research-first` names it as the fixed vocabulary for single-source labels;
  `development-workflow` stage 0 requires ranked findings from undocumented
  code, with upgrade clauses becoming verify-first plan tasks.

## 1.18.0 — 2026-09-02

- **New skill: `rank`.** Attaches per-claim confidence ranks to answers built
  from reading undocumented code — automatically on research dives ("how does
  X work", "why does Y exist", "is it safe to change W"), manually via
  `/rank` on the previous answer or a single supplied claim.
- **The tag names the evidence, not the feeling.** VERIFIED (executed it) /
  TRACED (read the full path including callers) / INFERRED (names, types,
  partial reading) / PATTERN (convention from similar code) / GUESS — so a
  reader can tell what was observed from what was extrapolated. Boundary
  rules pin the edges where inflation lives: a function without its callers
  is INFERRED, an unrun test is TRACED, types are not execution.
- **Every rank below VERIFIED carries its upgrade**: one runnable clause
  (run X, read caller Y, `git log -S` Z) — the answer ships with its own
  verification to-do list. If the upgrade costs under a minute, it gets
  executed instead of tagged.
- **Calibration is anti-inflation by construction.** Torn between two ranks →
  the lower wins; undocumented + unfamiliar caps the default at INFERRED
  until the path is walked or run; a downgraded honest rank beats an
  inflated one because it fails openly instead of exactly when relied on.
- Over-ranking is named as the failure mode: documented behavior, verbatim
  quotes and trivia get no tag — ranks on everything are ranks on nothing.
- Serves as the fixed vocabulary for the confidence labels `research-first`
  already requires on single-sourced claims.

## 1.17.0 — 2026-08-22

- **New skill: `get-the-job-done`.** Guards against work that looks finished —
  the done report at 80%, the silently narrowed scope, the summary containing a
  number nobody checked. Completion claims become `GATES.md` entries with a
  runnable `CHECK` behind each; `scripts/gate-check.sh` re-runs them.
- **Catches the stale tick**: a box ticked earlier whose check now fails, which
  is either a regression or a box ticked on a promise rather than a run.
- **An empty gates file exits 2, not 0.** A checker that reports success over
  zero gates manufactures exactly the false confidence it exists to prevent.
- **Read-only and hook-free, both deliberate.** The checker never writes, which
  is what makes it safe under parallel agents — verified with six concurrent
  runs leaving the file byte-identical and returning identical results. And no
  turn-blocking hook: enforcement that cannot be cleanly removed fails closed on
  every future task. CI is the right place for hard enforcement.
- Does not repeat the inspiration's headline claim that depth multiplies effort,
  which that author's own six-run test falsified (a six-layer tree cost 1.0-1.5x
  a three-layer one, not 8x); decomposition is recommended for checkability
  instead, with the effort guarantee moved to per-leaf gates — which the same
  measurements put at 1.6-3.9x.
- Per-check timeouts kill the whole process group, so a timed-out `npm test` or
  `docker run` cannot keep holding ports and CPU after the gate is reported.
- Gates are located through the installed skill directory, and the reference
  says where gates live: task gates beside the plan in `.plan/`, standing
  invariants in the root `GATES.md` and in CI.
- Inspired by [Leonxlnx/unlazy](https://github.com/Leonxlnx/unlazy) (MIT),
  credited in the description and body.

## 1.16.2 — 2026-08-22

- README: record that ECC's `rules/common/` is the origin of part of the local
  `~/.claude/rules/common/` layer, discovered while installing its skills.
  `coding-style.md` there turned out to be byte-identical to ECC's 2026-02-05
  version — a pristine copy that had gone four months stale, not a divergent
  local file.
- Re-synced it to upstream `adebf3e`, which adds Core Principles
  (KISS/DRY/YAGNI), Naming Conventions and Code Smells. Those three sections
  were precisely the gap that made the `coding-standards` skill look redundant
  when it was in fact covering what the stale copy had lost.
- Only that one file was touched. `hooks.md`, `patterns.md` and `security.md`
  are also pristine but current; `agents.md`, `development-workflow.md`,
  `testing.md`, `git-workflow.md` and `performance.md` carry local edits that
  reference the skills here and would be clobbered by a blind sync.
- Per-file provenance now lives in `~/.claude/rules/common/ATTRIBUTION.txt`,
  so the next person to look does not have to re-derive it from a diff.

## 1.16.1 — 2026-08-22

- README: recommend four skills from [affaan-m/ECC](https://github.com/affaan-m/ECC)
  (MIT, active, not a fork) — `coding-standards` plus the three it explicitly
  defers to, `frontend-patterns`, `backend-patterns` and `api-design`. Installed
  as a set, because the deferrals dangle otherwise.
- No normalization required: all four use only `name` and `description`, both of
  which Claude Code accepts.
- Recorded two caveats found while installing. Each skill ships an
  `agents/openai.yaml` that is Codex harness display metadata rather than a
  sub-agent, so nothing extra needed installing. And `coding-standards` largely
  restates `rules/common/coding-style.md` and the `functional-*` skills on
  immutability and error handling — the three framework-specific siblings are
  where the real gap was.

## 1.16.0 — 2026-08-22

- **The three functional skills now say where they apply.** Each states that the
  rules govern domain boundaries and new code, and that framework conventions
  and stdlib culture win where they conflict — an unscoped style mandate gets
  discarded wholesale the first time it collides with Django or ASP.NET.
- **`functional-csharp` gained the compiler-setup section** its TypeScript
  sibling already had. Without `<Nullable>enable</Nullable>` and
  warnings-as-errors, the diagnostics the rest of the skill relies on never fire.
- **Two C# corrections.** `ImmutableArray` is the right default for read-heavy
  domain collections, with `ImmutableList` for rebuild-heavy ones. And switch
  exhaustiveness over a sealed hierarchy is only the CS8509 *warning*, not a
  guarantee — so union boundaries get an explicit `Match`. This reverses the
  previous "omit the default arm and let the compiler warn" advice.
- Async composition notes added to all three — the gap most likely to send a
  reader back to exceptions the first time a `Result` meets an `await`.
- Authored by ox-alpha in a worktree; reviewed before merge, one duplicated
  checklist bullet fixed, and all three referenced files verified to exist.

## 1.15.0 — 2026-08-22

- **`ori-free-models.sh` is now `ori-models.sh`, with a price ceiling.**
  Free-only was the wrong default: at a 1M context floor it yields 3 models from
  a single family, while a $0.50/1M-output ceiling yields 18 across many —
  cheapest at $0.13/1M with a 1M window. Free models still sort first, and
  `--free-only` restores the old behaviour exactly.
- **Wallet check before recommending anything paid.** Queries the remaining
  credit and exits `10` rather than suggesting models that cannot be paid for.
  The key is sent as a bearer token and never printed, logged, or emitted in
  `--json`.
- **The rate limit is free-tier only**, which reframes it as a reason to spend
  cents rather than a hard constraint to design around. Recorded in the
  limitations table alongside the observed 429s.
- Cross-OS: `pty-drive.py` guarded so Windows gets exit `40` and a pointer to
  WSL / node-pty / pywinpty, instead of an ImportError from a module-level
  `import pty`. Every other repo script audited — no GNU-only or BSD-only flags,
  all shebangs via `/usr/bin/env`, so macOS and Linux needed no changes.

## 1.14.0 — 2026-08-22

- **New skill: `openrouter-cli-subagent`.** Runs the `cli-coding-subagents`
  workflow through OpenRouter via `ori`, referencing that skill rather than
  restating it. Two executable scripts, both run here.
- **`ori-precheck.sh`** — exit 0 / 10 / 40 matching the existing precheck
  contract, all three paths tested. On exit 10 it stops and asks the user to run
  `ori login`, because browser OAuth is not something an agent can do for them.
  Never prints the key, the credentials file, or the account identifier.
- **`ori-free-models.sh`** — filters on `supported_parameters` containing
  `tools`, not on the model name, which is what stops a free million-token
  *music* model being recommended as a coding agent. Also checks every pricing
  field, since `request` and `image` can be non-zero on a "free" model.
- **Two context tiers, because one floor made review a fiction.** Measured
  today: a 1M floor yields one stable family, a 256K reviewer floor yields nine.
  Reviewers read a diff, so they do not need the author's context.
- **Corrects the model flag.** `--model` belongs to `ori`, before the `--`;
  placed after it, an OpenRouter id reaches the harness's own flag and fails.
- **Leads with the limitations.** 20 req/min that credits cannot raise, 50
  req/day under $10 of credits, and failed calls counting against quota — which
  together mean wide fan-out and retry loops actively hurt. The 750K ceiling is
  stated as structurally enforced by iteration slicing, not measured, because no
  per-run token accounting from `ori` was verified.

## 1.13.0 — 2026-08-22

- **New skill: `desktop-interaction`.** Drives webview-based desktop apps —
  Electron, Tauri, pywebview, Neutralino — either launched under control or
  attached to a running instance over a debugging port. Native Swift/Qt/WinUI is
  explicitly out of scope rather than vaguely implied.
- **Documents the support gradient instead of averaging it.** Electron bundles
  Chromium and speaks CDP, so it is strong. Everything on the OS webview
  inherits that platform's limits: `tauri-driver` has **no macOS support**, and
  pywebview on macOS exposes no remote debugging port at all.
- **Two verified findings.** Playwright Python has no `_electron` — Electron
  launch is Node-only. And attach-over-CDP → click → ARIA snapshot works from
  Python, confirmed here against a Chromium process standing in for Electron.
- Polls for the debugging port rather than sleeping, after a fixed sleep
  produced `ECONNREFUSED` during verification and polling connected first try.

## 1.12.0 — 2026-08-22

- **New skill: `browser-interaction`.** Clicks through a page as a manual tester
  would and reports the finding with evidence. Exploratory only; suites and CI
  stay out of scope.
- **Structure over pixels.** `locator.aria_snapshot()` is the default evidence —
  smaller than an image, quotable in a report, and it exposes missing accessible
  names that a screenshot cannot. Verified by execution here, which also caught
  that `page.accessibility.snapshot()` no longer exists in current Playwright
  despite still appearing in circulating documentation.
- **Says the quiet part about Safari.** Playwright's WebKit tracks WebKit main
  and cannot drive branded Safari at all, so a green WebKit run is not Safari
  coverage; `safaridriver` is named as the only real answer.
- Searches for an MCP browser server before automating, and recommends a
  specific tool with its install command when nothing is configured.

## 1.11.0 — 2026-08-22

- **New skill: `terminal-interaction`.** Drives a CLI, TUI, REPL or installer as
  a manual tester would — launch, send keys, capture the screen, report the
  finding. Exploratory verification only; assertions and CI are out of scope.
- **Searches before it builds.** MCP server, then published skill, then CLI,
  then an explicit "nothing fits" — the terminal-driving landscape is unusually
  well populated and hand-rolling a driver is normally the wrong move.
- **Ships `scripts/pty-drive.py`, verified by execution here.** tmux is absent
  from stock macOS, so the fallback had to be real: Python stdlib only, genuine
  PTY, regex-driven steps, JSON output, exit codes 0/1/2/64 all tested.
- Encodes the rule that fixes most flaky terminal driving: poll for the output
  you expect, never sleep a fixed amount.

## 1.10.0 — 2026-08-22

- **New skill: `prototype`.** Throwaway code that answers a design question
  before implementation spends tokens on the wrong thing. Question stated and
  answer predicted before running, so a prototype can actually surprise you.
- **Two modes, and the tension between them is named rather than smoothed
  over.** Greenfield says no abstractions. Brownfield says exactly one — a seam
  designed against the *real* implementation — because bad code with no seam
  fuses to the system and becomes permanent by default rather than by decision.
  The one-line-swap test decides whether the seam is in the right place.
- Question-shaped-prototype framing adapted from Matt Pocock's prototype skill
  (MIT), credited in the description and body; the seam material is new here.

## 1.9.1 — 2026-08-21

- README: recommend rampstackco's `after-action-report` (blameless AAR /
  postmortem, 568 stars, active) from upstream, with the frontmatter
  normalization Claude Code requires.
- New standing contract: every externally sourced skill installed on any
  agent gets recorded here — this README is the canonical registry of the
  skills in use across all models and machines.

## 1.9.0 — 2026-08-21

- **Removed: `sweat-dreams`**, at the operator's direction — skill, evals,
  vendored CLI, menubar sources, and the installer's PATH-install step. Prior
  entries stand as history; the code remains recoverable from git.

## 1.8.1 — 2026-08-21

- README: recommend ayghri/i-have-adhd (ADHD-friendly output shaping) from
  upstream — thriving 22k-star repo, so adopt-not-adapt applies.
- Trigger tuning from live probes: research-first now fires on imperative
  build requests (verified fixed by re-probe); adr's read side broadened.

## 1.8.0 — 2026-08-21

- **New skill: `bookkeeper`.** Durable repository facts live as small tagged
  entries in committed `.memory/` files; `index.md` is the PageIndex map read
  first, and every write updates both index tables with the entry.
- **Memory-aware git linkage.** `adr-in-git` now names `.memory/<file>` paths as
  valid `Refs:` targets so commits can point to the facts they add or depend on.

## 1.7.0 — 2026-08-21

- **sweat-dreams goes cross-platform**: caffeinate (macOS), systemd-inhibit /
  gnome-session-inhibit (Linux), PowerShell SetThreadExecutionState
  (Windows & WSL) behind one lease/daemon lifecycle. Laptops (battery
  detected) keep the display awake by default; `--no-display` /
  `SWEAT_DREAMS_DISPLAY` override. Fixed a pid-capture bug where the
  keep-awake process could leak unkillable. Linux/Windows paths are
  implemented to spec but verified only on macOS — reports welcome.

## 1.6.0 — 2026-08-21

- **Evals for every skill**, and CI now fails any skill (or agent) without a
  valid suite — schema-checked: matching name, unique ids, non-empty prompts
  and expectations.
- **First original agents**: `plan-reviewer` (fresh-eyes plan review before
  dispatch) and `code-archaeologist` (both-legs "why does this exist" digs).
  Chosen by a worth-it test — each needs a subagent's fresh context and
  disposable budget; candidates that merely restated skills were dropped.
- Installer installs, lists, uninstalls and doctors agents (Claude Code target).

## 1.5.0 — 2026-08-21

- **research-first: conclusiveness grading.** One source may stand alone when
  it is direct, deterministic, and unskewed (you ran it, or it is the
  authoritative origin for the exact version); any slight chance of misleading
  requires a second origin. Documentation is never conclusive about runtime
  behavior.
- **README: recommended agents.** The agents in use turned out to be
  awesome-copilot cherry-picks, so they are referenced upstream rather than
  vendored; an `agents/` directory is reserved for original ones.

## 1.4.0 — 2026-08-21

- **New skill: `development-workflow`.** The umbrella pipeline (research →
  plan → red-green-refactor → review → commit-with-why) that sequences the
  other skills, with proportionality rules and the "skips are decisions, not
  drift" contract. Deliberately overlaps research-first — repetition as
  emphasis, by design.

## 1.3.0 — 2026-08-21

- **New skill: `research-first`.** Buy-before-build sweeps when asked to
  implement anything; a two-independent-sources rule for consequential answers
  (running the code counts as a source; memory doesn't, for volatile facts);
  the Chesterton's-fence check — code judged against both the code graph and
  git history; a disagreement protocol; and a proportionality gate so trivia
  stays ceremony-free.

## 1.2.0 — 2026-08-21

- **New skill: `critical-thinking`.** Flagged decisions in work summaries become
  honest comparison tables — pros, cons, concrete cost, reversibility, a
  recommendation that restates its own downside, and the do-nothing default.
  Escalates one-way expensive calls to Kepner-Tregoe / pre-mortem frameworks
  rather than overreaching with a table.

## 1.1.0 — 2026-08-21

The portability release: the repo now actually delivers what the README promised.

- **Skill bodies no longer assume Claude Code.** Scripts are located through a
  five-platform glob instead of a hardcoded `~/.claude/skills/` path, so
  `cli-coding-subagents`, `parallel-build` and `adr-in-git` work when installed
  under any agent.
- **sweat-dreams ships its CLI.** The installer offers to put it on your PATH
  (macOS only); the skill no longer references a tool that was never installed.
- **Installer grew up**: `list`, `doctor` (finds broken/stale symlinks),
  `uninstall`, `--help`; dependency auto-selection via `metadata.depends`;
  platform gating via `metadata.platform` (sweat-dreams is skipped off-macOS);
  and npx-cache detection that forces copy mode so links can't dangle.
- **CI validation** (`npm run validate` + GitHub Action): frontmatter rules,
  fence balance, control characters, script syntax, dependency existence.
- **Evals** added for `deep-plan`, `ux`, `adr-in-git` (triggering boundaries).
- Personal-machine paths scrubbed from examples.

## 1.0.0 — 2026-08-21

Initial release: 14 skills and a cross-platform interactive installer.
