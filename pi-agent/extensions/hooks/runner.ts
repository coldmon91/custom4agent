import { spawn } from 'node:child_process';
import type { Command } from './config.ts';

const maxActive = 8;
const maxBytes = 4 * 1024 * 1024;

export function createRunner() {
  const active = new Map<Promise<void>, () => void>();

  function run(spec: Command, cwd: string, input: string, warn: (reason: string) => void) {
    if (active.size >= maxActive) {
      warn('concurrency limit reached');
      return Promise.resolve();
    }
    const child = spawn(spec.command, spec.args, {
      cwd, detached: true, stdio: ['pipe', 'ignore', 'ignore'], shell: false,
    });
    const stop = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch { child.kill('SIGKILL'); }
    };
    const job = new Promise<void>(resolve => {
      let failure = '';
      const timer = setTimeout(() => {
        failure = 'timeout';
        stop();
      }, spec.timeout * 1000);
      child.once('error', () => { failure = 'could not start'; });
      child.stdin.on('error', () => { failure ||= 'stdin closed'; });
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        active.delete(job);
        if (failure || code !== 0) warn(failure || `exit ${signal ?? code}`);
        resolve();
      });
      child.stdin.end(input);
    });
    active.set(job, stop);
    return job;
  }

  return {
    async send(commands: Command[], cwd: string, payload: object, warn: (reason: string) => void, wait = false) {
      const input = JSON.stringify(payload) + '\n';
      if (Buffer.byteLength(input) > maxBytes) return warn('payload exceeds 4 MiB');
      for (const spec of commands) {
        const job = run(spec, cwd, input, warn);
        if (wait || !spec.async) await job;
      }
    },
    async shutdown() {
      for (const stop of active.values()) stop();
      await Promise.all(active.keys());
    },
  };
}
