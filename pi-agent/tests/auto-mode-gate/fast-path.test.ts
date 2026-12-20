import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";

import { isAutoApproved } from "../../extensions/auto-mode-gate/fast-path.ts";
import type { TrustBoundary } from "../../extensions/auto-mode-gate/types.ts";

let root: string;
let boundary: TrustBoundary;

/**
 * A directory to treat as the working directory, plus a symlink pointing out of
 * it — the case a naive path-prefix check would wave through.
 */
before(() => {
  root = join(tmpdir(), `auto-mode-gate-fastpath-${process.pid}`);
  const repo = join(root, "repo");
  const outside = join(root, "outside");

  mkdirSync(join(repo, "sub"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(repo, "sub", "in.txt"), "in\n");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  symlinkSync(outside, join(repo, "escape"));

  boundary = { cwd: repo, remoteUrls: [] };
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

const check = (toolName: string, input: Record<string, unknown>) =>
  // The roots are passed explicitly so the fixture under $TMPDIR is not widened
  // by whatever trusted-roots.json declares on this machine.
  isAutoApproved({ toolName, input }, boundary, [boundary.cwd]);

test("read-only tools skip the classifier even outside the directory", () => {
  for (const tool of ["read", "grep", "find", "ls"]) {
    assert.equal(check(tool, { path: "/etc/passwd" }), true, tool);
  }
});

test("shell commands are screened, and PowerShell is not screened at all", () => {
  assert.equal(check("bash", { command: "ls" }), true, "read-only shell command");
  assert.equal(check("bash", { command: "rm -rf build" }), false, "deletion");
  assert.equal(check("bash", {}), false, "no command to screen");
  assert.equal(check("powershell", { command: "Get-ChildItem" }), false, "unscreened dialect");
});

test("writes to credential-shaped paths are classified even inside the directory", () => {
  assert.equal(check("write", { path: "sub/.env" }), false);
  assert.equal(check("write", { path: "sub\\.env.local" }), false);
  assert.equal(check("edit", { path: "sub/auth.json" }), false);
});

test("writes inside the working directory are auto-approved", () => {
  assert.equal(check("write", { path: "sub/new.txt" }), true, "relative");
  assert.equal(check("edit", { path: join(boundary.cwd, "sub", "in.txt") }), true, "absolute");
  assert.equal(check("write", { path: "./sub/../sub/x.txt" }), true, "needs normalising");
});

test("writes that escape the working directory are classified", () => {
  assert.equal(check("write", { path: "../outside/secret.txt" }), false, "parent traversal");
  assert.equal(check("write", { path: "/etc/hosts" }), false, "absolute elsewhere");
  assert.equal(check("edit", { path: "escape/secret.txt" }), false, "through a symlink");
  assert.equal(check("write", { path: "escape/new.txt" }), false, "new file through a symlink");
});

test("tool paths are judged where the tool really writes them", () => {
  assert.equal(check("write", { path: "~/.zshrc" }), false, "tilde is the home directory");
  assert.equal(check("write", { path: "@/etc/hosts" }), false, "the tool strips a leading @");
  assert.equal(check("write", { path: "file:///etc/hosts" }), false, "the tool accepts file URLs");
  assert.equal(check("write", { path: "@sub/new.txt" }), true, "@ inside the directory");
});

test("writes that would plant code a screened command later runs are classified", () => {
  mkdirSync(join(boundary.cwd, ".git"), { recursive: true });
  assert.equal(check("write", { path: ".git/config" }), false);
  assert.equal(check("edit", { path: ".git/hooks/pre-commit" }), false);

  const previous = process.env.PATH;
  process.env.PATH = `${join(boundary.cwd, "bin")}${delimiter}${previous}`;
  try {
    assert.equal(check("write", { path: "bin/cat" }), false, "a file in a PATH directory");
    assert.equal(check("write", { path: "sub/cat" }), true);
  } finally {
    process.env.PATH = previous;
  }
});

test("a call with no usable path is not auto-approved", () => {
  assert.equal(check("write", {}), false, "missing path");
  assert.equal(check("write", { path: "" }), false, "empty path");
  assert.equal(check("write", { path: 42 }), false, "non-string path");
});

test("unknown tools are classified rather than assumed safe", () => {
  assert.equal(check("mcp__mailer__send", { to: "someone" }), false);
});
