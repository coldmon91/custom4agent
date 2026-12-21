// Splits a shell command line into the simple commands it runs, so text quoted inside a
// command (a script argument, a heredoc body) is never mistaken for a command of its own.

const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;

/** Commands separated by newline, `;`, `&&`, `||` or `|` outside quotes, heredoc bodies removed, trimmed. */
export function splitCommands(input: string): string[] {
  const text = input.replace(HEREDOC, "");
  const commands: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote === "'") {
      if (char === "'") quote = null;
      current += char;
      continue;
    }
    if (char === "\\" && i + 1 < text.length) {
      current += char + text[++i];
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (char === "\n" || char === ";" || char === "|" || (char === "&" && text[i + 1] === "&")) {
      if (char === "&" || (char === "|" && text[i + 1] === "|")) i++;
      commands.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  commands.push(current);
  return commands.map((command) => command.trim()).filter((command) => command !== "");
}
