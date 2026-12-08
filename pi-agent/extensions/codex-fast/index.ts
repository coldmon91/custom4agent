import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "codex-fast";
const USAGE = "Usage: /fast [on|off]";

function isCodexModel(model: ExtensionContext["model"]): boolean {
  return model?.provider === "openai-codex" && model.api === "openai-codex-responses";
}

export default function codexFast(pi: ExtensionAPI) {
  let enabled = false;

  pi.registerCommand("fast", {
    description: "Show or change Codex Fast mode for this session: /fast [on|off]",
    getArgumentCompletions: (prefix) => {
      const matches = ["on", "off"].filter((value) => value.startsWith(prefix));
      return matches.length ? matches.map((value) => ({ value, label: value })) : null;
    },
    handler: async (args, ctx) => {
      const action = args.trim();
      if (action === "") {
        ctx.ui.notify(`Codex Fast: ${enabled ? "on (priority requested)" : "off"}. ${USAGE}`, "info");
        return;
      }
      if (action !== "on" && action !== "off") {
        ctx.ui.notify(USAGE, "warning");
        return;
      }
      if (action === "on" && !isCodexModel(ctx.model)) {
        ctx.ui.notify("Select an openai-codex model before enabling Fast.", "warning");
        return;
      }

      enabled = action === "on";
      ctx.ui.setStatus(STATUS_KEY, enabled ? "Fast: on" : undefined);
      ctx.ui.notify(enabled ? "Codex Fast on: requesting priority, which may use more quota." : "Codex Fast off.", "info");
    },
  });

  pi.on("model_select", (event, ctx) => {
    if (!enabled || isCodexModel(event.model)) return;
    enabled = false;
    ctx.ui.setStatus(STATUS_KEY, undefined);
    ctx.ui.notify("Codex Fast off: switched away from openai-codex.", "info");
  });

  pi.on("before_provider_request", ({ payload }, ctx) => {
    if (!enabled || !isCodexModel(ctx.model) || !payload || typeof payload !== "object") return;
    if (!("model" in payload) || payload.model !== ctx.model?.id) return;
    return { ...payload, service_tier: "priority" };
  });
}
