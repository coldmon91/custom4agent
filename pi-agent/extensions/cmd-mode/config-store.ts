/** Reads the cmd-mode config and saves the user's model choices beside it. */

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CmdModeConfig, overrideRole, parseCmdModeConfig, type Role, type RoleModel } from "./config.ts";

const DEFAULTS_FILE = "config.json";
/** Untracked, so choosing a model leaves the repository clean. */
const CHOICES_FILE = "config.local.json";

export interface CmdModeConfigStore {
  load(): CmdModeConfig;
  saveRole(role: Role, model: RoleModel): void;
}

export function createConfigStore(directory = dirname(fileURLToPath(import.meta.url))): CmdModeConfigStore {
  const choicesPath = join(directory, CHOICES_FILE);

  function readChoices(): string | undefined {
    try {
      return readFileSync(choicesPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  return {
    load: () => parseCmdModeConfig(readFileSync(join(directory, DEFAULTS_FILE), "utf8"), readChoices()),

    saveRole(role, model) {
      const next = overrideRole(readChoices(), role, model);
      // Renaming a finished file keeps a crash from leaving a truncated one.
      const temporaryPath = `${choicesPath}.${process.pid}.tmp`;
      writeFileSync(temporaryPath, next, "utf8");
      renameSync(temporaryPath, choicesPath);
    },
  };
}
