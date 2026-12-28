import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAutoRouter } from "./router.ts";
import { loadTierConfig } from "./tier-config.ts";

export default function autoModel(pi: ExtensionAPI): void {
  let route: ReturnType<typeof createAutoRouter>;
  try {
    route = createAutoRouter(loadTierConfig());
  } catch (error) {
    const message = `[auto-model] Auto is not available: ${error instanceof Error ? error.message : String(error)}`;
    pi.on("session_start", (_event, ctx) => {
      if (ctx.hasUI) ctx.ui.notify(message, "warning");
      else console.error(message);
    });
    return;
  }

  pi.registerVirtualModel({
    provider: "openai-codex",
    id: "auto",
    name: "Auto",
    thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    route: (request, ctx) => route(request, ctx.modelRegistry),
  });
}
