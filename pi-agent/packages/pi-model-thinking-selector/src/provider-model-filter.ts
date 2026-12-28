import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai/compat";

/** Providers whose catalog is narrowed by the configured credential. */
const VERCEL_GATEWAY_PROVIDER = "vercel-ai-gateway";
const VERCEL_GATEWAY_DEFAULT_BASE_URL = "https://ai-gateway.vercel.sh";
const VERCEL_GATEWAY_MODELS_PATH = "/v1/models";
const REQUEST_TIMEOUT_MS = 3_000;
const CACHE_TTL_MS = 5 * 60 * 1_000;

const modelListCache = new Map<string, { ids: Set<string>; expiresAt: number }>();

/** Extracts model ids from a gateway model-list response; undefined when the payload is unexpected. */
export function parseModelListIds(payload: unknown): string[] | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return undefined;

  const ids = data
    .map((entry) => (entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  return ids;
}

function resolveBaseUrl(ctx: ExtensionContext): string {
  const baseUrl = ctx.modelRegistry.getProvider(VERCEL_GATEWAY_PROVIDER)?.baseUrl;
  return (baseUrl ?? VERCEL_GATEWAY_DEFAULT_BASE_URL).replace(/\/$/, "");
}

async function fetchVercelGatewayModelIds(ctx: ExtensionContext, baseUrl: string): Promise<Set<string>> {
  const auth = await ctx.modelRegistry.getProviderAuth(VERCEL_GATEWAY_PROVIDER);
  const apiKey = auth?.auth.apiKey;
  if (!apiKey) throw new Error(`no API key for ${VERCEL_GATEWAY_PROVIDER}`);

  const response = await fetch(`${baseUrl}${VERCEL_GATEWAY_MODELS_PATH}`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`model list request failed with HTTP ${response.status}`);

  const ids = parseModelListIds(await response.json());
  if (!ids) throw new Error("unexpected model list payload");
  if (ids.length === 0) throw new Error("empty model list");
  return new Set(ids);
}

/** Vercel AI Gateway's /v1/models lists only the models the configured key can use. */
async function getVercelGatewayModelIds(ctx: ExtensionContext): Promise<Set<string> | undefined> {
  const baseUrl = resolveBaseUrl(ctx);
  const cacheKey = `${VERCEL_GATEWAY_PROVIDER}\0${baseUrl}`;
  const cached = modelListCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.ids;

  try {
    const ids = await fetchVercelGatewayModelIds(ctx, baseUrl);
    modelListCache.set(cacheKey, { ids, expiresAt: Date.now() + CACHE_TTL_MS });
    return ids;
  } catch (error) {
    // Keep the full catalog when the gateway cannot be reached so the picker stays usable.
    console.error(`model-thinking-selector: falling back to full ${VERCEL_GATEWAY_PROVIDER} catalog:`, error);
    return undefined;
  }
}

/** Drops models the configured credential cannot call; lookup failures keep the list unchanged. */
export async function filterCredentialScopedModels(
  ctx: ExtensionContext,
  models: Model<Api>[],
): Promise<Model<Api>[]> {
  if (!models.some((model) => model.provider === VERCEL_GATEWAY_PROVIDER)) return models;

  const usableIds = await getVercelGatewayModelIds(ctx);
  if (!usableIds) return models;

  return models.filter(
    (model) => model.provider !== VERCEL_GATEWAY_PROVIDER || usableIds.has(model.id),
  );
}
