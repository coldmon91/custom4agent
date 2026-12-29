---
name: delegate
description: "Use when the user asks to hand a coding task or review to [codex, pi, claude] (e.g. '/delegate codex review ...')"
---

# Delegate

Hand one task to another agent CLI, run it detached, and verify what comes back.
`scripts/run.py` builds every CLI command and holds every permission flag; never assemble a
`codex`, `pi`, or `claude` command yourself.

Scripts live in this skill's `scripts/` directory. Resolve that path against this `SKILL.md`'s
absolute location and call the scripts with absolute paths: `python3 <scripts>/run.py ...`.

## Arguments

`$ARGUMENTS` format: `<cli> <mode> [-m <model>] [-e <effort>] "<request>"`

- `<cli>`: `codex`, `pi`, or `claude`.
- `<mode>`: `agent` (may modify files in the workspace) or `review` (analysis only).
- `-m`, `-e`: model and reasoning effort. User-specified values always take precedence.
  For Codex, choose a level from the model's `EFFORTS` column.

Example: `/delegate codex review -e high "Review the current changes for regressions"`

Without explicit arguments, infer CLI and mode from the request.
Choose `agent` only when the user clearly asks for changes to be made; otherwise `review`.
If the CLI or the mode is still unclear, ask before launching.

## Procedure

1. **Models**: run `python3 <scripts>/models.py <cli>` once (with any option the reference
   names, e.g. `--sort strength` for pi) and read the CLI's reference for
   how to read its columns and pick a model: `references/codex.md`, `references/pi.md`, or
   `references/claude-code.md`. Fill only options the user left unspecified.
   On a non-zero exit, report its `error:` line verbatim and stop. Mention any `warning:` line.
2. **Announce** the resolved choice in one line: CLI, mode, literal model name, effort.
3. **Run directory**: `python3 <scripts>/run.py prepare --base <scratchpad>` (omit `--base`
   when no session scratchpad exists). It prints the path; keep it as a plain string.
4. **Prompt**: write `<run dir>/prompt.txt` with the file-writing tool, using the template for
   the mode below and its sentence rules. Never put prompt text in a shell command, argument,
   heredoc, or pipeline.
5. **Snapshot** (git repositories): record `git status --porcelain --ignored` and `git diff | shasum`.
6. **Launch**: `python3 <scripts>/run.py launch --run-dir <run dir> --cli <cli> --mode <mode>
   --model <model> --effort <effort> --workdir <workspace>`.
   An `error:` line means nothing started; report it and fix the cause (e.g. pick a model the
   message lists). If you give up, still run step 9.
7. **Poll**: `python3 <scripts>/run.py poll --run-dir <run dir>` waits up to 120 s and prints JSON.
   - `agent`: do not edit the workspace until the run ends.
   - Claude Code: run it with `run_in_background: true` and continue on its notification.
     Other harnesses: run it in the foreground with a tool timeout of at least 180 s.
   - `advice: "wait"`: poll again. Give the user a one-line progress note every 5 polls.
   - `advice: "ask_user"`: show `elapsed_s` and `log_tail`, and ask whether to keep waiting or
     stop. Never stop on your own.
   - `advice: "done"`: go to step 8.
   - Stop only on the user's request: `python3 <scripts>/run.py stop --run-dir <run dir>`.
8. **Result**: `python3 <scripts>/run.py result --run-dir <run dir>`.
   Exit 0 prints the CLI's reply. A `warning:` about empty output means the prompt may not have
   arrived; say so. Exit 1 prints the log tail; report it verbatim as the error.
9. **Cleanup**: `python3 <scripts>/run.py cleanup --run-dir <run dir>`. Report a failure.
10. **Working tree check**: re-run both step 5 commands and compare. Writes outside the
    repository are invisible to git.
    - `agent`: every change must sit inside the workspace and the prompt's `[Scope]`. Report any
      file outside it immediately.
    - `review`: any new entry means the reviewer changed files. Report the paths; do not
      silently revert them.
11. **Verify and deliver**:
    - `agent`: inspect the diff yourself and check each `[Completion criteria]` against it, running the
      verification commands yourself. Say which ones you could not run. Then deliver the CLI's
      report, your validation, changed files, remaining risks, and any `중단 사항` that needs the
      user's decision.
    - `review`: check the findings against the real code, then deliver them with your
      validation and brief commentary.

## Prompt Templates

Do not pass the user's raw request alone: the worker sees only this prompt and cannot ask
questions. Fill every `{slot}` of one template. Keep every other line as written; add
task-specific lines to the section they belong to. When a slot has nothing to say, write `None`,
or `Not checked` if you did not check.

### Language

- Write the prompt in English to remove ambiguity: Korean often omits the subject or object. Name
  every omitted subject and object from the conversation instead of translating word for word.
- Quote the user's request in `[User request]` in its original language, word for word, and put
  your English reading under it.
- Keep code, logs, UI strings, file names, and document titles in their original language.
- The worker reports in the user's language. The report headings below are Korean; translate them
  when the user writes in another language.

### Sentence rules

- Write each instruction as a full sentence that names who acts (`The worker`, `The reviewer`, or
  the component), what it acts on, and what it does. Add the reason unless `[Purpose]` already
  gives it.
- Replace each word that leaves the judgment to the reader (`if needed`, `appropriate`,
  `important`, `minor`, `if possible`, `mainly`, `etc.`) with an observable condition or the
  complete list.
- When the user's own words are vague, choose the criterion yourself, write it in the prompt, and
  tell the user which criterion you chose before launching.
- Mark each fact as confirmed (with its source) or suspected. Check commit counts, file paths, and
  test results against the repository before writing them.

| Vague | Clear |
|---|---|
| Skip minor style issues. | The reviewer leaves out naming and formatting comments that do not change behavior. |
| Fix the tests if needed. | The worker updates an existing test's expected value only when that test expects the old behavior. |

### agent

```text
[Purpose]
{who needs the result and what they will do with it, 1 ~ 2 sentences}

[User request]
- Original: "{the user's words that define this task, verbatim}"
- Meaning: {your English reading, including the criterion chosen for any vague word}

[Background]
{facts the worker needs: symptom, cause, decisions already made, related files with paths.
 3 ~ 20 sentences}

[Current state]
- Uncommitted user changes: {files and what changed}
- Checks before this task: {commands, pass/fail counts, known failures and their cause}

[Task]
{what the worker changes and the resulting behavior. Name the approach only when it is decided.}

[Scope]
- To change: {behavior, module, or files}
- Not to change: {what stays unchanged, and why}

[Completion criteria]
- {observable behavior that must hold after the change}
- {verification command and its expected result}

[Constraints]
- The worker does not modify or create files outside the current working directory.
- The worker does not run commands that irreversibly delete files or changes.
  Examples: `rm`, `git reset`, `git checkout`, `git restore`, `git clean`, `git stash`.
- The worker does not run `git commit` or `git push`.
- The worker modifies only files used to implement or verify the "To change" items in [Scope].
- The worker does not revert or overwrite the user changes listed in [Current state].
- The worker splits new files by role and gives each file one responsibility.
- The worker puts behavior used in two or more places into a shared function, method, or module.
- Must not be run or contacted: {programs, scripts, or servers, and why}

[Stop conditions]
The worker cannot ask questions during the run.
When one of the following occurs, the worker stops changing the affected part, does not guess, and reports it under "중단 사항".
- Requirements conflict with each other, or a fact in [Background] differs from the actual code so that [Task] cannot be done as written.
- [Completion criteria] cannot be met without a change outside [Scope] or a command that [Constraints] forbids.

[Output format]
The worker writes the report in Korean under these headings.
## 변경 사항
- Path of each modified file and what changed in it

## 완료 조건 확인
- Whether each completion criterion is met, with evidence
- Commands run and whether each passed or failed

## 중단 사항
- What was stopped, why, and the decision the user must make. "없음" when nothing was stopped

## 남은 위험
- Behavior that was not verified, and why
```

### review

```text
[Purpose]
{who needs the result and which decision it supports, 1 ~ 2 sentences}

[User request]
- Original: "{the user's words that define this review, verbatim}"
- Meaning: {your English reading, including the criterion chosen for any vague word}

[Background]
{facts the reviewer needs: what changed and why, requirements, intended behavior, related files
 with paths. 3 ~ 20 sentences}

[Current state]
- Uncommitted changes: {files, and whether they are under review}
- Checks already done: {commands and results, known failures and their cause}

[Task]
{what the reviewer examines and which questions the reviewer answers}

[Scope]
- To review: {commit range, diff, or files. The reviewer picks what to read inside it.}
- Not to review: {what the reviewer leaves out, and why}

[Review criteria]
- The reviewer cites a file path and line number as evidence for each finding.
- The reviewer labels a finding "확인" when the code directly shows it and "추정" otherwise, and states how to verify each "추정".
- The reviewer rates severity as follows.
  - 높음: causes data loss, a security breach, a service outage, or a requirement violation.
  - 중간: misbehaves for a specific input or state, or no test covers behavior that the reviewed change altered.
  - 낮음: behaves correctly now but makes a later change error-prone.
- To report: {severity levels or conditions to report, and what to omit}

[Constraints]
- The reviewer does not modify, delete, or create files. The reviewer presents code changes only as proposals.
- The reviewer does not run shell commands that change the repository or the file system.
  Examples: redirection (`>`, `>>`), `sed -i`, `tee`, `rm`, `mv`, `cp`, `git add`, `git commit`,
  `git checkout`, `git restore`, commands that produce build artifacts.
- The reviewer reads content at a past commit or tag with `git show <ref>:<path>`, `git log`, `git diff`,
  `git cat-file`, or `git ls-tree`. The reviewer does not infer past content from working tree files.
- Must not be run or contacted: {programs, scripts, or servers, and why}

[Output format]
The reviewer writes the report in Korean under these headings.
## 결론
- The answer to the decision in [Purpose], and the reason

## 발견 사항
- For each finding: severity, 확인 or 추정, file path and line number, triggering condition, consequence, and proposed fix

## 확인하지 못한 부분
- What could not be reviewed, and why. "없음" when everything was reviewed
```
