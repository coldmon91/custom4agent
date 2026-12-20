import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { GateDecision } from "./types.ts";

type ApprovalDecision = Extract<GateDecision, { outcome: "ask" }>;

const PREVIEW_LIMIT = 360;
const APPROVE = "이번만 승인";
const DECLINE = "거절";
const DETAILS = "상세 보기";
const NEXT = "다음 페이지";
const PREVIOUS = "이전 페이지";

function mask(text: string): string {
  return text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, "[비공개 키]")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1***@")
    .replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, "$1 ***")
    .replace(/((?:token|secret|password|passwd|api[_-]?key|authorization|cookie|--user|-p|-u(?=\s+["']?[^\s:]+:))['"]?\s*(?:[:=]\s*|\s+))(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s&;,"']+)/gi, "$1***")
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{12,}/g, "***")
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "");
}

function brief(text: string, limit: number): string {
  const singleLine = mask(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  const characters = Array.from(singleLine);
  return characters.length > limit ? `${characters.slice(0, limit - 1).join("")}…` : singleLine;
}

export function formatApprovalPrompt(
  decision: ApprovalDecision,
  toolName: string,
  input: Record<string, unknown>,
): { title: string; message: string; details?: string } {
  const unavailable = decision.rule === "Classifier Unavailable";
  const reason = unavailable
    ? "자동 안전 검사를 완료하지 못해 직접 확인이 필요합니다."
    : brief(decision.rationale, 120) || "자동 안전 검사에서 사용자 확인이 필요한 작업으로 판단했습니다.";
  const rule = unavailable ? "안전 검사 실패" : brief(decision.rule, 80) || "사용자 확인 필요";
  const tool = brief(toolName, 60) || "도구";
  const command = input.command;
  const raw = typeof command === "string" ? command : JSON.stringify(input, (key, value) =>
    /token|secret|password|passwd|api[_-]?key|authorization|cookie/i.test(key) ? "***" : value,
  );
  const action = mask(raw ?? "{}").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");
  const preview = brief(action, PREVIEW_LIMIT);

  return {
    ...(action !== preview ? { details: action } : {}),
    title: "자동 모드 · 승인 필요",
    message: `이유: ${reason}\n규칙: ${rule}\n도구: ${tool}\n작업: ${preview}\n\n이 작업을 실행할까요?`,
  };
}

export async function requestApproval(
  ctx: ExtensionContext,
  prompt: ReturnType<typeof formatApprovalPrompt>,
): Promise<boolean> {
  const pages = prompt.details?.match(/[\s\S]{1,360}/gu) ?? [];
  let page = -1;
  while (!ctx.signal?.aborted) {
    const options = [DECLINE, APPROVE];
    let title = prompt.title + "\n" + prompt.message;
    if (page < 0) {
      if (pages.length) options.push(DETAILS);
    } else {
      title = prompt.title + " · 상세 " + (page + 1) + "/" + pages.length + "\n" + pages[page];
      if (page + 1 < pages.length) options.push(NEXT);
      if (page > 0) options.push(PREVIOUS);
    }
    let choice: string | undefined;
    try {
      choice = await ctx.ui.select(title, options, { signal: ctx.signal, blockedKind: "permission" });
    } catch {
      return false;
    }
    if (!choice || !options.includes(choice)) return false;
    if (choice === DETAILS || choice === NEXT) page++;
    else if (choice === PREVIOUS) page--;
    else return choice === APPROVE && !ctx.signal?.aborted;
  }
  return false;
}
