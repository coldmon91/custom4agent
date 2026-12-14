import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readBalance } from "./grants.ts";

const key = "openai-balance";
const refreshMs = 5 * 60 * 1000;

export default function openaiBalance(pi: ExtensionAPI) {
  registerBalance(pi, readBalance);
}

export function registerBalance(pi: ExtensionAPI, read: typeof readBalance) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: Promise<string> | undefined;

  function stop(ctx: ExtensionContext) {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    pending = undefined;
    ctx.ui.setStatus(key, undefined);
  }

  function refresh(ctx: ExtensionContext) {
    if (pending) return pending;
    const active = timer;
    pending = read().catch(() => undefined).then(cents => {
      const label = cents === undefined ? "OpenAI N/A" : `OpenAI $${(cents / 100).toFixed(2)}`;
      if (timer === active) {
        pending = undefined;
        ctx.ui.setStatus(key, label);
      }
      return label;
    });
    return pending;
  }

  function select(ctx: ExtensionContext, provider?: string) {
    if (!ctx.hasUI || provider !== "openai") return stop(ctx);
    if (!timer) {
      timer = setInterval(() => void refresh(ctx), refreshMs);
      timer.unref();
      ctx.ui.setStatus(key, "OpenAI …");
    }
    void refresh(ctx);
  }

  pi.on("session_start", (_, ctx) => select(ctx, ctx.model?.provider));
  pi.on("model_select", (event, ctx) => select(ctx, event.model.provider));
  pi.on("session_shutdown", (_, ctx) => stop(ctx));
  pi.registerCommand(key, {
    description: "Refresh available OpenAI credits for the organization selected in Aside",
    handler: async (_, ctx) => {
      if (!timer) {
        ctx.ui.notify("Select an OpenAI API model first.", "info");
        return;
      }
      const active = timer;
      const label = await refresh(ctx);
      if (timer !== active) return;
      if (label === "OpenAI N/A") {
        ctx.ui.notify("OpenAI N/A: check Aside login and Billing → Credit grants.", "warning");
      } else {
        ctx.ui.notify(`${label} (Aside organization)`, "info");
      }
    },
  });
}
