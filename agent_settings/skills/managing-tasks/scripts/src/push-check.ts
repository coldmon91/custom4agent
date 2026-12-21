// Whether the commits recorded on a task have reached a remote branch, checked in local clones.
import { basename, dirname } from "node:path";
import { originUrl, parseRemote, shaOfItem, tryGit } from "./git.ts";

export interface CommitPush {
  item: string;
  /** true: on a remote-tracking branch; false: only local; null: no local clone holds the commit. */
  pushed: boolean | null;
  repo: string | null;
}

export interface Clone {
  /** Working tree root (a worktree's own folder for a linked worktree). */
  root: string;
  /** Folder of the main working tree: worktrees of one repository share it. */
  mainDir: string;
  remote: string | null;
}

const COMMIT_URL = /^https?:\/\/([^/]+)\/(.+?)\/(?:-\/)?commit\/[0-9a-f]+$/i;

function remoteKey(host: string, path: string): string {
  return `${host}/${path}`.toLowerCase();
}

/** Resolves working directories to clones once: many cwds share one repository. */
export class CloneFinder {
  private readonly byDir = new Map<string, Clone | null>();

  clone(dir: string): Clone | null {
    if (!this.byDir.has(dir)) {
      const root = tryGit(dir, ["rev-parse", "--show-toplevel"]);
      const commonDir = root ? tryGit(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]) : null;
      const remote = root ? originUrl(root) : null;
      const parsed = remote ? parseRemote(remote) : null;
      this.byDir.set(dir, root ? {
        root,
        mainDir: commonDir ? dirname(commonDir) : root,
        remote: parsed ? remoteKey(parsed.host, parsed.path) : null,
      } : null);
    }
    return this.byDir.get(dir) ?? null;
  }

  clones(dirs: Iterable<string>): Clone[] {
    const unique = new Map<string, Clone>();
    for (const dir of dirs) {
      const clone = this.clone(dir);
      if (clone) unique.set(clone.root, clone);
    }
    return [...unique.values()];
  }
}

function hasCommit(root: string, sha: string): boolean {
  return /^[0-9a-f]{4,40}$/i.test(sha) && tryGit(root, ["cat-file", "-e", `${sha}^{commit}`]) !== null;
}

function repoName(path: string): string {
  return basename(path).toLowerCase().replace(/\.git$/, "");
}

/**
 * A URL commit is looked up in clones of that remote, then, if none has it, in clones with the same
 * repository name (a repository moved to another server keeps its hashes). A bare hash in any clone.
 * `preferred` (the task's own sessions) is tried before `fallback` (every session).
 */
export function checkPushed(items: string[], preferred: Iterable<string>, fallback: Iterable<string>, finder: CloneFinder): CommitPush[] {
  const candidates = [...finder.clones(preferred), ...finder.clones(fallback)];
  return items.map((item) => {
    const sha = shaOfItem(item);
    const url = COMMIT_URL.exec(item.trim());
    const wanted = url ? remoteKey(url[1], url[2]) : null;
    const holds = (candidate: Clone) => hasCommit(candidate.root, sha);
    const clone = wanted === null
      ? candidates.find(holds)
      : candidates.find((candidate) => candidate.remote === wanted && holds(candidate))
        ?? candidates.find((candidate) => repoName(candidate.mainDir) === repoName(url![2]) && holds(candidate));
    if (!clone) return { item, pushed: null, repo: null };
    const branches = tryGit(clone.root, ["branch", "-r", "--contains", sha]);
    return { item, pushed: branches !== null && branches !== "", repo: clone.root };
  });
}
