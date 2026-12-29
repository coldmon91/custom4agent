import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMANDER_PROMPT } from "../../extensions/cmd-mode/prompts.ts";
import { DISPATCH_TOOL, PLAN_TOOL } from "../../extensions/cmd-mode/tool-names.ts";
import { registerCommanderTools } from "../../extensions/cmd-mode/tools.ts";

function toolDescriptions(): Map<string, string> {
  const descriptions = new Map<string, string>();
  const pi = {
    registerTool: (tool: { name: string; description: string }) => descriptions.set(tool.name, tool.description),
  };
  registerCommanderTools(pi as never, {} as never);
  return descriptions;
}

test("the commander is told to write orders in English", () => {
  assert.match(COMMANDER_PROMPT, /every cmd_dispatch entry in English/);
  assert.match(COMMANDER_PROMPT, /Name every omitted subject and object/);
});

test("the commander is told to replace vague words with observable conditions", () => {
  assert.match(COMMANDER_PROMPT, /leaves the judgment to the worker/);
  assert.match(COMMANDER_PROMPT, /observable condition or the complete list/);
});

test("only the dispatch tool asks for English; the plan stays in the user's language", () => {
  const descriptions = toolDescriptions();
  assert.match(descriptions.get(DISPATCH_TOOL) ?? "", /in English/);
  assert.doesNotMatch(descriptions.get(PLAN_TOOL) ?? "", /English/);
});
