import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hostname, userInfo } from "node:os";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { WORKER_MODEL_STATUS } from "./cmd-mode/status-key.ts";
import { thinkingColor } from "./thinking-colors";
import {
  CODEX_PROVIDER,
  getCodexUsageParts,
  onCodexUsageChange,
  usageColor,
} from "./codex-usage-limits";
import {
  calculateTogetherSessionUsage,
  formatTogetherStatus,
} from "./together-session-balance";

const OPENAI_BALANCE_STATUS = "openai-balance";
const VERCEL_USAGE_STATUS = "vercel-usage";
/** Statuses with a place of their own; the rest go before the model. */
const PLACED_STATUSES: ReadonlySet<string> = new Set([OPENAI_BALANCE_STATUS, VERCEL_USAGE_STATUS, WORKER_MODEL_STATUS]);
const CONTEXT_WARNING_PERCENT = 80;
const DIRECTORY_COLOR = "\x1b[38;2;37;99;235m";
const BRANCH_COLOR = "\x1b[38;2;74;222;128m";
const RESET_FOREGROUND = "\x1b[39m";

function colorize(text: string, color: string): string {
  return `${color}${text}${RESET_FOREGROUND}`;
}

function formatCwd(cwd: string): string {
  const home = process.env.HOME;
  if (home && cwd.startsWith(home)) return `~${cwd.slice(home.length)}`;
  return cwd;
}

/** Drops provider and vendor prefixes: `deepseek/deepseek-v4` becomes `deepseek-v4`. */
function shortModelName(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1);
}

function fmt(n: number): string {
  return n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`;
}

function formatContextTokens(tokens: number | null, contextWindow: number): string {
  const useThousands = contextWindow >= 1000;
  const format = (count: number) => useThousands ? Math.round(count / 1000) : count;
  return `${tokens == null ? "?" : format(tokens)}/${format(contextWindow)}${useThousands ? "k" : ""}`;
}

function getSystemIdentity(): string {
  try {
    return `${userInfo().username}@${hostname()}`;
  } catch {
    return `${process.env.USER ?? "unknown"}@${process.env.HOSTNAME ?? "unknown"}`;
  }
}

function layoutFooterLine(left: string, right: string, width: number): string {
  const rightWidth = visibleWidth(right);
  if (rightWidth >= width) return truncateToWidth(right, width);

  const maxLeftWidth = Math.max(0, width - rightWidth - 1);
  const trimmedLeft = truncateToWidth(left, maxLeftWidth);
  const padding = " ".repeat(Math.max(1, width - visibleWidth(trimmedLeft) - rightWidth));
  return `${trimmedLeft}${padding}${right}`;
}

export default function footerModelUnderCwd(pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setFooter((tui, theme, footerData) => {
      const offBranch = footerData.onBranchChange(() => tui.requestRender());
      const offCodexUsage = onCodexUsageChange(() => tui.requestRender(), pi.events);

      return {
        dispose() {
          if (typeof offBranch === "function") offBranch();
          offCodexUsage();
        },
        invalidate() {},
        render(width: number): string[] {
          let input = 0;
          let output = 0;
          let cacheRead = 0;
          let cacheWrite = 0;
          let cost = 0;

          for (const entry of ctx.sessionManager.getBranch()) {
            if (entry.type !== "message" || entry.message.role !== "assistant") continue;
            const msg = entry.message as AssistantMessage;
            input += msg.usage.input;
            output += msg.usage.output;
            cacheRead += msg.usage.cacheRead;
            cacheWrite += msg.usage.cacheWrite;
            cost += msg.usage.cost.total;
          }

          const usage = ctx.getContextUsage();
          const context = usage
            ? `ctx ${formatContextTokens(usage.tokens, usage.contextWindow)}`
            : "ctx ?";
          const contextColor = (usage?.percent ?? 0) >= CONTEXT_WARNING_PERCENT ? "warning" : "dim";
          const contextLabel = `${theme.fg("dim", " · ")}${theme.fg(contextColor, context)}`;
          const identity = getSystemIdentity();
          const cwd = formatCwd(ctx.cwd);
          const branch = footerData.getGitBranch();
          const sessionName = ctx.sessionManager.getSessionName?.();
          const extensionStatuses = footerData.getExtensionStatuses();
          const statuses = [...extensionStatuses]
            .filter(([key]) => !PLACED_STATUSES.has(key))
            .map(([, value]) => value)
            .filter(Boolean);
          const openaiBalance = extensionStatuses.get(OPENAI_BALANCE_STATUS);
          const vercelUsage = extensionStatuses.get(VERCEL_USAGE_STATUS);
          const workerModel = extensionStatuses.get(WORKER_MODEL_STATUS);
          const workerLabel = workerModel ? theme.fg("dim", ` · worker ${shortModelName(workerModel)}`) : "";
          const branchLabel = branch
            ? `${theme.fg("dim", " (")}${colorize(branch, BRANCH_COLOR)}${theme.fg("dim", ")")}`
            : "";
          const sessionLabel = sessionName ? theme.fg("dim", ` · ${sessionName}`) : "";
          const pathLineLeft = `${theme.fg("dim", `${identity} · `)}${colorize(cwd, DIRECTORY_COLOR)}${branchLabel}${sessionLabel}`;
          const model = ctx.model ? shortModelName(ctx.model.id) : "no-model";
          const thinking = pi.getThinkingLevel();
          const modeStatus = statuses.length > 0 ? `${statuses.join(` ${theme.fg("dim", "·")} `)}  ` : "";
          const codexUsage =
            ctx.model?.provider === CODEX_PROVIDER
              ? getCodexUsageParts()
                  .map(
                    (part) =>
                      `${theme.fg("dim", ` · ${part.label} `)}${theme.fg(usageColor(part.usedPercent), `${Math.round(part.usedPercent)}%`)}`,
                  )
                  .join("")
              : "";
          const togetherBalance = ctx.model?.provider === "together"
            ? theme.fg("dim", ` · ${formatTogetherStatus(calculateTogetherSessionUsage(ctx.sessionManager.getEntries()))}`)
            : "";
          const modelLineLeft = `${modeStatus}${theme.fg("accent", model)} ${theme.fg("dim", "· ")}${theme.fg(thinkingColor(thinking), thinking)}${workerLabel}${contextLabel}${vercelUsage ? theme.fg("dim", ` · ${vercelUsage}`) : ""}${theme.fg("dim", ` · $${cost.toFixed(3)}`)}${openaiBalance ? theme.fg("dim", ` · ${openaiBalance}`) : ""}${codexUsage}${togetherBalance}`;
          const modelLineRight = theme.fg(
            "dim",
            `↑${fmt(input)} ↓${fmt(output)} R${fmt(cacheRead)} W${fmt(cacheWrite)}`,
          );

          return [
            truncateToWidth(pathLineLeft, width),
            layoutFooterLine(modelLineLeft, modelLineRight, width),
          ];
        },
      };
    });
  });
}
