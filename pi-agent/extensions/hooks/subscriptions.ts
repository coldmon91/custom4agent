import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { Hooks, HookName } from './config.ts';
import { createRunner } from './runner.ts';

export function subscribe(pi: ExtensionAPI, hooks: Hooks) {
  const runner = createRunner();
  async function emit(name: HookName, ctx: ExtensionContext, fields: object) {
    const commands = hooks[name];
    if (!commands?.length) return;
    const warn = (reason: string) => {
      const message = `[hooks] ${name}: ${reason}`;
      if (ctx.hasUI) ctx.ui.notify(message, 'warning');
      else console.error(message);
    };
    try {
      await runner.send(commands, ctx.cwd, {
        hook_event_name: name, cwd: ctx.cwd, session_id: ctx.sessionManager.getSessionId(),
        transcript_path: ctx.sessionManager.getSessionFile() ?? null, ...fields,
      }, warn, name === 'SessionEnd');
    } catch {
      warn('dispatch failed');
    }
  }

  if (hooks.UserPromptSubmit?.length) pi.on('input', async (event, ctx) => {
    if (event.source === 'interactive') await emit('UserPromptSubmit', ctx, { prompt: event.text });
    return { action: 'continue' };
  });
  if (hooks.SessionStart?.length) pi.on('session_start', (event, ctx) =>
    emit('SessionStart', ctx, { source: event.reason }));
  if (hooks.PreToolUse?.length) pi.on('tool_call', (event, ctx) =>
    emit('PreToolUse', ctx, { tool_name: event.toolName, tool_input: event.input, tool_use_id: event.toolCallId }));
  if (hooks.PostToolUse?.length) pi.on('tool_result', (event, ctx) =>
    emit('PostToolUse', ctx, {
      tool_name: event.toolName, tool_input: event.input, tool_use_id: event.toolCallId,
      tool_response: event.content, is_error: event.isError,
    }));
  pi.on('session_shutdown', async (event, ctx) => {
    await runner.shutdown();
    await emit('SessionEnd', ctx, { reason: event.reason });
  });
}
