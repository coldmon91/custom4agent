import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { today } from "../src/dates.ts";
import { decideStatus } from "../src/status-rules.ts";
import { branchNames, candidateRepos } from "../src/branch-discovery.ts";
import { CloneFinder } from "../src/push-check.ts";
import { evidenceText, isWorkCall } from "../src/task-mentions.ts";
import { cli, createSandbox, read, type Sandbox } from "./helpers.ts";

const RULES = { activeDays: 14, holdingDays: 28 };

function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00`);
  value.setDate(value.getDate() + days);
  return today(value);
}

describe("decideStatus thresholds", () => {
  const date = "2026-12-21";
  const at = (idle: number) => decideStatus({ started: null, logDates: [], sessionDates: [shiftDate(date, -idle)] }, date, RULES).status;

  test("no activity is todo", () => {
    assert.equal(decideStatus({ started: null, logDates: [], sessionDates: [] }, date, RULES).status, "todo");
  });

  test("boundaries are inclusive", () => {
    assert.equal(at(0), "in_progress");
    assert.equal(at(14), "in_progress");
    assert.equal(at(15), "holding");
    assert.equal(at(28), "holding");
    assert.equal(at(29), "pending");
  });

  test("the latest of started, log and session dates wins", () => {
    const decision = decideStatus({ started: "2026-10-01", logDates: ["2026-12-10"], sessionDates: ["2026-11-01"] }, date, RULES);
    assert.deepEqual(decision, { status: "in_progress", firstActivity: "2026-10-01", lastActivity: "2026-12-10", idleDays: 11 });
  });
});

describe("work evidence", () => {
  test("note-writing script calls and git commits are work; lookups and filing are not", () => {
    assert.equal(isWorkCall('node "/s/tasks.mjs" redmine list 2026-000042 --agent claude'), false);
    assert.equal(isWorkCall("cd /v && node /s/tasks.mjs move alpha todo"), false);
    assert.equal(isWorkCall('cd /v && node "/s/tasks.mjs" log 2026-000042 --item x'), true);
    assert.equal(isWorkCall("node /s/tasks.mjs commit add alpha abc"), true);
    assert.equal(isWorkCall('git -C /r commit -m "fix #70001"'), true);
    assert.equal(isWorkCall("rg 2026-000042 ~/.claude"), false);
    assert.equal(isWorkCall("python3 - <<'EOF'\nx = 'node \"/s/tasks.mjs\" log 2026-000042'\nEOF"), false, "quoted inside a script");
    assert.equal(isWorkCall("python3 - <<'EOF'\nx('cd /v && node /s/tasks.mjs log 2026-000042')\nEOF\nls"), false, "heredoc body");
    assert.equal(isWorkCall(`echo "a && node /s/tasks.mjs log x"`), false, "inside double quotes");
  });

  test("only the user's words and work calls count", () => {
    const text = evidenceText([
      { source: "user", text: "alpha 해줘" },
      { source: "agent", text: "beta 보고" },
      { source: "tool", text: "rg gamma" },
      { source: "tool", text: "cd /r && git commit -m delta" },
    ]);
    assert.equal(text, "alpha 해줘\ngit commit -m delta");
  });
});

describe("status rules in settings", () => {
  let sandbox: Sandbox;
  before(() => {
    sandbox = createSandbox();
    cli(sandbox, ["init", "--vault", sandbox.vault]);
  });
  after(() => sandbox.cleanup());

  test("init writes the default thresholds", () => {
    const settings = JSON.parse(read(sandbox.settings));
    assert.equal(settings.activeDays, 14);
    assert.equal(settings.holdingDays, 28);
  });

  test("holdingDays must exceed activeDays", () => {
    const settings = JSON.parse(read(sandbox.settings));
    writeFileSync(sandbox.settings, JSON.stringify({ ...settings, activeDays: 30 }));
    assert.equal(cli(sandbox, ["config"]).json.error?.code, "config_invalid");
    writeFileSync(sandbox.settings, JSON.stringify({ vault: settings.vault }));
    assert.equal(cli(sandbox, ["config"]).json.config.holdingDays, 28, "missing keys fall back to defaults");
  });
});

describe("sync-status", () => {
  // Real dates: a todo task ignores mentions up to its note's creation day, which is now.
  const now = today();
  const date = shiftDate(now, 3);
  let sandbox: Sandbox;
  let env: Record<string, string>;
  let repo: string;
  let pushedSha: string;
  let localSha: string;

  const create = (title: string) => {
    const result = cli(sandbox, ["create", "--title", title, "--date", now]);
    assert.equal(result.json.ok, true, JSON.stringify(result.json));
  };
  const move = (title: string, to: string, on: string, extra: string[] = []) =>
    assert.equal(cli(sandbox, ["move", title, to, "--date", on, ...extra]).json.ok, true);
  const sync = (...args: string[]) => cli(sandbox, ["sync-status", "--date", date, ...args], env);

  function claudeLine(time: string, cwd: string, text: string, type = "user"): string {
    return JSON.stringify({ parentUuid: null, type, timestamp: time, cwd, message: { role: type, content: [{ type: "text", text }] } });
  }

  before(() => {
    sandbox = createSandbox();
    cli(sandbox, ["init", "--vault", sandbox.vault, "--date", now]);
    const home = join(sandbox.root, "home");
    env = {
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CODEX_HOME: join(home, ".codex"),
      PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
      CLAUDE_CODE_SESSION_ID: "99999999-2222-3333-4444-555555555555",
      MANAGING_TASKS_TEMP_ROOTS: "/private/tmp/", // the sandbox itself lives in the OS temp folder
    };

    repo = join(sandbox.root, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 15_000 }).trim();
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("remote", "add", "origin", "git@gitlab.rsupport.com:server/rsmuxer.git");
    git("commit", "-q", "--allow-empty", "-m", "pushed");
    pushedSha = git("rev-parse", "--short", "HEAD");
    git("update-ref", "refs/remotes/origin/main", "HEAD"); // what a push leaves behind
    git("commit", "-q", "--allow-empty", "-m", "local only");
    localSha = git("rev-parse", "--short", "HEAD");

    create("alpha - 세션으로 착수"); // todo, worked on in a session → in_progress
    create("beta - 2주 넘게 멈춤"); // in_progress, idle 20 days → holding
    create("gamma - 한 달 넘게 멈춤"); // in_progress, idle 40 days → pending
    create("delta - 목록에만 등장"); // todo, only in a listing → stays todo
    create("epsilon - 푸시 완료"); // pushed commit → done candidate
    create("zeta - 로컬 커밋만"); // unpushed commit → not a candidate
    create("eta - 임시 폴더 작업"); // mentioned only from a temp folder → stays todo
    create("theta - 공유 번호 하나"); // Redmine number shared with iota → mention ignored, stays todo
    create("iota - 공유 번호 둘");
    create("kappa - 조회만 함"); // only looked up with the script → stays todo
    create("lambda - 에이전트 언급만"); // named only in agent prose → stays todo
    create("mu - 커밋함"); // named in a git commit → in_progress
    assert.equal(cli(sandbox, ["redmine", "add", "theta", "70001"]).json.ok, true);
    assert.equal(cli(sandbox, ["redmine", "add", "iota", "70001"]).json.ok, true);
    move("beta", "in_progress", shiftDate(date, -20));
    move("gamma", "in_progress", shiftDate(date, -40));
    move("epsilon", "in_progress", now);
    move("zeta", "in_progress", now);
    assert.equal(cli(sandbox, ["commit", "add", "epsilon", pushedSha, "--repo", repo]).json.ok, true);
    assert.equal(cli(sandbox, ["commit", "add", "zeta", localSha, "--repo", repo]).json.ok, true);

    const workTime = `${shiftDate(now, 1)}T03:00:00.000Z`;
    const claude = join(env.CLAUDE_CONFIG_DIR, "projects", "-repo");
    mkdirSync(claude, { recursive: true });
    writeFileSync(join(claude, "aaaaaaaa-0000-0000-0000-000000000001.jsonl"), [
      claudeLine(workTime, repo, "alpha - 세션으로 착수 원인 확인함"),
      claudeLine(workTime, repo, "목록: delta - 목록에만 등장, beta - 2주 넘게 멈춤, gamma - 한 달 넘게 멈춤"),
      claudeLine(workTime, repo, "epsilon - 푸시 완료 / zeta - 로컬 커밋만 커밋함"),
      claudeLine(workTime, repo, "#70001 재현 확인"),
      claudeLine(workTime, repo, "lambda - 에이전트 언급만 은 아직 손대지 않음", "assistant"),
      JSON.stringify({ type: "assistant", timestamp: workTime, cwd: repo, message: { role: "assistant", content: [
        { type: "tool_use", input: { command: 'git commit -m "mu - 커밋함 반영"' } },
      ] } }),
      JSON.stringify({ type: "assistant", timestamp: workTime, cwd: repo, message: { role: "assistant", content: [
        { type: "tool_use", input: { command: 'node "/s/tasks.mjs" find "kappa - 조회만 함" --agent claude' } },
      ] } }),
    ].join("\n") + "\n");

    const pi = join(env.PI_CODING_AGENT_DIR, "sessions", "--tmp--");
    mkdirSync(pi, { recursive: true });
    writeFileSync(join(pi, "2026-12-01T00-00-00-000Z_bbbbbbbb-0000-0000-0000-000000000002.jsonl"), [
      JSON.stringify({ type: "session", id: "b", timestamp: workTime, cwd: "/private/tmp/experiment" }),
      JSON.stringify({ type: "message", timestamp: workTime, message: { role: "user", content: [{ type: "text", text: "eta - 임시 폴더 작업 해줘" }] } }),
    ].join("\n") + "\n");
  });
  after(() => sandbox.cleanup());

  test("preview reports changes without moving anything", () => {
    const result = sync();
    assert.equal(result.json.ok, true, JSON.stringify(result.json));
    assert.equal(result.json.applied, false);
    const changes = Object.fromEntries(result.json.changes.map((change: { name: string; to: string }) => [change.name, change.to]));
    assert.deepEqual(changes, {
      "alpha - 세션으로 착수": "in_progress",
      "beta - 2주 넘게 멈춤": "holding",
      "gamma - 한 달 넘게 멈춤": "pending",
      "mu - 커밋함": "in_progress",
    });
    assert.equal(result.json.scan.claude.listingSkipped, 1);
    assert.deepEqual(result.json.doneCandidates.map((task: { name: string }) => task.name), ["epsilon - 푸시 완료"]);
    assert.equal(result.json.doneCandidates[0].commits[0].pushed, true);
    const unchanged = result.json.unchanged.map((task: { name: string }) => task.name);
    for (const name of ["delta - 목록에만 등장", "eta - 임시 폴더 작업", "zeta - 로컬 커밋만", "theta - 공유 번호 하나", "iota - 공유 번호 둘", "kappa - 조회만 함", "lambda - 에이전트 언급만"]) {
      assert.ok(unchanged.includes(name), name);
    }
    assert.deepEqual(result.json.sharedIssues, [{ issue: 70001, tasks: ["iota - 공유 번호 둘", "theta - 공유 번호 하나"] }]);
    assert.equal(cli(sandbox, ["find", "alpha"]).json.task.status, "todo");
  });

  test("--apply moves tasks, dates started from the first activity, and skips the session", () => {
    const result = sync("--apply");
    assert.ok(result.json.changes.every((change: { moved: boolean }) => change.moved));
    const alpha = read(cli(sandbox, ["find", "alpha"]).json.task.path);
    assert.match(alpha, new RegExp(`status: in_progress\\nstarted: ${shiftDate(now, 1)}\\n`));
    assert.doesNotMatch(alpha, /99999999/, "sync does not record its own session");
    assert.equal(cli(sandbox, ["find", "beta"]).json.task.status, "holding");
    assert.match(read(cli(sandbox, ["find", "gamma"]).json.task.path), /status: pending\nstarted: \d{4}-\d{2}-\d{2}\nend-date:\n/);
    assert.equal(sync().json.changes.length, 0, "a second run has nothing to change");
  });

  test("stated remaining work keeps a pushed task open", () => {
    assert.equal(cli(sandbox, ["progress", "epsilon", "--current", "푸시함", "--remaining", "Redmine 회신"]).json.ok, true);
    const result = sync();
    assert.equal(result.json.doneCandidates.length, 0);
    const epsilon = result.json.unchanged.find((task: { name: string }) => task.name === "epsilon - 푸시 완료");
    assert.deepEqual(epsilon.doneBlockedBy, ["남은 일: Redmine 회신"]);
  });
});

describe("branchNames", () => {
  test("reads branch names from Korean and English notes, skipping shared branches", () => {
    const lines = [
      "- 경로가 너무 김 (브랜치 too_long_filepath)",
      "- installer 브랜치에 push, master 브랜치 병합",
      "- 패킷 거부 수정 (fix/com-port-gate 8be0fa9).",
      "- branch `feature/x.y` 생성",
    ];
    assert.deepEqual(branchNames(lines).sort(), ["feature/x.y", "fix/com-port-gate", "installer", "too_long_filepath"]);
  });
});

describe("sync-status branch discovery", () => {
  const now = today();
  let sandbox: Sandbox;
  let env: Record<string, string>;
  let nuRepo: string;
  let baseSha: string;
  const sync = (...args: string[]) => cli(sandbox, ["sync-status", ...args], env);

  before(() => {
    sandbox = createSandbox();
    cli(sandbox, ["init", "--vault", sandbox.vault, "--date", now]);
    env = {
      CLAUDE_CONFIG_DIR: join(sandbox.root, "home", ".claude"),
      CODEX_HOME: join(sandbox.root, "home", ".codex"),
      PI_CODING_AGENT_DIR: join(sandbox.root, "home", ".pi", "agent"),
      MANAGING_TASKS_TEMP_ROOTS: "/private/tmp/",
    };
    // A repository named like the title prefix; the branch was merged on origin and then deleted.
    nuRepo = join(sandbox.root, "src", "nuvo");
    mkdirSync(nuRepo, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", ["-C", nuRepo, ...args], { encoding: "utf8", timeout: 15_000 }).trim();
    git("init", "-q", "-b", "master");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("commit", "-q", "--allow-empty", "-m", "base");
    git("checkout", "-q", "-b", "too_long_filepath");
    git("commit", "-q", "--allow-empty", "-m", "shorten path");
    git("checkout", "-q", "master");
    git("merge", "-q", "--no-ff", "too_long_filepath", "-m", "Merge branch 'too_long_filepath' into 'master'");
    git("branch", "-q", "-D", "too_long_filepath");
    git("checkout", "-q", "-b", "fix/xi-retry");
    git("commit", "-q", "--allow-empty", "-m", "retry");
    git("update-ref", "refs/remotes/origin/fix/xi-retry", "HEAD");
    git("checkout", "-q", "master");
    git("update-ref", "refs/remotes/origin/master", "master");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/master");
    baseSha = git("rev-parse", "--short", "master~1");

    for (const title of ["nuvo - 경로 단축", "nuvo - 재시도 수정"]) {
      assert.equal(cli(sandbox, ["create", "--title", title, "--date", now]).json.ok, true);
      assert.equal(cli(sandbox, ["move", title, "in_progress", "--date", now]).json.ok, true);
    }
    cli(sandbox, ["log", "경로 단축", "--item", "경로가 너무 김 (브랜치 too_long_filepath)", "--date", now]);
    cli(sandbox, ["log", "재시도 수정", "--item", "fix/xi-retry 에 push", "--date", now]);
    cli(sandbox, ["progress", "재시도 수정", "--current", "push", "--remaining", "BE 와 같이 배포"]);
    // Recorded before the repository moved to another server: the URL names the old remote.
    assert.equal(cli(sandbox, ["create", "--title", "nuvo - 이전 전 커밋", "--date", now]).json.ok, true);
    assert.equal(cli(sandbox, ["commit", "add", "이전 전 커밋", `https://gitlab.rsupport.com/old-group/nuvo/-/commit/${baseSha}`]).json.ok, true);

    // Any session that worked in the repository is enough to find it by name.
    const claude = join(env.CLAUDE_CONFIG_DIR, "projects", "-nuvo");
    mkdirSync(claude, { recursive: true });
    writeFileSync(join(claude, "cccccccc-0000-0000-0000-000000000003.jsonl"),
      JSON.stringify({ type: "user", timestamp: new Date().toISOString(), cwd: nuRepo, message: { role: "user", content: "빌드해줘" } }) + "\n");
  });
  after(() => sandbox.cleanup());

  test("preview finds the merged branch without recording it", () => {
    const result = sync();
    assert.equal(result.json.ok, true, JSON.stringify(result.json));
    const candidate = result.json.doneCandidates.find((task: { name: string }) => task.name === "nuvo - 경로 단축");
    assert.equal(candidate.discovered[0].via, "merged");
    assert.equal(candidate.discovered[0].commits.length, 2, "merge commit and the branch commit");
    assert.equal(candidate.discovered[0].recorded, false);
    assert.doesNotMatch(read(cli(sandbox, ["find", "경로 단축"]).json.task.path), /git-commit:\n {2}-/);
  });

  test("a pushed branch with stated remaining work is reported, not completed", () => {
    const [entry] = sync().json.pushedWithRemaining;
    assert.equal(entry.name, "nuvo - 재시도 수정");
    assert.deepEqual(entry.remaining, ["남은 일: BE 와 같이 배포"]);
    assert.equal(entry.discovered[0].via, "remote");
  });

  test("--apply records the discovered commits", () => {
    sync("--apply");
    const note = read(cli(sandbox, ["find", "경로 단축"]).json.task.path);
    assert.equal(note.match(/git-commit:\n((?: {2}- .+\n)+)/)?.[1].split("\n").filter(Boolean).length, 2);
    const again = sync().json.doneCandidates.find((task: { name: string }) => task.name === "nuvo - 경로 단축");
    assert.equal(again.discovered, undefined, "nothing new to discover once recorded");
  });

  test("a commit URL of a moved remote is checked in the same-named clone", () => {
    const moved = sync().json.doneCandidates.find((task: { name: string }) => task.name === "nuvo - 이전 전 커밋");
    assert.equal(moved?.commits[0].pushed, true);
  });
});

describe("candidateRepos", () => {
  let sandbox: Sandbox;
  before(() => (sandbox = createSandbox()));
  after(() => sandbox.cleanup());

  test("finds a clone named like the task next to a session's clone, by prefix", () => {
    const init = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      execFileSync("git", ["-C", dir, "init", "-q"], { timeout: 15_000 });
    };
    const worked = join(sandbox.root, "src", "group", "worked");
    const sibling = join(sandbox.root, "src", "orbit-rs");
    init(worked);
    init(sibling);
    mkdirSync(join(sandbox.root, "src", "orbit-notes")); // not a clone
    const repos = candidateRepos("orbit - 경로", [], [worked], new CloneFinder());
    assert.deepEqual(repos, [realpathSync(sibling)]);
  });
});
