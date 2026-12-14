import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const SELECTOR_LOG_DIR = join(homedir(), ".pi", "log");
export const SELECTOR_LOG_FILE = "model-thinking-selector.log";

/** Appends one JSON line; a failed write is reported on stderr and never thrown. */
export async function writeSelectorDiagnostic(logDir: string, event: string, error?: unknown): Promise<void> {
  const entry = {
    timestamp: new Date().toISOString(),
    event,
    ...(error === undefined
      ? {}
      : {
          error: error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : { message: String(error) },
        }),
  };

  try {
    await mkdir(logDir, { recursive: true, mode: 0o700 });
    await appendFile(join(logDir, SELECTOR_LOG_FILE), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch (writeError) {
    console.error(`Failed to write ${SELECTOR_LOG_FILE}:`, writeError);
  }
}

/** Records a failure in the default log directory. */
export function reportSelectorFailure(event: string, error?: unknown): Promise<void> {
  return writeSelectorDiagnostic(SELECTOR_LOG_DIR, event, error);
}

/** Runs a shortcut handler, logging only when it throws; the error is rethrown unchanged. */
export async function withSelectorDiagnostics<T>(logDir: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    await writeSelectorDiagnostic(logDir, "handler failed", error);
    throw error;
  }
}
