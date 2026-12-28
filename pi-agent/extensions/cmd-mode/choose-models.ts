/** The `/cmd-models` dialog: pick a role, then the model for it. */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CmdModeConfig, Role, RoleModel } from "./config.ts";

export interface ModelChoiceActions {
  load(): CmdModeConfig;
  /** Resolves with `undefined` when the user backs out. */
  pick(ctx: ExtensionContext, title: string, current: RoleModel): Promise<RoleModel | undefined>;
  apply(role: Role, model: RoleModel): Promise<void>;
}

const ROLE_LABELS: ReadonlyArray<{ role: Role; label: string }> = [
  { role: "commander", label: "계획 모델" },
  { role: "worker", label: "실행 모델" },
];

function describe({ provider, id, thinking }: RoleModel): string {
  return `${provider}/${id} · ${thinking}`;
}

/** Returns to the role list after each choice, which shows the saved values; Esc there closes it. */
export async function chooseRoleModels(ctx: ExtensionContext, actions: ModelChoiceActions): Promise<void> {
  for (;;) {
    const config = actions.load();
    const rows = ROLE_LABELS.map(({ role, label }) => `${label}   ${describe(config[role])}`);
    const row = await ctx.ui.select("cmd 모드 모델 · Enter 변경, Esc 닫기", rows);
    const choice = row === undefined ? undefined : ROLE_LABELS[rows.indexOf(row)];
    if (!choice) return;

    const model = await actions.pick(ctx, `cmd 모드 · ${choice.label}`, config[choice.role]);
    if (model) await actions.apply(choice.role, model);
  }
}
