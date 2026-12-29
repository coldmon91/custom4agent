/**
 * The shape shared by a plan and by one order to the worker.
 *
 * The worker sees nothing but the order, so purpose, method, and limits are
 * required fields instead of something the commander may forget in free text.
 */

export interface WorkOrder {
  goal: string;
  method: string[];
  constraints: string[];
  scope: string[];
  doneCriteria: string[];
  /** Facts from the investigation. Exempt from the sentence rule: paths and values are fine. */
  context?: string[];
}

const SENTENCE_RULE = "Write full sentences that each name a subject, an object, and a verb.";

// Subject, object, and verb take at least one word each.
const MIN_SENTENCE_WORDS = 3;

const SECTIONS = [
  { field: "goal", heading: "Goal" },
  { field: "method", heading: "Method" },
  { field: "constraints", heading: "Constraints" },
  { field: "scope", heading: "Scope" },
  { field: "doneCriteria", heading: "Done criteria" },
] as const satisfies ReadonlyArray<{ field: keyof WorkOrder; heading: string }>;

const CONTEXT_HEADING = "Context";

function sentenceList(description: string) {
  return {
    type: "array",
    minItems: 1,
    items: { type: "string", minLength: 1 },
    description: `${description} ${SENTENCE_RULE}`,
  } as const;
}

/** Plain JSON Schema: this module is loaded by tests that run outside pi's module resolver. */
export const WORK_ORDER_PROPERTIES = {
  goal: {
    type: "string",
    minLength: 1,
    description: `What is implemented and why. ${SENTENCE_RULE}`,
  },
  method: sentenceList("How the work is carried out, one step per item, in order."),
  constraints: sentenceList("What must not change."),
  scope: sentenceList("How far the work goes: the files, modules, or behavior it covers."),
  doneCriteria: sentenceList("What must hold when the work is finished, including the checks to run."),
  context: {
    type: "array",
    items: { type: "string" },
    description: "Findings the reader needs: relevant files, existing patterns, error text.",
  },
} as const;

export const WORK_ORDER_REQUIRED = SECTIONS.map((section) => section.field);

function entries(value: string | string[] | undefined): string[] {
  return (Array.isArray(value) ? value : [value ?? ""]).map((entry) => entry.trim());
}

/**
 * Lists entries that are empty or too short to hold a subject, an object, and a verb.
 * This catches fragments only; it does not parse grammar.
 */
export function findFragments(order: WorkOrder): string[] {
  return SECTIONS.flatMap(({ field }) => {
    const values = entries(order[field]);
    if (values.length === 0) return [`${field}: (empty)`];
    return values
      .filter((entry) => entry.split(/\s+/).filter(Boolean).length < MIN_SENTENCE_WORDS)
      .map((entry) => `${field}: ${entry || "(empty)"}`);
  });
}

/** Tolerates partial input, because the transcript renders arguments while they stream in. */
export function renderWorkOrder(order: Partial<WorkOrder>): string {
  const sections = [...SECTIONS, { field: "context", heading: CONTEXT_HEADING } as const];
  return sections
    .flatMap(({ field, heading }) => {
      const values = entries(order[field]).filter(Boolean);
      if (values.length === 0) return [];
      const numbered = field === "method";
      const lines = values.map((entry, index) => `${numbered ? `${index + 1}.` : "-"} ${entry}`);
      return [`## ${heading}\n${lines.join("\n")}`];
    })
    .join("\n\n");
}
