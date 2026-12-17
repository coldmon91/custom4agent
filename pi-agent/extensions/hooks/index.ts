import { join } from 'node:path';
import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { loadHooks } from './config.ts';
import { subscribe } from './subscriptions.ts';

export default function hooksExtension(pi: ExtensionAPI) {
  try {
    const hooks = loadHooks(join(getAgentDir(), 'hooks.json'));
    if (Object.values(hooks).some(list => list.length)) subscribe(pi, hooks);
  } catch {
    pi.on('session_start', (_event, ctx) => {
      const message = '[hooks] Cannot load hooks.json. Subscriptions disabled.';
      if (ctx.hasUI) ctx.ui.notify(message, 'warning');
      else console.error(message);
    });
  }
}
