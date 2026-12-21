// Finds a task's commits from the branch names its notes mention, when none were recorded by hand.
import { basename, dirname, join } from "node:path";
import { realpathSync } from "node:fs";
import { listDirNames } from "./file-ops.ts";
import { remoteDefaultBranch, tryGit } from "./git.ts";
import { nfc } from "./names.ts";
import type { Clone, CloneFinder } from "./push-check.ts";

export interface DiscoveredBranch {
  branch: string;
  repo: string;
  /** merged: a merge into the remote default branch; remote: the branch itself is on origin. */
  via: "merged" | "remote";
  /** Short hashes, merge commit first. A local tip ahead of origin is included, so it shows as unpushed. */
  commits: string[];
}

const NAME = "[A-Za-z0-9][A-Za-z0-9._/-]*";
const BRANCH_PATTERNS = [
  new RegExp(`브랜치\\s*[:：]?\\s*\`?(${NAME})`, "g"),
  new RegExp(`\`?(${NAME})\`?\\s*브랜치`, "g"),
  new RegExp(`\\bbranch(?:es)?\\s*[:：]?\\s*\`(${NAME})\``, "gi"),
  new RegExp(`(?<![\\w/.-])((?:fix|feat|feature|hotfix|bugfix|release|chore|refactor)/${NAME})`, "g"),
];
// Long-lived branches say where work landed, not which work it was.
const SHARED_BRANCHES = new Set(["master", "main", "develop", "dev", "head", "origin", "push", "pull", "merge", "rebase"]);
const MIN_PREFIX_LENGTH = 3;
const MAX_BRANCH_COMMITS = 50;

/** Branch names written in the notes (`브랜치 x`, `x 브랜치`, `` branch `x` ``, `fix/x`). */
export function branchNames(lines: string[]): string[] {
  const names = new Set<string>();
  const text = nfc(lines.join("\n"));
  for (const pattern of BRANCH_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const name = match[1].replace(/[./-]+$/, "");
      if (/[A-Za-z]/.test(name) && !SHARED_BRANCHES.has(name.toLowerCase())) names.add(name);
    }
  }
  return [...names];
}

function normalizedRepoName(name: string): string {
  return name.toLowerCase().replace(/[-_\s]/g, "");
}

/** `session` matches `session-rs` and `session3`; a shorter prefix matches nothing. */
function namedLike(dir: string, prefix: string): boolean {
  return prefix.length >= MIN_PREFIX_LENGTH && normalizedRepoName(basename(dir)).startsWith(prefix);
}

/** git reports resolved paths (macOS `/var` → `/private/var`). */
function realPath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** Folders next to the session clones and one level up: where sibling repositories usually live. */
function neighbourDirs(clones: Clone[]): string[] {
  const parents = new Set(clones.flatMap((clone) => [dirname(clone.mainDir), dirname(dirname(clone.mainDir))]));
  return [...parents].flatMap((parent) => listDirNames(parent).map((name) => join(parent, name)));
}

/**
 * Clones to search for a task's branches and commits: those of its own sessions first, then
 * clones named like the title prefix (`stream_vault - …`) among session clones and their neighbours.
 */
export function candidateRepos(taskName: string, taskCwds: Iterable<string>, sessionCwds: Iterable<string>, finder: CloneFinder): string[] {
  const prefix = normalizedRepoName(taskName.split(" - ")[0] ?? "");
  const own = finder.clones(taskCwds).map((clone) => clone.root);
  const sessionClones = finder.clones(sessionCwds);
  const named = sessionClones.filter((clone) => namedLike(clone.mainDir, prefix)).map((clone) => clone.root);
  // Only folders that are a clone's root: a plain folder inside some repository resolves to that repository.
  const nearby = neighbourDirs(sessionClones).filter((dir) => namedLike(dir, prefix) && finder.clone(dir)?.root === realPath(dir));
  return [...new Set([...own, ...named, ...nearby])];
}

function shortHash(repo: string, ref: string): string | null {
  return tryGit(repo, ["rev-parse", "--short", ref]);
}

/** Merge commits on the default branch whose message names exactly this branch (GitLab and GitHub wording). */
function mergeCommit(repo: string, defaultBranch: string, branch: string): string | null {
  const log = tryGit(repo, ["log", defaultBranch, "--merges", "-F", "--grep", branch, "--format=%H%x09%s"]);
  if (!log) return null;
  const name = branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exact = new RegExp(`'${name}'|/${name}(?:\\s|$)`);
  const hit = log.split("\n").find((line) => exact.test(line.split("\t").slice(1).join("\t")));
  return hit ? hit.split("\t")[0] : null;
}

function discoverInRepo(repo: string, branch: string): DiscoveredBranch | null {
  const defaultBranch = remoteDefaultBranch(repo);
  const merge = defaultBranch ? mergeCommit(repo, defaultBranch, branch) : null;
  if (merge) {
    const side = tryGit(repo, ["log", `--max-count=${MAX_BRANCH_COMMITS}`, "--format=%h", `${merge}^1..${merge}^2`]) ?? "";
    return { branch, repo, via: "merged", commits: [shortHash(repo, merge)!, ...side.split("\n").filter(Boolean)] };
  }
  const remoteTip = shortHash(repo, `refs/remotes/origin/${branch}`);
  if (!remoteTip) return null;
  const commits = [remoteTip];
  const localTip = shortHash(repo, `refs/heads/${branch}`);
  const localPushed = localTip && tryGit(repo, ["merge-base", "--is-ancestor", localTip, remoteTip]) !== null;
  if (localTip && !localPushed) commits.push(localTip);
  return { branch, repo, via: "remote", commits };
}

export function discoverBranches(branches: string[], repos: string[]): DiscoveredBranch[] {
  const found: DiscoveredBranch[] = [];
  for (const branch of branches) {
    for (const repo of repos) {
      const hit = discoverInRepo(repo, branch);
      if (hit) {
        found.push(hit);
        break;
      }
    }
  }
  return found;
}
