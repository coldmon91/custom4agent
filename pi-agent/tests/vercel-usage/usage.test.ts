import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCredits } from "../../extensions/vercel-usage/credits.ts";
import { formatStatus, registerUsage } from "../../extensions/vercel-usage/index.ts";

const payload = {
  balance: "0",
  token_pass: {
    granted: "5",
    remaining: "4.999618697",
    resets_at: "2027-01-27T08:00:00.000Z",
    window: {
      limit: "1",
      used: "0.000381303",
      started_at: "2026-12-28T07:51:31.872Z",
      resets_at: "2026-12-28T12:51:31.872Z",
    },
  },
  total_used: "0.000381303",
};

test("parses token pass credits and rejects malformed payloads", () => {
  assert.deepEqual(parseCredits(payload), {
    granted: 5,
    remaining: 4.999618697,
    resetsAt: "2027-01-27T08:00:00.000Z",
    window: {
      limit: 1,
      used: 0.000381303,
      startedAt: "2026-12-28T07:51:31.872Z",
      resetsAt: "2026-12-28T12:51:31.872Z",
    },
    balance: 0,
    totalUsed: 0.000381303,
  });
  assert.equal(parseCredits({}), undefined);
  assert.equal(parseCredits({ token_pass: { granted: "5" } }), undefined);
  assert.equal(parseCredits({ token_pass: { granted: "", remaining: "1" } }), undefined);
  assert.equal(
    parseCredits({ token_pass: { granted: "5", remaining: "1", window: { limit: "x" } } })?.window,
    undefined,
  );
});

test("formats remaining and window usage compactly", () => {
  assert.equal(
    formatStatus(parseCredits(payload)!),
    "Vercel TP $4.9996/$5 · 5h $0.0004/$1",
  );
  assert.equal(formatStatus({ granted: 12.5, remaining: 10 }), "Vercel TP $10.00/$12.50");
});

test("merges refreshes, ignores stale results and clears the interval", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events: Record<string, (event: any, ctx: any, ...rest: any[]) => any> = {};
  const results: Array<string | undefined> = [];
  const notes: string[] = [];
  const ctx = {
    hasUI: true,
    model: { provider: "vercel-ai-gateway" },
    ui: {
      setStatus: (_: string, value: string | undefined) => results.push(value),
      notify: (message: string) => notes.push(message),
    },
  };
  let finish: (usage: unknown) => void = () => {};
  const read = t.mock.fn(() => new Promise(resolve => { finish = resolve; }));
  registerUsage(
    {
      on: (name: string, fn: any) => { events[name] = fn; },
      registerCommand: (name: string, cmd: any) => { events[name] = cmd.handler; },
    } as any,
    read as any,
  );

  events.session_start({}, { ...ctx, hasUI: false });
  assert.equal(read.mock.callCount(), 0);

  events.session_start({}, ctx);
  const manual = events["vercel-usage"]({}, ctx);
  assert.equal(read.mock.callCount(), 1);
  const usage = parseCredits(payload);
  finish(usage);
  await manual;
  assert.equal(results.at(-1), "Vercel TP $4.9996/$5 · 5h $0.0004/$1");
  assert.match(notes.at(-1) ?? "", /remaining of \$5\.00/);

  t.mock.timers.tick(300000);
  assert.equal(read.mock.callCount(), 2);
  const stale = events["vercel-usage"]({}, ctx);
  assert.equal(read.mock.callCount(), 2);
  events.model_select({ model: { provider: "openai-codex" } }, ctx);
  finish(usage);
  await stale;
  assert.equal(results.at(-1), undefined);

  read.mock.mockImplementation(async () => { throw new Error("timeout"); });
  events.model_select({ model: ctx.model }, ctx);
  await events["vercel-usage"]({}, ctx);
  assert.equal(results.at(-1), "Vercel N/A");

  events.session_shutdown({}, ctx);
  t.mock.timers.tick(600000);
  assert.equal(read.mock.callCount(), 3);
  assert.equal(results.at(-1), undefined);
});
