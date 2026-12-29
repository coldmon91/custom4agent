import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  readTokenPassUsage,
  type TokenPassUsage,
  type UsageWindow,
} from "./credits.ts";

export const PROVIDER = "vercel-ai-gateway";
export const STATUS_KEY = "vercel-usage";
const REFRESH_MS = 5 * 60 * 1000;
const TURN_REFRESH_MIN_MS = 30 * 1000;

export type UsageReader = (ctx: ExtensionContext) => Promise<TokenPassUsage | undefined>;

function compactAmount(value: number): string {
  const trimmed = value.toFixed(4).replace(/\.?0+$/, "") || "0";
  const [whole, fraction = ""] = trimmed.split(".");
  return fraction.length >= 2 ? `${whole}.${fraction}` : `${whole}.${fraction.padEnd(2, "0")}`;
}

export function formatUsd(value: number): string {
  return `$${compactAmount(value)}`;
}

/** Whole-dollar limits drop the cents to keep the footer short. */
function formatLimit(value: number): string {
  return formatUsd(value).replace(/\.00$/, "");
}

export function formatWindowSpan(window: UsageWindow): string {
  if (!window.startedAt || !window.resetsAt) return "win";
  const minutes = Math.round(
    (Date.parse(window.resetsAt) - Date.parse(window.startedAt)) / 60_000,
  );
  if (!Number.isFinite(minutes) || minutes <= 0) return "win";
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h${minutes % 60}m`;
  return `${minutes}m`;
}

export function formatStatus(usage: TokenPassUsage): string {
  const parts = [
    `Vercel TP ${formatUsd(usage.remaining)}/${formatLimit(usage.granted)}`,
  ];
  if (usage.window) {
    parts.push(
      `${formatWindowSpan(usage.window)} ${formatUsd(usage.window.used)}/${formatLimit(usage.window.limit)}`,
    );
  }
  return parts.join(" · ");
}

export function formatDetails(usage: TokenPassUsage): string {
  const lines = [
    `Vercel Token Pass: ${formatUsd(usage.remaining)} remaining of ${formatUsd(usage.granted)}`,
  ];
  if (usage.window) {
    lines.push(
      `Window (${formatWindowSpan(usage.window)}): ${formatUsd(usage.window.used)} used of ${formatUsd(usage.window.limit)}`,
    );
  }
  if (usage.totalUsed !== undefined) lines.push(`Total used: ${formatUsd(usage.totalUsed)}`);
  if (usage.balance !== undefined) lines.push(`Credit balance: ${formatUsd(usage.balance)}`);
  if (usage.resetsAt) lines.push(`Token Pass resets: ${usage.resetsAt}`);
  return lines.join("\n");
}

export function registerUsage(pi: ExtensionAPI, read: UsageReader): void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: Promise<string> | undefined;
  let lastFetchAt = 0;
  let lastUsage: TokenPassUsage | undefined;

  function stop(ctx: ExtensionContext) {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    pending = undefined;
    lastFetchAt = 0;
    lastUsage = undefined;
    ctx.ui.setStatus(STATUS_KEY, undefined);
  }

  function refresh(ctx: ExtensionContext): Promise<string> {
    if (pending) return pending;
    const active = timer;
    pending = read(ctx)
      .catch(() => undefined)
      .then(usage => {
        const label = usage ? formatStatus(usage) : "Vercel N/A";
        if (timer === active) {
          pending = undefined;
          lastUsage = usage;
          lastFetchAt = Date.now();
          ctx.ui.setStatus(STATUS_KEY, label);
        }
        return label;
      });
    return pending;
  }

  function select(ctx: ExtensionContext, provider?: string) {
    if (!ctx.hasUI || provider !== PROVIDER) return stop(ctx);
    if (!timer) {
      lastFetchAt = 0;
      timer = setInterval(() => void refresh(ctx), REFRESH_MS);
      timer.unref();
      ctx.ui.setStatus(STATUS_KEY, "Vercel TP …");
    }
    void refresh(ctx);
  }

  pi.on("session_start", (_, ctx) => select(ctx, ctx.model?.provider));
  pi.on("model_select", (event, ctx) => select(ctx, event.model.provider));
  pi.on("turn_end", (_, ctx) => {
    if (!timer || Date.now() - lastFetchAt < TURN_REFRESH_MIN_MS) return;
    void refresh(ctx);
  });
  pi.on("session_shutdown", (_, ctx) => stop(ctx));
  pi.registerCommand(STATUS_KEY, {
    description: "Refresh Vercel AI Gateway Token Pass usage",
    handler: async (_, ctx) => {
      if (!timer) {
        ctx.ui.notify("Select a Vercel AI Gateway model first.", "info");
        return;
      }
      const active = timer;
      await refresh(ctx);
      if (timer !== active) return;
      if (!lastUsage) {
        ctx.ui.notify(
          "Vercel N/A: check AI_GATEWAY_API_KEY or the stored vercel-ai-gateway key.",
          "warning",
        );
        return;
      }
      ctx.ui.notify(formatDetails(lastUsage), "info");
    },
  });
}

export default function vercelUsage(pi: ExtensionAPI): void {
  registerUsage(pi, readTokenPassUsage);
}
