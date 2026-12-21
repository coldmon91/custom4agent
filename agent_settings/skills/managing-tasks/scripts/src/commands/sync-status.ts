// Recomputes open task statuses from activity in session logs and work logs; see SKILL.md "Status sync".
import { existsSync, readFileSync, statSync } from "node:fs";
import type { Config } from "../config.ts";
import { today } from "../dates.ts";
import { getList, getScalar } from "../frontmatter.ts";
import { logDates, progressRemaining } from "../note-body.ts";
import { branchNames, candidateRepos, discoverBranches, type DiscoveredBranch } from "../branch-discovery.ts";
import { sameCommit, shaOfItem } from "../git.ts";
import { checkPushed, CloneFinder, type CommitPush } from "../push-check.ts";
import { decideStatus, type Decision } from "../status-rules.ts";
import type { CommonOptions } from "../task-context.ts";
import { scanTaskMentions, type TaskKeys, type TaskMentions } from "../task-mentions.ts";
import { listTasks, OPEN_STATUSES, readTaskId, subtaskPath, type TaskRef } from "../task-store.ts";
import { parseText } from "../text-file.ts";
import { addCommits } from "./commit.ts";
import { moveTask, pendingItems } from "./move.ts";
import { taskIssues } from "./redmine.ts";
import { subtaskName } from "./subtask.ts";

interface TaskFacts {
  ref: TaskRef;
  lines: string[];
  keys: TaskKeys;
  started: string | null;
  logDates: string[];
}

function readLines(path: string): string[] {
  return parseText(readFileSync(path, "utf8")).lines;
}

/** Local creation date of the note; null where the file system does not keep one. */
function createdDate(path: string): string | null {
  const birth = statSync(path).birthtime;
  return birth.getTime() > 0 ? today(birth) : null;
}

function issuesOf(ref: TaskRef, lines: string[]): number[] {
  return [...new Set(taskIssues({ ref, doc: { lines } }).map((entry) => entry.issue))];
}

/** Redmine numbers recorded on more than one task (any status): a mention cannot tell those tasks apart. */
function sharedIssues(config: Config): Map<number, string[]> {
  const owners = new Map<number, string[]>();
  for (const ref of listTasks(config).filter((candidate) => !candidate.legacy && candidate.notePath)) {
    for (const issue of issuesOf(ref, readLines(ref.notePath!))) owners.set(issue, [...(owners.get(issue) ?? []), ref.name]);
  }
  return new Map([...owners].filter(([, names]) => names.length > 1));
}

function collectFacts(ref: TaskRef, shared: Map<number, string[]>): TaskFacts {
  const notePath = ref.notePath!;
  const lines = readLines(notePath);
  const subtaskLogs = getList(lines, "subtask").map(subtaskName).flatMap((name) => {
    const path = ref.isFolder ? subtaskPath(ref, name) : null;
    return path && existsSync(path) ? logDates(readLines(path)) : [];
  });
  const taskId = readTaskId(ref) ?? null;
  return {
    ref,
    lines,
    started: getScalar(lines, "started") || null,
    logDates: [...logDates(lines), ...subtaskLogs],
    keys: {
      id: notePath,
      name: ref.name,
      taskId,
      issues: issuesOf(ref, lines).filter((issue) => !shared.has(issue)),
      // Creating a todo task names it; only later conversations count as starting it.
      ignoreUntil: ref.status === "todo" ? createdDate(notePath) : null,
    },
  };
}

function scanStart(date: string, holdingDays: number): Date {
  const start = new Date(`${date}T00:00:00`);
  start.setDate(start.getDate() - holdingDays);
  return start;
}

function lastMention(found: TaskMentions | undefined): Record<string, string> | null {
  if (!found || found.mentions.length === 0) return null;
  const last = found.mentions.reduce((latest, mention) => (mention.date > latest.date ? mention : latest));
  return { date: last.date, agent: last.agent, session: last.session };
}

function evidence(facts: TaskFacts, found: TaskMentions | undefined, decision: Decision): Record<string, unknown> {
  return {
    started: facts.started,
    lastLog: [...facts.logDates].sort().at(-1) ?? null,
    lastSession: lastMention(found),
    sessionDays: new Set(found?.mentions.map((mention) => mention.date)).size,
    lastActivity: decision.lastActivity,
    idleDays: decision.idleDays,
  };
}

function allPushed(commits: CommitPush[]): boolean {
  return commits.length > 0 && commits.every((commit) => commit.pushed === true);
}

/** Open subtasks, unchecked boxes and the stated `남은 일`: any of them keeps a pushed task open. */
function unfinishedItems(fact: TaskFacts): string[] {
  const remaining = progressRemaining(fact.lines);
  return [...pendingItems(fact.ref, fact.lines), ...(remaining ? [`남은 일: ${remaining}`] : [])];
}

/** Commits found through branch names that `git-commit` does not list yet. */
function newCommits(found: DiscoveredBranch[], recorded: string[]): DiscoveredBranch[] {
  const known = recorded.map(shaOfItem);
  return found
    .map((branch) => ({ ...branch, commits: branch.commits.filter((sha) => !known.some((item) => sameCommit(item, sha))) }))
    .filter((branch) => branch.commits.length > 0);
}

/** Records discovered commits on the note (apply only); returns the errors, if any. */
function recordDiscovered(config: Config, fact: TaskFacts, found: DiscoveredBranch[], options: CommonOptions): string[] {
  const errors: string[] = [];
  for (const branch of found) {
    try {
      addCommits(config, fact.keys.taskId ?? fact.ref.name, branch.commits, branch.repo, { ...options, exact: true, skipSession: true });
    } catch (error) {
      errors.push(`${branch.branch}: ${(error as Error).message}`);
    }
  }
  return errors;
}

export interface SyncInput {
  apply: boolean;
}

export function syncStatus(config: Config, input: SyncInput, options: CommonOptions): Record<string, unknown> {
  const refs = listTasks(config, OPEN_STATUSES);
  const legacy = refs.filter((ref) => ref.legacy || !ref.notePath).map((ref) => ({ name: ref.name, status: ref.status }));
  const shared = sharedIssues(config);
  const facts = refs.filter((ref) => !ref.legacy && ref.notePath).map((ref) => collectFacts(ref, shared));
  const scan = scanTaskMentions(facts.map((fact) => fact.keys), scanStart(options.date, config.holdingDays));
  const finder = new CloneFinder();

  const changes: Record<string, unknown>[] = [];
  const doneCandidates: Record<string, unknown>[] = [];
  const pushedWithRemaining: Record<string, unknown>[] = [];
  const unchanged: Record<string, unknown>[] = [];
  const failures: Record<string, unknown>[] = [];

  for (const fact of facts) {
    const found = scan.byTask.get(fact.keys.id);
    const decision = decideStatus(
      { started: fact.started, logDates: fact.logDates, sessionDates: found?.mentions.map((mention) => mention.date) ?? [] },
      options.date,
      config,
    );
    const base = { name: fact.ref.name, taskId: fact.keys.taskId, from: fact.ref.status, evidence: evidence(fact, found, decision) };

    const recorded = getList(fact.lines, "git-commit");
    const branches = branchNames(fact.lines);
    // Also where recorded commits are checked: a clone named like the task may have no session about it.
    const repos = branches.length > 0 || recorded.length > 0 ? candidateRepos(fact.ref.name, found?.cwds ?? [], scan.sessionCwds, finder) : [];
    const discovered = newCommits(discoverBranches(branches, repos), recorded);
    const recordErrors = input.apply ? recordDiscovered(config, fact, discovered, options) : [];
    if (recordErrors.length > 0) failures.push({ name: fact.ref.name, error: recordErrors.join("; ") });
    const items = [...recorded, ...discovered.flatMap((branch) => branch.commits)];
    const commits = items.length > 0 ? checkPushed(items, [...(found?.cwds ?? []), ...repos], scan.allCwds, finder) : [];
    const discoveredInfo = discovered.length > 0
      ? { discovered: discovered.map(({ branch, repo, via, commits: shas }) => ({ branch, repo, via, commits: shas, recorded: input.apply })) }
      : {};
    const pushed = allPushed(commits);
    const unfinished = pushed ? unfinishedItems(fact) : [];
    if (pushed && unfinished.length === 0) {
      doneCandidates.push({ ...base, commits, ...discoveredInfo });
      continue;
    }
    if (pushed) pushedWithRemaining.push({ name: fact.ref.name, status: fact.ref.status, remaining: unfinished, ...discoveredInfo });
    const doneBlockedBy = unfinished.length > 0 ? { doneBlockedBy: unfinished } : {};
    if (decision.status === fact.ref.status) {
      unchanged.push({ name: base.name, status: base.from, lastActivity: decision.lastActivity, idleDays: decision.idleDays, ...doneBlockedBy });
      continue;
    }
    const change = { ...base, to: decision.status, ...(commits.length > 0 ? { commits } : {}), ...doneBlockedBy };
    if (!input.apply) {
      changes.push(change);
      continue;
    }
    try {
      moveTask(config, {
        query: fact.keys.taskId ?? fact.ref.name,
        to: decision.status,
        startedOn: decision.firstActivity ?? options.date,
      }, { ...options, exact: true, skipSession: true });
      changes.push({ ...change, moved: true });
    } catch (error) {
      failures.push({ ...change, error: (error as Error).message });
    }
  }

  return {
    applied: input.apply,
    rules: { activeDays: config.activeDays, holdingDays: config.holdingDays },
    scan: scan.stats,
    changes,
    doneCandidates,
    pushedWithRemaining,
    unchanged,
    ...(failures.length > 0 ? { failures } : {}),
    ...(legacy.length > 0 ? { legacySkipped: legacy } : {}),
    ...(shared.size > 0 ? { sharedIssues: [...shared].map(([issue, tasks]) => ({ issue, tasks })) } : {}),
  };
}
