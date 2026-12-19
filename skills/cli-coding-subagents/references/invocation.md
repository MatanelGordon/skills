# Invocation reference

Flags checked against `codex exec --help` and `codex exec resume --help` on codex-cli 0.170.0 (Nov 2026); first verified by full dispatch on 0.147.0 and GitHub Copilot CLI (Aug 2026).

## Codex

Native codex always uses model `gpt-5.6-sol`, no sandbox, and full
permissions. Effort depends on the task.

```bash
SLUG=p2-parser
WT=/abs/path/to/worktree              # from: wt.sh new "$SLUG"
RUN_DIR=/abs/path/to/run-directory    # from: wt.sh rundir <name>, or the plan directory
PROMPT_FILE="$RUN_DIR/prompts/$SLUG.md"
LOG="$RUN_DIR/logs/$SLUG.log"
OUT="$RUN_DIR/logs/$SLUG.out.md"
mkdir -p "${RUN_DIR:?run directory not set}/logs"

command codex exec \
  -m gpt-5.6-sol \
  -c model_reasoning_effort="high" \
  --dangerously-bypass-approvals-and-sandbox \
  -C "$WT" \
  --color never \
  -o "$OUT" \
  "$(cat "$PROMPT_FILE")" < /dev/null > "$LOG" 2>&1
echo "exit=$?"
```

Swap `high` for `xhigh` on the hardest tasks. Keep `< /dev/null`: codex reads
the prompt from stdin when stdin is a pipe, and a dispatch without it can hang
waiting. `command` runs the codex CLI itself even where the user's shell wraps
the name; see [Wrapped CLIs](#wrapped-clis).

### Long runs get killed

Long codex runs on this machine are sometimes SIGKILLed partway. Two defenses:

- Require incremental commits in the prompt (`commit after each green step`),
  so a killed run leaves salvageable committed work rather than nothing.
- Resume instead of restarting. Recover the id and use the command in
  [Follow-ups](#follow-ups-resume-dont-re-dispatch).

After a kill, check the worktree for uncommitted-but-complete work. Verify the
critical-path tests and commit it yourself rather than discarding it.

| Flag | Why |
|---|---|
| `-m gpt-5.6-sol` | Required native codex model. |
| `-c model_reasoning_effort="high"` | The config default is `medium`, so pass effort every time or silently get weaker work. Use `high` normally and `xhigh` for deep or subtle work such as tricky concurrency, many-seam refactors, and architecture. |
| `--dangerously-bypass-approvals-and-sandbox` | No sandbox, full permissions, and no approval prompts. It is non-negotiable for unattended runs because otherwise the worker blocks forever on a prompt nobody will answer. |
| `-C "$WT"` | Run with the worktree as root. Without it the worker edits the main tree. |
| `-o "$OUT"` | Write only the final message to the report file. |
| `--color never` | Keep the log clean. |

`--skip-git-repo-check` is needed only outside a git repository. Worktrees are
repositories, so omit it there.

**Usage data:** codex writes `rate_limits` into `token_count` events under
`~/.codex/sessions/**/rollout-*.jsonl`. `precheck.sh` reads the newest one for
free, with no API call. There is no `codex usage` subcommand.

**Login:** `codex login status` prints `Logged in using ChatGPT` or
`Not logged in`. The latter contains the former as a substring, so matching
must be anchored. Fix login with `codex login`.

## Copilot

Use copilot for the more straightforward tasks. Always pass `--effort high`.

> **Node >= 24 required.** The user's default `node` is often older, and the
> CLI aborts with "requires Node.js v24 or higher".
>
> **Do not fix this by prepending Node 24 to `PATH`.** The worker's own shell
> commands would inherit it, so `npm test` would run under a Node the project
> never targets. This was verified to make a healthy suite fail: `node --test
> test/` works on v18 but dies with `Cannot find module '.../test'` on v24.
> The worker then reports a phantom failure.
>
> Run the CLI's JavaScript entrypoint with the v24 binary explicitly and leave
> `PATH` alone. `precheck.sh` prints the exact command as
> `launch: <node> <js>`.

```bash
SLUG=p2-scaffold
WT=/abs/path/to/worktree              # from: wt.sh new "$SLUG"
RUN_DIR=/abs/path/to/run-directory    # from: wt.sh rundir <name>, or the plan directory
PROMPT_FILE="$RUN_DIR/prompts/$SLUG.md"
LOG="$RUN_DIR/logs/$SLUG.log"
mkdir -p "${RUN_DIR:?run directory not set}/logs"
# Take both paths from precheck's "launch: <node> <copilot-js>" line. They are
# machine-specific; this example is an nvm v24 node plus the copilot JS entry.
NODE24="/path/to/node24/bin/node"
COPILOT="/path/to/copilot"
SID=$(uuidgen)                        # session id, chosen now so a follow-up can resume it
echo "$SID" > "$RUN_DIR/logs/$SLUG.sid"

"$NODE24" "$COPILOT" -p "$(cat "$PROMPT_FILE")" \
  --session-id "$SID" \
  --model claude-sonnet-5 \
  --effort high \
  --allow-all-tools \
  --allow-all-paths \
  --no-ask-user \
  -C "$WT" \
  --no-color \
  --log-level none \
  -s < /dev/null > "$LOG" 2>&1
echo "exit=$?"
```

If `copilot` already uses Node 24 from its default `PATH`, plain `command copilot ...`
is fine. The explicit launcher matters only when an override would otherwise be
needed.

| Flag | Why |
|---|---|
| `-p "$PROMPT"` | Non-interactive; exits when done. |
| `--session-id "$SID"` | Sets the id of the new session, so a follow-up can resume it without scraping. |
| `--model` | Use `claude-sonnet-5` or `gpt-5.6-sol`. These spellings were verified; most others are rejected. |
| `--effort high` | Always high for real work. |
| `--allow-all-tools` | Required in non-interactive mode; without it the worker runs no tools. |
| `--allow-all-paths` | Let it range over the worktree freely. |
| `--no-ask-user` | Disable the `ask_user` tool so the unattended worker never waits on a human. |
| `-s` / `--silent` | Print only the worker response, without the statistics banner. |
| `--log-level none` | Suppress CLI logging noise. |

Copilot has no `-o` equivalent, so `-s` plus the redirect is what keeps it
quiet. Its final message lands at the end of `$LOG`: read it with
`tail -40 "$LOG"`.

**Which copilot model:** default to `claude-sonnet-5`; it follows the strict
output contract and scope rules more reliably. Use `gpt-5.6-sol` for mostly
mechanical work or after sonnet has failed on the task.

**Usage data:** the CLI exposes quota only through interactive `/usage`. The
scriptable source is `gh api /copilot_internal/user`, specifically
`.quota_snapshots.premium_interactions` and its `entitlement`, `credits_used`,
`overage_count`, `overage_entitlement`, `overage_permitted`, and
`percent_remaining` fields. `precheck.sh` parses this undocumented internal
endpoint and fails closed with code 20 if quota cannot be read, rather than
assuming headroom.

**Login:** `~/.copilot/config.json` records `loggedInUsers`. A credential can
also come from `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, or `GITHUB_TOKEN`, though an
ambient token may lack Copilot access. Fix login with `copilot login`.

## Wrapped CLIs

Pre-flight prints `WRAPPED` when the user's shell turns `codex` or `copilot`
into an alias or a function. The blocks above launch the CLI itself: `command`
skips the wrapper, and copilot's explicit Node launcher never meets it. Launch
through the wrapper only when the user chose that, or set
`CLI_SUBAGENTS_LAUNCH=wrapper`: hand the same arguments to the user's
interactive shell, which loads the wrapper. Use the shell flags the `WRAPPED`
line printed: `-lic` reads the login files too, and bash, which reads either
its login files or `~/.bashrc`, can need `-ic` instead.

```bash
# The codex dispatch above, through the wrapper: same variables, same flags.
"$SHELL" -lic 'codex "$@"' codex exec \
  -m gpt-5.6-sol \
  -c model_reasoning_effort="high" \
  --dangerously-bypass-approvals-and-sandbox \
  -C "$WT" \
  --color never \
  -o "$OUT" \
  "$(cat "$PROMPT_FILE")" < /dev/null > "$LOG" 2>&1
```

For copilot, put `copilot` in both places `codex` appears before `exec`, drop
`exec`, and pass the copilot flags; the wrapper picks its own Node. `"$@"`
hands every argument over untouched, quotes and all, though a zsh startup file
that runs `set --` or `shift` changes them first: if a wrapped worker starts
with the wrong arguments, offer the direct launch. The wrapper decides where
the worker runs, so the log can stay empty and the exit code can be the
wrapper's own. Follow the worker through its status file and its commits, as
the next section shows, not through the log. If its status file has not appeared
within two minutes, tell the user what you see. Offer the direct launch, and
start it, only once the user says the wrapped run has stopped (for codex,
`pgrep -fl -- "[-]C $WT( |\$)"` shows one still running; the brackets keep
pgrep from matching your own shell's command line, and the end keeps it from
matching a worktree whose name starts with this one's. pgrep reads the path as
a pattern, so when it holds `(`, `[` or `+`, look for `-C $WT` in `ps -Ao args`
yourself): two workers in one worktree undo each other's work.
A wrapper can also swallow the final report: copilot prints it, and a wrapper
that sends the output elsewhere leaves `$LOG` empty. Read it from the status
file then, whose last version carries the same `STATUS`, `CHANGED`, `TESTS`,
`NOTES`, `QUESTION` and `BLOCKED` lines.

Resumes always launch directly, as [Follow-ups](#follow-ups-resume-dont-re-dispatch)
shows, even when the first run went through the wrapper. `codex exec resume`
takes no `-C`, so it runs where it starts, and a wrapper may start it
somewhere else. Tell the user a follow-up skips their wrapper.

## Watching a running worker

Set `SLUG`, `WT`, `RUN_DIR` and `LOG` as in the dispatch block, in the same
Bash call:

```bash
find "${LOG:?}" "${RUN_DIR:?}/agents/$SLUG.md" -mmin -15   # prints nothing when both are stale
git -C "${WT:?}" log -1 --format=%cr                       # time of its last commit
tail -5 "$LOG"
```

Nothing printed by the first command and no recent commit means the worker is
probably stuck. A hung worker is waiting on a prompt because a flag is missing:
stop it (stop its background task, or `pkill -f -- "-C ${WT:?}"`, which matches
only the dispatch running in that worktree) and dispatch again with the flag. A worker whose process was killed partway is different: resume it
rather than starting over ("Long runs get killed", above).

## Follow-ups: resume, don't re-dispatch

When a report contains `QUESTION:` or `BLOCKED:`, answer by resuming the same
session. The worker keeps its context, so a follow-up costs a fraction of a new
dispatch and avoids re-reading the codebase.

### Copilot: choose the id up front

The dispatch block above chose the session id with `--session-id` and saved it
in `$RUN_DIR/logs/$SLUG.sid`, where a resumed orchestrator finds it (not in the
worker's status file, which the worker overwrites). Set `SLUG`, `WT`, `RUN_DIR`,
`LOG`, `NODE24` and `COPILOT` as in that block, in the same Bash call:

```bash
SID=$(cat "$RUN_DIR/logs/$SLUG.sid") || exit 1
ANSWER="Yes - use the existing Result type, do not add a new one."   # example answer
"$NODE24" "$COPILOT" -p "$ANSWER" \
  --resume="$SID" --allow-all-tools --allow-all-paths --no-ask-user \
  -C "$WT" --no-color --log-level none -s < /dev/null >> "$LOG" 2>&1
```

### Codex: recover the id by worktree

Codex cannot pre-set a session id. Each rollout's first `session_meta` record
contains `session_id` and `cwd`. Matching `cwd` is parallel-safe; choosing the
newest file is not, because concurrent workers race.

```bash
SK=/path/printed/by/setup
SLUG=p2-parser                         # example slug
WT=$("$SK/scripts/wt.sh" path "$SLUG") || exit 1
RUN_DIR=/abs/path/to/run-directory
LOG="$RUN_DIR/logs/$SLUG.log"
OUT="$RUN_DIR/logs/$SLUG.followup-1.out.md"   # a new file per follow-up keeps the first report
ANSWER="Yes - use the existing Result type, do not add a new one."   # example answer
SID=$(python3 "$SK/scripts/codex-session.py" "$WT") || exit 1   # matches the worktree path
cd "$WT" && command codex exec --color never resume "$SID" \
  -m gpt-5.6-sol -c model_reasoning_effort="high" \
  --dangerously-bypass-approvals-and-sandbox -o "$OUT" \
  "$ANSWER" < /dev/null >> "$LOG" 2>&1
```

For a worker that ran under OpenRouter, run `codex-session.py` with the same
`CODEX_HOME` the worker had (`CODEX_HOME="$HOME/.ori-codex"`); it reads that
home's sessions. Resuming through `ori codex` was not verified.

`-C/--cd` is rejected by `codex exec resume`; change into the worktree instead.
`--color never` goes before the word `resume`: codex-cli 0.170.0 rejects it
after (`unexpected argument '--color'`).
`codex exec resume --last` exists but is unsafe with parallel workers, so always
pass an explicit id.

### Batch the questions

With two to four workers running, do not interrupt the user once per worker.
Collect every `QUESTION:` at the phase barrier, answer the ones you can, and put
only genuine judgment calls to the user once, together. Resume each affected
session with its answer.

Answer a question yourself when the plan already decides it, the codebase has
an established convention, or the assumption is cheap to reverse. Escalate
when it changes a contract, costs money, or is irreversible.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Copilot says it requires Node.js v24 or higher | Run it as `<node24> <copilot-js>` from pre-flight's `launch:` line. Do not prepend Node 24 to `PATH`, because the worker's tests would inherit a runtime the project may not target and report phantom failures. |
| Copilot runs no tools or does nothing | `--allow-all-tools` is missing; it is required in non-interactive mode. |
| Worker hangs forever | Codex lacks `--dangerously-bypass-approvals-and-sandbox`, or copilot lacks `--no-ask-user`; it is waiting for a person who is not watching. |
| Worker edited the main tree | `-C "$WT"` was missing. |
| A continued command silently lost flags | A `#` comment followed a line-continuation backslash. The backslash escaped the space instead of the newline. Never comment a continued line. |
