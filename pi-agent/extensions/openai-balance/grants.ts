import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const marker = "PI_GRANTS:";
const query = `
const url = "https://platform.openai.com/settings/organization/billing/credit-grants";
const tab = await openTab(url);
try {
  await tab.locator("table tbody td").first().waitFor({timeout: 10000});
  if (tab.url().split("?")[0] !== url) throw new Error("Unexpected billing page");
  const rows = await tab.locator("table tr").evaluateAll(rows =>
    rows.map(row => Array.from(row.cells, cell => cell.innerText.trim())));
  console.log("${marker}" + JSON.stringify(rows));
} finally {
  await closeTab(tab);
}`;

export function availableCents(rows: unknown): number | undefined {
  if (!Array.isArray(rows) || rows.length < 2) return;
  const [headers, ...grants] = rows;
  if (!Array.isArray(headers)) return;
  const state = headers.indexOf("State");
  const balance = headers.indexOf("Balance");
  if (state < 0 || balance < 0) return;

  let total = 0;
  for (const row of grants) {
    if (!Array.isArray(row) || row.length !== headers.length) return;
    if (row[state] === "Expired" || row[state] === "Exhausted") continue;
    if (row[state] !== "Available" || typeof row[balance] !== "string") return;
    const amount = row[balance].split("/")[0].trim();
    const match = /^(?:US)?\$(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})$/.exec(amount);
    if (!match) return;
    const [, dollars, cents] = match;
    total += Number(dollars.replaceAll(",", "")) * 100 + Number(cents);
    if (!Number.isSafeInteger(total)) return;
  }
  return total;
}

export async function readBalance(): Promise<number | undefined> {
  const { stdout } = await run("aside", ["repl", query], { timeout: 30000, maxBuffer: 256 * 1024 });
  const line = stdout.split(/\r?\n/).find(value => value.startsWith(marker));
  return line ? availableCents(JSON.parse(line.slice(marker.length))) : undefined;
}
