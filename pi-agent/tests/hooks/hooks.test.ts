import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadHooks } from '../../extensions/hooks/config.ts';
import { subscribe } from '../../extensions/hooks/subscriptions.ts';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-hooks-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'hooks.json');
  const log = join(dir, 'events');
  const capture = { type: 'command', command: '/bin/sh', args: ['-c', 'cat >> events'], async: false };
  const events = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const warnings = [];
  const ctx = { cwd: dir, hasUI: true, ui: { notify: msg => warnings.push(msg) },
    sessionManager: { getSessionId: () => 'abc', getSessionFile: () => undefined } };
  const handlers = new Map();
  function register(hooks) {
    writeFileSync(path, JSON.stringify({ hooks }));
    subscribe({ on: (key, handler) => handlers.set(key, handler) }, loadHooks(path));
  }
  return { dir, path, log, capture, events, warnings, register, emit: (key, event) => handlers.get(key)(event, ctx) };
}

test('missing file is inert; reject invalid, relative and unsupported subscriptions', t => {
  const { path, register, capture } = setup(t);
  assert.deepEqual(loadHooks(path), {});
  assert.throws(() => register({ Bad: [] }));
  for (const field of [{ command: './local' }, { timeout: 0 }, { async: 'no' }, { matcher: '*' }]) {
    assert.throws(() => register({ UserPromptSubmit: [{ ...capture, ...field }] }));
  }
  writeFileSync(path, '{');
  assert.throws(() => loadHooks(path));
});

test('fan out only direct input as JSON, never as shell text', async t => {
  const { dir, log, register, capture, emit, events } = setup(t);
  register({ UserPromptSubmit: [capture, capture] });
  const text = '한글\n"$(touch injected)"';
  for (const source of ['extension', 'rpc']) await emit('input', { source, text });
  assert.equal(existsSync(log), false);
  assert.deepEqual(await emit('input', { source: 'interactive', text }), { action: 'continue' });
  const expected = { hook_event_name: 'UserPromptSubmit', prompt: text, session_id: 'abc', cwd: dir, transcript_path: null };
  assert.deepEqual(events(), [expected, expected]);
  assert.equal(existsSync(join(dir, 'injected')), false);
});

test('lifecycle and tool events are observational', async t => {
  const { register, capture, emit, events } = setup(t);
  const names = ['SessionStart', 'PreToolUse', 'PostToolUse', 'SessionEnd'];
  register(Object.fromEntries(names.map(name => [name, [capture]])));
  await emit('session_start', { reason: 'startup' });
  const tool = { toolName: 'read', toolCallId: 'id', input: { path: 'test' } };
  assert.equal(await emit('tool_call', tool), undefined);
  await emit('tool_result', { ...tool, content: [], isError: true });
  await emit('session_shutdown', { reason: 'quit' });
  assert.deepEqual(events().map(event => event.hook_event_name), names);
  assert.equal(events()[2].is_error, true);
});

test('spawn failure and timeout do not prevent the next subscriber', async t => {
  const { register, capture, emit, events, warnings } = setup(t);
  register({ SessionStart: [{ ...capture, command: '/nonexistent/pi-hooks' },
    { ...capture, command: '/bin/sleep', args: ['10'], timeout: 1 }, capture] });
  await emit('session_start', { reason: 'startup' });
  assert.equal(events().length, 1);
  assert.equal(warnings.length, 2);
  assert.match(warnings[1], /timeout/);
});

test('shutdown cancels async work before final delivery', async t => {
  const { register, capture, emit, events } = setup(t);
  register({ SessionStart: [{ ...capture, async: true, args: ['-c', 'sleep 2; cat >> events'] }], SessionEnd: [capture] });
  await emit('session_start', { reason: 'startup' });
  await emit('session_shutdown', { reason: 'quit' });
  assert.deepEqual(events().map(event => event.hook_event_name), ['SessionEnd']);
});

test('Pi discovers the extension in an isolated agent directory', t => {
  const { dir, register, capture, events } = setup(t);
  mkdirSync(join(dir, 'extensions'));
  symlinkSync(resolve(import.meta.dirname, '../../extensions/hooks'), join(dir, 'extensions', 'hooks'));
  register({ SessionStart: [capture] });
  const result = spawnSync('pi', ['--offline', '--agent-dir', dir, '--no-mcp', '--no-session', '--no-context-files', '--mode', 'rpc'], {
    cwd: dir, input: '{"type":"get_state"}\n', encoding: 'utf8', timeout: 8000,
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.equal(events()[0].hook_event_name, 'SessionStart');
});
