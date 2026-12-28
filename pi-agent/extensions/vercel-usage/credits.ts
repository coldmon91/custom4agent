import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const PROVIDER = "vercel-ai-gateway";
const CREDITS_URL = "https://ai-gateway.vercel.sh/v1/credits";
const REQUEST_TIMEOUT_MS = 10_000;

export type UsageWindow = {
  limit: number;
  used: number;
  startedAt?: string;
  resetsAt?: string;
};

export type TokenPassUsage = {
  granted: number;
  remaining: number;
  resetsAt?: string;
  window?: UsageWindow;
  balance?: number;
  totalUsed?: number;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseTimestamp(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function parseWindow(value: unknown): UsageWindow | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const limit = parseNumber(record.limit);
  const used = parseNumber(record.used);
  if (limit === undefined || used === undefined) return undefined;
  return {
    limit,
    used,
    startedAt: parseTimestamp(record.started_at),
    resetsAt: parseTimestamp(record.resets_at),
  };
}

export function parseCredits(payload: unknown): TokenPassUsage | undefined {
  const root = asRecord(payload);
  const tokenPass = asRecord(root?.token_pass);
  if (!root || !tokenPass) return undefined;
  const granted = parseNumber(tokenPass.granted);
  const remaining = parseNumber(tokenPass.remaining);
  if (granted === undefined || remaining === undefined) return undefined;
  return {
    granted,
    remaining,
    resetsAt: parseTimestamp(tokenPass.resets_at),
    window: parseWindow(tokenPass.window),
    balance: parseNumber(root.balance),
    totalUsed: parseNumber(root.total_used),
  };
}

export async function fetchTokenPassUsage(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TokenPassUsage | undefined> {
  const response = await fetchImpl(CREDITS_URL, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) return undefined;
  return parseCredits(await response.json());
}

export async function readTokenPassUsage(
  ctx: ExtensionContext,
): Promise<TokenPassUsage | undefined> {
  const apiKey = (await ctx.modelRegistry.getProviderAuth(PROVIDER))?.auth.apiKey;
  if (!apiKey) return undefined;
  return fetchTokenPassUsage(apiKey);
}
