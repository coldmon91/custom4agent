import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableCents } from '../../extensions/openai-balance/grants.ts';
import { registerBalance } from '../../extensions/openai-balance/index.ts';

const columns = ['Balance', 'State'];
test('adds remaining USD only, including thousands separators', () => {
  assert.equal(availableCents([columns, ['US$10.36 / US$11.00', 'Available'],
    ['$1,000.09 / $2,000.00', 'Available'], ['$20.00', 'Expired']]), 101045);
});

test('distinguishes zero from missing or ambiguous data', () => {
  assert.equal(availableCents([columns, ['$0.00', 'Available']]), 0);
  assert.equal(availableCents([columns, ['$5.00', 'Expired']]), 0);
  for (const rows of [[], [columns], [columns, ['€12.00', 'Available']],
    [columns, ['$1.00', 'Unknown']], [['Cost', 'State'], ['$1.00', 'Available']]]) {
    assert.equal(availableCents(rows), undefined);
  }
});

test('merges refreshes, ignores stale results and clears the interval', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const events = {};
  const results = [];
  const ctx = { hasUI: true, model: {provider:'openai'}, ui: {
    setStatus: (_, value) => results.push(value), notify() {},
  }};
  let finish;
  const read = t.mock.fn(() => new Promise(resolve => { finish = resolve; }));
  registerBalance({ on: (name, fn) => events[name] = fn,
    registerCommand: (name, cmd) => events[name] = cmd.handler }, read);
  events.session_start({}, {...ctx, hasUI:false});
  assert.equal(read.mock.callCount(), 0);
  events.session_start({}, ctx);
  const manual = events['openai-balance']('', ctx);
  assert.equal(read.mock.callCount(), 1);
  finish(1036);
  await manual;
  assert.equal(results.at(-1), 'OpenAI $10.36');
  t.mock.timers.tick(300000);
  assert.equal(read.mock.callCount(), 2);
  const stale = events['openai-balance']('', ctx);
  events.model_select({model:{provider:'openai-codex'}}, ctx);
  finish(800);
  await stale;
  assert.equal(results.at(-1), undefined);
  read.mock.mockImplementation(async () => { throw Error('timeout'); });
  events.model_select({model:ctx.model}, ctx);
  await events['openai-balance']('', ctx);
  assert.equal(results.at(-1), 'OpenAI N/A');
  events.session_shutdown({}, ctx);
  t.mock.timers.tick(600000);
  assert.equal(read.mock.callCount(), 3);
  assert.equal(results.at(-1), undefined);
});
