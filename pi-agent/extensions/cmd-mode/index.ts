/**
 * Entry point pi discovers. It only draws the commander's tools; the mode itself
 * is wired up by `../tool-mode-cycle.ts`, which owns every tool mode. Drawing is
 * separate because it needs pi-tui, which only resolves inside pi.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { COMMANDER_TOOL_RENDERERS } from "./tool-render.ts";

export default function cmdModeRendering(pi: ExtensionAPI): void {
  pi.registerToolRenderer((toolName, next) => COMMANDER_TOOL_RENDERERS[toolName] ?? next());
}
